import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getApplicationCount } from "../src/lib/apps.ts";
import { loadConfig } from "../src/lib/config.ts";
import { parseIsoDate } from "../src/lib/time.ts";

const now = Date.parse("2026-01-02T03:00:00Z"); // Still Jan 1 in the dashboard timezone.
const config = {
  ...loadConfig(),
  timezone: "America/Los_Angeles",
  applications: { spreadsheetId: "test-sheet", tab: "Job Apps", dateColumn: "Submitted" },
};
const date = (iso: string) => parseIsoDate(iso)!;

test("counts applied dates in the selected local day and Monday–Sunday week", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cc-applications-"));
  const fixture = join(dir, "apps.json");
  const old = process.env.APPS_FIXTURE;
  process.env.APPS_FIXTURE = fixture;
  t.after(() => {
    if (old === undefined) delete process.env.APPS_FIXTURE;
    else process.env.APPS_FIXTURE = old;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(fixture, JSON.stringify([
    ["Company", "Status", " submitted "],
    ["First", "Rejected", "12/29"],
    ["Second", "Pending", "1/1/26"],
    ["Third", "Offer", "2026-01-01"],
    ["Earlier", "", "12/28/2025"],
    ["Tomorrow", "", "1/2"],
    ["Later", "", "2026-01-05"],
    ["Impossible", "", "11/31/2025"],
    ["Blank", "Pending"],
  ]));
  assert.equal(await getApplicationCount(config, date("2025-12-29"), 7, now), 3);
  assert.equal(await getApplicationCount(config, date("2026-01-01"), 1, now), 2);
  assert.equal(await getApplicationCount(config, date("2026-01-02"), 1, now), 0);
  assert.equal(await getApplicationCount(config, date("2025-12-01"), 1, now), 0);
  assert.equal(await getApplicationCount({ ...config, applications: { ...config.applications, dateColumn: "Missing" } }, date("2026-01-01"), 1, now), null);
});

test("reuses the Google OAuth token for a read-only GET and returns unavailable on Sheets failure", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cc-applications-"));
  const token = join(dir, "token.json");
  writeFileSync(token, JSON.stringify({ client_id: "test", refresh_token: "test" }));
  const oldFixture = process.env.APPS_FIXTURE;
  const oldToken = process.env.GOOGLE_TOKEN_PATH;
  delete process.env.APPS_FIXTURE;
  process.env.GOOGLE_TOKEN_PATH = token;
  t.after(() => {
    if (oldFixture !== undefined) process.env.APPS_FIXTURE = oldFixture;
    if (oldToken === undefined) delete process.env.GOOGLE_TOKEN_PATH;
    else process.env.GOOGLE_TOKEN_PATH = oldToken;
    rmSync(dir, { recursive: true, force: true });
  });

  let unavailable = false;
  const request = t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "test", expires_in: 3600 });
    }
    const requestUrl = new URL(url);
    assert.equal(decodeURIComponent(requestUrl.origin + requestUrl.pathname), "https://sheets.googleapis.com/v4/spreadsheets/test-sheet/values/'Job Apps'");
    assert.equal(requestUrl.searchParams.get("valueRenderOption"), "UNFORMATTED_VALUE");
    assert.equal(requestUrl.searchParams.get("dateTimeRenderOption"), "SERIAL_NUMBER");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test");
    return unavailable ? new Response(null, { status: 503 }) : Response.json({
      values: [[2025, "Submitted"], ["", "1/1/2026"], ["", 45689.75]],
    });
  });
  assert.equal(await getApplicationCount(config, date("2026-01-01"), 1, now), 1);
  unavailable = true;
  assert.equal(await getApplicationCount(config, date("2026-01-01"), 1, now), null);
  assert.equal(request.mock.callCount(), 3);

  await t.test("counts the serial date Feb 1 even if displayed as 01/02/2025", async () => {
    unavailable = false;
    assert.equal(await getApplicationCount(config, date("2025-02-01"), 1, now), 1);
    assert.equal(await getApplicationCount(config, date("2025-01-02"), 1, now), 0);
  });
});
