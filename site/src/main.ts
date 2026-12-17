import "./styles/site.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { HeroBoard } from "./hero/HeroBoard";
import { releaseSentence, startReleaseLookup } from "./lib/release";
import { getState, subscribe } from "./lib/store";
import { BUILD_FROM_SOURCE } from "./lib/links";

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
window.matchMedia("(min-width: 1024px)").addEventListener("change", (e) => e.matches && setMenu(false));

/** The link for the section in the middle of the screen turns ink. */
function watchSections() {
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".nav-links a[data-section]")];
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const link = links.find((l) => l.dataset.section === e.target.id);
        if (link) link.toggleAttribute("aria-current", e.isIntersecting);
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
const buildsFromSource = /Macintosh|Mac OS X|Linux|X11/.test(ua) && !/Android|iPhone|iPad|CrOS/.test(ua);
if (buildsFromSource) {
  // a Windows installer means little here: say how to get it instead
  slot.append("On macOS or Linux, you can ");
  const a = document.createElement("a");
  a.className = "link";
  a.href = BUILD_FROM_SOURCE;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = "build it from source";
  slot.append(a, ".");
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
  target?.scrollIntoView({ block: "start" });
}

// everything below the hero is its own chunk, fetched at once, so the hero never waits on it
void import("./sections/App").then(({ App }) => createRoot($("#app")!).render(createElement(App, { onReady: sectionsReady })));

startReleaseLookup();
