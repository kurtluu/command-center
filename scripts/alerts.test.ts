import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decide, logPath, readLog, readSnoozedUntil, runAlertCheck, setAlertSnooze, type Alert } from "../src/lib/alerts.ts";
import { loadConfig } from "../src/lib/config.ts";

test("snooze holds both budgeted and non-budgeted alerts without replacing rule mutes", () => {
  const config = { ...loadConfig(), timezone: "UTC", alerts: { muted: ["limit:gaming"] } };
  const now = Date.parse("2026-12-16T12:00:00Z");
  const alerts: Alert[] = [
    { key: "bedtime", rule: "bedtime", id: "bedtime", text: "Bedtime", budgeted: false },
    { key: "pace", rule: "pace", id: "pace", text: "Pace", budgeted: true },
    { key: "limit", rule: "limit", id: "gaming", text: "Daily limit", budgeted: true },
  ];
  assert.deepEqual(decide(alerts, [], now, config, now + 1).map(d => [d.action, d.reason]), [
    ["hold", "snoozed"], ["hold", "snoozed"], ["skip", "muted"],
  ]);
  assert.deepEqual(decide(alerts, [], now, config, now).map(d => d.action), ["send", "send", "skip"]);
});

test("a scheduled check respects the saved snooze and resumes without a restart", async t => {
  const dir = mkdtempSync(join(tmpdir(), "command-center-alerts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = loadConfig();
  const config = {
    ...base,
    timezone: "UTC",
    sleep: { ...base.sleep, plannedBedtime: "23:30" },
    alerts: { pace: false as const, logPath: join(dir, "alerts.json") },
  };
  const configFile = join(dir, "config.json");
  const eventsFile = join(dir, "events.json");
  writeFileSync(configFile, JSON.stringify(config));
  writeFileSync(eventsFile, JSON.stringify([{
    id: "event",
    summary: "Gaming",
    start: { dateTime: "2026-12-16T23:45:00Z" },
    end: { dateTime: "2026-12-17T00:15:00Z" },
  }]));
  const env = { COMMAND_CENTER_CONFIG: configFile, CALENDAR_SOURCE: "fixture", CALENDAR_FIXTURE: eventsFile };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const now = Date.parse("2026-12-17T00:15:00Z");
  assert.equal(readSnoozedUntil(config, now), null);
  const until = now + 24 * 3_600_000;
  assert.equal(setAlertSnooze(config, true, now), until);
  assert.equal(readSnoozedUntil(config, now), until);
  assert.equal(readSnoozedUntil(config, until), null);
  const paused = await runAlertCheck(now, { dryRun: true });
  assert.deepEqual(paused.map(d => [d.action, d.reason]), [["hold", "snoozed"]]);
  assert.deepEqual(readLog(logPath(config)), []);

  assert.equal(setAlertSnooze(config, false, now), null);
  assert.equal(readSnoozedUntil(config, now), null);
  const resumed = await runAlertCheck(now, { dryRun: true });
  assert.deepEqual(resumed.map(d => d.action), ["send"]);
  assert.deepEqual(readLog(logPath(config)).map(e => e.status), ["dry-run"]);
});
