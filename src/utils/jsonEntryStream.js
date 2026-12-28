/**
 * Read the entries of one large object inside a JSON document without holding the document in
 * memory. MTGJSON's AllPrices.json is about 1.3 GB of text shaped like
 *
 *   {"meta": {...}, "data": {"<uuid>": {...small object...}, "<uuid>": {...}, ...}}
 *
 * JSON.parse on that would need several GB of heap. This splitter walks the text once, finds each
 * entry of the top-level key it was asked for ("data"), and hands back the key with its value
 * parsed on its own. Each value is a few KB, so memory stays flat however big the file is.
 *
 * The target can also be an array of objects or arrays, whose entries get their index as the key
 * (Phase's coverage-data.json: {"cards": [{...}, {...}]}).
 *
 * It only tracks what it needs: nesting depth, whether it is inside a string, and the last key
 * seen at the top level. It trusts the input to be valid JSON, which MTGJSON's files are.
 */

const QUOTE = 34; // "
const BACKSLASH = 92;
const OPEN_BRACE = 123;
const CLOSE_BRACE = 125;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;

/**
 * @param {string} key  the top-level key whose object or array to split, e.g. 'data'
 * @param {(entryKey: string | number, value: any) => void} onEntry
 * @returns {{ write(chunk: string): void, end(): void, readonly entries: number }}
 */
export function createEntrySplitter(key, onEntry) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  // Text of the string being read, when it might be a key we care about
  let stringParts = null;
  let stringStart = -1;
  let lastTopKey = null;
  let inTarget = false; // inside the target (its entries sit at depth 2)
  let inArray = false; // the target is an array, so entries have no keys
  let entryKey = null;
  let valueParts = null; // pieces of the current entry's value text
  let valueStart = -1;
  let entries = 0;

  // Strings are captured only where they can be keys: depth 1 (top level) and depth 2 inside the target.
  const capturing = () => depth === 1 || (inTarget && depth === 2);

  function write(chunk) {
    const length = chunk.length;
    if (valueParts) valueStart = 0;
    if (stringParts) stringStart = 0;

    for (let i = 0; i < length; i++) {
      const c = chunk.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (c === BACKSLASH) escaped = true;
        else if (c === QUOTE) {
          inString = false;
          if (stringParts) {
            stringParts.push(chunk.slice(stringStart, i));
            const text = JSON.parse(`"${stringParts.join('')}"`);
            stringParts = null;
            if (depth === 1) lastTopKey = text;
            else if (!valueParts) entryKey = text;
          }
        }
        continue;
      }
      if (c === QUOTE) {
        inString = true;
        if (!valueParts && capturing()) {
          stringParts = [];
          stringStart = i + 1;
        }
      } else if (c === OPEN_BRACE || c === OPEN_BRACKET) {
        depth++;
        if (depth === 2 && lastTopKey === key) {
          inTarget = true;
          inArray = c === OPEN_BRACKET;
        } else if (inTarget && depth === 3 && !valueParts) {
          valueParts = [];
          valueStart = i;
        }
      } else if (c === CLOSE_BRACE || c === CLOSE_BRACKET) {
        depth--;
        if (inTarget && depth === 2 && valueParts) {
          valueParts.push(chunk.slice(valueStart, i + 1));
          const value = JSON.parse(valueParts.join(''));
          valueParts = null;
          entries++;
          onEntry(inArray ? entries - 1 : entryKey, value);
        } else if (inTarget && depth === 1) {
          inTarget = false;
        }
      }
    }

    if (valueParts) valueParts.push(chunk.slice(valueStart));
    if (stringParts) stringParts.push(chunk.slice(stringStart));
  }

  function end() {
    if (depth !== 0 || inString) throw new Error('The file ended early. The download may be incomplete.');
  }

  return {
    write,
    end,
    get entries() {
      return entries;
    },
  };
}
