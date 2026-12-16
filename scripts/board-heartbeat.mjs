const args = process.argv.slice(2);
const [id, agent, version] = args;
const key = process.env.BOARD_HEARTBEAT_SECRET?.trim();

if (args.length && (args.length !== 3 || !id || !agent || !version)) {
  console.error("Usage: board-heartbeat.mjs [card-id agent version]");
  process.exit(1);
}
if (!key) {
  console.error("Set BOARD_HEARTBEAT_SECRET in the mini's .env.local.");
  process.exit(1);
}

try {
  const response = await fetch("http://127.0.0.1:4321/api/board/heartbeat", {
    method: id ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(id ? { body: JSON.stringify({ id, agent, version }) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) process.exitCode = 1;
  console.log(JSON.stringify(await response.json()));
} catch {
  console.error("Could not reach the board heartbeat API on the mini.");
  process.exitCode = 1;
}
