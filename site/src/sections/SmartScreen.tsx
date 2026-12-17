// A sketch of the SmartScreen warning, in the site's own colours and with a
// dashed outline, so it reads as a drawing and never as the real dialog.

export function SmartScreen({ exe }: { exe: string }) {
  return (
    <div className="ss" role="img" aria-label="Sketch of the SmartScreen warning: choose More info, then Run anyway.">
      <div className="ss-panel" aria-hidden>
        <p className="ss-title">Windows protected your PC</p>
        <span className="ss-bar" />
        <span className="ss-bar ss-bar-short" />
        <p className="ss-link">
          <span className="ss-tick" />
          More info
        </p>
        <div className="ss-buttons">
          <span className="ss-btn">Don't run</span>
        </div>
      </div>
      <div className="ss-panel" aria-hidden>
        <p className="ss-title">Windows protected your PC</p>
        <p className="ss-row">
          App: <span className="ident">{exe}</span>
        </p>
        <p className="ss-row">Publisher: Unknown publisher</p>
        <div className="ss-buttons">
          <span className="ss-btn ss-btn-go">
            <span className="ss-tick" />
            Run anyway
          </span>
          <span className="ss-btn">Don't run</span>
        </div>
      </div>
    </div>
  );
}
