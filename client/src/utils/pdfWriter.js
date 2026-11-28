/**
 * A small PDF writer: JPEG images, lines, rectangles and Helvetica text, nothing else. That is
 * all a proxy sheet needs, and it keeps a PDF library out of the bundle.
 *
 * Each image is written once and drawn by name, so four copies of a card cost one image.
 * Output is a list of byte chunks; the browser wraps them in a Blob without copying them into
 * one big buffer. Coordinates are PDF points with the origin at the bottom left.
 */

// WinAnsi codes for the punctuation card names and decklists actually use
const WIN_ANSI = {
  '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '…': 0x85, '™': 0x99, '€': 0x80,
};

/** Encode text for a Helvetica string: WinAnsi bytes, accents folded when there is no code. */
export function encodePdfText(text) {
  let out = '';
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    let byte;
    if (WIN_ANSI[ch] != null) byte = WIN_ANSI[ch];
    else if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) byte = code;
    else {
      const folded = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
      const base = folded ? folded.codePointAt(0) : 0;
      byte = base && (base < 0x80 || (base >= 0xa0 && base <= 0xff)) ? base : 0x3f; // '?'
    }
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
    else if (byte < 0x20) out += ' ';
    else out += String.fromCharCode(byte);
  }
  return out;
}

/** Bytes of a string whose characters are all below 256. */
export function latin1Bytes(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
  return bytes;
}

const num = (n) => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

/** Builds a page's content stream. */
export class PdfContent {
  constructor() {
    this.ops = [];
  }

  save() { this.ops.push('q'); return this; }

  restore() { this.ops.push('Q'); return this; }

  /** Clip everything after this to a rectangle, until restore(). */
  clipRect(x, y, w, h) {
    this.ops.push(`${num(x)} ${num(y)} ${num(w)} ${num(h)} re W n`);
    return this;
  }

  /** Draw an image into a box; rotate180 turns it upside down within the same box. */
  image(name, x, y, w, h, { rotate180 = false } = {}) {
    if (rotate180) this.ops.push(`q -${num(w)} 0 0 -${num(h)} ${num(x + w)} ${num(y + h)} cm /${name} Do Q`);
    else this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /${name} Do Q`);
    return this;
  }

  lines(segments, { width = 0.25, gray = 0 } = {}) {
    if (!segments.length) return this;
    this.ops.push(`q ${num(width)} w ${num(gray)} G`);
    for (const s of segments) this.ops.push(`${num(s.x1)} ${num(s.y1)} m ${num(s.x2)} ${num(s.y2)} l`);
    this.ops.push('S Q');
    return this;
  }

  rect(x, y, w, h, { stroke = true, fill = false, width = 0.5, gray = 0 } = {}) {
    const paint = fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.ops.push(`q ${num(width)} w ${num(gray)} G ${num(gray)} g ${num(x)} ${num(y)} ${num(w)} ${num(h)} re ${paint} Q`);
    return this;
  }

  text(str, x, y, { size = 10, bold = false, gray = 0 } = {}) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(gray)} g ${num(x)} ${num(y)} Td (${encodePdfText(str)}) Tj ET`);
    return this;
  }

  toString() {
    return this.ops.join('\n');
  }
}

export class PdfWriter {
  constructor({ title = 'Proxies', producer = 'Deck Lotus' } = {}) {
    this.chunks = [];
    this.length = 0;
    this.offsets = []; // byte offset of object n at index n
    this.nextId = 5; // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold
    this.pageIds = [];
    this.imageCount = 0;
    this.title = title;
    this.producer = producer;
    this.push(latin1Bytes('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'));
  }

  push(bytes) {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  writeObject(id, body, stream = null) {
    this.offsets[id] = this.length;
    if (stream) {
      this.push(latin1Bytes(`${id} 0 obj\n${body}\nstream\n`));
      this.push(stream);
      this.push(latin1Bytes('\nendstream\nendobj\n'));
    } else {
      this.push(latin1Bytes(`${id} 0 obj\n${body}\nendobj\n`));
    }
  }

  /**
   * Add a baseline or progressive JPEG. Returns the name to draw it with.
   * @param {Uint8Array} bytes
   */
  addJpeg(bytes, width, height) {
    const id = this.nextId++;
    const name = `Im${++this.imageCount}`;
    this.writeObject(
      id,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>`,
      bytes,
    );
    (this.images ||= {})[name] = id;
    return name;
  }

  /**
   * Add a page. Pages reference every image by name, so any image can be drawn on any page.
   * @param {number} width points
   * @param {number} height points
   * @param {PdfContent|string} content
   * @param {string[]} [imageNames] images the page draws
   */
  addPage(width, height, content, imageNames = []) {
    const contentId = this.nextId++;
    const stream = latin1Bytes(String(content));
    this.writeObject(contentId, `<< /Length ${stream.length} >>`, stream);
    const pageId = this.nextId++;
    const xobjects = [...new Set(imageNames)].map((n) => `/${n} ${this.images[n]} 0 R`).join(' ');
    this.writeObject(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(width)} ${num(height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects ? ` /XObject << ${xobjects} >>` : ''} >> /Contents ${contentId} 0 R >>`,
    );
    this.pageIds.push(pageId);
  }

  get pageCount() {
    return this.pageIds.length;
  }

  /** Finish the file. Returns the byte chunks, in order. */
  finish() {
    this.writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
    this.writeObject(2, `<< /Type /Pages /Kids [${this.pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${this.pageIds.length} >>`);
    this.writeObject(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    this.writeObject(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const infoId = this.nextId++;
    this.writeObject(infoId, `<< /Title (${encodePdfText(this.title)}) /Producer (${encodePdfText(this.producer)}) >>`);

    const size = this.nextId;
    const xrefOffset = this.length;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let id = 1; id < size; id++) {
      const offset = this.offsets[id];
      xref += offset == null ? '0000000000 65535 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    xref += `trailer\n<< /Size ${size} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    this.push(latin1Bytes(xref));
    return this.chunks;
  }
}
