import { isoDate, mondayOf, parseIsoDate } from "../../../lib/time.ts";
import { addWin, isWinDate, listWins, parseWinInput, summarizeWins, winsToday } from "../../../lib/wins.ts";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const date = query.get("date") ?? query.get("week") ?? winsToday();
  const day = parseIsoDate(date);
  if (!day || !isWinDate(date)) return Response.json({ error: "Invalid date" }, { status: 400 });
  const weekStart = query.get("week") ?? isoDate(mondayOf(day));
  const month = query.get("month") ?? date.slice(0, 7);
  if (!isWinDate(weekStart) || !isWinDate(month + "-01")) {
    return Response.json({ error: "Invalid week or month" }, { status: 400 });
  }
  const entries = listWins();
  const { dayWins, weekWins, monthWins, dayCount, weekCount, monthCount } = summarizeWins(entries, { date, weekStart, month });
  const included = new Set([...dayWins, ...weekWins, ...monthWins]);
  return Response.json({ wins: entries.filter(win => included.has(win)), dayCount, weekCount, monthCount });
}

export async function POST(request: Request) {
  const json = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";
  const input = parseWinInput(json ? await request.json().catch(() => null) : null);
  if (!input) return Response.json({ error: "Enter a title, a valid date, and an HTTP(S) proof link if provided." }, { status: 400 });
  return Response.json(addWin(input), { status: 201 });
}
