import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRecurringCard, createTemplate, deleteRecurringCard, deleteTemplate, listRecurringCards, listTemplates, runDueRecurringCards, triggerRecurringCardNow, updateRecurringCard, updateTemplate } from "../src/lib/board-templates.ts";
import { BUILTIN_TEMPLATES, computeNextRunAt, recurrenceLabel } from "../src/lib/board-templates-shared.ts";

const at = (month, day, hour = 9, minute = 0) => new Date(2025, month - 1, day, hour, minute);
const iso = (...args) => at(...args).toISOString();

function isolatedStore(t) {
  const dir = mkdtempSync(join(tmpdir(), "cc-templates-"));
  const previous = process.env.COMMAND_CENTER_TEMPLATES_FILE;
  process.env.COMMAND_CENTER_TEMPLATES_FILE = join(dir, "nested", "templates.json");
  t.after(() => {
    if (previous === undefined) delete process.env.COMMAND_CENTER_TEMPLATES_FILE;
    else process.env.COMMAND_CENTER_TEMPLATES_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  });
}

test("recurrence finds the next local slot strictly after the reference time", () => {
  assert.equal(computeNextRunAt({ frequency: "daily" }, at(1, 6, 8)), iso(1, 6));
  assert.equal(computeNextRunAt({ frequency: "daily" }, at(1, 6)), iso(1, 7));
  assert.equal(computeNextRunAt({ frequency: "weekdays", time: "16:15" }, at(1, 10, 17)), iso(1, 13, 16, 15));
  assert.equal(computeNextRunAt({ frequency: "weekdays" }, at(1, 11, 8)), iso(1, 13));
  assert.equal(computeNextRunAt({ frequency: "weekly", dayOfWeek: 0 }, at(1, 6)), iso(1, 12));
  assert.equal(computeNextRunAt({ frequency: "weekly", dayOfWeek: 1 }, at(1, 6)), iso(1, 13));
  assert.equal(computeNextRunAt({ frequency: "biweekly", dayOfWeek: 1 }, at(1, 7)), iso(1, 13));
  assert.equal(computeNextRunAt({ frequency: "biweekly", dayOfWeek: 1 }, at(1, 13)), iso(1, 27));
  const monthly = { frequency: "monthly", dayOfMonth: 31 };
  assert.equal(computeNextRunAt(monthly, at(1, 31)), iso(2, 28));
  assert.equal(computeNextRunAt(monthly, at(2, 28)), iso(3, 31));
  assert.equal(computeNextRunAt(monthly, at(12, 31)), new Date(2026, 0, 31, 9).toISOString());
});

test("recurrence labels use readable times and schedule units", () => {
  assert.equal(recurrenceLabel({ frequency: "daily" }), "Daily at 9:00 AM");
  assert.equal(recurrenceLabel({ frequency: "weekdays", time: "00:05" }), "Weekdays at 12:05 AM");
  assert.equal(recurrenceLabel({ frequency: "weekly", dayOfWeek: 0, time: "12:30" }), "Every Sun at 12:30 PM");
  assert.equal(recurrenceLabel({ frequency: "biweekly" }), "Every 2 weeks on Mon at 9:00 AM");
  assert.equal(recurrenceLabel({ frequency: "monthly", dayOfMonth: 31 }), "Monthly on day 31 at 9:00 AM");
});

test("template CRUD persists custom presets without allowing edits to built-ins", t => {
  isolatedStore(t);
  assert.equal(BUILTIN_TEMPLATES.length, 4);
  assert.deepEqual(listTemplates(), BUILTIN_TEMPLATES);
  const template = createTemplate({ name: " Review ", title: "Weekly triage", area: "Work", column: "week", priority: "Medium" });
  assert.equal(template.name, "Review");
  assert.equal(listTemplates().at(-1).column, "week");
  updateTemplate(template.id, { priority: null, title: "Triage requests", builtin: true });
  const edited = listTemplates().at(-1);
  assert.equal(edited.title, "Triage requests");
  assert.equal(edited.area, "Work");
  assert.equal(edited.priority, undefined);
  assert.equal(edited.builtin, undefined);
  assert.throws(() => createTemplate({ name: "", title: "Triage" }), /Name is required/);
  assert.throws(() => createTemplate({ name: "Review", title: "Triage", agent: "Unknown" }), /Invalid agent/);
  assert.throws(() => updateTemplate(BUILTIN_TEMPLATES[0].id, { name: "Custom" }), /Built-in/);
  assert.throws(() => deleteTemplate(BUILTIN_TEMPLATES[0].id), /Built-in/);
  deleteTemplate(template.id);
  assert.deepEqual(listTemplates(), BUILTIN_TEMPLATES);
  assert.throws(() => deleteTemplate(template.id), /Template not found/);
});

test("recurring CRUD validates and recomputes only when its schedule changes", t => {
  isolatedStore(t);
  assert.deepEqual(listRecurringCards(), []);
  const rule = createRecurringCard({ title: "Review metrics", frequency: "weekly" }, at(1, 6));
  assert.equal(rule.enabled, true);
  assert.equal(rule.column, "backlog");
  assert.equal(rule.nextRunAt, iso(1, 13));
  assert.equal(updateRecurringCard(rule.id, { enabled: false, title: "Review numbers" }, at(1, 13)).nextRunAt, iso(1, 13));
  assert.equal(updateRecurringCard(rule.id, { time: "10:30", dayOfWeek: 2 }, at(1, 13)).nextRunAt, iso(1, 14, 10, 30));
  assert.throws(() => updateRecurringCard(rule.id, { time: "24:00" }), /HH:mm/);
  assert.throws(() => updateRecurringCard(rule.id, { dayOfWeek: 7 }), /integer from 0 to 6/);
  assert.throws(() => createRecurringCard({ title: "Invalid", frequency: "monthly", dayOfMonth: 32 }), /integer from 1 to 31/);
  assert.equal(listRecurringCards()[0].enabled, false);
  deleteRecurringCard(rule.id);
  assert.deepEqual(listRecurringCards(), []);
  assert.throws(() => updateRecurringCard(rule.id, {}), /Recurring card not found/);
});

test("due runs create one card, preserve the biweekly cadence, and skip paused and future rules", async t => {
  isolatedStore(t);
  const due = createRecurringCard({
    title: "Publish metrics", area: "Work", projectId: "metrics", agent: "Linus", request: "Draft the summary",
    priority: "High", column: "week", frequency: "biweekly",
  }, at(1, 5));
  createRecurringCard({ title: "Disabled", frequency: "daily", enabled: false }, at(1, 5));
  createRecurringCard({ title: "Future", frequency: "monthly" }, at(1, 5));
  const inputs = [];
  const create = async input => { inputs.push(input); return "card-1"; };
  const now = at(1, 14);
  const [first, second] = await Promise.all([runDueRecurringCards(now, create), runDueRecurringCards(now, create)]);
  assert.deepEqual(first, { created: [{ ruleId: due.id, cardId: "card-1", title: due.title }] });
  assert.deepEqual(second, { created: [] });
  assert.deepEqual(inputs, [{
    title: due.title, area: "Work", projectId: "metrics", agent: "Linus", request: "Draft the summary",
    priority: "High", column: "week",
  }]);
  const [updated] = listRecurringCards();
  assert.equal(updated.lastRunAt, iso(1, 14));
  assert.equal(updated.lastCardId, "card-1");
  assert.equal(updated.nextRunAt, iso(1, 20));
  assert.deepEqual(await runDueRecurringCards(now, create), { created: [] });
});

test("run now works for paused rules and keeps a future schedule or advances an overdue one", async t => {
  isolatedStore(t);
  const rule = createRecurringCard({ title: "Standup", frequency: "daily", enabled: false }, at(1, 5));
  const result = await triggerRecurringCardNow(rule.id, at(1, 5, 10), async () => "manual-card");
  assert.deepEqual(result, { ruleId: rule.id, cardId: "manual-card", title: "Standup" });
  assert.equal(listRecurringCards()[0].nextRunAt, iso(1, 6));
  await triggerRecurringCardNow(rule.id, at(1, 6, 10), async () => "late-card");
  assert.equal(listRecurringCards()[0].nextRunAt, iso(1, 7));
  assert.equal(listRecurringCards()[0].lastCardId, "late-card");
  await assert.rejects(triggerRecurringCardNow("missing", at(1, 5), async () => "unexpected"), /Recurring card not found/);
});

test("failed creation leaves the schedule retryable and does not block other due rules", async t => {
  isolatedStore(t);
  assert.deepEqual(await runDueRecurringCards(at(1, 5)), { created: [] });
  const failing = createRecurringCard({ title: "Failing", frequency: "daily" }, at(1, 5));
  const healthy = createRecurringCard({ title: "Healthy", frequency: "daily" }, at(1, 5));
  await assert.rejects(runDueRecurringCards(at(1, 6), async input => {
    if (input.title === failing.title) throw new Error("Board unavailable");
    return "good-card";
  }), /Failing: Board unavailable/);
  const [stillDue, updated] = listRecurringCards();
  assert.equal(stillDue.nextRunAt, failing.nextRunAt);
  assert.equal(stillDue.lastCardId, undefined);
  assert.equal(updated.nextRunAt, iso(1, 7));
  assert.equal(updated.lastCardId, "good-card");
  assert.deepEqual(await runDueRecurringCards(at(1, 6), async () => "retry-card"), {
    created: [{ ruleId: failing.id, title: failing.title, cardId: "retry-card" }],
  });
  assert.notEqual(failing.id, healthy.id);
});
