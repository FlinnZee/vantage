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
