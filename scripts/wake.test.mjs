import assert from "node:assert/strict";
import { test } from "node:test";
import { computeWake } from "../src/lib/wake.ts";

test("an unscored past day breaks the streak without marking today missed", () => {
  const fm = {
    start_date: "2026-12-13",
    as_of: "2026-12-14",
    target: "08:00",
    recent: [
      { date: "2026-12-13", woke: "07:45", result: "hit" },
      { date: "2026-12-14", woke: "07:55", result: "pending" },
      { date: "2026-12-15", woke: "07:50", result: "pending" },
    ],
  };
  const now = Date.parse("2026-12-15T09:00:00Z");
  const missed = computeWake(fm, "UTC", now);
  assert.equal(missed.today.result, "pending");
  assert.equal(missed.days.at(-2).result, "miss");
  assert.equal(missed.days.at(-2).woke, "07:55");
  assert.equal(missed.streak, 0);
  assert.equal(missed.dontMissTwice, true);

  fm.recent[1].result = "hit";
  const scored = computeWake(fm, "UTC", now);
  assert.equal(scored.today.result, "pending");
  assert.equal(scored.streak, 2);
  assert.equal(scored.dontMissTwice, false);
});
