"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { imageFileError, type CardImage } from "@/lib/board-shared";

const endpoint = "/api/board/images";

async function readImages(res: Response): Promise<CardImage[]> {
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || res.statusText || "Image request failed");
  return json;
}

export async function uploadCardImage(id: string, file: File) {
  const body = new FormData();
  body.set("id", id);
  body.set("file", file);
  return readImages(await fetch(endpoint, { method: "POST", body }));
}

export function pastedImages(event: ClipboardEvent | React.ClipboardEvent): File[] {
  if (!event.clipboardData) return [];
  const target = event.target;
  if (target instanceof HTMLElement && (target.matches("input, textarea") || target.isContentEditable)
    && event.clipboardData.getData("text/plain")) return [];
  return Array.from(event.clipboardData.items).flatMap(item => {
    if (item.kind !== "file" || !item.type.startsWith("image/")) return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
}

export function ImagePicker({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="kimage-drop"
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        if (!disabled) onFiles(Array.from(event.dataTransfer.files));
      }}>
      <input ref={input} hidden type="file" accept="image/*" multiple disabled={disabled} onChange={event => {
        onFiles(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = "";
      }} />
      <button type="button" className="ghost" disabled={disabled} onClick={() => input.current?.click()}>Add image</button>
      <span>or paste or drop images here</span>
    </div>
  );
}

export function ImagePreview({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState<string>();
  if (failed === src) return <span className="kimage-unavailable" role="img" aria-label={`${name}: preview unavailable`}>Preview unavailable</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={name} draggable={false} onError={() => setFailed(src)} />;
}

export default function CardImages({ id, pasteEnabled }: { id: string; pasteEnabled: boolean }) {
  const [images, setImages] = useState<CardImage[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<CardImage | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const disabled = busy || (images === null && !loadError);

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        setImages(await readImages(await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, { cache: "no-store", signal: abort.signal })));
      } catch (err) {
        if (!abort.signal.aborted) setLoadError((err as Error).message);
      }
    }
    void load();
    return () => abort.abort();
  }, [id]);

  const upload = useCallback(async (files: File[]) => {
    if (!files.length || disabled) return;
    setBusy(true);
    const errors: string[] = [];
    for (const file of files) {
      try {
        const error = imageFileError(file.size, file.type);
        if (error) throw new Error(error);
        setImages(await uploadCardImage(id, file));
        setLoadError("");
      } catch (err) {
        errors.push(`${file.name}: ${(err as Error).message}`);
      }
    }
    setWriteError(errors.join("; "));
    setBusy(false);
  }, [disabled, id]);

  useEffect(() => {
    if (!pasteEnabled || disabled || selected) return;
    function onPaste(event: ClipboardEvent) {
      if (event.defaultPrevented) return;
      const files = pastedImages(event);
      if (!files.length) return;
      event.preventDefault();
      void upload(files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [pasteEnabled, disabled, selected, upload]);

  useEffect(() => {
    if (selected) dialog.current?.showModal();
  }, [selected]);

  async function remove(imageId: string) {
    if (!window.confirm("Delete this image?")) return;
    setBusy(true);
    setWriteError("");
    try {
      setImages(await readImages(await fetch(endpoint, {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, imageId }),
      })));
    } catch (err) {
      setWriteError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kimages" aria-label="Images">
      <h4>Images</h4>
      {images === null && !loadError && <p className="kimage-status" role="status">Loading images…</p>}
      {loadError && <p className="kimage-error" role="alert">{loadError}</p>}
      {!!images?.length && <ul className="kimage-grid">
        {images.map(image => <li key={image.id}>
          <button type="button" className="kimage-thumb" onClick={() => setSelected(image)} aria-label={`View ${image.name}`} title={image.name}>
            <ImagePreview src={image.url} name={image.name} />
          </button>
          <button type="button" className="ghost danger kimage-remove" disabled={busy} onClick={() => remove(image.id)} aria-label={`Remove ${image.name}`} title="Remove image">×</button>
        </li>)}
      </ul>}
      <ImagePicker disabled={disabled} onFiles={upload} />
      {busy && <p className="kimage-status" role="status">Saving images…</p>}
      {writeError && <p className="kimage-error" role="alert">{writeError}</p>}
      {selected && <dialog className="kimage-dialog" ref={dialog} onClose={() => setSelected(null)} aria-label={selected.name}>
        <div className="kimage-dialog-header">
          <strong>{selected.name}</strong>
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>Close</button>
        </div>
        <ImagePreview src={selected.url} name={selected.name} />
      </dialog>}
    </section>
  );
}
