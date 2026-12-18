// What runs where. On capable desktops a scroll-scrubbed 3D drawing; anywhere
// else the same drawing, flat. Then the settings screen, what leaves the
// computer, and how to use the tool responsibly.

import { useCallback, useRef, useState } from "react";
import { saveData, useMedia, useReducedMotion } from "../lib/motion";
import { SHOTS } from "../data/shots";
import { Figure } from "../ui/Figure";
import { SourceButton } from "../ui/Button";
import { ArchFallback } from "./ArchFallback";
import { ArchStage, RouteToggle, Steps } from "./ArchStage";
import { Ledger } from "./Ledger";
import { Ident, PRIVACY_LEAD } from "./privacyCopy";
import { Ln } from "../motion/Ln";
import { useReveal } from "../motion/reveal";
import { SecHead } from "./SecHead";

function webgl2(): boolean {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}

export function Privacy() {
  const desktop = useMedia("(min-width: 1024px)");
  const reduced = useReducedMotion();
  const [capable] = useState(() => webgl2() && !saveData());
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const stage = desktop && capable && !reduced && !failed;
  const use = useRef<HTMLDivElement>(null);
  useReveal(use);

  return (
    <section className="sec sec-privacy" id="privacy" aria-labelledby="privacy-title" data-stage={stage || undefined}>
      {stage ? (
        <ArchStage onFail={fail} />
      ) : (
        <div className="wrap arch-flat">
          <SecHead id="privacy" title="What runs where">
            {PRIVACY_LEAD}
          </SecHead>
          <div className="arch-flat-body">
            <div>
              <Steps />
              <RouteToggle />
            </div>
            <ArchFallback />
          </div>
        </div>
      )}
      <div className="wrap privacy-after">
        <div className="privacy-set">
          <div>
            <h3 className="h3">Where you set the route</h3>
            <p className="body">
              In the app, Settings under Engine is where you set the proxy every lookup takes. Leave it empty to connect directly. Here it is Tor, at{" "}
              <Ident>socks5h://127.0.0.1:9050</Ident>. Since 2.1 the same page has a Route through Tor switch, which starts Tor for you.
            </p>
          </div>
          <Figure name="settings" width="min(100vw - 64px, 820px)" caption={false} className="privacy-fig only-wide" rise />
          <Figure name="settings" width="100vw - 40px" crop={SHOTS.settings.mobile} caption={false} className="privacy-fig only-narrow" rise />
        </div>
        <Ledger />
        <div className="use" ref={use} data-rv>
          <h3 className="h3">
            <Ln>Use it on what you may look into.</Ln>
          </h3>
          <p className="body">
            Vantage reads what public sources already publish. It does not log in anywhere, guess passwords or get past privacy settings. Look yourself up, help someone who asked you
            to, or work on systems and engagements you are authorised for. Never use what you find to harass, stalk or expose anyone. Privacy laws such as the GDPR, and the terms of the
            sites you query, still apply to what you collect and keep. The app's first-run intro asks you to agree to this.
          </p>
          <div className="use-src">
            <p className="body">MIT licensed. Read the code before you run it.</p>
            <SourceButton />
          </div>
        </div>
      </div>
    </section>
  );
}
