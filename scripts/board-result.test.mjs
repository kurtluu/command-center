import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { latestResult } from "../src/lib/agents.ts";
import { boardRunOutput, listBoardRuns } from "../src/lib/board-runs.ts";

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

test("run history includes existing board Markdown, newest first, without treating skill files as board runs", t => {
  const dir = mkdtempSync(join(tmpdir(), "board-history-"));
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
  const newer = "2026-12-16-apple-12345678.md";
  const markdown = (day, title, output) => [
    "---", `title: "${title}"`, "agent: Hermes", "card: https://notion.so/12345678",
    `started: 2026-12-${day}T08:00:00Z`, `finished: 2026-12-${day}T09:00:00Z`, "---", "",
    "> Request to the agent", "", output, "",
  ].join("\n");
  writeFileSync(join(dir, older), markdown(15, "Older title", "## Original output"));
  writeFileSync(join(dir, newer), markdown(16, "Renamed card", "Run failed: bad request"));
  writeFileSync(join(dir, "skill.md"), "---\nskill: Demo\nstate: completed\n---\n## Skill output\n");
  assert.deepEqual(listBoardRuns(false).map(({ file, title, agent, status }) => [file, title, agent, status]), [
    [newer, "Renamed card", "Aifred", "failed"],
    [older, "Older title", "Aifred", "completed"],
  ]);
  assert.match(boardRunOutput(older, false), /## Original output/);
  assert.equal(boardRunOutput(`../${older}`, false), null);
  assert.equal(boardRunOutput("skill.md", false), null);
  assert.deepEqual(listBoardRuns(true), []);
});
