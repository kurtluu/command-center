import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createCard } from "./board.ts";
import { AGENTS, COLUMNS, PRIORITIES } from "./board-shared.ts";
import { BUILTIN_TEMPLATES, computeNextRunAt, DEFAULT_RECURRENCE_TIME, RECURRENCE_FREQUENCIES, type CardTemplate, type RecurringCard } from "./board-templates-shared.ts";
import { replaceFile } from "./replace-file.ts";
import { loopFinished, loopStarted, registerLoop } from "./loop-status.ts";

type Store = { templates: CardTemplate[]; recurring: RecurringCard[] };

export class BoardTemplateInputError extends Error {}

function storeFile() {
  return resolve(/* turbopackIgnore: true */ process.env.COMMAND_CENTER_TEMPLATES_FILE || "fixtures/board-templates.json");
}

function readStore(file = storeFile()): Store {
  try {
    return JSON.parse(readFileSync(/* turbopackIgnore: true */ file, "utf8")) as Store;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { templates: [], recurring: [] };
    throw err;
  }
}

function saveStore(store: Store, file = storeFile()) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, JSON.stringify(store, null, 2) + "\n");
}

export function boardTemplateObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BoardTemplateInputError("Expected a JSON object");
  }
  return input as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BoardTemplateInputError(`${field} is required`);
  return value.trim();
}

function optionalText(value: unknown, field: string) {
  if (value == null) return undefined;
  if (typeof value !== "string") throw new BoardTemplateInputError(`Invalid ${field}`);
  return value.trim() || undefined;
}

function choice<T extends string>(value: unknown, field: string, choices: readonly T[]) {
  if (value == null || value === "") return undefined;
  const match = choices.find(item => item === value);
  if (!match) throw new BoardTemplateInputError(`Invalid ${field}`);
  return match;
}

function cardFields(input: Record<string, unknown>) {
  return {
    title: requiredText(input.title, "Title"),
    area: optionalText(input.area, "area"),
    projectId: optionalText(input.projectId, "project"),
    agent: choice(input.agent, "agent", AGENTS),
    request: optionalText(input.request, "request"),
    column: choice(input.column, "column", COLUMNS.map(column => column.id)),
    priority: choice(input.priority, "priority", PRIORITIES),
  };
}

function day(value: unknown, name: string, min: number, max: number, fallback: number) {
  if (value == null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new BoardTemplateInputError(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function recurringFields(input: Record<string, unknown>) {
  const card = cardFields(input);
  const frequency = choice(input.frequency, "frequency", RECURRENCE_FREQUENCIES);
  if (!frequency) throw new BoardTemplateInputError("Frequency is required");
  const time = input.time ?? DEFAULT_RECURRENCE_TIME;
  if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new BoardTemplateInputError("Time must be in HH:mm format");
  }
  const enabled = input.enabled === undefined ? true : input.enabled;
  if (typeof enabled !== "boolean") throw new BoardTemplateInputError("Enabled must be a boolean");
  const dayOfWeek = day(input.dayOfWeek, "Day of week", 0, 6, 1);
  const dayOfMonth = day(input.dayOfMonth, "Day of month", 1, 31, 1);
  return {
    ...card, column: card.column ?? "backlog" as const, frequency, time, enabled,
    dayOfWeek: frequency === "weekly" || frequency === "biweekly" ? dayOfWeek : undefined,
    dayOfMonth: frequency === "monthly" ? dayOfMonth : undefined,
  };
}

export function listTemplates() {
  return [...BUILTIN_TEMPLATES, ...readStore().templates];
}

export function createTemplate(input: unknown) {
  const value = boardTemplateObject(input);
  const template: CardTemplate = { ...cardFields(value), name: requiredText(value.name, "Name"), id: randomUUID() };
  const store = readStore();
  store.templates.push(template);
  saveStore(store);
  return template;
}

function templateIndex(store: Store, inputId: unknown) {
  const id = requiredText(inputId, "Template ID");
  if (BUILTIN_TEMPLATES.some(t => t.id === id)) throw new BoardTemplateInputError("Built-in templates cannot be changed or deleted");
  const index = store.templates.findIndex(t => t.id === id);
  if (index === -1) throw new BoardTemplateInputError("Template not found");
  return index;
}

export function updateTemplate(id: unknown, edits: unknown) {
  const store = readStore();
  const index = templateIndex(store, id);
  const current = store.templates[index];
  const value = { ...current, ...boardTemplateObject(edits) };
  const template: CardTemplate = { ...cardFields(value), name: requiredText(value.name, "Name"), id: current.id };
  store.templates[index] = template;
  saveStore(store);
  return template;
}

export function deleteTemplate(id: unknown) {
  const store = readStore();
  store.templates.splice(templateIndex(store, id), 1);
  saveStore(store);
}

export function listRecurringCards() {
  return readStore().recurring;
}

export function createRecurringCard(input: unknown, now = new Date()) {
  const fields = recurringFields(boardTemplateObject(input));
  const rule: RecurringCard = { ...fields, id: randomUUID(), nextRunAt: computeNextRunAt(fields, now) };
  const store = readStore();
  store.recurring.push(rule);
  saveStore(store);
  return rule;
}

function recurringIndex(store: Store, inputId: unknown) {
  const id = requiredText(inputId, "Recurring card ID");
  const index = store.recurring.findIndex(rule => rule.id === id);
  if (index === -1) throw new BoardTemplateInputError("Recurring card not found");
  return index;
}

export function updateRecurringCard(id: unknown, edits: unknown, now = new Date()) {
  const store = readStore();
  const index = recurringIndex(store, id);
  const current = store.recurring[index];
  const fields = recurringFields({ ...current, ...boardTemplateObject(edits) });
  const changed = (["frequency", "dayOfWeek", "dayOfMonth", "time"] as const).some(key => fields[key] !== current[key]);
  const rule = { ...current, ...fields, nextRunAt: changed ? computeNextRunAt(fields, now) : current.nextRunAt };
  store.recurring[index] = rule;
  saveStore(store);
  return rule;
}

export function deleteRecurringCard(id: unknown) {
  const store = readStore();
  store.recurring.splice(recurringIndex(store, id), 1);
  saveStore(store);
}

const g = globalThis as typeof globalThis & {
  __ccRecurringLoop?: ReturnType<typeof setInterval>;
  __ccRecurringRuns?: Map<string, Promise<unknown>>;
};

function serializeRun<T>(run: (file: string) => Promise<T>) {
  const file = storeFile();
  const runs = (g.__ccRecurringRuns ??= new Map());
  const result = (runs.get(file) ?? Promise.resolve()).catch(() => {}).then(() => run(file));
  runs.set(file, result);
  return result.finally(() => { if (runs.get(file) === result) runs.delete(file); });
}

function advanceRule(rule: RecurringCard, now: Date) {
  if (rule.frequency !== "biweekly") return computeNextRunAt(rule, now);
  let next = rule.nextRunAt;
  while (Date.parse(next) <= now.getTime()) next = computeNextRunAt(rule, new Date(next));
  return next;
}

async function createFromRule(file: string, rule: RecurringCard, now: Date, createFn: typeof createCard) {
  const { id: ruleId, title, area, projectId, agent, request, column, priority } = rule;
  const cardId = await createFn({ title, area, projectId, agent, request, column, priority });
  const store = readStore(file);
  const current = store.recurring.find(item => item.id === ruleId);
  if (current) {
    current.lastRunAt = now.toISOString();
    current.lastCardId = cardId;
    if (Date.parse(current.nextRunAt) <= now.getTime()) current.nextRunAt = advanceRule(current, now);
    saveStore(store, file);
  }
  return { ruleId, cardId, title };
}

export function runDueRecurringCards(now = new Date(), createFn = createCard) {
  return serializeRun(async file => {
    const created: Array<{ ruleId: string; cardId: string; title: string }> = [];
    const failures: string[] = [];
    for (const { id } of readStore(file).recurring) {
      const rule = readStore(file).recurring.find(item => item.id === id);
      if (!rule?.enabled || !(Date.parse(rule.nextRunAt) <= now.getTime())) continue;
      try {
        created.push(await createFromRule(file, rule, now, createFn));
      } catch (err) {
        failures.push(`${rule.title}: ${(err as Error).message}`);
      }
    }
    if (failures.length) throw new Error(`Could not run recurring cards: ${failures.join("; ")}`);
    return { created };
  });
}

export function triggerRecurringCardNow(id: unknown, now = new Date(), createFn = createCard) {
  return serializeRun(file => {
    const store = readStore(file);
    const rule = store.recurring[recurringIndex(store, id)];
    return createFromRule(file, rule, now, createFn);
  });
}

export function startRecurringCardLoop() {
  if (g.__ccRecurringLoop) return;
  let running = false;
  registerLoop("recurring-cards", 60_000);
  const tick = async () => {
    if (running) return;
    running = true;
    loopStarted("recurring-cards");
    try {
      await runDueRecurringCards();
      loopFinished("recurring-cards");
    } catch (err) {
      console.error("[board recurring]", err);
      loopFinished("recurring-cards", err);
    } finally {
      running = false;
    }
  };
  g.__ccRecurringLoop = setInterval(() => void tick(), 60_000);
  g.__ccRecurringLoop.unref();
  void tick();
}
