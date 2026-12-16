import { useEffect, useId, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { loadAgentResult } from "@/lib/agent-result";
import type { Card } from "@/lib/board-shared";

export function AgentMarkdown({ markdown }: { markdown: string }) {
  return (
    <article className="result-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
        a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
      }}>{markdown}</Markdown>
    </article>
  );
}

export default function AgentResultDialog({ card, sample, onClose }: { card: Card; sample: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [result, setResult] = useState<{ markdown: string } | { error: string } | null>(
    sample && card.result ? { markdown: card.result } : null,
  );

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (sample) return;
    const controller = new AbortController();
    loadAgentResult(card.id, card.result, controller.signal).then(result => {
      if (!controller.signal.aborted) setResult(result);
    });
    return () => controller.abort();
  }, [card, sample]);

  return (
    <dialog ref={dialog} className="result-dialog" aria-labelledby={titleId} onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <header className="result-header">
        <div>
          <div className="result-label">Agent result{card.agent ? ` · ${card.agent}` : ""}</div>
          <h2 id={titleId}>{card.title}</h2>
        </div>
        <form method="dialog"><button className="ghost">Close</button></form>
      </header>
      <div className="result-body">
        {result && "markdown" in result ? (
          <AgentMarkdown markdown={result.markdown} />
        ) : <p role="status">{result?.error ?? (sample ? "No result is available for this card." : "Loading result…")}</p>}
      </div>
    </dialog>
  );
}
