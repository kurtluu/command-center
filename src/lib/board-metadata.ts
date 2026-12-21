import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { filterKey, parseFilter } from "./board-search.ts";
import { COLUMNS, type Column } from "./board-shared.ts";
import { BOARD_NAME_LIMIT, boardCardKey, cardLabelIds, emptyBoardMetadata, type BoardFilters, type BoardMetadata } from "./board-views.ts";
import { replaceFile } from "./replace-file.ts";

const sample = globalThis as typeof globalThis & { __ccSampleBoardMetadata?: BoardMetadata };
const metadataPath = () => process.env.COMMAND_CENTER_BOARD_METADATA_PATH || "fixtures/board-metadata.json";

export function readBoardMetadata(isSample: boolean): BoardMetadata {
  if (isSample) return sample.__ccSampleBoardMetadata ?? emptyBoardMetadata();
  try { return JSON.parse(readFileSync(/* turbopackIgnore: true */ metadataPath(), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyBoardMetadata();
    throw error;
  }
}

function nameOf(value: unknown, kind: string) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > BOARD_NAME_LIMIT) throw new Error(`${kind} name must be 1–${BOARD_NAME_LIMIT} characters`);
  return name;
}

function readFilters(input: unknown, metadata: BoardMetadata): BoardFilters {
  if (!input || typeof input !== "object") throw new Error("Missing view filters");
  const { scope, query, column, labelId } = input as Record<string, unknown>;
  if ((scope !== null && (typeof scope !== "string" || filterKey(parseFilter(scope)) !== scope))
    || typeof query !== "string"
    || (column !== "" && !COLUMNS.some(entry => entry.id === column))
    || typeof labelId !== "string"
    || (labelId && !metadata.labels.some(label => label.id === labelId))) throw new Error("Invalid view filters");
  return { scope, query, column: column as Column | "", labelId };
}

export function updateBoardMetadata(isSample: boolean, change: Record<string, unknown>, cardKey?: string): BoardMetadata {
  const metadata = readBoardMetadata(isSample);

  switch (change.action) {
    case "label": {
      if (!cardKey) throw new Error("No card id");
      let id = change.labelId;
      let assigned = change.assigned;
      if ("name" in change) {
        const name = nameOf(change.name, "Label");
        let label = metadata.labels.find(entry => entry.name.toLowerCase() === name.toLowerCase());
        if (!label) {
          label = { id: randomUUID(), name };
          metadata.labels.push(label);
        }
        id = label.id;
        assigned = true;
      }
      if (typeof id !== "string" || !metadata.labels.some(label => label.id === id)) throw new Error("Label not found");
      if (typeof assigned !== "boolean") throw new Error("Missing label assignment");
      const key = boardCardKey(cardKey);
      const current = cardLabelIds(metadata, key);
      const next = assigned ? [...new Set([...current, id])] : current.filter(labelId => labelId !== id);
      if (next.length) metadata.assignments = { ...metadata.assignments, [key]: next };
      else delete metadata.assignments[key];
      break;
    }
    case "save-view": {
      const name = nameOf(change.name, "View");
      const filters = readFilters(change.filters, metadata);
      if (metadata.views.some(view => view.name.toLowerCase() === name.toLowerCase())) throw new Error("A view already has that name");
      metadata.views.push({ id: randomUUID(), name, filters });
      break;
    }
    case "delete-view":
      if (!metadata.views.some(view => view.id === change.id)) throw new Error("View not found");
      metadata.views = metadata.views.filter(view => view.id !== change.id);
      break;
    default:
      throw new Error("Unknown board metadata action");
  }
  if (isSample) sample.__ccSampleBoardMetadata = metadata;
  else {
    const path = metadataPath();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    replaceFile(path, JSON.stringify(metadata));
  }
  return metadata;
}
