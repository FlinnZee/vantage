import app from "../tailwind.config.js";

/** The app's theme (colours, radii, shadows, easing) with the site's own content paths. */
export default {
  presets: [app],
  content: { relative: true, files: ["./index.html", "./src/**/*.{ts,tsx}"] },
};
