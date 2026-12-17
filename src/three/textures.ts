// Textures drawn at runtime for three.js scenes: Phosphor icons painted into a
// canvas (so 3D tiles carry the same icons as the rest of the app) and a soft
// radial glow used for bloom-like light around lit tiles.

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Icon } from "@phosphor-icons/react";
import * as THREE from "three";

const ICON_PX = 128;
const iconCache = new Map<Icon, THREE.CanvasTexture>();

/**
 * A white icon on a transparent square, ready to be tinted by a material colour.
 * The texture is returned at once and filled in when the SVG has decoded; the
 * caller's render loop picks the update up on its next frame.
 */
export function iconTexture(icon: Icon): THREE.CanvasTexture {
  const hit = iconCache.get(icon);
  if (hit) return hit;

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ICON_PX;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  iconCache.set(icon, tex);

  // Render the React icon off-screen to get its SVG markup. This runs in its own
  // task because the texture is usually asked for while React is rendering, and
  // a second root cannot render synchronously inside that.
  window.setTimeout(() => {
    const host = document.createElement("div");
    const root = createRoot(host);
    flushSync(() => root.render(createElement(icon, { size: ICON_PX, color: "#ffffff", weight: "regular" })));
    const svg = host.innerHTML;
    root.unmount();
    const img = new Image();
    img.onload = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, ICON_PX, ICON_PX);
      ctx.drawImage(img, 0, 0, ICON_PX, ICON_PX);
      tex.needsUpdate = true;
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, 0);
  return tex;
}

let glow: THREE.CanvasTexture | null = null;

/** A soft round falloff, white at the centre. Shared; never dispose it. */
export function glowTexture(): THREE.CanvasTexture {
  if (glow) return glow;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.25, "rgba(255,255,255,.45)");
    g.addColorStop(0.6, "rgba(255,255,255,.1)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  glow = new THREE.CanvasTexture(canvas);
  return glow;
}
