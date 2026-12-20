/**
 * LoveGram WebSocket Server
 * Stability Update v2.1
 */

import { WebSocketServer, WebSocket } from "ws";

import {
  getSession,
  setUserStatus,
  findUserById
} from "./auth.js";

import {
  getMembers,
  isMember
} from "./store.js";

const HEARTBEAT_INTERVAL = 30000;

const sockets = new Map();

const presenceTasks = new Map();

function logWsError(operation, error) {
  console.error(
    "[LoveGram WS]",
    operation,
    error?.code || error?.name || "Unknown error"
  );
}

function isOpen(ws) {
  return Boolean(
    ws &&
    ws.readyState === WebSocket.OPEN
  );
}

function terminateSocket(ws) {
  if (!ws) return;

  try {
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  } catch (error) {
    logWsError("terminate", error);
  }
}

function closeSocket(ws, code, reason) {
  if (!isOpen(ws)) return;

  try {
    ws.close(code, reason);
  } catch {
    terminateSocket(ws);
  }
}

function send(ws, payload) {
  if (!isOpen(ws)) return false;

  let encoded;

  try {
    encoded = JSON.stringify(payload);
  } catch (error) {
    logWsError("serialize", error);
    return false;
  }

  try {
    ws.send(encoded, error => {
      if (error) {
        logWsError("send", error);
        terminateSocket(ws);
      }
    });

    return true;
  } catch (error) {
    logWsError("send", error);
    terminateSocket(ws);

    return false;
  }
}

export function sendToUser(userId, payload) {
  const set = sockets.get(userId);

  if (!set || !set.size) return;

  for (const ws of set) {
    send(ws, payload);
  }
}

export async function broadcastToConversation(
  conversationId,
  payload,
  { excludeUserId } = {}
) {
  const members = await getMembers(conversationId);

  for (const member of members) {
    if (
      excludeUserId != null &&
      String(member.user_id) === String(excludeUserId)
    ) {
      continue;
    }

    sendToUser(member.user_id, payload);
  }
}

export function isOnline(userId) {
  const set = sockets.get(userId);

  if (!set) return false;

  for (const ws of set) {
    if (isOpen(ws)) return true;
  }

  return false;
}

async function broadcastPresence(userId, status) {
  const user = await findUserById(userId);

  const expectedOnline = status === "online";

  if (isOnline(userId) !== expectedOnline) {
    return;
  }

  const payload = {
    type: "presence",
    userId,
    status,
    lastSeen: user?.last_seen || null
  };

  // Preserve the existing presence audience.
  for (const set of sockets.values()) {
    for (const ws of set) {
      send(ws, payload);
    }
  }
}

function queuePresenceUpdate(userId) {
  const previous =
    presenceTasks.get(userId) || Promise.resolve();

  const task = previous
    .catch(() => {})
    .then(async () => {
      const online = isOnline(userId);
      const status = online ? "online" : "offline";

      await setUserStatus(userId, status);

      // A new connection may have appeared while saving.
      if (isOnline(userId) !== online) {
        return;
      }

      await broadcastPresence(userId, status);
    })
    .catch(error => {
      logWsError("presence", error);
    });

  presenceTasks.set(userId, task);

  task.then(() => {
    if (presenceTasks.get(userId) === task) {
      presenceTasks.delete(userId);
    }
  });

  return task;
}

function registerSocket(ws, userId) {
  let set = sockets.get(userId);

  if (!set) {
    set = new Set();
    sockets.set(userId, set);
  }

  const wasOnline = isOnline(userId);

  set.add(ws);
  ws.userId = userId;

  if (!wasOnline) {
    queuePresenceUpdate(userId);
  }
}

function unregisterSocket(ws, userId) {
  const set = sockets.get(userId);

  if (!set) return;

  if (!set.delete(ws)) return;

  if (set.size === 0) {
    sockets.delete(userId);
    queuePresenceUpdate(userId);
  }
}

async function handleMessage(ws, userId, raw) {
  if (!isOpen(ws)) return;

  let message;

  try {
    message = JSON.parse(raw.toString());
  } catch {
    return;
  }

  if (
    !message ||
    typeof message.type !== "string"
  ) {
    return;
  }

  if (message.type === "ping") {
    send(ws, { type: "pong" });
    return;
  }

  if (message.type === "typing") {
    const { conversationId, isTyping } = message;

    if (!conversationId) return;

    const allowed = await isMember(
      conversationId,
      userId
    );

    if (!allowed || !isOpen(ws)) return;

    await broadcastToConversation(
      conversationId,
      {
        type: "typing",
        conversationId,
        userId,
        isTyping: Boolean(isTyping)
      },
      {
        excludeUserId: userId
      }
    );
  }
}

function startHeartbeat(wss) {
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!isOpen(ws)) continue;

      if (ws.lovegramAlive === false) {
        terminateSocket(ws);
        continue;
      }

      ws.lovegramAlive = false;

      try {
        ws.ping();
      } catch (error) {
        logWsError("heartbeat", error);
        terminateSocket(ws);
      }
    }
  }, HEARTBEAT_INTERVAL);

  timer.unref?.();

  wss.once("close", () => {
    clearInterval(timer);
  });

  return timer;
}

async function authorizeSocket(ws, req, connection) {
  let session;

  try {
    const url = new URL(
      req.url,
      "http://localhost"
    );

    const token = url.searchParams.get("token");

    if (!token) {
      closeSocket(ws, 4001, "unauthorized");
      return;
    }

    session = await getSession(token);

  } catch (error) {
    logWsError("session", error);

    closeSocket(
      ws,
      1011,
      "temporary server error"
    );

    return;
  }

  if (connection.closed || !isOpen(ws)) {
    return;
  }

  if (!session || session.user_id == null) {
    closeSocket(ws, 4001, "unauthorized");
    return;
  }

  const userId = session.user_id;

  connection.userId = userId;
  connection.registered = true;

  registerSocket(ws, userId);

  if (connection.closed || !isOpen(ws)) {
    return;
  }

  ws.on("message", raw => {
    handleMessage(ws, userId, raw)
      .catch(error => {
        logWsError("message", error);
      });
  });

  send(ws, {
    type: "connected",
    userId
  });
}

export function attachWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws"
  });

  startHeartbeat(wss);

  wss.on("connection", (ws, req) => {
    const connection = {
      userId: null,
      registered: false,
      closed: false
    };

    ws.lovegramAlive = true;

    ws.on("pong", () => {
      ws.lovegramAlive = true;
    });

    ws.on("error", error => {
      logWsError("socket", error);
      terminateSocket(ws);
    });

    ws.once("close", () => {
      connection.closed = true;

      if (connection.registered) {
        connection.registered = false;

        unregisterSocket(
          ws,
          connection.userId
        );
      }
    });

    authorizeSocket(ws, req, connection)
      .catch(error => {
        logWsError("connection", error);

        closeSocket(
          ws,
          1011,
          "temporary server error"
        );
      });
  });

  return wss;
}
