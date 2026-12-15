// Minimal Notion REST client: query a data source, create a page, update page properties.
// Needs NOTION_TOKEN (an internal integration secret) with the databases shared to that integration.

const API = "https://api.notion.com/v1";
const VERSION = "2025-09-03"; // data-source endpoints

export const hasNotion = () => Boolean(process.env.NOTION_TOKEN);

async function call<T>(path: string, init: { method: string; body?: unknown }): Promise<T> {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("NOTION_TOKEN is not set");
  const res = await fetch(`${API}${path}`, {
    method: init.method,
    headers: { authorization: `Bearer ${token}`, "notion-version": VERSION, "content-type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try { msg = (JSON.parse(text) as { message?: string }).message || text; } catch { /* plain text */ }
    throw new Error(`Notion ${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NotionPage = { id: string; url: string; last_edited_time: string; created_time: string; properties: Record<string, any> };

/** All rows of a data source that match `filter`, following pagination. */
export async function queryDataSource(id: string, filter?: unknown, sorts?: unknown): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  let cursor: string | undefined;
  do {
    const res = await call<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>(`/data_sources/${id}/query`, {
      method: "POST",
      body: { page_size: 100, ...(filter ? { filter } : {}), ...(sorts ? { sorts } : {}), ...(cursor ? { start_cursor: cursor } : {}) },
    });
    out.push(...res.results);
    cursor = res.has_more ? res.next_cursor ?? undefined : undefined;
  } while (cursor && out.length < 1000);
  return out;
}

export const getPage = (id: string) =>
  call<NotionPage & { parent: { data_source_id?: string } }>(`/pages/${encodeURIComponent(id)}`, { method: "GET" });

export const updatePage = (id: string, properties: Record<string, unknown>) =>
  call<NotionPage>(`/pages/${id}`, { method: "PATCH", body: { properties } });

export const trashPage = (id: string) =>
  call<NotionPage>(`/pages/${encodeURIComponent(id)}`, { method: "PATCH", body: { in_trash: true } });

export const createPage = (dataSourceId: string, properties: Record<string, unknown>) =>
  call<NotionPage>("/pages", { method: "POST", body: { parent: { type: "data_source_id", data_source_id: dataSourceId }, properties } });

// ── property readers / writers ──────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const plain = (arr: any[] | undefined) => (arr || []).map(t => t.plain_text ?? t.text?.content ?? "").join("");
export const read = {
  title: (p: NotionPage, name: string) => plain(p.properties[name]?.title).trim(),
  text: (p: NotionPage, name: string) => plain(p.properties[name]?.rich_text).trim(),
  select: (p: NotionPage, name: string): string | null => p.properties[name]?.select?.name ?? null,
  status: (p: NotionPage, name: string): string | null => p.properties[name]?.status?.name ?? null,
  checkbox: (p: NotionPage, name: string): boolean => Boolean(p.properties[name]?.checkbox),
  url: (p: NotionPage, name: string): string | null => p.properties[name]?.url ?? null,
  date: (p: NotionPage, name: string): string | null => p.properties[name]?.date?.start ?? null,
  dateRange: (p: NotionPage, name: string): { start: string; end: string | null; time_zone: string | null } | null => p.properties[name]?.date ?? null,
  relation: (p: NotionPage, name: string): string[] => (p.properties[name]?.relation || []).map((r: { id: string }) => r.id),
};

// Notion caps one rich-text item at 2000 characters.
const chunks = (s: string) => (s.match(/[\s\S]{1,1900}/g) || [""]).slice(0, 50).map(content => ({ type: "text", text: { content } }));
export const write = {
  title: (s: string) => ({ title: chunks(s) }),
  text: (s: string) => ({ rich_text: s ? chunks(s) : [] }),
  select: (name: string | null) => ({ select: name ? { name } : null }),
  status: (name: string) => ({ status: { name } }),
  relation: (ids: string[]) => ({ relation: ids.map(id => ({ id })) }),
  url: (url: string | null) => ({ url }),
  date: (iso: string | null) => ({ date: iso ? { start: iso } : null }),
  dateRange: (start: string | null, end: string | null, timeZone: string | null) =>
    ({ date: start ? { start, end, time_zone: timeZone } : null }),
};
