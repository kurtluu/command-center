import { connection, type NextRequest } from "next/server";
import { activeSource } from "@/lib/calendar";
import { loadConfig } from "@/lib/config";
import { buildDashboard } from "@/lib/dashboard";
import { planWeekColumn, writeWeekColumn } from "@/lib/google/sheets";

// GET  → preview what would be written for ?week=YYYY-MM-DD
// POST → write it (empty cells only, unless ?overwrite=1)

async function plan(request: NextRequest) {
  await connection();
  if (activeSource() !== "google") throw new Error("Connect Google first (GOOGLE_TOKEN_PATH): writing to the sheet needs the live calendar.");
  const dash = await buildDashboard(request.nextUrl.searchParams.get("week"));
  const config = loadConfig();
  return { config, result: await planWeekColumn(dash, config, request.nextUrl.searchParams.get("overwrite") === "1") };
}

export async function GET(request: NextRequest) {
  try {
    return Response.json((await plan(request)).result);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { config, result } = await plan(request);
    const written = await writeWeekColumn(result, config);
    return Response.json({ ...result, written });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
