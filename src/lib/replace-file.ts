import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";

export function replaceFile(path: string, contents: string) {
  const pending = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(pending, contents, { mode: 0o600, flag: "wx" });
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
}
