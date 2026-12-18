import "./styles/site.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { HeroBoard } from "./hero/HeroBoard";
import { releaseSentence, startReleaseLookup } from "./lib/release";
import { getState, subscribe } from "./lib/store";
import { INSTALL_LINUX, INSTALL_MACOS } from "./lib/links";

const $ = <T extends Element>(sel: string) => document.querySelector<T>(sel);

// ---------------------------------------------------------------- nav

const nav = $<HTMLElement>("#nav")!;
const onScroll = () => nav.toggleAttribute("data-scrolled", window.scrollY > 8);
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

const menuButton = $<HTMLButtonElement>(".nav-menu")!;
const menu = $<HTMLElement>("#menu")!;
function setMenu(open: boolean, refocus = false) {
  menu.hidden = !open;
  menuButton.setAttribute("aria-expanded", String(open));
  if (!open && refocus) menuButton.focus({ preventScroll: true });
}
menuButton.addEventListener("click", () => setMenu(menu.hidden));
menu.addEventListener("click", (e) => {
  if ((e.target as Element).closest("a")) setMenu(false, true);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !menu.hidden) setMenu(false, true);
});
// a tap on the page outside the open menu closes it
document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !(e.target as Element).closest("#nav")) setMenu(false);
});
window.matchMedia("(min-width: 1024px)").addEventListener("change", (e) => e.matches && setMenu(false));

/** The link for the section in the middle of the screen turns ink, and the nav's joint slides under it. */
function watchSections() {
  const bar = $<HTMLElement>(".nav-links")!;
  const joint = $<HTMLElement>(".nav-joint");
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".nav-links a[data-section]")];
  let current: string | null = null;

  // each link's centre, read on load, on resize and once the fonts are in, never while scrolling
  const centres = new Map<string, number>();
  const place = () => {
    const x = current ? centres.get(current) : undefined;
    if (!joint || x == null) {
      bar.removeAttribute("data-current");
      return;
    }
    // from no section it appears in place; from one link to the next it slides
    if (!bar.hasAttribute("data-current")) {
      joint.setAttribute("data-jump", "");
      requestAnimationFrame(() => requestAnimationFrame(() => joint.removeAttribute("data-jump")));
    }
    joint.style.setProperty("--x", `${x}px`);
    bar.setAttribute("data-current", "");
  };
  const measure = () => {
    for (const l of links) centres.set(l.dataset.section!, l.offsetLeft + l.offsetWidth / 2);
    place();
  };
  let resizing = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizing);
    resizing = window.setTimeout(measure, 150);
  });
  void document.fonts.ready.then(measure);
  measure();

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const link = links.find((l) => l.dataset.section === e.target.id);
        // an empty aria-current reads as false: name what the link is
        if (!link) continue;
        if (e.isIntersecting) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
      const now = links.find((l) => l.hasAttribute("aria-current"))?.dataset.section ?? null;
      if (now !== current) {
        current = now;
        place();
      }
    },
    { rootMargin: "-45% 0px -54% 0px" },
  );
  for (const l of links) {
    const section = document.getElementById(l.dataset.section!);
    if (section) io.observe(section);
  }
}

// ---------------------------------------------------------------- release line in the hero

const slot = $<HTMLElement>("#hero-slot")!;
const ua = navigator.userAgent;
const desktop = !/Android|iPhone|iPad|CrOS/.test(ua);
const mac = desktop && /Macintosh|Mac OS X/.test(ua);
const linux = desktop && !mac && /Linux|X11/.test(ua);

function guideLink(text: string, href: string) {
  const a = document.createElement("a");
  a.className = "link";
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = text;
  return a;
}

if (mac) {
  // there is no macOS release yet: say how to get it instead
  slot.append("On macOS, you can ", guideLink("build it from source", INSTALL_MACOS), ".");
} else if (linux) {
  // the installer size is the Windows one: point at the packages instead
  const guide = guideLink("Install the .deb, .rpm or AppImage", INSTALL_LINUX);
  const show = () => {
    const r = getState().release;
    slot.replaceChildren(r ? `Version ${r.version}, published ${r.published}. ` : "", guide, ".");
  };
  show();
  subscribe(show);
} else {
  subscribe(() => {
    const r = getState().release;
    slot.textContent = r ? releaseSentence(r) : "";
  });
}

// ---------------------------------------------------------------- React parts

createRoot($("#hero-board")!).render(createElement(HeroBoard, { strip: $<HTMLElement>("#hero-strip") }));

/** Once the sections are in: light the nav, and honour a link straight to one of them. */
function sectionsReady() {
  watchSections();
  const target = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  // straight there: the page scrolls smoothly, but a link from outside should not glide through every section
  target?.scrollIntoView({ block: "start", behavior: "instant" });
}

// Everything below the hero is its own chunk, fetched once the first screen has
// settled so it never competes with it. A link straight to a section, or a click
// on one, fetches it at once.
let sections: Promise<void> | null = null;
function loadSections(): void {
  sections ??= import("./sections/App").then(({ App }) => createRoot($("#app")!).render(createElement(App, { onReady: sectionsReady })));
}
if (location.hash.length > 1) loadSections();
else {
  if ("requestIdleCallback" in window) window.requestIdleCallback(loadSections, { timeout: 1500 });
  else globalThis.setTimeout(loadSections, 600);
  document.addEventListener("click", (e) => (e.target as Element).closest?.('a[href^="#"]') && loadSections(), { capture: true });
  window.addEventListener("scroll", loadSections, { once: true, passive: true });
  window.addEventListener("hashchange", loadSections, { once: true });
}

startReleaseLookup();
