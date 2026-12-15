import assert from "node:assert/strict";
import { test } from "node:test";
import { weekRangeLabel } from "../src/lib/time.ts";

test("the week advances at Monday midnight in the configured timezone", () => {
  const sunday = Date.parse("2026-03-09T06:59:59.999Z");
  const monday = Date.parse("2026-03-09T07:00:00.000Z");

  assert.equal(weekRangeLabel(sunday, "America/Los_Angeles"), "3/2 – 3/8");
  assert.equal(weekRangeLabel(monday, "America/Los_Angeles"), "3/9 – 3/15");
  assert.equal(weekRangeLabel(sunday, "UTC"), "3/9 – 3/15");
});
