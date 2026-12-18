// Install on Windows: four steps, the only numbered list on the page. The
// release card fills in from GitHub when the latest release answers.

import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { useStore, type Release } from "../lib/store";
import { BUILD_FROM_SOURCE, INSTALL_LINUX, INSTALL_MACOS } from "../lib/links";
import { APP_VERSION } from "@app/version";
import { DownloadButton, OutLink } from "../ui/Button";
import { Figure } from "../ui/Figure";
import { Margin } from "./Margin";
import { SmartScreen } from "./SmartScreen";

/**
 * What the release card is laid out with, unseen, until GitHub answers (and for
 * good if it never does), so the card's height is kept and nothing below it moves.
 */
const PLACEHOLDER: Release = {
  version: APP_VERSION,
  published: "30 September 2026",
  exe: { name: `Vantage_${APP_VERSION}_x64-setup.exe`, size: "25.7 MB" },
  msi: `Vantage_${APP_VERSION}_x64_en-US.msi`,
};

function ReleaseCard({ release }: { release: Release | null }) {
  const r = release ?? PLACEHOLDER;
  const exe = release ? release.exe : PLACEHOLDER.exe;
  const msi = release ? release.msi : PLACEHOLDER.msi;
  return (
    <dl className="release" data-placeholder={!release || undefined} aria-hidden={!release || undefined}>
      <div>
        <dt>Version</dt>
        <dd>{r.version}</dd>
      </div>
      <div style={{ "--i": 1 } as CSSProperties}>
        <dt>Published</dt>
        <dd>{r.published}</dd>
      </div>
      <div data-placeholder={!exe || undefined} style={{ "--i": 2 } as CSSProperties}>
        <dt>Installer</dt>
        <dd>
          <span className="ident">{(exe ?? PLACEHOLDER.exe!).name}</span>, {(exe ?? PLACEHOLDER.exe!).size}
        </dd>
      </div>
      <div data-placeholder={!msi || undefined} style={{ "--i": 3 } as CSSProperties}>
        <dt>For managed installs</dt>
        <dd className="ident">{msi ?? PLACEHOLDER.msi}</dd>
      </div>
    </dl>
  );
}

/**
 * A wire runs through the step numbers, filled by the scroll, and each number
 * lights once its step has reached the middle of the screen.
 */
function useProgressWire(list: RefObject<HTMLOListElement | null>) {
  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol) return;
    const nums = [...ol.querySelectorAll<HTMLElement>(".install-n")];
    const place = () => {
      const first = nums[0];
      const last = nums[nums.length - 1];
      if (!first || !last) return;
      ol.style.setProperty("--wire-top", `${first.offsetTop + first.offsetHeight + 8}px`);
      ol.style.setProperty("--wire-bottom", `${ol.offsetHeight - last.offsetTop + 8}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(ol);
    void document.fonts.ready.then(place);
    // a line across the middle of the screen; a step is reached once its top is above it
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.target.toggleAttribute("data-lit", e.boundingClientRect.top < window.innerHeight / 2);
      },
      { rootMargin: "-50% 0px -49% 0px" },
    );
    ol.querySelectorAll(".install-step").forEach((li) => io.observe(li));
    return () => {
      ro.disconnect();
      io.disconnect();
    };
  }, [list]);
}

export function Install() {
  const release = useStore((s) => s.release);
  const exe = release?.exe?.name;
  const steps = useRef<HTMLOListElement>(null);
  useProgressWire(steps);
  return (
    <section className="sec" id="install" aria-labelledby="install-title">
      <div className="wrap split">
        <Margin id="install" title="Install on Windows" lead="Windows 10 or 11, 64-bit. The lookup engine, Tor and the offline IP database are inside the installer, so there is nothing else to set up.">
          <div className="margin-notes">
            <h3 className="h3">On Linux</h3>
            <p className="body">
              Each release also has a <span className="ident">.deb</span>, an <span className="ident">.rpm</span> and an AppImage for 64-bit x86. Install Tor from your
              distribution to use Route through Tor.{" "}
              <OutLink href={INSTALL_LINUX}>Follow the Linux steps</OutLink>
            </p>
            <h3 className="h3">On macOS</h3>
            <p className="body">
              There is no Mac download yet. You can build Vantage from source with Node 22, Rust and Python 3.12, and install what you built.{" "}
              <OutLink href={INSTALL_MACOS}>Follow the step-by-step guide</OutLink>
            </p>
            <h3 className="h3">Updates</h3>
            <p className="body">Vantage compares its version with the latest GitHub release and links you to it. It never installs anything by itself.</p>
          </div>
        </Margin>
        <ol className="split-inst install" ref={steps}>
          <li className="install-step">
            <span className="install-n" aria-hidden>
              1
            </span>
            <div className="install-body">
              <h3 className="h3">Download the installer.</h3>
              <p className="body">
                Download now opens the release page on GitHub. Under Assets, take the file that ends in <span className="ident">-setup.exe</span>. The{" "}
                <span className="ident">.msi</span> is there for managed installs.
              </p>
              <DownloadButton className="install-btn" />
              <div className="release-slot">
                <ReleaseCard release={release} />
              </div>
            </div>
          </li>
          <li className="install-step">
            <span className="install-n" aria-hidden>
              2
            </span>
            <div className="install-body">
              <h3 className="h3">If SmartScreen stops it, choose More info, then Run anyway.</h3>
              <p className="body">
                The installer is not code-signed, so Windows may say the publisher is unknown. If you would rather not run an unsigned installer,{" "}
                <OutLink href={BUILD_FROM_SOURCE}>build it from source</OutLink> instead.
              </p>
              <SmartScreen exe={exe ?? `Vantage_${APP_VERSION}_x64-setup.exe`} />
            </div>
          </li>
          <li className="install-step">
            <span className="install-n" aria-hidden>
              3
            </span>
            <div className="install-body">
              <h3 className="h3">Run it.</h3>
              <p className="body">It installs like any Windows app, and over 1.x it upgrades in place. Later versions install over this one and keep your settings and saved cases.</p>
            </div>
          </li>
          <li className="install-step">
            <span className="install-n" aria-hidden>
              4
            </span>
            <div className="install-body">
              <h3 className="h3">Open the demo case.</h3>
              <p className="body">
                The first launch plays a short intro and offers a guided tour. A fictional demo case lets you try every view before you search for anything real.
              </p>
              <Figure name="intro" width="min(100vw - 64px, 720px)" className="install-fig" />
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
