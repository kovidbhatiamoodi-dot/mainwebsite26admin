// Shrinks a picture in the browser before it is uploaded, so the website never has to load a 12500px logo.
// SVG and GIF go up as they are (a canvas would flatten the drawing or drop the animation).
const MAX_SIDE = 1600;       // px, the longest side. The largest card on the site is about 560px wide, posters a bit more
const QUALITY = 0.85;
const SKIP_BELOW = 200 * 1024;   // already small in both bytes and pixels: left untouched
const MAX_PIXELS = 1600 * 1600;

const toBlob = (canvas, type) => new Promise((done) => canvas.toBlob(done, type, QUALITY));

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, free: () => URL.revokeObjectURL(url) });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("This image can't be opened. Try a PNG or JPG.")); };
    img.src = url;
  });
}

/** Returns a smaller file (WebP, transparency kept), or the same file when there is nothing to gain. */
export async function compressImage(file) {
  if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type)) return file;
  const { img, free } = await loadImage(file);
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    if (scale === 1 && file.size <= SKIP_BELOW && w * h <= MAX_PIXELS) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let blob = await toBlob(canvas, 'image/webp');
    // a browser that can't write WebP (older Safari) hands back a PNG: for a JPG, which has no transparency, JPG is smaller
    if (blob?.type !== 'image/webp' && file.type === 'image/jpeg') blob = await toBlob(canvas, 'image/jpeg');
    if (!blob) throw new Error("This image couldn't be made smaller. Try a smaller one.");
    if (scale === 1 && blob.size >= file.size) return file;
    const ext = { 'image/webp': '.webp', 'image/jpeg': '.jpg', 'image/png': '.png' }[blob.type];
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + ext, { type: blob.type });
  } finally { free(); }
}
