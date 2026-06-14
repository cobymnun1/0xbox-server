import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  AUTO_HTML_BASE_URL,
  CONNECT_PIN_TIMEOUT_MS,
  CONTROL_TOKEN,
  PORT,
} from "../config.js";
import { encodeNdjsonLine, readNdjsonLineUntil } from "./ndjson.js";
import {
  createSession,
  getSession,
  markSessionFailed,
  markSessionPaired,
  sweepSessions,
} from "./session.js";
import { submitPin } from "./sunshine-control.js";

export interface DeployState {
  host: string;
  ports: Record<string, number>;
}

function isPinMessage(line: Record<string, unknown>): boolean {
  return line.phase === "pin" && typeof line.id === "string" && typeof line.pin === "string";
}

export function createConnectApp(deployState: DeployState): Hono {
  const app = new Hono();

  app.use("*", cors());

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/mappings.json", (c) => c.json(deployState.ports));

  app.get("/connection.json", (c) =>
    c.json({ host: deployState.host, ports: deployState.ports }),
  );

  app.get("/connect/:id", (c) => {
    sweepSessions();
    const session = getSession(c.req.param("id"));
    if (!session) return c.json({ error: "Not found" }, 404);
    return c.json({
      id: session.id,
      host: session.host,
      ports: session.ports,
      status: session.status,
      error: session.error,
    });
  });

  app.post("/connect", async (c) => {
    if (!CONTROL_TOKEN) {
      return c.json({ error: "CONTROL_TOKEN is not configured" }, 503);
    }

    sweepSessions();
    const session = createSession(deployState.host, deployState.ports);

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const writeLine = (obj: object) => {
          controller.enqueue(encodeNdjsonLine(obj));
        };

        try {
          writeLine({
            phase: "host",
            id: session.id,
            host: session.host,
            ports: session.ports,
          });

          const pinMsg = await readNdjsonLineUntil(
            c.req.raw.body,
            isPinMessage,
            CONNECT_PIN_TIMEOUT_MS,
          );

          const pinId = pinMsg.id as string;
          const pin = pinMsg.pin as string;

          if (pinId !== session.id) {
            throw new Error("Session id mismatch");
          }
          if (!/^\d{4}$/.test(pin)) {
            throw new Error("PIN must be exactly 4 digits");
          }

          console.log(`[connect ${session.id}] relaying PIN to ${session.host}`);
          await submitPin(session.host, session.ports, pin);
          markSessionPaired(session.id);

          const url = `${AUTO_HTML_BASE_URL}/auto.html?id=${session.id}`;
          console.log(`[connect ${session.id}] paired — redirect URL: ${url}`);

          writeLine({ phase: "complete", url });
          controller.close();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          markSessionFailed(session.id, message);
          console.warn(`[connect ${session.id}] failed: ${message}`);
          writeLine({ phase: "error", error: message });
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
      },
    });
  });

  return app;
}

export function startConnectServer(deployState: DeployState): void {
  if (!CONTROL_TOKEN) {
    console.warn(
      "[connect] WARNING: CONTROL_TOKEN is unset — POST /connect will return 503 until configured",
    );
  }

  const app = createConnectApp(deployState);
  serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, () => {
    console.log(`\nConnect API listening on http://0.0.0.0:${PORT}/connect`);
    console.log(`Mappings at http://0.0.0.0:${PORT}/mappings.json`);
    console.log(`Connection info at http://0.0.0.0:${PORT}/connection.json`);
    console.log("Press Ctrl+C to close deployment and exit.");
  });
}
