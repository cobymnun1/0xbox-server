# Connect API — client integration

The Connect API orchestrates automated Sunshine container pairing. PIN generation
and the Moonlight crypto handshake run on the **web client**; the server relays
the PIN to the container and returns the final `auto.html` redirect URL.

Base URL: `http://<0xbox-server-host>:<PORT>` (default port 3000).

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/connect` | Long-held NDJSON stream — host, then wait for PIN, then complete URL |
| `GET` | `/connect/:id` | Session metadata (`host`, `ports`, `status`) |
| `GET` | `/mappings.json` | Internal→external port map |
| `GET` | `/connection.json` | `{ host, ports }` for the active lease |
| `GET` | `/health` | Health check |

## `POST /connect` protocol

**Content-Type:** `application/x-ndjson` (request and response)

The client opens a single outbound `POST` with a **duplex** request body stream
(`fetch(url, { method: 'POST', duplex: 'half', body: ReadableStream })`).

### Server → client (response stream, held open)

**Line 1** — sent immediately:

```json
{"phase":"host","id":"<uuid>","host":"<ingress-ipv4>","ports":{"47989":12345,"48080":12350}}
```

**Line 2** — after PIN relay succeeds:

```json
{"phase":"complete","url":"http://localhost:3001/auto.html?id=<uuid>"}
```

**On error:**

```json
{"phase":"error","error":"..."}
```

### Client → server (request body stream)

**Optional ready marker:**

```json
{"phase":"ready"}
```

**PIN submission** (from client-side `PairingClient`):

```json
{"phase":"pin","id":"<uuid>","pin":"7506"}
```

The `id` must match the server-assigned session id from the `host` line. The
`pin` must be exactly 4 digits.

## Recommended client flow

1. Open duplex `POST ${CONNECT_API}/connect`.
2. Read the `phase:host` line; load `ports` into the port-map module.
3. Start `PairingClient.pair()` against `host`. When `onPin` fires, write the
   `phase:pin` line to the request stream.
4. Read the `phase:complete` line.
5. Before navigating to `url`, stash pairing identity in `sessionStorage`:

```ts
sessionStorage.setItem(`pair:${id}`, JSON.stringify({
  uniqueId, certPem, privateKeyPem,
}))
```

6. Navigate to the returned `url` (`/auto.html?id=<id>`).

## `auto.html` follow-up (game-stream)

`auto.html` currently polls `pairing-api` for server-generated identity. With
client-side PIN generation, update it to:

1. Read `?id=` from the URL.
2. Load identity from `sessionStorage.getItem('pair:' + id)`.
3. Optionally call `GET /connect/:id` for `host` and `ports` (or use values
   cached during the connect flow).
4. Start streaming with `prePairedIdentity` — skip `pair()` in `SessionManager`.

## Example (Node test client)

```ts
import { Readable } from 'node:stream'

const CONNECT_API = 'http://localhost:3000'

async function testConnect(pin: string) {
  let sessionId = ''
  const lines: string[] = []

  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"phase":"ready"}\n'))
      // PIN line is enqueued after host line is received (see response handler).
      ;(globalThis as any).__enqueuePin = (id: string) => {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({ phase: 'pin', id, pin }) + '\n',
          ),
        )
        controller.close()
      }
    },
  })

  const res = await fetch(`${CONNECT_API}/connect`, {
    method: 'POST',
    // @ts-expect-error duplex required for streaming request body
    duplex: 'half',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body,
  })

  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let idx: number
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = JSON.parse(buf.slice(0, idx))
      buf = buf.slice(idx + 1)
      if (line.phase === 'host') {
        sessionId = line.id
        ;(globalThis as any).__enqueuePin(sessionId)
      }
      lines.push(line)
    }
  }
  return lines
}
```

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `CONTROL_TOKEN` | *(required)* | Bearer token for container `POST :48080/pair` |
| `PORT` | `3000` | HTTP server port |
| `AUTO_HTML_BASE_URL` | `http://localhost:3001` | Base URL in the `complete` response |
| `CONNECT_PIN_TIMEOUT_MS` | `120000` | Max wait for client PIN line |
