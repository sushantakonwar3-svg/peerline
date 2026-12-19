import { DurableObject } from "cloudflare:workers";

const MAX_PEERS = 16;
const MAX_SIGNAL_BYTES = 64 * 1024;

interface Env {
  ROOMS: DurableObjectNamespace<ChatRoom>;
  ASSETS: Fetcher;
}

interface Peer {
  id: string;
  name: string;
}

interface ClientSignal {
  type: "offer" | "answer" | "ice";
  to: string;
  payload: Record<string, unknown>;
}

interface ErrorMessage {
  type: "error";
  message: string;
}

function cleanRoom(value: string | null): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 40);
}

function cleanName(value: string | null): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
}

function readPeer(socket: WebSocket): Peer | null {
  const attachment: unknown = socket.deserializeAttachment();
  if (!attachment || typeof attachment !== "object") return null;

  const candidate = attachment as Record<string, unknown>;
  if (typeof candidate.id !== "string" || typeof candidate.name !== "string") {
    return null;
  }

  return { id: candidate.id, name: candidate.name };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSignal(raw: string): ClientSignal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;

  const { type, to, payload } = parsed;
  if (type !== "offer" && type !== "answer" && type !== "ice") return null;
  if (typeof to !== "string" || to.length > 64) return null;
  if (!isRecord(payload)) return null;

  if (type === "offer" || type === "answer") {
    if (typeof payload.sdp !== "string" || payload.sdp.length > 60_000) {
      return null;
    }
  }

  if (type === "ice") {
    if (typeof payload.candidate !== "string" || payload.candidate.length > 8_000) {
      return null;
    }
  }

  return { type, to, payload };
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/ws") {
      if (request.method !== "GET") {
        return new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "GET" },
        });
      }

      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected a WebSocket upgrade", { status: 426 });
      }

      const room = cleanRoom(url.searchParams.get("room"));
      const name = cleanName(url.searchParams.get("name"));

      if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(room)) {
        return new Response("Invalid room code", { status: 400 });
      }

      if (!name) {
        return new Response("A display name is required", { status: 400 });
      }

      const id = env.ROOMS.idFromName(room);
      return env.ROOMS.get(id).fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

export class ChatRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const name = cleanName(url.searchParams.get("name")) || "Guest";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    this.ctx.acceptWebSocket(server);

    if (this.ctx.getWebSockets().length > MAX_PEERS) {
      const error: ErrorMessage = {
        type: "error",
        message: `This room is full. It holds ${MAX_PEERS} people.`,
      };
      server.send(JSON.stringify(error));
      server.close(1013, "Room is full");
      return new Response(null, { status: 101, webSocket: client });
    }

    const self: Peer = {
      id: crypto.randomUUID(),
      name,
    };
    server.serializeAttachment(self);

    const peers = this.peerList(server);
    server.send(JSON.stringify({ type: "welcome", self, peers }));
    this.broadcast({ type: "peer-joined", peer: self }, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string" || message.length > MAX_SIGNAL_BYTES) {
      return;
    }

    const sender = readPeer(socket);
    if (!sender) return;

    const signal = parseSignal(message);
    if (!signal || signal.to === sender.id) return;

    const target = this.ctx
      .getWebSockets()
      .find((candidate) => readPeer(candidate)?.id === signal.to);

    if (!target) return;

    target.send(
      JSON.stringify({
        type: signal.type,
        from: sender.id,
        fromName: sender.name,
        payload: signal.payload,
      }),
    );
  }

  webSocketClose(socket: WebSocket): void {
    const peer = readPeer(socket);
    if (!peer) return;

    this.broadcast(
      { type: "peer-left", peer: { id: peer.id, name: peer.name } },
      socket,
    );
  }

  private peerList(except?: WebSocket): Peer[] {
    const peers: Peer[] = [];

    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue;
      const peer = readPeer(socket);
      if (peer) peers.push(peer);
    }

    return peers;
  }

  private broadcast(message: unknown, except?: WebSocket): void {
    const encoded = JSON.stringify(message);

    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue;

      try {
        if (socket.readyState === 1) socket.send(encoded);
      } catch {
        // A peer can close while the room is fanning out a message.
      }
    }
  }
}
