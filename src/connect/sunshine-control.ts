import { CONTROL_TOKEN } from "../config.js";

const CONTROL_PORT_INTERNAL = 48080;
const PAIR_REQUEST_TIMEOUT_MS = 15_000;

export interface PairSubmitResult {
  status: string;
  detail?: unknown;
}

export function mapControlPort(ports: Record<string, number>): number {
  return ports[String(CONTROL_PORT_INTERNAL)] ?? CONTROL_PORT_INTERNAL;
}

/** Relay a client-generated PIN to the container's remote pairing API. */
export async function submitPin(
  host: string,
  ports: Record<string, number>,
  pin: string,
): Promise<PairSubmitResult> {
  if (!CONTROL_TOKEN) {
    throw new Error("CONTROL_TOKEN is not configured");
  }

  const controlPort = mapControlPort(ports);
  const url = `http://${host}:${controlPort}/pair`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAIR_REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CONTROL_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pin }),
      signal: controller.signal,
    });

    const text = await res.text();
    let body: PairSubmitResult;
    try {
      body = JSON.parse(text) as PairSubmitResult;
    } catch {
      throw new Error(`Container pair API returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }

    if (!res.ok) {
      const msg = typeof body === "object" && body && "error" in body
        ? String((body as { error: unknown }).error)
        : text.slice(0, 200);
      throw new Error(`Container pair API HTTP ${res.status}: ${msg}`);
    }

    const status = body.status ?? "";
    if (status !== "paired" && status !== "submitted") {
      throw new Error(`Container pair API unexpected status: ${status || "(empty)"}`);
    }

    return body;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Container pair API timed out after ${PAIR_REQUEST_TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
