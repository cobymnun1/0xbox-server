export type ConnectSessionStatus = "awaiting_pin" | "paired" | "failed";

export interface ConnectSession {
  id: string;
  host: string;
  ports: Record<string, number>;
  status: ConnectSessionStatus;
  error: string | null;
  createdAt: number;
}

const sessions = new Map<string, ConnectSession>();
const SESSION_TTL_MS = 60 * 60 * 1000;

export function sweepSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(id);
  }
}

export function createSession(host: string, ports: Record<string, number>): ConnectSession {
  const session: ConnectSession = {
    id: crypto.randomUUID(),
    host,
    ports,
    status: "awaiting_pin",
    error: null,
    createdAt: Date.now(),
  };
  sessions.set(session.id, session);
  return session;
}

export function getSession(id: string): ConnectSession | undefined {
  return sessions.get(id);
}

export function markSessionPaired(id: string): void {
  const session = sessions.get(id);
  if (session) session.status = "paired";
}

export function markSessionFailed(id: string, error: string): void {
  const session = sessions.get(id);
  if (session) {
    session.status = "failed";
    session.error = error;
  }
}
