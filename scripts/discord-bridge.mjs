import {
  createBridgeClient,
  handleDiscordMessage,
  readBridgeConfig,
  shouldHandleMessage,
  startDiscordGateway,
} from "./discord-bridge-lib.mjs";

try {
  const config = readBridgeConfig(process.env);
  const client = createBridgeClient(config);
  const shutdown = new AbortController();
  let queue = Promise.resolve();
  const stopGateway = startDiscordGateway({
    token: config.discordToken,
    onMessage(message, botId) {
      if (!shouldHandleMessage(message, botId, config)) return;
      queue = queue.then(async () => {
        if (shutdown.signal.aborted) return;
        try {
          await handleDiscordMessage(message, botId, config, client, shutdown.signal);
        } catch (error) {
          if (!shutdown.signal.aborted) {
            console.error(`Discord relay failed: ${error.message}`);
          }
        }
      });
    },
    onFatal(error) {
      console.error(error.message);
      process.exitCode = 1;
      stop();
    },
  });
  function stop() {
    shutdown.abort();
    stopGateway();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log("Linus Discord bridge started.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
