import type { WinInput } from "../lib/wins.ts";

export const winFields = [
  ["title", "Title", "text"],
  ["date", "Date", "date"],
  ["whyItMatters", "Why it matters", "textarea"],
  ["beforeMetric", "Before", "text"],
  ["afterMetric", "After", "text"],
  ["proofUrl", "Proof URL", "url"],
  ["proofLabel", "Proof label", "text"],
  ["learning", "One-sentence learning", "textarea"],
] as const;

export function winPatch(original: WinInput, form: FormData): Partial<WinInput> | null {
  const patch: Partial<WinInput> = {};
  for (const [name, , type] of winFields) {
    const value = form.get(name);
    const previous = type === "textarea" ? original[name].replace(/\r\n?/g, "\n") : original[name];
    if (typeof value === "string" && value.trim() !== previous) patch[name] = value.trim();
  }
  return Object.keys(patch).length ? patch : null;
}
