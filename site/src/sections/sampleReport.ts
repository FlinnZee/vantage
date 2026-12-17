// Builds the demo case's HTML report with the app's own exporter, in the
// browser, and hands it over as a download. The exporter is loaded on click.

import { DEMO } from "../data/demo";

export async function downloadSampleReport(): Promise<void> {
  const { buildReportHtml } = await import("@app/report/report");
  const html = await buildReportHtml(DEMO);
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "Demo ada-quill report.html";
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
