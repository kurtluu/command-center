import assert from "node:assert/strict";
import { test } from "node:test";
import { IMAGE_MAX_BYTES } from "../src/lib/board-shared.ts";
import { addCardImage, createCard, deleteCard, deleteCardImage, getCardImages } from "../src/lib/board.ts";

const png = {
  name: "Screenshot.png",
  type: "image/png",
  data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=", "base64"),
};

function configure(t, token) {
  for (const [key, value] of Object.entries({ COMMAND_CENTER_CONFIG: "config/command-center.example.json", NOTION_TOKEN: token })) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

test("sample images are attached to the newly created card, listed, and removed", async t => {
  configure(t);
  const id = await createCard({ title: "With screenshot" });
  const other = await createCard({ title: "Without screenshot" });
  assert.deepEqual(await getCardImages(id), []);
  const [saved] = await addCardImage(id, png);
  assert.equal(saved.name, png.name);
  assert.equal(saved.url, `data:image/png;base64,${png.data.toString("base64")}`);
  assert.deepEqual(await getCardImages(id), [saved]);
  await assert.rejects(deleteCardImage(other, saved.id), /No image found/);
  assert.deepEqual(await deleteCardImage(id, saved.id), []);
  assert.deepEqual(await getCardImages(id), []);
  await addCardImage(id, png);
  await deleteCard(id);
  await assert.rejects(getCardImages(id), /No board card found/);
});

test("invalid images and application cards are rejected before calling Notion", async t => {
  configure(t, "stub");
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected Notion request"));
  await assert.rejects(addCardImage("task", { ...png, data: new Uint8Array() }), /empty/);
  await assert.rejects(addCardImage("task", { ...png, type: "text/plain" }), /Choose a PNG/);
  await assert.rejects(addCardImage("task", { ...png, data: new Uint8Array(IMAGE_MAX_BYTES + 1) }), /20 MB/);
  await assert.rejects(getCardImages(""), /No card id/);
  await assert.rejects(getCardImages("app:42"), /Only task or agent cards/);
  await assert.rejects(addCardImage("app:42", png), /Only task or agent cards/);
  await assert.rejects(deleteCardImage("app:42", "image"), /Only task or agent cards/);
  await assert.rejects(deleteCardImage("task", ""), /No image id/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Notion images persist as blocks, using multipart upload and paginated reads", async t => {
  configure(t, "stub");
  const taskSource = "YOUR_TASKS_DATA_SOURCE_ID";
  const pageId = "test-page";
  const childrenPath = `/v1/blocks/${pageId}/children`;
  const old = { id: "old", url: "https://example.com/old%20image.png?expires=now", name: "old image.png" };
  const saved = { id: "saved-image", url: "https://example.com/signed.png", name: png.name, createdAt: "2026-01-01T10:00:00.000Z" };
  let uploaded = false;
  let attached = false;
  const deleted = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = new URL(url);
    assert.equal(request.origin, "https://api.notion.com");
    assert.equal(init.headers.authorization, "Bearer stub");
    assert.equal(init.headers["notion-version"], "2025-09-03");
    if (request.pathname === "/v1/pages" && init.method === "POST") {
      assert.equal(JSON.parse(init.body).parent.data_source_id, taskSource);
      return Response.json({ id: pageId });
    }
    if (request.pathname === `/v1/pages/${pageId}` && init.method === "GET") {
      return Response.json({ id: pageId, parent: { data_source_id: taskSource } });
    }
    if (request.pathname === "/v1/pages/foreign-page") {
      return Response.json({ id: "foreign-page", parent: { data_source_id: "another-source" } });
    }
    if (request.pathname === "/v1/file_uploads" && init.method === "POST") {
      assert.deepEqual(JSON.parse(init.body), { mode: "single_part", filename: png.name, content_type: png.type });
      return Response.json({ id: "upload/id" });
    }
    if (request.pathname === "/v1/file_uploads/upload%2Fid/send" && init.method === "POST") {
      assert.equal(init.headers["content-type"], undefined);
      assert.ok(init.body instanceof FormData);
      const file = init.body.get("file");
      assert.equal(file.name, png.name);
      assert.equal(file.type, png.type);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png.data);
      uploaded = true;
      return Response.json({ status: "uploaded" });
    }
    if (request.pathname === childrenPath && init.method === "PATCH") {
      assert.equal(uploaded, true);
      assert.deepEqual(JSON.parse(init.body).children, [{
        object: "block", type: "image",
        image: { type: "file_upload", file_upload: { id: "upload/id" }, caption: [{ type: "text", text: { content: png.name } }] },
      }]);
      attached = true;
      return Response.json({});
    }
    if (request.pathname === childrenPath && init.method === "GET") {
      assert.equal(request.searchParams.get("page_size"), "100");
      if (request.searchParams.has("start_cursor")) {
        assert.equal(request.searchParams.get("start_cursor"), "cursor/+");
        const results = attached ? [{
          id: saved.id, type: "image", created_time: saved.createdAt, image: { file: { url: saved.url }, caption: [{ plain_text: saved.name }] },
        }] : [];
        return Response.json({ results, has_more: false, next_cursor: null });
      }
      return Response.json({
        results: [
          { id: old.id, type: "image", image: { external: { url: old.url } } },
          { id: "archived", type: "image", archived: true, image: { external: { url: old.url } } },
          { id: "trashed", type: "image", in_trash: true, image: { external: { url: old.url } } },
          { id: "paragraph", type: "paragraph" },
        ],
        has_more: true, next_cursor: "cursor/+",
      });
    }
    if (request.pathname === `/v1/blocks/${saved.id}` && init.method === "DELETE") {
      deleted.push(saved.id);
      attached = false;
      return Response.json({ in_trash: true });
    }
    assert.fail(`Unexpected Notion request: ${init.method} ${url}`);
  });
  assert.equal(await createCard({ title: "With screenshot" }), pageId);
  assert.deepEqual(await getCardImages(pageId), [{ ...old, createdAt: undefined }]);
  const images = await addCardImage(pageId, png);
  assert.deepEqual(images[1], saved);
  assert.deepEqual(await getCardImages(pageId), images);
  await assert.rejects(deleteCardImage(pageId, "paragraph"), /No image found/);
  await assert.rejects(deleteCardImage("foreign-page", saved.id), /Not a board task/);
  assert.deepEqual(deleted, []);
  assert.deepEqual(await deleteCardImage(pageId, saved.id), images.slice(0, 1));
  assert.deepEqual(deleted, [saved.id]);
  assert.deepEqual(await getCardImages(pageId), images.slice(0, 1));
});

test("a Notion upload error is reported and never appends a block", async t => {
  configure(t, "stub");
  t.mock.method(globalThis, "fetch", (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/pages/task") return Response.json({ id: "task", parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" } });
    if (path === "/v1/file_uploads") return Response.json({ id: "upload" });
    if (path === "/v1/file_uploads/upload/send") return Response.json({ message: "Upload failed" }, { status: 400 });
    assert.fail(`Unexpected Notion request: ${init.method} ${path}`);
  });
  await assert.rejects(addCardImage("task", png), /Notion 400: Upload failed/);
});
