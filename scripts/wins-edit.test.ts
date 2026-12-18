import assert from "node:assert/strict";
import { test } from "node:test";
import { winPatch } from "../src/components/wins-edit.ts";
import type { WinInput } from "../src/lib/wins.ts";

const original: WinInput = {
  date: "2026-12-18", title: "Faster search", whyItMatters: "Results are easier to find.",
  beforeMetric: "8 s", afterMetric: "3 s", proofUrl: "https://example.com/eval", proofLabel: "Eval",
  learning: "Measure speed.\r\nMeasure correctness.",
};

function editForm() {
  const form = new FormData();
  for (const [field, value] of Object.entries(original)) form.set(field, value.replace(/\r\n/g, "\n"));
  return form;
}

test("a stale win edit sends only changed fields, preserving other saved changes", () => {
  const form = editForm();
  form.set("title", "  Faster retrieval  ");
  form.set("proofLabel", "");
  const patch = winPatch(original, form);
  assert.deepEqual(patch, { title: "Faster retrieval", proofLabel: "" });
  const saved = { ...original, afterMetric: "2 s" };
  assert.equal({ ...saved, ...patch }.afterMetric, "2 s");
});

test("editing without changing any values produces no patch", () => {
  const form = editForm();
  form.set("title", "  Faster search  ");
  form.set("id", "not editable");
  assert.equal(winPatch(original, form), null);
});
