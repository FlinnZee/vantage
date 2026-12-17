// Canvas textures for the privacy scene: the app icon, the window with a small
// board on it, plain tile faces, soft contact shadows and mono text.

import * as THREE from "three";

function texture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** A transparent face, for tiles that show only their border. */
export function blankFace(): THREE.CanvasTexture {
  return texture(canvas(8, 8)[0]);
}

/** A soft round shadow, dark in the middle. */
export function shadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(0,0,0,0.55)");
  g.addColorStop(0.55, "rgba(0,0,0,0.3)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return texture(c);
}

/** The app icon, rasterised from the page's own favicon. */
export function iconFace(url: string, onReady: () => void): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 512);
  const t = texture(c);
  const img = new Image();
  img.onload = () => {
    ctx.drawImage(img, 0, 0, 512, 512);
    t.needsUpdate = true;
    onReady();
  };
  img.src = url;
  return t;
}

/** The window: a titlebar with the mark, and a small board with the seed lit. */
export function windowFace(): { texture: THREE.CanvasTexture; seed: { u: number; v: number } } {
  const W = 1024;
  const H = 700;
  const R = 64;
  const [c, ctx] = canvas(W, H);
  roundRect(ctx, 3, 3, W - 6, H - 6, R);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = "#191919";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#262626";
  for (let y = 96; y < H; y += 30) for (let x = 24; x < W; x += 30) ctx.fillRect(x, y, 3, 3);
  // titlebar
  ctx.fillStyle = "#141414";
  ctx.fillRect(0, 0, W, 64);
  ctx.fillStyle = "#2b2b2b";
  ctx.fillRect(0, 64, W, 3);
  ctx.strokeStyle = "#a6a6a6";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(52, 22);
  ctx.lineTo(64, 42);
  ctx.moveTo(80, 22);
  ctx.lineTo(68, 42);
  ctx.stroke();
  ctx.strokeRect(44, 15, 12, 12);
  ctx.strokeRect(76, 15, 12, 12);
  ctx.fillStyle = "#c5fdda";
  ctx.fillRect(60, 38, 12, 12);
  ctx.fillStyle = "#2b2b2b";
  for (const [x, w] of [
    [112, 120],
    [248, 90],
    [354, 90],
  ])
    ctx.fillRect(x, 24, w, 16);
  // a small board
  const seed = { x: 360, y: 390 };
  const tiles = [
    [190, 250],
    [180, 520],
    [560, 220],
    [620, 470],
    [820, 330],
    [470, 600],
  ];
  ctx.strokeStyle = "#3a3a3a";
  ctx.lineWidth = 3;
  for (const [x, y] of tiles) {
    ctx.beginPath();
    ctx.moveTo(seed.x, seed.y);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(620, 470);
  ctx.lineTo(820, 330);
  ctx.stroke();
  for (const [x, y] of tiles) {
    roundRect(ctx, x - 30, y - 30, 60, 60, 16);
    ctx.fillStyle = "#202020";
    ctx.fill();
    ctx.strokeStyle = "#3a3a3a";
    ctx.stroke();
  }
  const glow = ctx.createRadialGradient(seed.x, seed.y, 10, seed.x, seed.y, 120);
  glow.addColorStop(0, "rgba(143,227,176,0.45)");
  glow.addColorStop(1, "rgba(78,139,95,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(seed.x - 120, seed.y - 120, 240, 240);
  roundRect(ctx, seed.x - 40, seed.y - 40, 80, 80, 20);
  ctx.fillStyle = "#1f2a23";
  ctx.fill();
  ctx.strokeStyle = "#c5fdda";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
  roundRect(ctx, 3, 3, W - 6, H - 6, R);
  ctx.strokeStyle = "#3a3a3a";
  ctx.lineWidth = 5;
  ctx.stroke();
  return { texture: texture(c), seed: { u: seed.x / W, v: seed.y / H } };
}

/** One line of mono text, light grey on nothing. Redrawn once the font is in. */
export function textFace(text: string, onReady: () => void): { texture: THREE.CanvasTexture; aspect: number } {
  const [c, ctx] = canvas(512, 96);
  const t = texture(c);
  const font = '500 50px "Martian Mono Variable", ui-monospace, monospace';
  const draw = () => {
    ctx.clearRect(0, 0, 512, 96);
    ctx.font = font;
    ctx.fillStyle = "#a6a6a6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 256, 50);
    t.needsUpdate = true;
  };
  draw();
  void document.fonts.load(font).then(() => {
    draw();
    onReady();
  });
  return { texture: t, aspect: 512 / 96 };
}
