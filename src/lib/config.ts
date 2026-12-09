import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./types.ts";

// Read on every request (it's tiny) so edits apply without a rebuild or restart.
// Your own config/command-center.json is gitignored; without one the app runs on command-center.example.json.
export function configPath(): string {
  if (process.env.COMMAND_CENTER_CONFIG) return process.env.COMMAND_CENTER_CONFIG;
  const own = join(process.cwd(), "config", "command-center.json");
  return existsSync(own) ? own : join(process.cwd(), "config", "command-center.example.json");
}

export function loadConfig(): AppConfig {
  return JSON.parse(readFileSync(/* turbopackIgnore: true */ configPath(), "utf8")) as AppConfig;
}
