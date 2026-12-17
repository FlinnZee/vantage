// Install on Windows: four steps, the only numbered list on the page. The
// release card fills in from GitHub when the latest release answers.

import { useStore } from "../lib/store";
import { BUILD_FROM_SOURCE } from "../lib/links";
import { DownloadButton, OutLink } from "../ui/Button";
import { Figure } from "../ui/Figure";
import { Margin } from "./Margin";
import { SmartScreen } from "./SmartScreen";

export function Install() {
  const release = useStore((s) => s.release);
  const exe = release?.exe?.name;
  return (
    <section className="sec" id="install" aria-labelledby="install-title">
      <div className="wrap split">
        <Margin id="install" title="Install on Windows" lead="Windows 10 or 11, 64-bit. The lookup engine is inside the installer, so there is nothing else to set up.">
          <div className="margin-notes">
            <h3 className="h3">On macOS or Linux</h3>
            <p className="body">
              There is no installer for them. You can build Vantage from source with Node 22, Rust and Python 3.12. <OutLink href={BUILD_FROM_SOURCE}>Read the build steps</OutLink>
            </p>
            <h3 className="h3">Updates</h3>
            <p className="body">Vantage compares its version with the latest GitHub release and links you to it. It never installs anything by itself.</p>
          </div>
        </Margin>
        <ol className="split-inst install">
          <li className="install-step">
            <span className="install-n" aria-hidden>
              1
            </span>
            <div className="install-body">
              <h3 className="h3">Download the installer.</h3>
              <p className="body">
                Download now opens the release page on GitHub. Under Assets, take{" "}
                {exe ? (
                  <span className="ident">{exe}</span>
                ) : (
                  <>
                    the file that ends in <span className="ident">-setup.exe</span>
                  </>
                )}
                . The <span className="ident">.msi</span> is there for managed installs.
              </p>
              <DownloadButton className="install-btn" />
              <div className="release-slot">
                {release && (
                  <dl className="release">
                    <div>
                      <dt>Version</dt>
                      <dd>{release.version}</dd>
                    </div>
                    <div>
                      <dt>Published</dt>
                      <dd>{release.published}</dd>
                    </div>
                    {release.exe && (
                      <div>
                        <dt>Installer</dt>
                        <dd>
                          <span className="ident">{release.exe.name}</span>, {release.exe.size}
                        </dd>
                      </div>
                    )}
                    {release.msi && (
                      <div>
                        <dt>For managed installs</dt>
                        <dd className="ident">{release.msi}</dd>
                      </div>
                    )}
                  </dl>
                )}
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
              <SmartScreen exe={exe ?? "Vantage_x64-setup.exe"} />
            </div>
          </li>
          <li className="install-step">
            <span className="install-n" aria-hidden>
              3
            </span>
            <div className="install-body">
              <h3 className="h3">Run it.</h3>
              <p className="body">It installs like any Windows app. Installing over 1.x upgrades it in place and keeps your settings and saved cases.</p>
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
