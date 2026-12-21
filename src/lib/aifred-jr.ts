const missingConfig = "Aifred Jr (Orca) isn't configured. Set ORCA_AIFRED_JR_WEBHOOK_URL on the server.";

function webhookUrl(): URL | null {
  const value = process.env.ORCA_AIFRED_JR_WEBHOOK_URL?.trim() ?? "";
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" && !url.username && !url.password ? url : null;
}

export function aifredJrRunEnabled(): boolean {
  return webhookUrl() !== null;
}

export function assertAifredJrConfigured(): void {
  if (!aifredJrRunEnabled()) throw new Error(missingConfig);
}

export function isOrcaCallId(value: unknown): value is string {
  return typeof value === "string" && /^call_[A-Za-z0-9]{20}$/.test(value);
}

export async function dispatchToAifredJr(payload: { cardId: string; request: string; prMarker: string }) {
  const url = webhookUrl();
  if (!url) throw new Error(missingConfig);
  const key = process.env.ORCA_AIFRED_JR_WEBHOOK_KEY?.trim();
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
      redirect: "manual",
    });
  } catch {
    throw new Error("Couldn't reach the Aifred Jr webhook or confirm delivery. Check Orca before retrying.");
  }
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Aifred Jr webhook returned HTTP ${response.status}. Check the webhook in Orca.`);
  }
  const reply = await response.json().catch(() => null) as { callId?: unknown; status?: unknown } | null;
  const { callId, status } = reply ?? {};
  if (!isOrcaCallId(callId) || callId === key || (status !== "queued" && status !== "duplicate" && status !== "ignored" && status !== "paused")) {
    throw new Error("Orca returned an invalid webhook receipt. Check Orca before retrying.");
  }
  return { callId, status } as const;
}
