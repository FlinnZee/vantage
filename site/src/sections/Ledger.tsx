// What leaves the computer, and how: four ruled columns.

const COLUMNS: { title: string; rows: string[] }[] = [
  {
    title: "Stays here",
    rows: [
      "Your cases, kept in the app's storage on this computer. Save a .vantage file to move one.",
      "Photos and documents you drop on the board. Their EXIF, GPS and authors are read in place.",
      "Where most IP addresses are: their country and network owner come from the database inside the app.",
      "API keys you add, kept in the system's credential store.",
      "Reports and exports, written where you save them.",
      "The launch token. A new one every time the app starts.",
    ],
  },
  {
    title: "Leaves by your route",
    rows: [
      "Each lookup, to the source that answers it.",
      "An API key, only to its own service, with the lookups that need it.",
      "Profile pictures, fetched by the engine, not the window.",
      "List updates, only when you ask for them in Settings, under Engine: the IP database from db-ip.com and the WhatsMyName site list.",
      "The update check: a request to api.github.com for the latest release, sent by the engine when the app starts and when you check in Settings. Turn off the check at start-up in Settings, under Updates.",
    ],
  },
  {
    title: "Leaves directly",
    rows: ["Links you open from a result. They open in your own browser, which does not use Vantage's proxy."],
  },
  {
    title: "Never",
    rows: ["An account.", "Telemetry.", "Analytics."],
  },
];

export function Ledger() {
  return (
    <div className="ledger">
      <h3 className="h3">What leaves your computer</h3>
      <div className="ledger-cols">
        {COLUMNS.map((c) => (
          <div key={c.title} className="ledger-col">
            <h4 className="h4">{c.title}</h4>
            <ul>
              {c.rows.map((r) => (
                <li key={r}>{r.includes(".vantage") ? withIdent(r, ".vantage") : r.includes("api.github.com") ? withIdent(r, "api.github.com") : r}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function withIdent(text: string, ident: string) {
  const [a, b] = text.split(ident);
  return (
    <>
      {a}
      <span className="ident">{ident}</span>
      {b}
    </>
  );
}
