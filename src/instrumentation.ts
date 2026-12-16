// Runs once when the server starts. Development leaves background checks off unless ALERTS=on.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const githubToken = process.env.GITHUB_TOKEN?.trim();
  if (process.env.NODE_ENV === "production" && githubToken && process.env.NOTION_TOKEN) {
    const { startPrMergeLoop } = await import("./lib/board.ts");
    startPrMergeLoop(githubToken);
  }
  if (process.env.NODE_ENV === "production" && process.env.NOTION_TOKEN && process.env.BOARD_AUTO_RUN !== "off") {
    const { startAutoRunLoop } = await import("./lib/agents.ts");
    startAutoRunLoop();
  }
  const on = process.env.ALERTS === "on" || (process.env.NODE_ENV === "production" && process.env.ALERTS !== "off");
  if (!on) return;
  const { startAlertLoop } = await import("./lib/alerts.ts");
  startAlertLoop();
}
