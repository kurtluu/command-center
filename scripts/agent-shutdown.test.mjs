import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";

for (const signal of ["SIGTERM", "SIGINT", null]) {
  test(`shutdown via ${signal ?? "exit"} stops the registered agent process`, {
    skip: process.platform === "win32",
    timeout: 3000,
  }, async t => {
    const runState = new URL("../src/lib/run-state.ts", import.meta.url).href;
    const server = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "--eval", `
      import { spawn } from "node:child_process";
      import { cancellable } from ${JSON.stringify(runState)};

      const agent = spawn("sleep", ["30"], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
      cancellable.set("test", { stop: () => process.kill(-agent.pid, "SIGKILL") });
      process.on("SIGTERM", () => process.exit(143));
      process.on("message", () => process.exit(0));
      process.send(agent.pid);
    `], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    const closed = once(server, "close", { signal: t.signal });
    const [pid] = await once(server, "message", { signal: t.signal });
    let didClose = false;
    t.after(() => {
      if (didClose) return;
      try { process.kill(-pid, "SIGKILL"); }
      catch (e) { if (e.code !== "ESRCH") throw e; }
      server.kill("SIGKILL");
    });

    if (signal) server.kill(signal);
    else server.send("exit");
    // The inherited stdout pipe stays open if the detached process is left running.
    const result = await closed;
    didClose = true;
    assert.deepEqual(result, signal === "SIGTERM" ? [143, null] : signal ? [null, signal] : [0, null]);
  });
}
