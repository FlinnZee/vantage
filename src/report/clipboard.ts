// Clipboard writes for the inspector, palette and export menu.

import { useApp } from "../store/app";

/** Write text to the clipboard. Falls back to a hidden textarea where the async API is refused. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** Copy and confirm with a toast. `what` finishes the sentence "Copied …". */
export async function copyWithToast(text: string, what: string): Promise<boolean> {
  const ok = await writeClipboard(text);
  const { toast } = useApp.getState();
  if (ok) toast(`Copied ${what}`, "good");
  else toast("The clipboard is not available here. Select the text and copy it by hand.", "bad");
  return ok;
}
