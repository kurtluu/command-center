export const resultMarkdown = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();

export async function loadAgentResult(id: string, fallback: string | undefined, signal: AbortSignal): Promise<{ markdown: string } | { error: string }> {
  try {
    const response = await fetch(`/api/board/result?id=${encodeURIComponent(id)}`, { signal });
    if (response.ok) {
      const { text } = await response.json();
      const markdown = typeof text === "string" ? resultMarkdown(text) : "";
      if (markdown) return { markdown };
    } else if (response.status !== 404) {
      throw new Error("Could not load the saved result");
    }
    return fallback ? { markdown: fallback } : { error: "No result is available for this card." };
  } catch {
    return fallback ? { markdown: fallback } : { error: "Could not load the result. Close and reopen to try again." };
  }
}
