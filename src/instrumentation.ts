// Runs once when the server starts. Starts the drift-alert check (src/lib/alerts.ts) in the production server
// on the mini. `next dev` leaves it off unless ALERTS=on, so working on the app never texts you.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const on = process.env.ALERTS === "on" || (process.env.NODE_ENV === "production" && process.env.ALERTS !== "off");
  if (!on) return;
  const { startAlertLoop } = await import("./lib/alerts.ts");
  startAlertLoop();
}
