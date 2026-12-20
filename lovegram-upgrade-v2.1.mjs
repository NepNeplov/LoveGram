import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import vm from "node:vm";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const SOURCE = path.join(ROOT, "ws.js");

const BACKUP_DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.1"
);

const BACKUP = path.join(
  BACKUP_DIR,
  "ws.original.js"
);

const MANIFEST = path.join(
  BACKUP_DIR,
  "manifest.json"
);

const mode = process.argv[2] || "--install";

function log(value = "") {
  console.log(value);
}

function hash(value) {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("hex");
}

function stop(message) {
  throw new Error(message);
}

function syntaxCheck(code) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--check"],
    {
      input: code,
      encoding: "utf8"
    }
  );

  if (result.error || result.status !== 0) {
    stop(
      result.stderr ||
      result.error?.message ||
      "Ошибка синтаксиса"
    );
  }
}

function replaceFile(content, expectedHash) {
  const temporary = path.join(
    ROOT,
    ".ws-v21-" + crypto.randomUUID() + ".tmp"
  );

  try {
    fs.writeFileSync(temporary, content, {
      flag: "wx"
    });

    if (hash(fs.readFileSync(temporary)) !== hash(content)) {
      stop("Временный файл не прошёл проверку.");
    }

    if (hash(fs.readFileSync(SOURCE)) !== expectedHash) {
      stop("Исходный ws.js изменился. Операция отменена.");
    }

    fs.renameSync(temporary, SOURCE);
  } finally {
    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}

const improvedCode = String.raw`/**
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
`;

async function runTests(code) {
  log("");
  log("Запуск локальных тестов ws.js...");
  log("");

  let heartbeat = null;
  let timerCleared = false;

  let sessionProvider = async () => ({
    user_id: "user-1"
  });

  const statuses = [];

  const servers = [];

  class FakeServer extends EventEmitter {
    constructor() {
      super();
      this.clients = new Set();
      servers.push(this);
    }
  }

  class FakeSocket extends EventEmitter {
    constructor() {
      super();

      this.readyState = 1;
      this.sent = [];
      this.pings = 0;
      this.closeCode = null;
    }

    send(data, callback) {
      this.sent.push(JSON.parse(data));
      callback?.();
    }

    ping() {
      this.pings++;
    }

    close(code = 1000) {
      if (this.readyState === 3) return;

      this.closeCode = code;
      this.readyState = 3;
      this.emit("close");
    }

    terminate() {
      this.close(1006);
    }
  }

  const context = vm.createContext({
    URL,

    WebSocketServer: FakeServer,

    WebSocket: {
      OPEN: 1,
      CLOSED: 3
    },

    console: {
      error() {},
      log() {}
    },

    getSession: token => sessionProvider(token),

    setUserStatus: async (id, status) => {
      statuses.push({ id, status });
    },

    findUserById: async () => ({
      last_seen: 123
    }),

    getMembers: async () => [
      { user_id: "user-1" },
      { user_id: "user-2" }
    ],

    isMember: async () => true,

    setInterval: fn => {
      heartbeat = fn;

      return {
        unref() {}
      };
    },

    clearInterval: () => {
      timerCleared = true;
    }
  });

  const testCode = code
    .replace(
      /import\s*\{[^}]*\}\s*from\s*["'][^"']+["'];/g,
      ""
    )
    .replace(/\bexport\s+/g, "");

  vm.runInContext(
    testCode +
    "\nglobalThis.api = {" +
    "attachWebSocketServer, sendToUser, " +
    "broadcastToConversation, isOnline" +
    "};",
    context,
    { timeout: 2000 }
  );

  const api = context.api;

  const server = api.attachWebSocketServer({});

  function flush() {
    return new Promise(resolve => setImmediate(resolve));
  }

  async function createSocket() {
    const ws = new FakeSocket();

    server.clients.add(ws);

    ws.once("close", () => {
      server.clients.delete(ws);
    });

    server.emit("connection", ws, {
      url: "/ws?token=local-test"
    });

    await flush();

    return ws;
  }

  let passed = 0;

  function pass(label) {
    passed++;
    log("PASS: " + label);
  }

  const first = await createSocket();

  assert.equal(api.isOnline("user-1"), true);

  assert.ok(
    first.sent.some(m => m.type === "connected")
  );

  pass("Подключение пользователя");

  assert.equal(
    statuses.at(-1).status,
    "online"
  );

  pass("Установка онлайн-статуса");

  first.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "ping" }))
  );

  await flush();

  assert.ok(
    first.sent.some(m => m.type === "pong")
  );

  pass("Поддержка клиентского Ping/Pong");

  const second = await createSocket();

  first.close();

  await flush();

  assert.equal(api.isOnline("user-1"), true);

  assert.equal(statuses.at(-1).status, "online");

  pass("Поддержка нескольких вкладок");

  const before = second.sent.length;

  api.sendToUser("user-1", {
    type: "message:new"
  });

  assert.equal(second.sent.length, before + 1);

  pass("Доставка сообщений активному соединению");

  second.emit(
    "message",
    Buffer.from("invalid-json")
  );

  await flush();

  assert.equal(second.readyState, 1);

  pass("Обработка некорректного JSON");

  heartbeat();

  assert.equal(second.pings, 1);

  second.emit("pong");

  heartbeat();

  assert.equal(second.readyState, 1);

  pass("Серверная проверка Ping/Pong");

  heartbeat();

  await flush();

  assert.equal(second.readyState, 3);

  pass("Удаление зависшего соединения");

  assert.equal(api.isOnline("user-1"), false);

  assert.equal(statuses.at(-1).status, "offline");

  pass("Корректный офлайн-статус");

  sessionProvider = async () => null;

  const unauthorized = await createSocket();

  assert.equal(unauthorized.closeCode, 4001);

  pass("Обработка недействительной сессии");

  sessionProvider = async () => {
    throw new Error("Test storage error");
  };

  const temporaryError = await createSocket();

  assert.equal(temporaryError.closeCode, 1011);

  pass("Разделение серверных ошибок и авторизации");

  let resolveSession;

  sessionProvider = () => new Promise(resolve => {
    resolveSession = resolve;
  });

  const earlyClose = await createSocket();

  earlyClose.close();

  resolveSession({ user_id: "user-3" });

  await flush();

  assert.equal(api.isOnline("user-3"), false);

  pass("Отключение во время асинхронной проверки");

  sessionProvider = async () => ({
    user_id: "user-1"
  });

  const reconnectA = await createSocket();

  reconnectA.close();

  const reconnectB = await createSocket();

  await flush();

  assert.equal(api.isOnline("user-1"), true);

  assert.equal(statuses.at(-1).status, "online");

  pass("Быстрое повторное подключение");

  sessionProvider = async () => ({
    user_id: "user-2"
  });

  const otherUser = await createSocket();

  reconnectB.emit(
    "message",
    Buffer.from(JSON.stringify({
      type: "typing",
      conversationId: "chat-1",
      isTyping: true
    }))
  );

  await flush();

  assert.ok(
    otherUser.sent.some(
      message =>
        message.type === "typing" &&
        message.userId === "user-1"
    )
  );

  pass("Доставка индикатора печати");

  assert.ok(
    !reconnectB.sent.some(
      message => message.type === "typing"
    )
  );

  pass("Исключение отправителя индикатора");

  reconnectB.close();
  otherUser.close();

  await flush();

  server.emit("close");

  assert.equal(timerCleared, true);

  pass("Очистка серверного таймера");

  log("");
  log("Пройдено локальных тестов: " + passed);

  return passed;
}

function verifyOriginal(text) {
  const markers = [
    "WebSocketServer",
    "export function sendToUser(",
    "export async function broadcastToConversation(",
    "export function isOnline(",
    "export function attachWebSocketServer(",
    "async function broadcastPresence(",
    "const sockets = new Map()",
    'ws.on("message"',
    'ws.on("close"',
    "getSession(token)",
    "setUserStatus(",
    "isMember("
  ];

  for (const marker of markers) {
    if (!text.includes(marker)) {
      stop(
        "ws.js отличается от ожидаемой версии. " +
        "Не найдено: " + marker
      );
    }
  }

  const exportsFound = [
    ...text.matchAll(
      /export\s+(?:async\s+)?function\s+(\w+)/g
    )
  ].map(match => match[1]).sort();

  const expected = [
    "attachWebSocketServer",
    "broadcastToConversation",
    "isOnline",
    "sendToUser"
  ].sort();

  assert.deepEqual(
    exportsFound,
    expected,
    "В исходнике обнаружены другие экспорты."
  );

  if (text.length > 5200) {
    stop(
      "Размер ws.js больше ожидаемого. " +
      "Возможно, в нём есть дополнительные изменения."
    );
  }
}

async function install() {
  const original = fs.readFileSync(SOURCE);
  const text = original.toString("utf8");

  if (fs.existsSync(MANIFEST)) {
    const info = JSON.parse(
      fs.readFileSync(MANIFEST, "utf8")
    );

    if (hash(original) === info.improvedHash) {
      log("LOVEGRAM v2.1 уже установлен.");
      return;
    }

    if (hash(original) !== info.originalHash) {
      stop("ws.js изменён после предыдущей установки.");
    }
  }

  verifyOriginal(text);

  log("OK: исходная структура ws.js");
  log("Размер исходника: " + original.length + " байт");

  syntaxCheck(text);

  log("OK: синтаксис оригинального ws.js");

  const newline = text.includes("\r\n")
    ? "\r\n"
    : "\n";

  const candidate = improvedCode.replace(
    /\r?\n/g,
    newline
  );

  syntaxCheck(candidate);

  log("OK: синтаксис улучшенного ws.js");

  const wsModule = await import("ws");

  if (
    !wsModule.WebSocket ||
    !wsModule.WebSocketServer
  ) {
    stop("Установленная библиотека ws несовместима.");
  }

  log("OK: библиотека ws доступна");

  const testsPassed = await runTests(candidate);

  fs.mkdirSync(BACKUP_DIR, {
    recursive: true
  });

  if (!fs.existsSync(BACKUP)) {
    fs.writeFileSync(
      BACKUP,
      original,
      { flag: "wx" }
    );
  }

  if (hash(fs.readFileSync(BACKUP)) !== hash(original)) {
    stop("Резервная копия отличается от исходника.");
  }

  log("OK: резервная копия проверена");

  const manifest = {
    version: "2.1",
    created: new Date().toISOString(),
    file: "ws.js",
    originalHash: hash(original),
    improvedHash: hash(candidate),
    localTestsPassed: testsPassed
  };

  if (!fs.existsSync(MANIFEST)) {
    fs.writeFileSync(
      MANIFEST,
      JSON.stringify(manifest, null, 2),
      {
        encoding: "utf8",
        flag: "wx"
      }
    );
  } else {
    const existing = JSON.parse(
      fs.readFileSync(MANIFEST, "utf8")
    );

    if (
      existing.originalHash !== manifest.originalHash ||
      existing.improvedHash !== manifest.improvedHash
    ) {
      stop("Отчёт предыдущего обновления отличается.");
    }
  }

  replaceFile(candidate, hash(original));

  try {
    const installed = fs.readFileSync(SOURCE);

    if (hash(installed) !== hash(candidate)) {
      stop("Контрольная сумма не совпадает.");
    }

    syntaxCheck(installed.toString("utf8"));

    log("OK: установленный ws.js проверен");
  } catch (error) {
    const current = fs.readFileSync(SOURCE);

    if (hash(current) === hash(candidate)) {
      replaceFile(original, hash(candidate));

      log("Выполнен автоматический откат.");
    }

    throw error;
  }

  log("");
  log("============================================");
  log("       LOVEGRAM v2.1 УСТАНОВЛЕН");
  log("============================================");
  log("");
  log("Обновлён файл:");
  log(SOURCE);
  log("");
  log("Резервная копия:");
  log(BACKUP);
  log("");
  log("Локальных тестов пройдено: " + testsPassed);
  log("");
  log("Следующие команды:");
  log("npm run check");
  log("npm test");
  log("npm start");
  log("");
}

function rollback() {
  if (
    !fs.existsSync(MANIFEST) ||
    !fs.existsSync(BACKUP)
  ) {
    stop("Не найдена резервная копия v2.1.");
  }

  const info = JSON.parse(
    fs.readFileSync(MANIFEST, "utf8")
  );

  const backup = fs.readFileSync(BACKUP);
  const current = fs.readFileSync(SOURCE);

  if (hash(backup) !== info.originalHash) {
    stop("Резервная копия повреждена.");
  }

  if (hash(current) === info.originalHash) {
    log("Оригинальный ws.js уже установлен.");
    return;
  }

  if (hash(current) !== info.improvedHash) {
    stop(
      "ws.js был изменён после обновления. " +
      "Автоматический откат отменён."
    );
  }

  syntaxCheck(backup.toString("utf8"));

  replaceFile(backup, info.improvedHash);

  if (
    hash(fs.readFileSync(SOURCE)) !==
    info.originalHash
  ) {
    stop("Не удалось подтвердить откат.");
  }

  log("");
  log("ОТКАТ ВЫПОЛНЕН.");
  log("Оригинальный ws.js восстановлен.");
}

try {
  log("");
  log("============================================");
  log("       LOVEGRAM UPGRADE v2.1");
  log("       Server WebSocket Stability");
  log("============================================");
  log("");

  log("Node.js: " + process.version);
  log("Проект: " + ROOT);
  log("");

  for (const file of [
    "ws.js",
    "server.js",
    "auth.js",
    "store.js",
    "package.json"
  ]) {
    if (!fs.existsSync(path.join(ROOT, file))) {
      stop("Не найден файл: " + file);
    }
  }

  if (mode === "--rollback") {
    rollback();
  } else if (mode === "--install") {
    await install();
  } else {
    stop("Используй --install или --rollback.");
  }
} catch (error) {
  console.error("");
  console.error("ОБНОВЛЕНИЕ ОСТАНОВЛЕНО");
  console.error(error.message);

  if (error.code) {
    console.error("Код: " + error.code);
  }

  process.exitCode = 1;
}