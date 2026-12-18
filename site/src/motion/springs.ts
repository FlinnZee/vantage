// The page's springs, precomputed as linear() easings so CSS and element.animate
// share one curve: the same numbers as the tokens in base.css (the soft one is
// only used from CSS). Each settles in its duration. animate() throws on an
// easing it cannot parse, so linear() or its cubic-bezier stand-in is chosen
// once, here.

const LINEAR = typeof CSS !== "undefined" && CSS.supports("transition-timing-function", "linear(0, 1)");
const curve = (lin: string, bezier: string) => (LINEAR ? lin : bezier);

export interface Spring {
  duration: number;
  easing: string;
}

/** k 380, c 22: a light overshoot, for joints and small tiles */
const POP = curve(
  "linear(0, 0.067, 0.224, 0.419, 0.616, 0.789, 0.926, 1.023, 1.082, 1.111, 1.115, 1.104, 1.084, 1.061, 1.04, 1.02, 1.006, 0.995, 0.989, 0.987, 0.987, 0.988, 0.991, 0.994, 0.996, 0.998, 1, 1.001, 1)",
  "cubic-bezier(0.34, 1.56, 0.64, 1)",
);
/** k 220, c 24: almost no overshoot, for things that set down */
const LAND = curve(
  "linear(0, 0.042, 0.14, 0.265, 0.395, 0.52, 0.632, 0.725, 0.803, 0.865, 0.913, 0.948, 0.974, 0.991, 1.002, 1.008, 1.012, 1.013, 1.012, 1.011, 1.01, 1.008, 1.007, 1.005, 1.004, 1.003, 1.002, 1.001, 1)",
  "cubic-bezier(0.16, 1, 0.3, 1)",
);
/** k 170, c 16: what a let-go thing does on its way back */
const DRAG = curve(
  "linear(0, 0.064, 0.21, 0.392, 0.577, 0.74, 0.871, 0.97, 1.034, 1.07, 1.085, 1.085, 1.075, 1.06, 1.044, 1.029, 1.016, 1.006, 0.999, 0.995, 0.993, 0.993, 0.993, 0.994, 0.996, 0.997, 0.998, 0.999, 1)",
  "cubic-bezier(0.34, 1.4, 0.64, 1)",
);
export const SPRING = {
  pop: { duration: 560, easing: POP },
  land: { duration: 600, easing: LAND },
  drag: { duration: 820, easing: DRAG },
} satisfies Record<string, Spring>;

export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
/** things that leave accelerate away */
export const EASE_EXIT = "cubic-bezier(0.5, 0, 0.75, 0)";
