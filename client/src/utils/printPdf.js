/**
 * Puts proxy sheets together: queue → slots → pages → PDF. Images come from an injected
 * loader (canvas in the browser, stubs in tests), so this file has no DOM in it.
 */

import { PdfWriter, PdfContent } from './pdfWriter.js';
import {
  normalizeSettings, paginate, computeLayout, slotRect, backRect, bleedReach, cropMarks, mirrorLines, mmToPt, paperById,
} from './printLayout.js';
import { expandSlots, decklistLines } from './printList.js';

/** How an image should be prepared for these settings. Part of the cache key. */
export function imageOptions(ref, layout, settings) {
  const s = normalizeSettings(settings);
  const reach = bleedReach(layout, s);
  return {
    bleedX: reach / layout.cardW, // fraction of the card width added on each side
    bleedY: reach / layout.cardH,
    blackCorners: s.blackCorners,
    watermark: s.watermark && ref.kind === 'card' ? s.watermarkText : '',
  };
}

export const imageKey = (ref, opts) => `${ref.url}|${opts.bleedX.toFixed(4)}|${opts.bleedY.toFixed(4)}|${opts.blackCorners ? 1 : 0}|${opts.watermark}`;

/** Map work over items with at most `limit` running at once. */
async function pool(items, limit, work) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i], i);
    }
  });
  await Promise.all(runners);
}

const toPdfRect = (layout, r) => ({ x: mmToPt(r.x), y: mmToPt(layout.pageH - r.y - r.h), w: mmToPt(r.w), h: mmToPt(r.h) });

const grow = (r, by) => ({ ...r, x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });

function placeholder(content, rect, label) {
  content.rect(rect.x, rect.y, rect.w, rect.h, { width: 0.75, gray: 0.6 });
  const words = String(label).slice(0, 60);
  content.text(words.slice(0, 28), rect.x + 6, rect.y + rect.h / 2 + 4, { size: 8, gray: 0.35 });
  if (words.length > 28) content.text(words.slice(28), rect.x + 6, rect.y + rect.h / 2 - 7, { size: 8, gray: 0.35 });
  content.text('image unavailable', rect.x + 6, rect.y + 10, { size: 6, gray: 0.55 });
}

/** Decklist pages: a title, then two columns of "qty name (SET) number". */
function addDecklistPages(pdf, lines, layout, title) {
  const paper = paperById(layout.paper);
  const pageW = mmToPt(paper.width);
  const pageH = mmToPt(paper.height);
  const margin = 40;
  const lead = 12.5;
  const colGap = 18;
  const colW = (pageW - 2 * margin - colGap) / 2;
  const maxChars = Math.floor(colW / (9 * 0.5)); // Helvetica averages about half an em a character
  const top = pageH - margin - 34;
  const perCol = Math.max(1, Math.floor((top - margin) / lead));
  const total = lines.reduce((n, l) => n + (parseInt(l, 10) || 0), 0);

  for (let start = 0, page = 0; start < lines.length || page === 0; start += perCol * 2, page++) {
    const content = new PdfContent();
    content.text(page === 0 ? title : `${title} (continued)`, margin, pageH - margin - 6, { size: 15, bold: true });
    content.text(`${total} ${total === 1 ? 'card' : 'cards'}`, margin, pageH - margin - 22, { size: 9, gray: 0.4 });
    const chunk = lines.slice(start, start + perCol * 2);
    chunk.forEach((line, i) => {
      const col = Math.floor(i / perCol);
      const row = i % perCol;
      const text = line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
      content.text(text, margin + col * (colW + colGap), top - row * lead, { size: 9 });
    });
    pdf.addPage(pageW, pageH, content);
    if (!lines.length) break;
  }
}

/**
 * Build the proxy PDF.
 * @param {object} args
 * @param {Array} args.queue print queue entries
 * @param {object} args.settings print settings
 * @param {object} [args.backs] { custom } the custom back card, when backMode is 'custom'
 * @param {(ref, opts) => Promise<{bytes: Uint8Array, width: number, height: number}>} args.getImage
 * @param {(p: {stage: string, done: number, total: number}) => void} [args.onProgress]
 * @param {AbortSignal} [args.signal]
 * @returns {Promise<{chunks: Uint8Array[], pages: number, sheets: number, cards: number, failed: string[]}>}
 */
export async function buildProxyPdf({ queue, settings, backs = {}, getImage, onProgress = () => {}, signal, title = 'Proxies', concurrency = 4 }) {
  const s = normalizeSettings(settings);
  const slots = expandSlots(queue, s, backs);
  const { layout, pages } = paginate(slots, s);
  if (!layout.perPage) throw new Error('Not even one card fits on this paper with these margins.');
  const reach = bleedReach(layout, s);
  const pdf = new PdfWriter({ title });

  // Every distinct image is prepared and embedded once
  const jobs = new Map();
  for (const page of pages) {
    for (const card of page.cards) {
      const opts = imageOptions(card.image, layout, s);
      const key = imageKey(card.image, opts);
      card.key = key;
      if (!jobs.has(key)) jobs.set(key, { ref: card.image, opts, name: null });
    }
  }

  const failed = [];
  let done = 0;
  onProgress({ stage: 'images', done, total: jobs.size });
  await pool([...jobs.values()], concurrency, async (job) => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    try {
      const img = await getImage(job.ref, job.opts, signal);
      job.name = pdf.addJpeg(img.bytes, img.width, img.height);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      failed.push(job.ref.name || job.ref.cardName || job.ref.url);
    }
    onProgress({ stage: 'images', done: ++done, total: jobs.size });
  });
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');

  onProgress({ stage: 'pages', done: 0, total: pages.length });
  const pageW = mmToPt(layout.pageW);
  const pageH = mmToPt(layout.pageH);
  const offsets = { flipEdge: s.flipEdge, offsetX: s.backOffsetX, offsetY: s.backOffsetY };
  pages.forEach((page, i) => {
    const content = new PdfContent();
    const used = [];
    for (const card of page.cards) {
      const job = jobs.get(card.key);
      const box = toPdfRect(layout, grow(card.rect, reach));
      if (!job?.name) {
        placeholder(content, toPdfRect(layout, card.rect), job?.ref.name || 'Card');
        continue;
      }
      used.push(job.name);
      content.image(job.name, box.x, box.y, box.w, box.h, { rotate180: page.side === 'back' && s.rotateBacks });
    }
    if (s.cropMarks) {
      let marks = cropMarks(layout, page.count);
      if (page.side === 'back') marks = mirrorLines(layout, marks, offsets);
      content.lines(marks.map((l) => ({
        x1: mmToPt(l.x1), y1: mmToPt(layout.pageH - l.y1), x2: mmToPt(l.x2), y2: mmToPt(layout.pageH - l.y2),
      })), { width: 0.4 });
    }
    pdf.addPage(pageW, pageH, content, used);
    onProgress({ stage: 'pages', done: i + 1, total: pages.length });
  });

  if (s.decklist) addDecklistPages(pdf, decklistLines(queue, s), layout, title);

  return {
    chunks: pdf.finish(),
    pages: pdf.pageCount,
    sheets: pages.filter((p) => p.side === 'front').length,
    cards: slots.length,
    failed,
  };
}

/**
 * A two-page test sheet for checking a printer before printing a deck. The front has a numbered
 * outline where each card goes and a ruler; the back has the same outlines where the backs
 * will land. Held up to a light, the outlines should line up, and the ruler should measure true.
 */
export function buildAlignmentPdf(settings) {
  const s = normalizeSettings(settings);
  const layout = computeLayout(s);
  const pdf = new PdfWriter({ title: 'Deck Lotus print test' });
  const pageW = mmToPt(layout.pageW);
  const pageH = mmToPt(layout.pageH);
  const offsets = { flipEdge: s.flipEdge, offsetX: s.backOffsetX, offsetY: s.backOffsetY };

  const drawSide = (side) => {
    const content = new PdfContent();
    for (let i = 0; i < layout.perPage; i++) {
      const front = slotRect(layout, i);
      const rect = side === 'back' ? backRect(layout, front, offsets) : front;
      const r = toPdfRect(layout, rect);
      content.rect(r.x, r.y, r.w, r.h, { width: 0.6, gray: side === 'back' ? 0.45 : 0 });
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      content.lines([{ x1: cx - 10, y1: cy, x2: cx + 10, y2: cy }, { x1: cx, y1: cy - 10, x2: cx, y2: cy + 10 }], { width: 0.4 });
      content.text(`${side === 'back' ? 'Back' : 'Card'} ${i + 1}`, r.x + 6, r.y + r.h - 14, { size: 9, bold: true, gray: 0.3 });
    }
    if (side === 'front') {
      const first = toPdfRect(layout, slotRect(layout, 0));
      const x0 = first.x + 8;
      const y0 = first.y + 24;
      const mm = mmToPt(1);
      const ticks = [{ x1: x0, y1: y0, x2: x0 + 50 * mm, y2: y0 }];
      for (let t = 0; t <= 50; t += 5) ticks.push({ x1: x0 + t * mm, y1: y0, x2: x0 + t * mm, y2: y0 + (t % 10 === 0 ? 6 : 3) });
      content.lines(ticks, { width: 0.5 });
      content.text('50 mm: measure this', x0, y0 - 10, { size: 6.5, gray: 0.3 });
      content.text(`Front. Print double-sided at 100% scale (no "fit to page"), flip on the ${s.flipEdge} edge.`, 20, pageH - 14, { size: 7, gray: 0.35 });
    } else {
      content.text('Back. Hold the sheet up to a light: these outlines should sit on the front ones. Adjust the back offset if not.', 20, pageH - 14, { size: 7, gray: 0.35 });
    }
    pdf.addPage(pageW, pageH, content);
  };
  drawSide('front');
  drawSide('back');
  return { chunks: pdf.finish(), layout };
}
