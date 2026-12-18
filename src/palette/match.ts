import { defaultFilter } from "cmdk";

/**
 * How well a palette row matches what was typed: its search text or, when the row's label is
 * plain text, the label itself, so every command can be found by the words it shows.
 */
export function rowScore(row: { label: unknown; text: string; keywords?: string[] }, query: string): number {
  const byText = defaultFilter(row.text, query, row.keywords);
  return typeof row.label === "string" ? Math.max(byText, defaultFilter(row.label, query, row.keywords)) : byText;
}
