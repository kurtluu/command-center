// Minimal Notion REST client: query a data source, create a page, update page properties.
// Needs NOTION_TOKEN (an internal integration secret) with the databases shared to that integration.

import type { CardImage } from "./board-shared.ts";

const API = "https://api.notion.com/v1";
const VERSION = "2025-09-03"; // data-source endpoints

export const hasNotion = () => Boolean(process.env.NOTION_TOKEN);

async function call<T>(path: string, init: { method: string; body?: unknown }): Promise<T> {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("NOTION_TOKEN is not set");
  const multipart = init.body instanceof FormData ? init.body : undefined;
  const res = await fetch(`${API}${path}`, {
    method: init.method,
    headers: { authorization: `Bearer ${token}`, "notion-version": VERSION, ...(!multipart && { "content-type": "application/json" }) },
    body: multipart ?? (init.body ? JSON.stringify(init.body) : undefined),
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
export async function queryDataSource(id: string, filter?: unknown, sorts?: unknown, { maxRows = 1000 } = {}): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  let cursor: string | undefined;
  do {
    const res = await call<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>(`/data_sources/${id}/query`, {
      method: "POST",
      body: { page_size: 100, ...(filter ? { filter } : {}), ...(sorts ? { sorts } : {}), ...(cursor ? { start_cursor: cursor } : {}) },
    });
    out.push(...res.results);
    cursor = res.has_more ? res.next_cursor ?? undefined : undefined;
  } while (cursor && out.length < maxRows);
  return out;
}

export const getPage = (id: string) =>
  call<NotionPage & { parent: { data_source_id?: string }; archived?: boolean; in_trash?: boolean }>(`/pages/${encodeURIComponent(id)}`, { method: "GET" });

export async function selectOptions(dataSourceId: string, property: string): Promise<{ id: string; name: string }[]> {
  const source = await call<{ properties: Record<string, { select?: { options: { id: string; name: string }[] } }> }>(
    `/data_sources/${encodeURIComponent(dataSourceId)}`, { method: "GET" },
  );
  const options = source.properties[property]?.select?.options;
  if (!options) throw new Error(`Notion is missing the ${property} select property`);
  return options;
}

async function writePageProperties(
  path: string, method: "POST" | "PATCH", properties: Record<string, unknown>,
  optional: readonly string[], parent?: { type: "data_source_id"; data_source_id: string },
) {
  const props = { ...properties };
  const prefix = "Notion 400: ";
  const suffix = " is not a property that exists.";
  while (method === "POST" || Object.keys(props).length) {
    try {
      return await call<NotionPage>(path, { method, body: { ...(parent ? { parent } : {}), properties: props } });
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith(prefix)) throw err;
      const problems = err.message.slice(prefix.length).trim().split(/(?<=\.)\s+/);
      const missing = problems.map(problem => problem.endsWith(suffix) ? problem.slice(0, -suffix.length) : "");
      if (!missing.every(name => optional.includes(name) && Object.hasOwn(props, name))) throw err;
      for (const name of missing) delete props[name];
    }
  }
}

export const updatePage = (id: string, properties: Record<string, unknown>, optional: readonly string[] = []) =>
  writePageProperties(`/pages/${id}`, "PATCH", properties, optional);

export const trashPage = (id: string) =>
  call<NotionPage>(`/pages/${encodeURIComponent(id)}`, { method: "PATCH", body: { in_trash: true } });

export async function createPage(dataSourceId: string, properties: Record<string, unknown>, optional: readonly string[] = []) {
  const page = await writePageProperties("/pages", "POST", properties, optional, { type: "data_source_id", data_source_id: dataSourceId });
  if (!page) throw new Error("Notion did not return a new page");
  return page;
}

type NotionBlock = {
  id: string; type: string; archived?: boolean; in_trash?: boolean; created_time?: string;
  image?: { file?: { url: string }; external?: { url: string }; caption?: { plain_text?: string; text?: { content: string } }[] };
};

const blockChildren = (id: string) => `/blocks/${encodeURIComponent(id)}/children`;

function imageName(url: string) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || "Image";
  } catch {
    return "Image";
  }
}

export async function listImageBlocks(pageId: string): Promise<CardImage[]> {
  const images: CardImage[] = [];
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({ page_size: "100" });
    if (cursor) query.set("start_cursor", cursor);
    const page = await call<{ results: NotionBlock[]; has_more: boolean; next_cursor: string | null }>(`${blockChildren(pageId)}?${query}`, { method: "GET" });
    for (const block of page.results) {
      if (block.type !== "image" || block.archived || block.in_trash) continue;
      const url = block.image?.file?.url ?? block.image?.external?.url;
      if (!url) continue;
      images.push({ id: block.id, url, name: plain(block.image?.caption).trim() || imageName(url), createdAt: block.created_time });
    }
    cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
  } while (cursor);
  return images;
}

export async function uploadImageBlock(pageId: string, file: { name: string; type: string; data: Uint8Array }) {
  const { id } = await call<{ id: string }>("/file_uploads", {
    method: "POST",
    body: { mode: "single_part", filename: file.name, content_type: file.type },
  });
  const data = new FormData();
  data.append("file", new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
  await call(`/file_uploads/${encodeURIComponent(id)}/send`, { method: "POST", body: data });
  await call(blockChildren(pageId), {
    method: "PATCH",
    body: {
      children: [{
        object: "block", type: "image",
        image: { type: "file_upload", file_upload: { id }, caption: [{ type: "text", text: { content: file.name } }] },
      }],
    },
  });
}

export const deleteBlock = (id: string) =>
  call<NotionBlock>(`/blocks/${encodeURIComponent(id)}`, { method: "DELETE" });

// ── property readers / writers ──────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const plain = (arr: any[] | undefined) => (arr || []).map(t => t.plain_text ?? t.text?.content ?? "").join("");
export const read = {
  title: (p: NotionPage, name: string) => plain(p.properties[name]?.title).trim(),
  text: (p: NotionPage, name: string) => plain(p.properties[name]?.rich_text).trim(),
  select: (p: NotionPage, name: string): string | null => p.properties[name]?.select?.name ?? null,
  status: (p: NotionPage, name: string): string | null => p.properties[name]?.status?.name ?? null,
  checkbox: (p: NotionPage, name: string): boolean => Boolean(p.properties[name]?.checkbox),
  number: (p: NotionPage, name: string): number | null => typeof p.properties[name]?.number === "number" ? p.properties[name].number : null,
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
  number: (value: number | null) => ({ number: value }),
  url: (url: string | null) => ({ url }),
  date: (iso: string | null) => ({ date: iso ? { start: iso } : null }),
  dateRange: (start: string | null, end: string | null, timeZone: string | null) =>
    ({ date: start ? { start, end, time_zone: timeZone } : null }),
};
