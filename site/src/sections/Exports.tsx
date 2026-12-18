// Take the case with you: the report, the formats, and the app's own exporter
// running in the page on the demo case.

import { useState, type ReactNode } from "react";
import { FileHtml } from "@phosphor-icons/react";
import { Figure } from "../ui/Figure";
import { downloadSampleReport } from "./sampleReport";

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

type Status = "idle" | "busy" | "failed";

export function Exports() {
  const [status, setStatus] = useState<Status>("idle");
  const build = async () => {
    setStatus("busy");
    try {
      await downloadSampleReport();
      setStatus("idle");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <section className="sec" id="exports" aria-labelledby="exports-title">
      <div className="wrap ex">
        <div className="ex-side">
          <div className="sec-head">
            <h2 className="h2" id="exports-title">
              Take the case with you
            </h2>
            <p className="lead">Hand someone a report that opens anywhere, or the case itself so they can keep working.</p>
          </div>
          <div className="ex-body">
            <ul className="ex-list">
              {FORMATS.map((f, i) => (
                <li key={i}>
                  <span className="ex-name">{f.name}</span>
                  <span className="ex-text">{f.text}</span>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-secondary ex-btn" onClick={() => void build()} aria-busy={status === "busy" || undefined} disabled={status === "busy"}>
              <FileHtml size={18} aria-hidden />
              {status === "busy" ? "Building the report" : status === "failed" ? "The report could not be built here. Try again." : "Download the sample report"}
            </button>
            <p className="small ex-note">Built in your browser by the same exporter the app uses, from the demo case on this page.</p>
          </div>
        </div>
        <Figure name="report" width="min(100vw - 40px, 900px)" className="ex-fig" />
      </div>
    </section>
  );
}
