import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import manifest from "../src/app/manifest.ts";

test("the installed app opens the board with local, correctly sized icons", () => {
  const app = manifest();
  assert.equal(app.start_url, "/board");
  assert.equal(app.display, "standalone");
  assert.ok(app.start_url.startsWith(app.scope ?? ""));
  for (const size of [192, 512]) {
    const icon = app.icons?.find(item => item.sizes === `${size}x${size}`);
    assert.ok(icon);
    assert.equal(icon.type, "image/png");
    const png = readFileSync(new URL(`../public${icon.src}`, import.meta.url));
    assert.equal(png.toString("ascii", 12, 16), "IHDR");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
