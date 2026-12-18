// Take the case with you: the report, the formats, and the app's own exporter
// running in the page on the demo case.

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { FileHtml } from "@phosphor-icons/react";
import { Figure } from "../ui/Figure";
import { play } from "../motion/play";
import { EASE_OUT } from "../motion/springs";
import { downloadSampleReport } from "./sampleReport";
import { SecHead } from "./SecHead";

const FORMATS: { name: ReactNode; text: ReactNode }[] = [
  { name: "HTML report", text: "One self-contained file with the summary, findings, board, timeline and places. It opens in any browser and makes no network requests." },
  { name: "PDF", text: "Print the report, or save it as a PDF." },
  { name: "CSV", text: "Every result as a row, for a spreadsheet." },
  { name: "Markdown", text: "A short case summary, copied to the clipboard." },
  {
    name: "Case file",
    text: (
      <>
        A <span className="ident">.vantage</span> file you can open again later, or hand to someone who uses Vantage.
      </>
    ),
  },
];

type Status = "idle" | "busy" | "done" | "failed";

export function Exports() {
  const [status, setStatus] = useState<Status>("idle");
  const icon = useRef<HTMLSpanElement>(null);
  const build = async () => {
    setStatus("busy");
    try {
      await downloadSampleReport();
      // the five joints flash once and fade, and the file drops into the tray
      setStatus("done");
      play(icon.current, [{ translate: "0 0" }, { translate: "0 3px", offset: 0.35 }, { translate: "0 0" }], { duration: 460, easing: EASE_OUT });
      window.setTimeout(() => setStatus((s) => (s === "done" ? "idle" : s)), 700);
    } catch {
      setStatus("failed");
    }
  };
  return (
    <section className="sec" id="exports" aria-labelledby="exports-title">
      <div className="wrap ex">
        <div className="ex-side">
          <SecHead id="exports" title="Take the case with you">
            Hand someone a report that opens anywhere, or the case itself so they can keep working.
          </SecHead>
          <div className="ex-body">
            <ul className="ex-list">
              {FORMATS.map((f, i) => (
                <li key={i}>
                  <span className="ex-name">{f.name}</span>
                  <span className="ex-text">{f.text}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="btn btn-secondary ex-btn"
              onClick={() => void build()}
              aria-busy={status === "busy" || undefined}
              disabled={status === "busy"}
              data-status={status}
            >
              <span className="ex-icon" ref={icon}>
                <FileHtml size={18} aria-hidden />
              </span>
              {status === "busy" ? "Building the report" : status === "failed" ? "The report could not be built here. Try again." : "Download the sample report"}
              {/* the exporter at work: a wire along the button's foot, its joints lighting in turn */}
              <span className="ex-wire" aria-hidden>
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} style={{ "--i": i } as CSSProperties} />
                ))}
              </span>
            </button>
            <p className="small ex-note">Built in your browser by the same exporter the app uses, from the demo case on this page.</p>
          </div>
        </div>
        <Figure name="report" width="min(100vw - 40px, 900px)" className="ex-fig" slot />
      </div>
    </section>
  );
}
