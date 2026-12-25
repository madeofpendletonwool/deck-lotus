/**
 * Games waiting to be logged: the life counter puts a finished game here when it can't reach the
 * server (offline at the table), and sends it when the connection is back. Each entry carries the
 * game's client_ref, so sending one twice (a response lost on a bad connection) logs it once.
 *
 * Storage and sending are passed in, so this is testable without a browser.
 */
export const QUEUE_KEY = 'lifeCounter.queue';
const MAX_QUEUED = 200;

/** A failure worth retrying later: no connection, or the server busy or down. */
export function isRetryable(error) {
  if (!error) return false;
  if (error.name === 'TypeError' || error.name === 'AbortError') return true; // fetch: network failure
  const msg = String(error.message || '');
  return /HTTP 5\d\d|updating|Failed to fetch|NetworkError|Load failed/i.test(msg);
}

export function createGameQueue({ storage, send, key = QUEUE_KEY }) {
  const read = () => {
    try {
      const list = JSON.parse(storage.getItem(key) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const write = (list) => {
    try {
      if (list.length) storage.setItem(key, JSON.stringify(list));
      else storage.removeItem(key);
    } catch {
      // Storage full: the queue lives in memory until the page goes
    }
  };
  let flushing = null;

  return {
    list: read,
    size: () => read().length,
    /** Queue a game: { deckId, body, label } (label: for messages, e.g. the deck's name). */
    add(entry) {
      const list = read().filter((e) => !(e.body?.client_ref && e.body.client_ref === entry.body?.client_ref));
      list.push({ ...entry, queuedAt: Date.now(), tries: 0 });
      write(list.slice(-MAX_QUEUED));
    },
    /** Take a game back out before it was sent (its log was undone). True if it was queued. */
    remove(clientRef) {
      const list = read();
      const left = list.filter((e) => e.body?.client_ref !== clientRef);
      write(left);
      return left.length !== list.length;
    },
    /** Change a queued game's body (details added while offline). True if it was queued. */
    update(clientRef, patch) {
      let found = false;
      write(read().map((e) => {
        if (e.body?.client_ref !== clientRef) return e;
        found = true;
        return { ...e, body: { ...e.body, ...patch } };
      }));
      return found;
    },
    /**
     * Send everything queued, oldest first. Resolves to { sent: [entry], failed: [{ entry, error }],
     * left } where failed entries were refused by the server (dropped) and `left` are still queued.
     */
    flush() {
      if (flushing) return flushing;
      flushing = (async () => {
        const sent = [];
        const failed = [];
        let list = read();
        for (const entry of [...list]) {
          try {
            await send(entry);
            sent.push(entry);
            list = read().filter((e) => e.body?.client_ref !== entry.body?.client_ref || e.queuedAt !== entry.queuedAt);
            write(list);
          } catch (error) {
            if (isRetryable(error)) {
              // Still offline: stop and keep the rest in order
              list = read().map((e) => (e.queuedAt === entry.queuedAt && e.body?.client_ref === entry.body?.client_ref ? { ...e, tries: (e.tries || 0) + 1 } : e));
              write(list);
              break;
            }
            failed.push({ entry, error });
            list = read().filter((e) => !(e.queuedAt === entry.queuedAt && e.body?.client_ref === entry.body?.client_ref));
            write(list);
          }
        }
        return { sent, failed, left: read().length };
      })().finally(() => {
        flushing = null;
      });
      return flushing;
    },
  };
}
