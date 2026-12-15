import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { skillRunStatus } from "../src/lib/skill-runs.ts";

test("saved skill metadata comes from front matter, not the report", t => {
  const dir = mkdtempSync(join(tmpdir(), "skill-runs-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ skills: [{ name: "demo", run: true }], board: { agents: { resultsDir: dir } } }));
  const previous = process.env.COMMAND_CENTER_CONFIG;
  process.env.COMMAND_CENTER_CONFIG = config;
  t.after(() => {
    if (previous === undefined) delete process.env.COMMAND_CENTER_CONFIG;
    else process.env.COMMAND_CENTER_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  const file = "2026-12-15T07-00-00-skill-demo-done.md";
  const started = "2026-12-15T07:00:00Z";
  const finished = "2026-12-15T07:01:00Z";
  const report = "Example status lines:\nstate: failed\nstarted: 2000-01-01T00:00:00Z\nfinished: 2000-01-01T00:01:00Z";
  writeFileSync(join(dir, file), `---\nskill: demo\nstate: done\nstarted: ${started}\nfinished: ${finished}\n---\n\n${report}\n`);

  assert.deepEqual(skillRunStatus(), [{
    name: "demo", state: "done", started: Date.parse(started), finished: Date.parse(finished), text: report, file,
  }]);
});
