// Print a document through the system dialog, which also offers "Save as PDF".
// The page goes into a hidden frame so the app itself is never what gets printed.

export function printHtml(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    // a zero-size frame still prints its own document at full page size
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      // removing the frame while the dialog is still up cancels the print in some engines
      window.setTimeout(() => frame.remove(), 1000);
    };
    frame.onload = () => {
      const win = frame.contentWindow;
      if (!win) {
        frame.remove();
        reject(new Error("the print frame did not load"));
        return;
      }
      win.addEventListener("afterprint", cleanup, { once: true });
      // give the embedded fonts a moment to be ready so the first page is not set in a fallback face
      const fonts = win.document.fonts?.ready ?? Promise.resolve();
      void fonts.then(() => {
        try {
          win.focus();
          win.print();
          resolve();
        } catch (e) {
          frame.remove();
          reject(e instanceof Error ? e : new Error("printing is not available here"));
        }
        // print() blocks in most engines; this covers the ones where it returns straight away
        window.setTimeout(cleanup, 60_000);
      });
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}
