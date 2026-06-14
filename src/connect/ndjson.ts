import type { Readable } from "node:stream";
import { Readable as NodeReadable } from "node:stream";

export type NdjsonLine = Record<string, unknown>;

/** Read newline-delimited JSON lines from a Web ReadableStream or Node stream. */
export async function* readNdjsonLines(
  source: ReadableStream<Uint8Array> | Readable | null | undefined,
): AsyncGenerator<NdjsonLine> {
  if (!source) return;

  const reader =
    source instanceof NodeReadable
      ? NodeReadable.toWeb(source).getReader()
      : source.getReader();

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (!line) continue;
        yield JSON.parse(line) as NdjsonLine;
      }
    }

    const trailing = buffer.trim();
    if (trailing) {
      yield JSON.parse(trailing) as NdjsonLine;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Wait for the first NDJSON line matching `predicate`, with a timeout. */
export async function readNdjsonLineUntil(
  source: ReadableStream<Uint8Array> | Readable | null | undefined,
  predicate: (line: NdjsonLine) => boolean,
  timeoutMs: number,
): Promise<NdjsonLine> {
  const deadline = Date.now() + timeoutMs;

  const race = (async () => {
    for await (const line of readNdjsonLines(source)) {
      if (predicate(line)) return line;
    }
    throw new Error("Request stream ended before expected message");
  })();

  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for client message`));
    }, Math.max(0, deadline - Date.now()));
  });

  try {
    return await Promise.race([race, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

export function encodeNdjsonLine(obj: object): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(obj)}\n`);
}
