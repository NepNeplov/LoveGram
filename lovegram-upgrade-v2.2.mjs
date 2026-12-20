import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const SOURCE = path.join(
  ROOT,
  "public",
  "js",
  "api.js"
);

const DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.2"
);

const BACKUP = path.join(DIR, "api.original.js");
const MANIFEST = path.join(DIR, "manifest.json");

const MODE = process.argv[2] || "--install";

function log(text = "") {
  console.log(text);
}

function stop(message) {
  throw new Error(message);
}

function hash(value) {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("hex");
}

function checkSyntax(code) {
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
  const temporary = SOURCE +
    "." +
    crypto.randomUUID() +
    ".tmp";

  try {
    fs.writeFileSync(temporary, content, {
      flag: "wx"
    });

    if (
      hash(fs.readFileSync(temporary)) !==
      hash(content)
    ) {
      stop("Ошибка проверки временного файла.");
    }

    if (
      hash(fs.readFileSync(SOURCE)) !== expectedHash
    ) {
      stop("Исходный api.js изменился во время обновления.");
    }

    fs.renameSync(temporary, SOURCE);
  } finally {
    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}

const improvements = String.raw`
// ===== LOVEGRAM API STABILITY v2.2 =====

const API_READ_TIMEOUTS = Object.freeze({
  search: 15000,
  conversations: 30000,
  messages: 45000,
  general: 30000
});

function apiReadTimeout(url) {
  const pathname = String(url).split("?")[0];

  if (pathname.endsWith("/search")) {
    return API_READ_TIMEOUTS.search;
  }

  if (pathname.endsWith("/messages")) {
    return API_READ_TIMEOUTS.messages;
  }

  if (pathname.startsWith("/api/conversations")) {
    return API_READ_TIMEOUTS.conversations;
  }

  return API_READ_TIMEOUTS.general;
}

function apiReadError(message, code, status, cause) {
  const error = new Error(message);

  error.code = code;

  if (status != null) {
    error.status = status;
  }

  if (cause !== undefined) {
    error.cause = cause;
  }

  return error;
}

async function apiReadRequest(
  url,
  options = {}
) {
  const session = getSession();
  const headers = {};

  if (session?.token) {
    headers["x-session-token"] = session.token;
  }

  const externalSignal = options?.signal;

  const timeoutMs = (
    Number.isFinite(options?.timeoutMs) &&
    options.timeoutMs > 0
  )
    ? options.timeoutMs
    : apiReadTimeout(url);

  const controller = new AbortController();

  let abortReason = null;
  let timer = null;

  function cancelRequest(reason) {
    if (controller.signal.aborted) return;

    abortReason = reason;
    controller.abort();
  }

  function externalAbort() {
    cancelRequest("cancelled");
  }

  if (externalSignal?.aborted) {
    throw apiReadError(
      "Запрос отменён",
      "REQUEST_ABORTED"
    );
  }

  if (externalSignal) {
    externalSignal.addEventListener(
      "abort",
      externalAbort,
      { once: true }
    );
  }

  timer = setTimeout(() => {
    cancelRequest("timeout");
  }, timeoutMs);

  try {
    let response;
    let raw;

    try {
      response = await fetch(url, {
        method: "GET",
        headers,
        signal: controller.signal
      });

      raw = await response.text();

    } catch (cause) {
      if (abortReason === "timeout") {
        throw apiReadError(
          "Сервер не ответил вовремя. Повтори попытку.",
          "REQUEST_TIMEOUT",
          undefined,
          cause
        );
      }

      if (
        abortReason === "cancelled" ||
        cause?.name === "AbortError"
      ) {
        throw apiReadError(
          "Запрос отменён",
          "REQUEST_ABORTED",
          undefined,
          cause
        );
      }

      throw networkError(cause);
    }

    let data = null;
    let invalidJson = false;

    if (raw && raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        invalidJson = true;
      }
    }

    if (!response.ok) {
      throw apiReadError(
        data?.error || "Помилка " + response.status,
        "HTTP_ERROR",
        response.status
      );
    }

    if (invalidJson) {
      throw apiReadError(
        "Сервер вернул некорректные данные.",
        "INVALID_RESPONSE",
        response.status
      );
    }

    return data;

  } finally {
    clearTimeout(timer);

    if (externalSignal) {
      externalSignal.removeEventListener(
        "abort",
        externalAbort
      );
    }
  }
}

// ===== END LOVEGRAM API STABILITY v2.2 =====

`;

function buildCandidate(original) {
  const newline = original.includes("\r\n")
    ? "\r\n"
    : "\n";

  let code = original.replace(/\r\n/g, "\n");

  if (
    code.includes("LOVEGRAM API STABILITY v2.2")
  ) {
    stop("Маркеры обновления v2.2 уже существуют.");
  }

  const markers = [
    'const SESSION_KEY = "lovegram_session"',
    "export function getSession()",
    "export function setSession(",
    "export function clearSession(",
    "function networkError(",
    "function uploadForm(",
    "export const api = {",
    "async upload(",
    "async uploadReel(",
    "studioGenerate:",
    "sendMessage:",
    "getMessages:"
  ];

  for (const marker of markers) {
    if (!code.includes(marker)) {
      stop(
        "Не найден ожидаемый фрагмент: " +
        marker
      );
    }
  }

  function replaceOnce(pattern, replacement, label) {
    const flags = pattern.flags.includes("g")
      ? pattern.flags
      : pattern.flags + "g";

    const matches = [
      ...code.matchAll(
        new RegExp(pattern.source, flags)
      )
    ];

    if (matches.length !== 1) {
      stop(
        "Неоднозначная замена: " +
        label +
        ". Совпадений: " +
        matches.length
      );
    }

    code = code.replace(pattern, replacement);

    log("OK: " + label);
  }

  replaceOnce(
    /async function request\(method,\s*url,\s*body,\s*isForm\s*=\s*false\)\s*\{/,

    () =>
      improvements +
      "async function request(method, url, body, isForm = false) {\n" +
      '  if (method === "GET" && body === undefined) {\n' +
      "    return apiReadRequest(url);\n" +
      "  }\n",

    "Добавлена обработка GET-запросов"
  );

  replaceOnce(
    /searchUsers:\s*\(q\)\s*=>\s*request\("GET",\s*`\/api\/users\/search\?q=\$\{encodeURIComponent\(q\)\}`\)/,

    () =>
      'searchUsers: (q, options = {}) => ' +
      'apiReadRequest(`/api/users/search?q=${encodeURIComponent(q)}`, options)',

    "Добавлена возможность отмены поиска пользователей"
  );

  replaceOnce(
    /getConversations:\s*\(\)\s*=>\s*request\("GET",\s*"\/api\/conversations"\)/,

    () =>
      'getConversations: (options = {}) => ' +
      'apiReadRequest("/api/conversations", options)',

    "Обновлена загрузка списка чатов"
  );

  replaceOnce(
    /getConversation:\s*\(id\)\s*=>\s*request\("GET",\s*`\/api\/conversations\/\$\{id\}`\)/,

    () =>
      'getConversation: (id, options = {}) => ' +
      'apiReadRequest(`/api/conversations/${id}`, options)',

    "Обновлена загрузка отдельного чата"
  );

  replaceOnce(
    /getMessages:\s*\(id,\s*before\)\s*=>\s*request\("GET",\s*`\/api\/conversations\/\$\{id\}\/messages\$\{before\s*\?\s*`\?before=\$\{before\}`\s*:\s*""\}`\)/,

    () =>
      'getMessages: (id, before, options = {}) => ' +
      'apiReadRequest(`/api/conversations/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ""}`, options)',

    "Обновлена загрузка истории сообщений"
  );

  replaceOnce(
    /searchMessages:\s*\(id,\s*q\)\s*=>\s*request\("GET",\s*`\/api\/conversations\/\$\{id\}\/messages\/search\?q=\$\{encodeURIComponent\(q\)\}`\)/,

    () =>
      'searchMessages: (id, q, options = {}) => ' +
      'apiReadRequest(`/api/conversations/${id}/messages/search?q=${encodeURIComponent(q)}`, options)',

    "Обновлён поиск сообщений"
  );

  const writes = text =>
    text.match(
      /request\("(?:POST|PATCH|DELETE)"/g
    )?.length || 0;

  if (writes(original) !== writes(code)) {
    stop("Изменилось количество операций записи.");
  }

  if (code.length < original.length * 0.95) {
    stop("Неожиданное уменьшение исходного кода.");
  }

  return code.replace(/\n/g, newline);
}

function createTestEnvironment(code) {
  let fetchHandler;

  const context = vm.createContext({
    AbortController,
    FormData,
    URL,
    setTimeout,
    clearTimeout,
    console,

    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },

    fetch: (...args) => fetchHandler(...args)
  });

  const executable = code
    .replace(/\bexport\s+(?=function|const)/g, "");

  vm.runInContext(
    executable +
    "\nglobalThis.testApi = api;",
    context,
    { timeout: 2000 }
  );

  return {
    api: context.testApi,

    mock(fn) {
      fetchHandler = fn;
    }
  };
}

async function runTests(original, candidate) {
  log("");
  log("Запуск локальных API-тестов...");
  log("");

  const before = createTestEnvironment(original);
  const current = createTestEnvironment(candidate);

  const api = current.api;

  let passed = 0;

  function pass(name) {
    passed++;
    log("PASS: " + name);
  }

  function response(data, status = 200) {
    const text = data === undefined
      ? ""
      : JSON.stringify(data);

    return {
      ok: status >= 200 && status < 300,
      status,

      async text() {
        return text;
      },

      async json() {
        return JSON.parse(text);
      }
    };
  }

  assert.deepEqual(
    Object.keys(before.api).sort(),
    Object.keys(api).sort()
  );

  pass("Все существующие методы API сохранены");

  current.mock(async () =>
    response([{ id: "chat-1" }])
  );

  const conversations = await api.getConversations();

  assert.equal(conversations[0].id, "chat-1");

  pass("Получение списка чатов");

  current.mock(async url => {
    assert.equal(
      url,
      "/api/conversations/chat-1"
    );

    return response({ id: "chat-1" });
  });

  const conversation = await api.getConversation("chat-1");

  assert.equal(conversation.id, "chat-1");

  pass("Получение отдельного чата");

  current.mock(async url => {
    assert.equal(
      url,
      "/api/conversations/chat-1/messages"
    );

    return response([{ id: "message-1" }]);
  });

  const messages = await api.getMessages("chat-1");

  assert.equal(messages[0].id, "message-1");

  pass("Получение истории сообщений");

  current.mock(async url => {
    assert.ok(
      url.endsWith("?before=a%26b")
    );

    return response([]);
  });

  await api.getMessages("chat-1", "a&b");

  pass("Кодирование параметра before");

  current.mock(async url => {
    assert.ok(url.includes("q=hello%20world"));

    return response([]);
  });

  await api.searchUsers("hello world");

  pass("Поиск пользователей");

  await api.searchMessages("chat-1", "hello world");

  pass("Поиск сообщений");

  current.mock(async () =>
    response(undefined, 204)
  );

  assert.equal(
    await api.getConversations(),
    null
  );

  pass("Обработка пустого ответа");

  current.mock(async () =>
    response({ error: "Not found" }, 404)
  );

  await assert.rejects(
    api.getConversation("missing"),
    error =>
      error.code === "HTTP_ERROR" &&
      error.status === 404 &&
      error.message === "Not found"
  );

  pass("Сохранение HTTP-статусов ошибок");

  current.mock(async () => ({
    ok: true,
    status: 200,
    text: async () => "invalid-json"
  }));

  await assert.rejects(
    api.getConversations(),
    error => error.code === "INVALID_RESPONSE"
  );

  pass("Обработка некорректного JSON");

  current.mock(async () => {
    throw new Error("Network unavailable");
  });

  await assert.rejects(
    api.getConversations(),
    error => error.code === "NETWORK_ERROR"
  );

  pass("Обработка сетевой ошибки");

  current.mock((url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener(
        "abort",
        () => reject(new Error("Aborted")),
        { once: true }
      );
    })
  );

  await assert.rejects(
    api.getConversations({ timeoutMs: 20 }),
    error => error.code === "REQUEST_TIMEOUT"
  );

  pass("Таймаут зависшего запроса");

  const controller = new AbortController();

  const pending = api.searchUsers(
    "test",
    { signal: controller.signal }
  );

  controller.abort();

  await assert.rejects(
    pending,
    error => error.code === "REQUEST_ABORTED"
  );

  pass("Отмена активного запроса");

  const cancelled = new AbortController();

  cancelled.abort();

  await assert.rejects(
    api.getConversation(
      "chat-1",
      { signal: cancelled.signal }
    ),
    error => error.code === "REQUEST_ABORTED"
  );

  pass("Обработка заранее отменённого запроса");

  let sendCount = 0;

  current.mock(async (url, options) => {
    sendCount++;

    assert.equal(options.method, "POST");

    assert.equal(
      JSON.parse(options.body).content,
      "Hello"
    );

    return response({ id: "sent-1" });
  });

  await api.sendMessage("chat-1", {
    content: "Hello"
  });

  assert.equal(sendCount, 1);

  pass("Отправка сообщений без повторных запросов");

  current.mock(async (url, options) => {
    assert.equal(options.method, "PATCH");

    return response({ id: "edited-1" });
  });

  await api.editMessage("message-1", "Edited");

  pass("Сохранение редактирования сообщений");

  current.mock(async (url, options) => {
    assert.equal(options.method, "DELETE");

    return response({ ok: true });
  });

  await api.deleteMessage("message-1");

  pass("Сохранение удаления сообщений");

  log("");
  log("Локальных тестов пройдено: " + passed);
  log("Сохранено методов API: " + Object.keys(api).length);

  return passed;
}

async function install() {
  const originalBuffer = fs.readFileSync(SOURCE);
  const original = originalBuffer.toString("utf8");

  if (fs.existsSync(MANIFEST)) {
    const previous = JSON.parse(
      fs.readFileSync(MANIFEST, "utf8")
    );

    if (hash(originalBuffer) === previous.improvedHash) {
      log("LOVEGRAM API v2.2 уже установлен.");
      return;
    }

    if (hash(originalBuffer) !== previous.originalHash) {
      stop("api.js изменён после предыдущей установки.");
    }
  }

  log(
    "Исходный размер: " +
    (originalBuffer.length / 1024).toFixed(2) +
    " KB"
  );

  checkSyntax(original);

  log("OK: синтаксис оригинального api.js");

  const candidate = buildCandidate(original);

  checkSyntax(candidate);

  log("OK: синтаксис улучшенного api.js");

  const passed = await runTests(
    original,
    candidate
  );

  fs.mkdirSync(DIR, {
    recursive: true
  });

  if (!fs.existsSync(BACKUP)) {
    fs.writeFileSync(
      BACKUP,
      originalBuffer,
      { flag: "wx" }
    );
  }

  if (
    hash(fs.readFileSync(BACKUP)) !==
    hash(originalBuffer)
  ) {
    stop("Ошибка проверки резервной копии.");
  }

  log("OK: резервная копия проверена");

  const manifest = {
    version: "2.2",
    created: new Date().toISOString(),
    file: "public/js/api.js",
    originalHash: hash(originalBuffer),
    improvedHash: hash(candidate),
    localTestsPassed: passed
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
    const previous = JSON.parse(
      fs.readFileSync(MANIFEST, "utf8")
    );

    if (
      previous.originalHash !== manifest.originalHash ||
      previous.improvedHash !== manifest.improvedHash
    ) {
      stop("Предыдущий отчёт отличается.");
    }
  }

  replaceFile(candidate, hash(originalBuffer));

  try {
    const installed = fs.readFileSync(SOURCE);

    if (hash(installed) !== manifest.improvedHash) {
      stop("Контрольная сумма установки не совпадает.");
    }

    checkSyntax(installed.toString("utf8"));

  } catch (error) {
    if (
      hash(fs.readFileSync(SOURCE)) ===
      manifest.improvedHash
    ) {
      replaceFile(
        originalBuffer,
        manifest.improvedHash
      );

      log("Выполнен автоматический откат.");
    }

    throw error;
  }

  log("");
  log("============================================");
  log("       LOVEGRAM API v2.2 УСТАНОВЛЕН");
  log("============================================");
  log("");
  log("Изменён файл:");
  log(SOURCE);
  log("");
  log("Резервная копия:");
  log(BACKUP);
  log("");
  log(
    "Новый размер: " +
    (Buffer.byteLength(candidate) / 1024).toFixed(2) +
    " KB"
  );
  log("");
  log("Следующий этап: npm run check");
}

function rollback() {
  if (
    !fs.existsSync(MANIFEST) ||
    !fs.existsSync(BACKUP)
  ) {
    stop("Резервная копия v2.2 не найдена.");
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
    log("Оригинальный api.js уже установлен.");
    return;
  }

  if (hash(current) !== info.improvedHash) {
    stop(
      "api.js изменён после обновления. " +
      "Автоматический откат отменён."
    );
  }

  checkSyntax(backup.toString("utf8"));

  replaceFile(backup, info.improvedHash);

  if (
    hash(fs.readFileSync(SOURCE)) !==
    info.originalHash
  ) {
    stop("Не удалось подтвердить откат.");
  }

  log("Оригинальный api.js восстановлен.");
}

try {
  log("");
  log("============================================");
  log("       LOVEGRAM UPGRADE v2.2");
  log("       API Stability Update");
  log("============================================");
  log("");
  log("Node.js: " + process.version);
  log("Проект: " + ROOT);
  log("");

  if (!fs.existsSync(SOURCE)) {
    stop("Не найден public/js/api.js");
  }

  if (!fs.existsSync(path.join(ROOT, "package.json"))) {
    stop("Не найден package.json");
  }

  if (MODE === "--rollback") {
    rollback();
  } else if (MODE === "--install") {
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