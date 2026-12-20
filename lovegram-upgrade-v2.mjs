import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const SOURCE = path.join(
  ROOT,
  "public",
  "js",
  "socket.js"
);

const WORK = path.join(
  ROOT,
  "lovegram-upgrades",
  "v2"
);

const BACKUPS = path.join(ROOT, "lovegram-backups");

const OUTPUT = path.join(WORK, "socket.improved.js");
const MANIFEST = path.join(WORK, "manifest.json");

const timestamp = new Date()
  .toISOString()
  .replace(/[:.]/g, "-");

const mode = process.argv[2] || "--prepare";

function log(text = "") {
  console.log(text);
}

function stop(message) {
  throw new Error(message);
}

function sha256(value) {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("hex");
}

function checkSyntax(code, label) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--check"],
    {
      input: code,
      encoding: "utf8",
      maxBuffer: 1024 * 1024
    }
  );

  if (result.error || result.status !== 0) {
    stop(
      "Ошибка синтаксиса: " +
      label +
      "\n" +
      (result.stderr || result.error?.message || "")
    );
  }

  log("OK: синтаксис " + label);
}

function readManifest() {
  if (!fs.existsSync(MANIFEST)) {
    stop("Сначала запусти подготовку обновления.");
  }

  const data = JSON.parse(
    fs.readFileSync(MANIFEST, "utf8")
  );

  if (
    data.version !== "2.0" ||
    !/^socket-v2-[\dTZ-]+\.js$/.test(data.backup)
  ) {
    stop("Некорректный файл manifest.json.");
  }

  return data;
}

function replaceVerified(target, content, expectedHash) {
  const temp = target + ".v2-" + process.pid + ".tmp";

  try {
    fs.writeFileSync(temp, content, { flag: "wx" });

    if (
      sha256(fs.readFileSync(temp)) !== sha256(content)
    ) {
      stop("Не удалось проверить временный файл.");
    }

    if (
      sha256(fs.readFileSync(target)) !== expectedHash
    ) {
      stop("Исходный файл изменился. Операция отменена.");
    }

    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) {
      fs.unlinkSync(temp);
    }
  }
}

const improvedCode = String.raw`import { getSession } from "./api.js";

/**
 * LoveGram WebSocket client
 * Upgrade v2.0
 */

const listeners = new Map();

const INITIAL_RECONNECT_DELAY = 1000;
const MAX_RECONNECT_DELAY = 15000;
const AUTH_RECONNECT_DELAY = 60000;

const PING_INTERVAL = 25000;
const PONG_TIMEOUT = 15000;
const CONNECT_TIMEOUT = 20000;

let ws = null;
let currentToken = null;

let reconnectTimer = null;
let pingTimer = null;
let pongTimer = null;
let connectTimer = null;

let reconnectDelay = INITIAL_RECONNECT_DELAY;
let connectionGeneration = 0;
let reconnectAllowed = false;
let authRetryAfter = 0;

function reportListenerError(error) {
  console.error("[LoveGram WS] Listener error:", error);
}

export function on(type, fn) {
  if (typeof fn !== "function") {
    throw new TypeError("WebSocket listener must be a function");
  }

  if (!listeners.has(type)) {
    listeners.set(type, new Set());
  }

  const set = listeners.get(type);
  set.add(fn);

  return () => {
    set.delete(fn);

    if (!set.size && listeners.get(type) === set) {
      listeners.delete(type);
    }
  };
}

function emit(type, payload) {
  const set = listeners.get(type);
  if (!set) return;

  for (const fn of [...set]) {
    try {
      const result = fn(payload);

      if (result && typeof result.then === "function") {
        Promise.resolve(result).catch(reportListenerError);
      }
    } catch (error) {
      reportListenerError(error);
    }
  }
}

function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearConnectionTimers() {
  if (pingTimer !== null) {
    clearInterval(pingTimer);
    pingTimer = null;
  }

  if (pongTimer !== null) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }

  if (connectTimer !== null) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
}

function isOffline() {
  return (
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  );
}

function isCurrent(socket, generation) {
  return (
    ws === socket &&
    generation === connectionGeneration
  );
}

function releaseSocket() {
  clearConnectionTimers();

  const socket = ws;

  ws = null;
  currentToken = null;
  connectionGeneration += 1;

  if (!socket) return;

  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;

  // Old sockets must never affect a newer connection.
  socket.onerror = () => {};

  try {
    if (
      socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING
    ) {
      socket.close();
    }
  } catch {
    // The connection may already be closed.
  }
}

function scheduleReconnect(closeCode = 0) {
  clearReconnectTimer();

  if (!reconnectAllowed || isOffline()) return;

  const session = getSession();

  if (!session?.token) return;

  let delay = reconnectDelay;

  if (closeCode === 4001) {
    authRetryAfter = Date.now() + AUTH_RECONNECT_DELAY;
  }

  if (authRetryAfter > Date.now()) {
    delay = Math.max(
      delay,
      authRetryAfter - Date.now()
    );
  }

  reconnectDelay = Math.min(
    Math.round(reconnectDelay * 1.6),
    MAX_RECONNECT_DELAY
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;

    if (!reconnectAllowed) return;

    openConnection();
  }, delay);
}

function reconnectBrokenSocket(socket, generation) {
  if (!isCurrent(socket, generation)) return;

  releaseSocket();
  scheduleReconnect();
}

function sendFrame(socket, payload) {
  if (
    !socket ||
    socket.readyState !== WebSocket.OPEN
  ) {
    return false;
  }

  let encoded;

  try {
    encoded = JSON.stringify(payload);
  } catch {
    return false;
  }

  if (encoded === undefined) return false;

  try {
    socket.send(encoded);
    return true;
  } catch {
    return false;
  }
}

function requestPing(socket, generation) {
  if (!isCurrent(socket, generation)) return;

  if (socket.readyState !== WebSocket.OPEN) return;

  if (isOffline()) return;

  if (
    typeof document !== "undefined" &&
    document.visibilityState === "hidden"
  ) {
    return;
  }

  if (pongTimer !== null) return;

  if (!sendFrame(socket, { type: "ping" })) {
    reconnectBrokenSocket(socket, generation);
    return;
  }

  pongTimer = setTimeout(() => {
    pongTimer = null;

    if (!isCurrent(socket, generation)) return;

    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }

    reconnectBrokenSocket(socket, generation);
  }, PONG_TIMEOUT);
}

function startHeartbeat(socket, generation) {
  if (pingTimer !== null) {
    clearInterval(pingTimer);
  }

  pingTimer = setInterval(() => {
    requestPing(socket, generation);
  }, PING_INTERVAL);
}

function openConnection() {
  if (!reconnectAllowed || isOffline()) return;

  const session = getSession();

  if (!session?.token) {
    clearReconnectTimer();
    releaseSocket();
    return;
  }

  const token = session.token;

  if (
    ws &&
    currentToken === token &&
    (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CONNECTING
    )
  ) {
    return;
  }

  if (
    ws &&
    currentToken === token &&
    ws.readyState === WebSocket.CLOSING
  ) {
    scheduleReconnect();
    return;
  }

  clearReconnectTimer();

  if (ws) {
    releaseSocket();
  }

  const proto =
    location.protocol === "https:" ? "wss:" : "ws:";

  const endpoint =
    proto +
    "//" +
    location.host +
    "/ws?token=" +
    encodeURIComponent(token);

  const generation = ++connectionGeneration;

  let socket;

  try {
    socket = new WebSocket(endpoint);
  } catch {
    scheduleReconnect();
    return;
  }

  ws = socket;
  currentToken = token;

  connectTimer = setTimeout(() => {
    if (!isCurrent(socket, generation)) return;

    reconnectBrokenSocket(socket, generation);
  }, CONNECT_TIMEOUT);

  socket.onopen = () => {
    if (!isCurrent(socket, generation)) return;

    // The server sends "connected" after session validation.
    // Keep the connection timeout until that event arrives.
    startHeartbeat(socket, generation);
  };

  socket.onmessage = (event) => {
    if (!isCurrent(socket, generation)) return;

    let message;

    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (!message || typeof message.type !== "string") {
      return;
    }

    if (message.type === "connected") {
      if (connectTimer !== null) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }

      reconnectDelay = INITIAL_RECONNECT_DELAY;
      authRetryAfter = 0;
    }

    if (message.type === "pong") {
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
    }

    emit(message.type, message);
  };

  socket.onclose = (event) => {
    if (!isCurrent(socket, generation)) return;

    const closeCode = event?.code || 0;

    clearConnectionTimers();

    ws = null;
    currentToken = null;
    connectionGeneration += 1;

    if (!reconnectAllowed) return;

    scheduleReconnect(closeCode);
  };

  socket.onerror = () => {
    if (!isCurrent(socket, generation)) return;

    // Browsers dispatch a close event after connection errors.
    // The existing timeout also handles stalled handshakes.
    try {
      socket.close();
    } catch {
      reconnectBrokenSocket(socket, generation);
    }
  };
}

export function connect() {
  const session = getSession();

  if (!session?.token) {
    disconnect();
    return;
  }

  reconnectAllowed = true;

  if (currentToken && currentToken !== session.token) {
    clearReconnectTimer();
    releaseSocket();

    reconnectDelay = INITIAL_RECONNECT_DELAY;
    authRetryAfter = 0;
  }

  if (authRetryAfter > Date.now()) {
    scheduleReconnect();
    return;
  }

  openConnection();
}

export function send(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }

  const socket = ws;
  const generation = connectionGeneration;

  const ok = sendFrame(socket, payload);

  if (!ok && socket.readyState !== WebSocket.OPEN) {
    reconnectBrokenSocket(socket, generation);
  }

  return ok;
}

export function sendTyping(conversationId, isTyping) {
  if (conversationId == null || conversationId === "") {
    return false;
  }

  return send({
    type: "typing",
    conversationId,
    isTyping: Boolean(isTyping)
  });
}

export function disconnect() {
  reconnectAllowed = false;

  clearReconnectTimer();
  releaseSocket();

  reconnectDelay = INITIAL_RECONNECT_DELAY;
  authRetryAfter = 0;
}

function recoverConnection() {
  if (!reconnectAllowed || isOffline()) return;

  const session = getSession();

  if (!session?.token) {
    disconnect();
    return;
  }

  if (authRetryAfter > Date.now()) {
    scheduleReconnect();
    return;
  }

  if (currentToken && currentToken !== session.token) {
    connect();
    return;
  }

  if (ws?.readyState === WebSocket.OPEN) {
    requestPing(ws, connectionGeneration);
    return;
  }

  if (ws?.readyState === WebSocket.CONNECTING) {
    return;
  }

  clearReconnectTimer();
  openConnection();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", recoverConnection);

  window.addEventListener("offline", () => {
    clearReconnectTimer();
    releaseSocket();
  });

  window.addEventListener("pageshow", recoverConnection);
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }

      return;
    }

    recoverConnection();
  });
}
`;

function runSocketTests(code) {
  log("");
  log("Проверка WebSocket на локальной имитации:");
  log("");

  const sockets = [];
  const timers = new Map();
  const windowEvents = new Map();
  const documentEvents = new Map();

  let timerId = 0;
  let fakeTime = 100000;

  let session = {
    token: "local-test-only"
  };

  function createTimer(fn, ms, repeat) {
    const id = ++timerId;

    timers.set(id, {
      fn,
      ms,
      repeat
    });

    return id;
  }

  function runTimer(ms) {
    const item = [...timers.entries()]
      .find(([, value]) => value.ms === ms);

    assert.ok(item, "Не найден таймер " + ms);

    const [id, timer] = item;

    if (!timer.repeat) timers.delete(id);

    fakeTime += ms;

    timer.fn();
  }

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor() {
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }

    open() {
      this.readyState = 1;

      this.onopen?.();

      this.receive({
        type: "connected",
        userId: "test-user"
      });
    }

    receive(data) {
      this.onmessage?.({
        data: JSON.stringify(data)
      });
    }

    send(data) {
      if (this.readyState !== 1) {
        throw new Error("Closed");
      }

      this.sent.push(JSON.parse(data));
    }

    close() {
      this.readyState = 3;

      this.onclose?.({ code: 1000 });
    }

    drop(code = 1006) {
      this.readyState = 3;

      this.onclose?.({ code });
    }
  }

  const navigator = {
    onLine: true
  };

  const document = {
    visibilityState: "visible",

    addEventListener(type, fn) {
      documentEvents.set(type, fn);
    }
  };

  const context = vm.createContext({
    console,

    Date: {
      now: () => fakeTime
    },

    getSession: () => session,

    WebSocket: FakeWebSocket,

    navigator,

    document,

    location: {
      protocol: "http:",
      host: "localhost"
    },

    window: {
      addEventListener(type, fn) {
        windowEvents.set(type, fn);
      }
    },

    setTimeout: (fn, ms) =>
      createTimer(fn, ms, false),

    setInterval: (fn, ms) =>
      createTimer(fn, ms, true),

    clearTimeout: id => timers.delete(id),

    clearInterval: id => timers.delete(id)
  });

  const testCode = code
    .replace(
      /^import\s+\{\s*getSession\s*\}\s+from\s+["']\.\/api\.js["'];?/m,
      ""
    )
    .replace(/\bexport function /g, "function ");

  vm.runInContext(
    testCode +
    "\nglobalThis.client = " +
    "{ connect, disconnect, send, sendTyping, on };",
    context,
    { timeout: 2000 }
  );

  const client = context.client;

  let passed = 0;

  function ok(label) {
    passed++;
    log("PASS: " + label);
  }

  client.connect();
  client.connect();
  client.connect();

  assert.equal(sockets.length, 1);
  ok("Нет двойного подключения");

  const first = sockets[0];

  first.open();

  assert.equal(
    client.sendTyping("chat-1", true),
    true
  );

  assert.equal(first.sent.at(-1).type, "typing");
  assert.equal(first.sent.at(-1).conversationId, "chat-1");

  ok("Отправка индикатора печати");

  let received = 0;

  const unsubscribe = client.on(
    "message:new",
    () => received++
  );

  first.receive({ type: "message:new" });

  assert.equal(received, 1);

  unsubscribe();

  first.receive({ type: "message:new" });

  assert.equal(received, 1);

  ok("Подписка и отписка от событий");

  runTimer(25000);

  assert.equal(first.sent.at(-1).type, "ping");

  first.receive({ type: "pong" });

  assert.equal(
    [...timers.values()].some(t => t.ms === 15000),
    false
  );

  ok("Проверка Ping/Pong");

  runTimer(25000);
  runTimer(15000);

  assert.equal(first.readyState, 3);

  runTimer(1000);

  assert.equal(sockets.length, 2);

  ok("Восстановление зависшего соединения");

  const second = sockets[1];

  second.open();
  second.drop();

  client.disconnect();

  assert.equal(timers.size, 0);

  ok("Отмена переподключения при выходе");

  client.connect();

  const third = sockets.at(-1);

  third.open();

  const oldClose = third.onclose;

  client.disconnect();
  client.connect();

  const fourth = sockets.at(-1);

  fourth.open();

  oldClose({ code: 1006 });

  assert.equal(
    client.sendTyping("chat-2", true),
    true
  );

  assert.equal(fourth.readyState, 1);

  ok("Защита от старых соединений");

  navigator.onLine = false;

  windowEvents.get("offline")();

  assert.equal(fourth.readyState, 3);
  assert.equal(timers.size, 0);

  navigator.onLine = true;

  windowEvents.get("online")();

  const fifth = sockets.at(-1);

  assert.notEqual(fifth, fourth);

  fifth.open();

  ok("Восстановление после потери интернета");

  document.visibilityState = "hidden";

  documentEvents.get("visibilitychange")();

  document.visibilityState = "visible";

  documentEvents.get("visibilitychange")();

  assert.equal(fifth.sent.at(-1).type, "ping");

  fifth.receive({ type: "pong" });

  ok("Проверка соединения после возврата");

  fifth.drop(4001);

  assert.ok(
    [...timers.values()].some(t => t.ms >= 60000)
  );

  ok("Задержка при ошибке авторизации");

  client.disconnect();

  const previousCount = sockets.length;

  session = null;

  client.connect();

  assert.equal(sockets.length, previousCount);

  ok("Нет подключения без сессии");

  assert.equal(
    client.send({ type: "ping" }),
    false
  );

  ok("Отправка при закрытом соединении");

  assert.equal(timers.size, 0);

  ok("Очистка таймеров");

  log("");
  log("Локальных тестов пройдено: " + passed);

  return passed;
}

function prepare() {
  if (
    fs.existsSync(OUTPUT) ||
    fs.existsSync(MANIFEST)
  ) {
    stop(
      "Обновление уже подготовлено. " +
      "Используй --apply или --rollback."
    );
  }

  const original = fs.readFileSync(SOURCE);

  const text = original.toString("utf8");

  const requiredMarkers = [
    'from "./api.js"',
    "const listeners = new Map()",
    "let reconnectDelay = 1000",
    "export function connect(",
    "export function disconnect(",
    "export function send(",
    "export function sendTyping(",
    "export function on(",
    "setTimeout(connect, reconnectDelay)",
    "new WebSocket("
  ];

  for (const marker of requiredMarkers) {
    if (!text.includes(marker)) {
      stop(
        "Исходный socket.js отличается от ожидаемого. " +
        "Не найден фрагмент: " +
        marker
      );
    }
  }

  const exportsFound = [
    ...text.matchAll(
      /export\s+(?:async\s+)?function\s+(\w+)/g
    )
  ].map(match => match[1]).sort();

  const expectedExports = [
    "connect",
    "disconnect",
    "on",
    "send",
    "sendTyping"
  ].sort();

  if (
    JSON.stringify(exportsFound) !==
    JSON.stringify(expectedExports)
  ) {
    stop("Обнаружены другие экспортируемые функции.");
  }

  if (text.length > 5000) {
    stop(
      "socket.js больше ожидаемого. " +
      "Возможно, в нём есть дополнительные изменения."
    );
  }

  checkSyntax(text, "оригинального socket.js");

  const newline = text.includes("\r\n") ? "\r\n" : "\n";

  const candidate = improvedCode.replace(
    /\r?\n/g,
    newline
  );

  checkSyntax(candidate, "улучшенного socket.js");

  const passed = runSocketTests(candidate);

  if (
    sha256(fs.readFileSync(SOURCE)) !== sha256(original)
  ) {
    stop("Исходный socket.js изменился во время проверки.");
  }

  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(BACKUPS, { recursive: true });

  const backupName = "socket-v2-" + timestamp + ".js";

  const backupPath = path.join(BACKUPS, backupName);

  fs.writeFileSync(
    backupPath,
    original,
    { flag: "wx" }
  );

  if (
    sha256(fs.readFileSync(backupPath)) !== sha256(original)
  ) {
    stop("Проверка резервной копии не пройдена.");
  }

  fs.writeFileSync(
    OUTPUT,
    candidate,
    {
      encoding: "utf8",
      flag: "wx"
    }
  );

  const manifest = {
    version: "2.0",
    created: new Date().toISOString(),
    backup: backupName,
    originalHash: sha256(original),
    improvedHash: sha256(candidate),
    localTestsPassed: passed,
    exports: expectedExports
  };

  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(manifest, null, 2),
    {
      encoding: "utf8",
      flag: "wx"
    }
  );

  log("");
  log("============================================");
  log("LOVEGRAM UPGRADE V2.0 READY");
  log("============================================");
  log("");
  log("Резервная копия:");
  log(backupPath);
  log("");
  log("Улучшенный файл:");
  log(OUTPUT);
  log("");
  log("Отчёт:");
  log(MANIFEST);
  log("");
  log("Оригинальный socket.js НЕ ИЗМЕНЁН.");
  log("");
  log("Для установки:");
  log("node lovegram-upgrade-v2.mjs --apply");
}

function apply() {
  const manifest = readManifest();

  const original = fs.readFileSync(SOURCE);

  const candidate = fs.readFileSync(OUTPUT);

  const backup = fs.readFileSync(
    path.join(BACKUPS, manifest.backup)
  );

  if (sha256(original) === manifest.improvedHash) {
    log("Обновление уже установлено.");
    return;
  }

  if (sha256(original) !== manifest.originalHash) {
    stop(
      "socket.js изменился после подготовки. " +
      "Установка отменена."
    );
  }

  if (sha256(candidate) !== manifest.improvedHash) {
    stop("Улучшенный файл был изменён.");
  }

  if (sha256(backup) !== manifest.originalHash) {
    stop("Резервная копия не прошла проверку.");
  }

  const code = candidate.toString("utf8");

  checkSyntax(code, "нового socket.js");

  runSocketTests(code);

  replaceVerified(
    SOURCE,
    candidate,
    manifest.originalHash
  );

  if (
    sha256(fs.readFileSync(SOURCE)) !==
    manifest.improvedHash
  ) {
    stop("Не удалось подтвердить установку обновления.");
  }

  log("");
  log("============================================");
  log("LOVEGRAM V2.0 УСТАНОВЛЕН");
  log("============================================");
  log("");
  log("Изменён только public/js/socket.js");
  log("Резервная копия сохранена.");
  log("");
  log("Далее выполни:");
  log("npm run check");
  log("npm test");
}

function rollback() {
  const manifest = readManifest();

  const current = fs.readFileSync(SOURCE);

  const backup = fs.readFileSync(
    path.join(BACKUPS, manifest.backup)
  );

  if (sha256(backup) !== manifest.originalHash) {
    stop("Резервная копия повреждена.");
  }

  if (sha256(current) === manifest.originalHash) {
    log("Оригинальный socket.js уже установлен.");
    return;
  }

  if (sha256(current) !== manifest.improvedHash) {
    stop(
      "socket.js был изменён после обновления. " +
      "Автоматический откат отменён."
    );
  }

  checkSyntax(
    backup.toString("utf8"),
    "резервной копии"
  );

  replaceVerified(
    SOURCE,
    backup,
    manifest.improvedHash
  );

  if (
    sha256(fs.readFileSync(SOURCE)) !==
    manifest.originalHash
  ) {
    stop("Не удалось подтвердить откат.");
  }

  log("");
  log("ОТКАТ ВЫПОЛНЕН.");
  log("Оригинальный socket.js восстановлен.");
}

try {
  log("");
  log("============================================");
  log("       LOVEGRAM UPGRADE v2.0");
  log("       WebSocket Stability Update");
  log("============================================");
  log("");
  log("Node.js: " + process.version);
  log("Проект: " + ROOT);
  log("");

  if (!fs.existsSync(SOURCE)) {
    stop("Не найден public/js/socket.js");
  }

  if (!fs.existsSync(path.join(ROOT, "package.json"))) {
    stop("Не найден package.json");
  }

  if (mode === "--prepare") {
    prepare();
  } else if (mode === "--apply") {
    apply();
  } else if (mode === "--rollback") {
    rollback();
  } else {
    stop(
      "Неизвестная команда. " +
      "Используй --prepare, --apply или --rollback."
    );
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