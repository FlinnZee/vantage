// The words of the privacy section, shared by the 3D stage and its flat drawing.

import type { ReactNode } from "react";

/** An address or URL. It may break only after the scheme: a break anywhere else reads as a different address. */
export function Ident({ children }: { children: string }) {
  const at = children.indexOf("//");
  if (at < 0) return <span className="ident ident-whole">{children}</span>;
  return (
    <span className="ident">
      <span className="ident-whole">{children.slice(0, at + 2)}</span>
      <wbr />
      <span className="ident-whole">{children.slice(at + 2)}</span>
    </span>
  );
}

export const PRIVACY_LEAD =
  "Vantage is two programs on your computer: the window you work in, and a lookup engine the window starts. Only the engine reaches public sources, and only by the route you choose.";

export const STEPS: { title: string; body: ReactNode }[] = [
  {
    title: "One install, two programs.",
    body: "The window draws the board and keeps your cases on this computer. The engine does the looking up.",
  },
  {
    title: "The engine is locked to the window.",
    body: "It listens on 127.0.0.1 only, on a random port, and answers only requests that carry the token it was given at launch: a new 256-bit token every time. It stops when the app stops, and on Windows even after a crash.",
  },
  {
    title: "Lookups leave by your route.",
    body: (
      <>
        Every lookup, and every profile picture, goes out through the proxy you set: http, https, socks5 or socks5h. For Tor, switch on Route through Tor and the engine
        starts Tor itself, or use <Ident>socks5h://127.0.0.1:9050</Ident>, or 9150 with Tor Browser. Web requests are HTTPS only, follow at most three redirects, and never reach private or local addresses. With no proxy, DNS lookups use your
        system's resolver; with one, they go over HTTPS through it.
      </>
    ),
  },
  {
    title: "The window stays out of it.",
    body: "The window never talks to anything outside this computer. Even the update check goes through the engine, by your route, and you can switch it off.",
  },
];

const TOR = "socks5h://127.0.0.1:9050";

/** What each part of the drawing is called, in the 3D stage and the flat drawing alike. */
export const LABELS = {
  window: () => (
    <>
      <b>The window.</b> Draws the board and keeps your cases in the app's storage on this computer.
    </>
  ),
  engine: () => (
    <>
      <b>The lookup engine.</b> <Ident>127.0.0.1</Ident>, random port, launch token.
    </>
  ),
  offline: () => <b>The sources that never touch the network.</b>,
  route: (tor: boolean) => (
    <>
      <b>Your route.</b> {tor ? <Ident>{TOR}</Ident> : "Direct"}
    </>
  ),
  online: () => (
    <>
      <b>The online sources.</b> Web requests over HTTPS only.
    </>
  ),
  boundary: () => <span className="arch-computer">This computer</span>,
  hops: () => <b>Three Tor relays.</b>,
  update: () => (
    <>
      <b>The update check.</b> The engine asks GitHub, by your route. You can switch it off.
    </>
  ),
};
