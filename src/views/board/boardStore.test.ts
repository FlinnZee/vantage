import { describe, expect, it, vi } from "vitest";
import { buildDemoCase } from "../../demo/demoCase";

describe("drawing a link from a hidden card", () => {
  it("shows the card again and says so, rather than cancelling at once", async () => {
    vi.stubGlobal("window", globalThis);
    const { useApp } = await import("../../store/app");
    const { startLinking, useBoardUI } = await import("./boardStore");
    const doc = buildDemoCase("case_link");
    const id = Object.values(doc.entities).find((e) => e.type === "breach")!.id;
    useApp.setState({ doc: { ...doc, hidden: [id] }, toasts: [] });

    startLinking(id);
    expect(useApp.getState().doc.hidden ?? []).not.toContain(id);
    expect(useBoardUI.getState().linking).toEqual({ from: id });
    expect(useApp.getState().toasts.map((t) => t.text)).toEqual(["ExampleShop was hidden on the board. It is shown again so the link can be drawn from it."]);

    // a card that is on show starts a link without a word
    useApp.setState({ toasts: [] });
    startLinking(id);
    expect(useApp.getState().toasts).toEqual([]);
    vi.unstubAllGlobals();
  });
});
