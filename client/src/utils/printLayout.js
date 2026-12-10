/**
 * Sheet geometry for printing proxies. Pure functions, all in millimetres measured from the
 * top-left corner of the page; the PDF writer flips to its bottom-left origin itself.
 *
 * Double-sided printing is the part worth reading twice. When a sheet is turned over, a card
 * at the left of the front sits at the right of the back (flipped on a vertical edge), or a card
 * at the top sits at the bottom (flipped on a horizontal edge). Which edge is vertical depends
 * on the orientation: the long edge of a portrait page is vertical, of a landscape page it is
 * horizontal. backRect works the mirrored rectangle out from that, then nudges it by the
 * printer calibration offset.
 */

export const CARD_WIDTH_MM = 63;
export const CARD_HEIGHT_MM = 88;
export const MM_PER_INCH = 25.4;

export const PAPER_SIZES = [
  { id: 'letter', label: 'Letter', width: 215.9, height: 279.4, hint: '8.5 × 11 in' },
  { id: 'a4', label: 'A4', width: 210, height: 297, hint: '210 × 297 mm' },
  { id: 'legal', label: 'Legal', width: 215.9, height: 355.6, hint: '8.5 × 14 in' },
  { id: 'a3', label: 'A3', width: 297, height: 420, hint: '297 × 420 mm' },
  { id: 'tabloid', label: 'Tabloid', width: 279.4, height: 431.8, hint: '11 × 17 in' },
];

export const GAP_PRESETS = [
  { value: 0, label: 'None', hint: 'Cards touch, one cut between them' },
  { value: 0.2, label: '0.2 mm', hint: 'A hairline between cards' },
  { value: 3, label: '3 mm', hint: 'Room for bleed' },
];

export const DEFAULT_PRINT_SETTINGS = {
  paper: 'letter',
  orientation: 'auto', // 'auto' | 'portrait' | 'landscape'
  gap: 0.2,
  margin: 3, // smallest margin the printer needs, in mm
  scale: 100, // card size in percent, for printers that print a touch small
  bleed: false,
  bleedMm: 1.5,
  cropMarks: true,
  blackCorners: false,
  skipBasics: false,
  decklist: false,
  watermark: false,
  watermarkText: 'Playtest Card',
  quality: 'png', // 'png' (745 × 1040) | 'large' (672 × 936 jpg)
  duplex: false,
  flipEdge: 'long', // 'long' | 'short'
  backMode: 'cardback', // what single-faced cards get on the back: 'cardback' | 'blank' | 'custom'
  backOffsetX: 0, // mm, moves everything on back pages right
  backOffsetY: 0, // mm, moves everything on back pages down
  rotateBacks: false,
};

export const paperById = (id) => PAPER_SIZES.find((p) => p.id === id) || PAPER_SIZES[0];

const clampNumber = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Fill in defaults and keep numbers in a sane range, so a bad saved value can't break a print. */
export function normalizeSettings(settings = {}) {
  const s = { ...DEFAULT_PRINT_SETTINGS, ...settings };
  return {
    ...s,
    paper: paperById(s.paper).id,
    orientation: ['portrait', 'landscape'].includes(s.orientation) ? s.orientation : 'auto',
    gap: clampNumber(s.gap, 0, 10, DEFAULT_PRINT_SETTINGS.gap),
    margin: clampNumber(s.margin, 0, 25, DEFAULT_PRINT_SETTINGS.margin),
    scale: clampNumber(s.scale, 80, 120, 100),
    bleedMm: clampNumber(s.bleedMm, 0.5, 5, DEFAULT_PRINT_SETTINGS.bleedMm),
    backOffsetX: clampNumber(s.backOffsetX, -10, 10, 0),
    backOffsetY: clampNumber(s.backOffsetY, -10, 10, 0),
    flipEdge: s.flipEdge === 'short' ? 'short' : 'long',
    backMode: ['cardback', 'blank', 'custom'].includes(s.backMode) ? s.backMode : 'cardback',
    quality: s.quality === 'large' ? 'large' : 'png',
    watermarkText: String(s.watermarkText ?? '').slice(0, 40),
  };
}

/** How many cards of size w × h fit along a length, with gaps between them. */
const fitCount = (length, card, gap, margin) => Math.max(0, Math.floor((length - 2 * margin + gap) / (card + gap)));

function gridFor(pageW, pageH, s) {
  const cardW = CARD_WIDTH_MM * (s.scale / 100);
  const cardH = CARD_HEIGHT_MM * (s.scale / 100);
  const cols = fitCount(pageW, cardW, s.gap, s.margin);
  const rows = fitCount(pageH, cardH, s.gap, s.margin);
  const gridW = cols * cardW + Math.max(0, cols - 1) * s.gap;
  const gridH = rows * cardH + Math.max(0, rows - 1) * s.gap;
  return {
    pageW,
    pageH,
    cardW,
    cardH,
    gap: s.gap,
    cols,
    rows,
    perPage: cols * rows,
    gridW,
    gridH,
    originX: (pageW - gridW) / 2,
    originY: (pageH - gridH) / 2,
  };
}

/**
 * Work out the card grid for a paper size. 'auto' orientation takes whichever way round fits
 * more cards, preferring portrait on a tie.
 */
export function computeLayout(settings) {
  const s = normalizeSettings(settings);
  const paper = paperById(s.paper);
  const portrait = { ...gridFor(paper.width, paper.height, s), orientation: 'portrait' };
  const landscape = { ...gridFor(paper.height, paper.width, s), orientation: 'landscape' };
  let layout = portrait;
  if (s.orientation === 'landscape') layout = landscape;
  else if (s.orientation === 'auto' && landscape.perPage > portrait.perPage) layout = landscape;
  return { ...layout, paper: paper.id };
}

/** Where slot `index` (0-based, left to right, top to bottom) sits on its page. */
export function slotRect(layout, index) {
  const col = index % layout.cols;
  const row = Math.floor(index / layout.cols);
  return {
    x: layout.originX + col * (layout.cardW + layout.gap),
    y: layout.originY + row * (layout.cardH + layout.gap),
    w: layout.cardW,
    h: layout.cardH,
    col,
    row,
  };
}

/** Is the sheet turned over on a vertical edge (mirror left/right) or a horizontal one (mirror top/bottom)? */
export function mirrorAxis(layout, flipEdge) {
  const longEdgeVertical = layout.orientation === 'portrait';
  const turnsOnVertical = flipEdge === 'short' ? !longEdgeVertical : longEdgeVertical;
  return turnsOnVertical ? 'x' : 'y';
}

/**
 * The rectangle on the back page that lands behind `rect` on the front, for the given flip
 * edge, moved by the calibration offset.
 */
export function backRect(layout, rect, { flipEdge = 'long', offsetX = 0, offsetY = 0 } = {}) {
  const axis = mirrorAxis(layout, flipEdge);
  const x = axis === 'x' ? layout.pageW - rect.x - rect.w : rect.x;
  const y = axis === 'y' ? layout.pageH - rect.y - rect.h : rect.y;
  return { ...rect, x: x + offsetX, y: y + offsetY };
}

/**
 * How far a card's image may spread past its edge. Bleed is the asked-for amount, but it stops
 * at the middle of the gap so neighbouring cards don't paint over each other.
 */
export function bleedReach(layout, settings) {
  const s = normalizeSettings(settings);
  if (!s.bleed) return 0;
  if (layout.gap <= 0) return 0;
  return Math.min(s.bleedMm, layout.gap / 2);
}

/**
 * Crop marks for a page holding `count` cards: short lines in the margins that line up with
 * every card edge, so a ruler laid across them cuts along the card. Returns line segments.
 */
export function cropMarks(layout, count, { length = 5, offset = 1 } = {}) {
  if (!count) return [];
  const usedCols = Math.min(count, layout.cols);
  const usedRows = Math.ceil(count / layout.cols);
  const left = layout.originX;
  const top = layout.originY;
  const right = left + usedCols * layout.cardW + (usedCols - 1) * layout.gap;
  const bottom = top + usedRows * layout.cardH + (usedRows - 1) * layout.gap;

  const xs = [];
  for (let c = 0; c < usedCols; c++) {
    const x = left + c * (layout.cardW + layout.gap);
    xs.push(x, x + layout.cardW);
  }
  const ys = [];
  for (let r = 0; r < usedRows; r++) {
    const y = top + r * (layout.cardH + layout.gap);
    ys.push(y, y + layout.cardH);
  }
  const unique = (values) => [...new Set(values.map((v) => Math.round(v * 1000) / 1000))];

  // A mark never runs off the page or into the cards, so it shrinks to fit a thin margin
  const vLen = Math.max(0, Math.min(length, top - offset, layout.pageH - bottom - offset));
  const hLen = Math.max(0, Math.min(length, left - offset, layout.pageW - right - offset));
  const lines = [];
  if (vLen > 0.5) {
    for (const x of unique(xs)) {
      lines.push({ x1: x, y1: top - offset - vLen, x2: x, y2: top - offset });
      lines.push({ x1: x, y1: bottom + offset, x2: x, y2: bottom + offset + vLen });
    }
  }
  if (hLen > 0.5) {
    for (const y of unique(ys)) {
      lines.push({ x1: left - offset - hLen, y1: y, x2: left - offset, y2: y });
      lines.push({ x1: right + offset, y1: y, x2: right + offset + hLen, y2: y });
    }
  }
  return lines;
}

/** Mirror marks for the back of a sheet, so they still line up after the turn. */
export function mirrorLines(layout, lines, { flipEdge = 'long', offsetX = 0, offsetY = 0 } = {}) {
  const axis = mirrorAxis(layout, flipEdge);
  return lines.map((l) => ({
    x1: (axis === 'x' ? layout.pageW - l.x1 : l.x1) + offsetX,
    x2: (axis === 'x' ? layout.pageW - l.x2 : l.x2) + offsetX,
    y1: (axis === 'y' ? layout.pageH - l.y1 : l.y1) + offsetY,
    y2: (axis === 'y' ? layout.pageH - l.y2 : l.y2) + offsetY,
  }));
}

/**
 * Lay slots out on sheets. Each slot is { front, back } where back may be null. Without duplex
 * every slot is one card on a front page. With duplex each front page is followed by its back
 * page, with each back placed behind its front.
 *
 * @returns {Array<{ side: 'front'|'back', sheet: number, cards: Array<{ rect, image, slot }> }>}
 */
export function paginate(slots, settings) {
  const s = normalizeSettings(settings);
  const layout = computeLayout(s);
  if (!layout.perPage) return { layout, pages: [] };
  const pages = [];
  const offsets = { flipEdge: s.flipEdge, offsetX: s.backOffsetX, offsetY: s.backOffsetY };
  for (let start = 0, sheet = 0; start < slots.length; start += layout.perPage, sheet++) {
    const chunk = slots.slice(start, start + layout.perPage);
    const fronts = chunk.map((slot, i) => ({ rect: slotRect(layout, i), image: slot.front, slot }));
    pages.push({ side: 'front', sheet, count: chunk.length, cards: fronts });
    if (s.duplex) {
      const backs = fronts
        .filter((card) => card.slot.back)
        .map((card) => ({ rect: backRect(layout, card.rect, offsets), image: card.slot.back, slot: card.slot }));
      pages.push({ side: 'back', sheet, count: chunk.length, cards: backs });
    }
  }
  return { layout, pages };
}

export const mmToPt = (mm) => (mm * 72) / MM_PER_INCH;
