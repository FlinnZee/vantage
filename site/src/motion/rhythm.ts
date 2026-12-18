// A hand's typing rhythm, seeded so it is the same on every visit: the hero's
// feel, for the demos further down.

/** A small seeded generator (mulberry32). */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** When each character of `text` lands, in ms from `start`. */
export function keystrokeTimes(text: string, { start = 0, charMs = 52, jitter = 14, seed = 11 }: { start?: number; charMs?: number; jitter?: number; seed?: number } = {}): number[] {
  const rnd = seeded(seed);
  const out: number[] = [];
  let t = start;
  for (let i = 0; i < text.length; i++) {
    out.push(Math.round(t));
    t += charMs + (rnd() * 2 - 1) * jitter;
  }
  return out;
}
