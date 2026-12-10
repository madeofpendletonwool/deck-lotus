/**
 * Deck photos for cube events: shrinking them before upload (phone photos are 4–12 MB) and
 * showing them (they need the auth header, so they're fetched as blobs).
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';

const MAX_EDGE = 2400; // plenty to read card names, a fraction of the bytes
const urls = new Map(); // photo id -> object URL or a pending Promise of one

export function photoUrl(deckId, eventId, photoId) {
  const known = urls.get(photoId);
  if (known) return Promise.resolve(known);
  const pending = api.getEventPhoto(deckId, eventId, photoId).then((blob) => {
    const url = URL.createObjectURL(blob);
    urls.set(photoId, url);
    return url;
  }).catch((error) => {
    urls.delete(photoId);
    throw error;
  });
  urls.set(photoId, pending);
  return pending;
}

/** Point every <img data-ev-photo="id"> under root at its photo. */
export function fillPhotos(root, deckId, eventId) {
  for (const img of root.querySelectorAll('img[data-ev-photo]')) {
    const id = Number(img.dataset.evPhoto);
    const known = urls.get(id);
    if (typeof known === 'string') img.src = known;
    else photoUrl(deckId, eventId, id).then((src) => { img.src = src; }).catch(() => img.classList.add('ev-photo-broken'));
  }
}

export function forgetPhoto(photoId) {
  const url = urls.get(photoId);
  if (typeof url === 'string') URL.revokeObjectURL(url);
  urls.delete(photoId);
}

/** A JPEG no longer than MAX_EDGE on its long side; the original file if the browser can't decode it. */
export async function preparePhoto(file) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.type === 'image/jpeg' && file.size < 3 * 1024 * 1024) {
      bitmap.close?.();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return blob || file;
  } catch {
    return file;
  }
}

/** Upload files one by one; returns the photos made. */
export async function uploadPhotos(deckId, eventId, files, seatId = null) {
  const made = [];
  for (const file of files) {
    try {
      const blob = await preparePhoto(file);
      made.push(await api.uploadEventPhoto(deckId, eventId, blob, seatId));
    } catch (error) {
      showToast(`${file.name || 'Photo'}: ${error.message}`, 'error', 5000);
    }
  }
  if (made.length) showToast(`${made.length} photo${made.length === 1 ? '' : 's'} added`, 'success');
  return made;
}
