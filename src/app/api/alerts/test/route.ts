import { connection } from "next/server";
import { sendTestMessage } from "@/lib/alerts";

// Sends one test iMessage. Run it once on the mini after setting alerts.imessage.to: the first send makes
// macOS ask to let the server control Messages, on the mini's screen.
export async function POST() {
  await connection();
  try {
    return Response.json({ ok: true, ...(await sendTestMessage()) });
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
