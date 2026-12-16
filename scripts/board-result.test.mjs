import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { latestResult } from "../src/lib/agents.ts";

test("latestResult opens the newest same-day run after a card rename", t => {
  const dir = mkdtempSync(join(tmpdir(), "board-result-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ board: { agents: { resultsDir: dir } } }));
  const previous = process.env.COMMAND_CENTER_CONFIG;
  process.env.COMMAND_CENTER_CONFIG = config;
  t.after(() => {
    if (previous === undefined) delete process.env.COMMAND_CENTER_CONFIG;
    else process.env.COMMAND_CENTER_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  const older = "2026-12-15-zebra-12345678.md";
  const newer = "2026-12-15-apple-12345678.md";
  writeFileSync(join(dir, older), "Old result");
  writeFileSync(join(dir, newer), "New result");
  const morning = new Date("2026-12-15T08:00:00Z");
  const noon = new Date("2026-12-15T12:00:00Z");
  utimesSync(join(dir, older), morning, morning);
  utimesSync(join(dir, newer), noon, noon);

  assert.deepEqual(latestResult("12345678-aaaa"), { file: newer, text: "New result" });
});
