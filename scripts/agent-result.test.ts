import assert from "node:assert/strict";
import test from "node:test";
import { loadAgentResult } from "../src/lib/agent-result.ts";

test("agent results use the complete saved Markdown rather than the card summary", async t => {
  const markdown = "# Result\n\n- First finding\n\n" + "More context. ".repeat(400).trimEnd();
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ text: `---\ntitle: "Card"\nagent: Hermes\n---\n\n${markdown}\n` }));
  const signal = new AbortController().signal;
  assert.deepEqual(await loadAgentResult("a & b", "Short summary", signal), { markdown });
  assert.deepEqual(fetch.mock.calls[0].arguments, ["/api/board/result?id=a%20%26%20b", { signal }]);
});

test("agent results fall back to the card text when there is no saved file", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const signal = new AbortController().signal;
  assert.deepEqual(await loadAgentResult("card", "## Card result", signal), { markdown: "## Card result" });
  assert.deepEqual(await loadAgentResult("card", undefined, signal), { error: "No result is available for this card." });
});

test("agent results report a request failure when there is no fallback", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Network request failed"); });
  assert.deepEqual(await loadAgentResult("card", undefined, new AbortController().signal),
    { error: "Could not load the result. Close and reopen to try again." });
});
