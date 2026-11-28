/**
 * Prepares card images for the PDF in the browser: download, add bleed, square the corners,
 * stamp the playtest mark, and re-encode as JPEG (the only image type the PDF writer embeds).
 *
 * Bleed: the card is drawn in the middle of a bigger canvas and its outermost rows and columns
 * of pixels are stretched out to the new edge, so a cut a little outside the line still shows
 * border rather than white paper. Scryfall scans have rounded corners; those are painted over
 * with the border colour (or black) so the corner of the bleed is solid too.
 */

const JPEG_QUALITY = 0.93;

/** Fraction of the card width Scryfall's corner radius takes (about 35 px on a 745 px scan). */
const CORNER_RADIUS = 0.05;

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function canvasToJpeg(canvas) {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
    : await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', JPEG_QUALITY));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function loadBitmap(url, signal) {
  const res = await fetch(url, { mode: 'cors', signal });
  if (!res.ok) throw new Error(`Image ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** Average colour of a few points just inside the card's edge: the border colour. */
function borderColour(ctx, x, y, w, h) {
  const inset = Math.max(2, Math.round(w * 0.012));
  const points = [
    [w * 0.5, inset], [w * 0.5, h - 1 - inset], [inset, h * 0.5], [w - 1 - inset, h * 0.5],
    [w * 0.25, inset], [w * 0.75, h - 1 - inset], [inset, h * 0.3], [w - 1 - inset, h * 0.7],
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  for (const [px, py] of points) {
    const d = ctx.getImageData(Math.round(x + px), Math.round(y + py), 1, 1).data;
    r += d[0];
    g += d[1];
    b += d[2];
  }
  const n = points.length;
  return `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Paint the bit of each corner that lies outside the card's rounded edge. */
function paintCorners(ctx, x, y, w, h, colour) {
  const r = w * CORNER_RADIUS;
  ctx.save();
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  roundedRectPath(ctx, x + 1, y + 1, w - 2, h - 2, r);
  ctx.fill('evenodd');
  ctx.restore();
}

/** Stretch the card's edge pixels out over the bleed. Corners are left for paintCorners. */
function stretchEdges(ctx, bmp, bx, by) {
  const w = bmp.width;
  const h = bmp.height;
  const inset = Math.max(1, Math.round(w * 0.006)); // skip the anti-aliased outermost pixels
  const r = Math.ceil(w * CORNER_RADIUS);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, r, inset, w - 2 * r, 1, bx + r, 0, w - 2 * r, by + inset);
  ctx.drawImage(bmp, r, h - 1 - inset, w - 2 * r, 1, bx + r, by + h - inset, w - 2 * r, by + inset);
  ctx.drawImage(bmp, inset, r, 1, h - 2 * r, 0, by + r, bx + inset, h - 2 * r);
  ctx.drawImage(bmp, w - 1 - inset, r, 1, h - 2 * r, bx + w - inset, by + r, bx + inset, h - 2 * r);
  ctx.imageSmoothingEnabled = true;
}

/** A dark band across the bottom of the art with the playtest text in it. */
function stampWatermark(ctx, x, y, w, h, text) {
  const size = Math.round(h * 0.034);
  ctx.save();
  ctx.font = `700 ${size}px Inter, "Helvetica Neue", Arial, sans-serif`;
  const label = text.toUpperCase();
  const textW = ctx.measureText(label).width;
  const padX = size * 0.8;
  const bandW = Math.min(w * 0.84, textW + padX * 2);
  const bandH = size * 1.7;
  const cx = x + w / 2;
  const cy = y + h * 0.5;
  ctx.fillStyle = 'rgba(12, 12, 16, 0.72)';
  ctx.beginPath();
  roundedRectPath(ctx, cx - bandW / 2, cy - bandH / 2, bandW, bandH, bandH / 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (ctx.letterSpacing !== undefined) ctx.letterSpacing = `${Math.round(size * 0.12)}px`;
  ctx.fillText(label, cx, cy + size * 0.04, bandW - padX);
  ctx.restore();
}

/**
 * Prepare one image. `opts` comes from imageOptions() in printPdf.js.
 * @returns {Promise<{bytes: Uint8Array, width: number, height: number}>}
 */
/**
 * Your own images can be any shape; crop them to a card's 63 × 88 from the middle rather than
 * stretching them. Scans that are already card-shaped pass straight through.
 */
function cardShaped(bmp) {
  const target = 63 / 88;
  const ratio = bmp.width / bmp.height;
  if (Math.abs(ratio - target) / target < 0.02) return bmp;
  const w = ratio > target ? Math.round(bmp.height * target) : bmp.width;
  const h = ratio > target ? bmp.height : Math.round(bmp.width / target);
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, (bmp.width - w) / 2, (bmp.height - h) / 2, w, h, 0, 0, w, h);
  return canvas;
}

export async function prepareImage(ref, opts, signal) {
  const original = await loadBitmap(ref.url, signal);
  const bmp = cardShaped(original);
  try {
    const w = bmp.width;
    const h = bmp.height;
    const bx = Math.round(opts.bleedX * w);
    const by = Math.round(opts.bleedY * h);
    const canvas = makeCanvas(w + 2 * bx, h + 2 * by);
    const ctx = canvas.getContext('2d', { willReadFrequently: bx > 0 });

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, bx, by);

    let corner = opts.blackCorners ? '#000000' : null;
    if (bx > 0 || by > 0) {
      const colour = borderColour(ctx, bx, by, w, h);
      corner = corner || colour;
      ctx.fillStyle = corner;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      stretchEdges(ctx, bmp, bx, by);
      ctx.drawImage(bmp, bx, by);
    }
    if (corner) paintCorners(ctx, bx, by, w, h, corner);
    if (opts.watermark) stampWatermark(ctx, bx, by, w, h, opts.watermark);

    return { bytes: await canvasToJpeg(canvas), width: canvas.width, height: canvas.height };
  } finally {
    original.close?.();
  }
}

/** Read a file the user picked as a data URL, for custom cards and backs. */
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Save PDF chunks as a file. Returns the object URL so the page can offer to open it. */
export function savePdf(chunks, fileName) {
  const url = URL.createObjectURL(new Blob(chunks, { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return url;
}
