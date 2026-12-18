// Everything below the hero. The hero itself is static HTML plus its own React
// root, so it paints before this tree runs.

import { useEffect } from "react";
import { Closing } from "./Closing";
import { Exports } from "./Exports";
import { Install } from "./Install";
import { Keys } from "./Keys";
import { Privacy } from "./Privacy";
import { Read } from "./Read";
import { Sources } from "./Sources";
import { Views } from "./Views";

export function App({ onReady }: { onReady: () => void }) {
  useEffect(onReady, [onReady]);
  // the one-shot pieces are a chunk of their own: fetch it while the page is idle, before any is due
  useEffect(() => {
    const get = () => void import("./choreo");
    if ("requestIdleCallback" in window) window.requestIdleCallback(get, { timeout: 2000 });
    else globalThis.setTimeout(get, 300);
  }, []);
  return (
    <>
      <Read />
      <Views />
      <Sources />
      <Privacy />
      <Keys />
      <Exports />
      <Install />
      <Closing />
    </>
  );
}
