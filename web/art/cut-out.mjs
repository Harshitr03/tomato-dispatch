import sharp from 'sharp';

const SMALL = 256;
const SIZE = 640;
const PLATE = 580;
const ANGLES = Array.from({ length: 120 }, (_, i) => (i / 120) * Math.PI * 2);

/** How sharply the picture changes across a circle, judged by its weakest quarter so that shadows do not count. */
function edgeAlong(pixels, x, y, rx, ry) {
  const at = (px, py, c) => pixels[(Math.round(py) * SMALL + Math.round(px)) * 3 + c] ?? 0;
  const steps = ANGLES.map((angle) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return [0, 1, 2].reduce(
      (sum, c) => sum + Math.abs(at(x + cos * (rx + 1.5), y + sin * (ry + 1.5), c) - at(x + cos * (rx - 1.5), y + sin * (ry - 1.5), c)),
      0,
    );
  }).sort((a, b) => a - b);
  return steps[ANGLES.length / 4];
}

function findPlate(pixels) {
  const found = [];
  for (let r = 78; r <= 124; r += 1) {
    let best = { edge: 0 };
    for (let x = 108; x <= 148; x += 2) {
      for (let y = 108; y <= 148; y += 2) {
        const edge = edgeAlong(pixels, x, y, r, r);
        if (edge > best.edge) best = { edge, x, y, rx: r, ry: r };
      }
    }
    found.push(best);
  }
  const strongest = Math.max(...found.map(({ edge }) => edge));
  let plate = found.findLast(({ edge }) => edge > strongest * 0.6);

  for (const step of [1, 1, 0.5]) {
    const { x, y, rx, ry } = plate;
    for (const dx of [-step, 0, step])
      for (const dy of [-step, 0, step])
        for (const drx of [-step, 0, step])
          for (const dry of [-step, 0, step]) {
            const edge = edgeAlong(pixels, x + dx, y + dy, rx + drx, ry + dry);
            if (edge > plate.edge) plate = { edge, x: x + dx, y: y + dy, rx: rx + drx, ry: ry + dry };
          }
  }
  return plate;
}

const svg = (content) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">${content}</svg>`);

/** Takes a photo of one round plate and returns the plate alone, on a clear background with a soft shadow. */
export async function cutOut(photo) {
  const { width } = await sharp(photo).metadata();
  const pixels = await sharp(photo).resize(SMALL, SMALL).removeAlpha().raw().toBuffer();
  const plate = findPlate(pixels);
  const scale = width / SMALL;
  const [rx, ry] = [(plate.rx - 0.8) * scale, (plate.ry - 0.8) * scale];
  const square = await sharp(photo)
    .extract({
      left: Math.round((plate.x + 0.5) * scale - rx),
      top: Math.round((plate.y + 0.5) * scale - ry),
      width: Math.round(rx * 2),
      height: Math.round(ry * 2),
    })
    .resize(PLATE, PLATE, { fit: 'fill' })
    .modulate({ brightness: 1.06, saturation: 1.12 })
    .extend({ top: 30, bottom: 30, left: 30, right: 30, background: '#0000' })
    .png()
    .toBuffer();
  const disc = svg(`<circle cx="320" cy="320" r="${PLATE / 2 - 0.5}"/>`);
  const cut = await sharp(square).composite([{ input: disc, blend: 'dest-in' }]).png().toBuffer();
  const shadow = svg(
    '<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="11"/></filter>' +
      '<circle cx="327" cy="333" r="278" fill="#150c06" opacity="0.5" filter="url(#s)"/>',
  );
  return sharp(shadow).composite([{ input: cut }]).webp({ quality: 80, alphaQuality: 90, effort: 6 }).toBuffer();
}
