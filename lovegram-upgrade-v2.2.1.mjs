import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const SOURCE = path.join(ROOT, "public", "js", "api.js");

const DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.2.1"
);

const BACKUP = path.join(DIR, "api.original.js");
const MANIFEST = path.join(DIR, "manifest.json");

const PREVIOUS = path.join(
  ROOT,
  "lovegram-backups",
  "v2.2",
  "manifest.json"
);

const MODE = process.argv[2] || "--install";

function log(value = "") {
  console.log(value);
}

function stop(message) {
  throw new Error(message);
}

function hash(content) {
  return crypto
    .createHash("sha256")
    .update(content)
    .digest("hex");
}

function syntax(code) {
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
  const temp = SOURCE +
    "." +
    crypto.randomUUID() +
    ".tmp";

  try {
    fs.writeFileSync(temp, content, {
      flag: "wx"
    });

    if (
      hash(fs.readFileSync(temp)) !== hash(content)
    ) {
      stop("Ошибка проверки временного файла.");
    }

    if (
      hash(fs.readFileSync(SOURCE)) !== expectedHash
    ) {
      stop("api.js изменился во время обновления.");
    }

    fs.renameSync(temp, SOURCE);

  } finally {
    if (fs.existsSync(temp)) {
      fs.unlinkSync(temp);
    }
  }
}

const NEW_UPLOAD = String.raw`
// ===== LOVEGRAM UPLOAD STABILITY v2.2.1 =====

const API_UPLOAD_TIMEOUT = 300000;

function uploadRequestError(
  message,
  code,
  status = null,
  cause = null
) {
  const error = new Error(message);

  error.code = code;

  if (status != null) {
    error.status = status;
  }

  if (cause != null) {
    error.cause = cause;
  }

  return error;
}

function parseUploadResponse(raw, status) {
  let data = null;
  let invalid = false;

  if (raw && raw.trim()) {
    try {
      data = JSON.parse(raw);
    } catch {
      invalid = true;
    }
  }

  if (status < 200 || status >= 300) {
    throw uploadRequestError(
      data?.error || "Помилка " + status,
      "HTTP_ERROR",
      status
    );
  }

  if (
    invalid ||
    !data ||
    typeof data !== "object" ||
    Array.isArray(data)
  ) {
    throw uploadRequestError(
      "Сервер вернул некорректный ответ загрузки.",
      "INVALID_RESPONSE",
      status
    );
  }

  return data;
}

async function uploadWithFetch(
  url,
  formData,
  options,
  timeoutMs
) {
  const session = getSession();
  const headers = {};

  if (session?.token) {
    headers["x-session-token"] = session.token;
  }

  const controller = new AbortController();
  const signal = options.signal;

  let reason = null;

  function cancel(type) {
    if (controller.signal.aborted) return;

    reason = type;
    controller.abort();
  }

  const externalAbort = () => cancel("cancelled");

  if (signal?.aborted) {
    throw uploadRequestError(
      "Загрузка отменена.",
      "UPLOAD_ABORTED"
    );
  }

  signal?.addEventListener(
    "abort",
    externalAbort,
    { once: true }
  );

  const timer = setTimeout(() => {
    cancel("timeout");
  }, timeoutMs);

  try {
    let response;
    let raw;

    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body: formData,
        signal: controller.signal
      });

      raw = await response.text();

    } catch (cause) {
      if (reason === "timeout") {
        throw uploadRequestError(
          "Превышено время ожидания загрузки.",
          "UPLOAD_TIMEOUT",
          null,
          cause
        );
      }

      if (
        reason === "cancelled" ||
        cause?.name === "AbortError"
      ) {
        throw uploadRequestError(
          "Загрузка отменена.",
          "UPLOAD_ABORTED",
          null,
          cause
        );
      }

      throw networkError(cause);
    }

    return parseUploadResponse(
      raw,
      response.status
    );

  } finally {
    clearTimeout(timer);

    signal?.removeEventListener(
      "abort",
      externalAbort
    );
  }
}

function uploadForm(
  url,
  formData,
  options = {}
) {
  const {
    onProgress,
    signal
  } = options;

  const timeoutMs = (
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0 &&
    options.timeoutMs <= 2147483647
  )
    ? Math.ceil(options.timeoutMs)
    : API_UPLOAD_TIMEOUT;

  if (
    typeof onProgress !== "function" ||
    typeof XMLHttpRequest === "undefined"
  ) {
    return uploadWithFetch(
      url,
      formData,
      options,
      timeoutMs
    );
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        uploadRequestError(
          "Загрузка отменена.",
          "UPLOAD_ABORTED"
        )
      );

      return;
    }

    const session = getSession();
    const xhr = new XMLHttpRequest();

    let finished = false;
    let lastPercent = -1;
    let lastLoaded = 0;
    let lastTotal = 0;

    function emitProgress(
      percent,
      loaded = 0,
      total = 0
    ) {
      const next = Math.max(
        0,
        Math.min(
          100,
          Math.round(Number(percent) || 0)
        )
      );

      if (next <= lastPercent) return;

      lastPercent = next;

      try {
        const result = onProgress(
          next,
          loaded,
          total
        );

        if (result && typeof result.then === "function") {
          Promise.resolve(result).catch(() => {});
        }

      } catch {
        // A UI callback must not interrupt the upload.
      }
    }

    function cleanup() {
      signal?.removeEventListener(
        "abort",
        externalAbort
      );

      xhr.upload?.removeEventListener(
        "progress",
        handleProgress
      );

      xhr.removeEventListener("load", handleLoad);
      xhr.removeEventListener("error", handleError);
      xhr.removeEventListener("abort", handleAbort);
      xhr.removeEventListener("timeout", handleTimeout);
    }

    function fail(error) {
      if (finished) return;

      finished = true;

      cleanup();

      reject(error);
    }

    function succeed(data) {
      if (finished) return;

      finished = true;

      cleanup();

      emitProgress(
        100,
        lastTotal || lastLoaded,
        lastTotal
      );

      resolve(data);
    }

    function externalAbort() {
      if (finished) return;

      fail(
        uploadRequestError(
          "Загрузка отменена.",
          "UPLOAD_ABORTED"
        )
      );

      try {
        xhr.abort();
      } catch {
        // Already closed.
      }
    }

    function handleProgress(event) {
      if (
        finished ||
        !event.lengthComputable ||
        !event.total
      ) {
        return;
      }

      lastLoaded = event.loaded;
      lastTotal = event.total;

      const percent = Math.min(
        99,
        (event.loaded / event.total) * 100
      );

      emitProgress(
        percent,
        event.loaded,
        event.total
      );
    }

    function handleLoad() {
      if (finished) return;

      if (xhr.status === 0) {
        fail(networkError());
        return;
      }

      try {
        const data = parseUploadResponse(
          xhr.responseText || "",
          xhr.status
        );

        succeed(data);

      } catch (error) {
        fail(error);
      }
    }

    function handleError() {
      fail(networkError());
    }

    function handleAbort() {
      fail(
        uploadRequestError(
          "Загрузка отменена.",
          "UPLOAD_ABORTED"
        )
      );
    }

    function handleTimeout() {
      fail(
        uploadRequestError(
          "Превышено время ожидания загрузки.",
          "UPLOAD_TIMEOUT"
        )
      );
    }

    try {
      xhr.open("POST", url, true);

      xhr.timeout = timeoutMs;
      xhr.responseType = "text";

      if (session?.token) {
        xhr.setRequestHeader(
          "x-session-token",
          session.token
        );
      }

      xhr.upload?.addEventListener(
        "progress",
        handleProgress
      );

      xhr.addEventListener("load", handleLoad);
      xhr.addEventListener("error", handleError);
      xhr.addEventListener("abort", handleAbort);
      xhr.addEventListener("timeout", handleTimeout);

      signal?.addEventListener(
        "abort",
        externalAbort,
        { once: true }
      );

      emitProgress(0);

      if (!finished) {
        xhr.send(formData);
      }

    } catch (cause) {
      fail(networkError(cause));
    }
  });
}

// ===== END LOVEGRAM UPLOAD STABILITY v2.2.1 =====

`;

function build(original) {
  const newline = original.includes("\r\n")
    ? "\r\n"
    : "\n";

  let text = original.replace(/\r\n/g, "\n");

  if (
    text.includes("LOVEGRAM UPLOAD STABILITY v2.2.1")
  ) {
    stop("Обновление уже присутствует в api.js.");
  }

  if (
    !text.includes("LOVEGRAM API STABILITY v2.2")
  ) {
    stop("Сначала необходимо установить v2.2.");
  }

  const start = text.indexOf(
    "function jsonFromXhr(xhr)"
  );

  const end = text.indexOf(
    "export const api = {",
    start
  );

  if (start < 0 || end <= start) {
    stop("Не найден исходный блок загрузки.");
  }

  const oldBlock = text.slice(start, end);

  const expected = [
    "function jsonFromXhr(",
    "function uploadForm(",
    "new XMLHttpRequest()",
    "onProgress",
    "xhr.send(formData)"
  ];

  for (const marker of expected) {
    if (!oldBlock.includes(marker)) {
      stop(
        "Не найден ожидаемый фрагмент: " +
        marker
      );
    }
  }

  const declarations = [
    ...oldBlock.matchAll(
      /^\s*(?:async\s+)?function\s+(\w+)\s*\(/gm
    )
  ].map(match => match[1]);

  assert.deepEqual(
    declarations,
    ["jsonFromXhr", "uploadForm"],
    "Обнаружены дополнительные функции в блоке загрузки."
  );

  const prefix = text.slice(0, start);
  const suffix = text.slice(end);

  if (
    !suffix.includes(
      'uploadForm("/api/upload", fd, options)'
    )
  ) {
    stop("Метод api.upload отличается от ожидаемого.");
  }

  const candidate = prefix + NEW_UPLOAD + suffix;

  if (
    !candidate.includes(
      "async uploadReel("
    )
  ) {
    stop("Не найден метод загрузки Reels.");
  }

  return candidate.replace(/\n/g, newline);
}

function environment(code) {
  const requests = [];

  let fetchMock;

  class FakeXHR extends EventTarget {
    constructor() {
      super();

      this.upload = new EventTarget();
      this.status = 0;
      this.responseText = "";
      this.timeout = 0;
      this.sent = false;
      this.aborted = false;

      requests.push(this);
    }

    open(method, url) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader() {}

    send(body) {
      this.sent = true;
      this.body = body;
    }

    abort() {
      this.aborted = true;
      this.dispatchEvent(new Event("abort"));
    }

    progress(loaded, total) {
      const event = new Event("progress");

      Object.assign(event, {
        lengthComputable: true,
        loaded,
        total
      });

      this.upload.dispatchEvent(event);
    }

    respond(status, data) {
      this.status = status;

      this.responseText =
        typeof data === "string"
          ? data
          : JSON.stringify(data);

      this.dispatchEvent(new Event("load"));
    }
  }

  const context = vm.createContext({
    console,
    AbortController,
    FormData,
    XMLHttpRequest: FakeXHR,
    setTimeout,
    clearTimeout,

    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },

    fetch: (...args) => fetchMock(...args)
  });

  const executable = code.replace(
    /\bexport\s+(?=function|const)/g,
    ""
  );

  vm.runInContext(
    executable +
    "\nglobalThis.testApi = api;",
    context,
    { timeout: 2000 }
  );

  return {
    api: context.testApi,
    requests,

    mockFetch(fn) {
      fetchMock = fn;
    }
  };
}

async function tests(original, candidate) {
  log("");
  log("Проверка загрузки файлов...");
  log("");

  const before = environment(original);
  const env = environment(candidate);

  const api = env.api;

  const file = new Blob(
    ["LoveGram test"],
    { type: "text/plain" }
  );

  let passed = 0;

  function pass(name) {
    passed++;
    log("PASS: " + name);
  }

  function latest() {
    return env.requests.at(-1);
  }

  assert.deepEqual(
    Object.keys(before.api).sort(),
    Object.keys(api).sort()
  );

  pass("Все методы API сохранены");

  const progress = [];

  const upload = api.upload(
    file,
    "file",
    {
      onProgress: value => progress.push(value)
    }
  );

  const xhr = latest();

  assert.equal(xhr.method, "POST");
  assert.equal(xhr.url, "/api/upload");
  assert.equal(xhr.sent, true);

  pass("Маршрут загрузки сохранён");

  assert.equal(xhr.timeout, 300000);

  pass("Таймаут загрузки 5 минут");

  xhr.progress(25, 100);
  xhr.progress(25, 100);
  xhr.progress(50, 100);
  xhr.progress(100, 100);

  assert.deepEqual(
    progress,
    [0, 25, 50, 99]
  );

  pass("Корректный прогресс до ответа сервера");

  xhr.respond(200, {
    url: "/uploads/test.txt",
    name: "test.txt",
    type: "file"
  });

  const result = await upload;

  assert.equal(
    result.url,
    "/uploads/test.txt"
  );

  assert.equal(progress.at(-1), 100);

  pass("100 процентов после успешного ответа");

  xhr.progress(20, 100);

  assert.equal(progress.at(-1), 100);

  pass("Игнорирование событий завершённой загрузки");

  const timed = api.upload(
    file,
    "file",
    {
      onProgress() {},
      timeoutMs: 1000
    }
  );

  assert.equal(latest().timeout, 1000);

  latest().dispatchEvent(new Event("timeout"));

  await assert.rejects(
    timed,
    error => error.code === "UPLOAD_TIMEOUT"
  );

  pass("Обработка таймаута загрузки");

  const cancelled = new AbortController();

  const cancelUpload = api.upload(
    file,
    "file",
    {
      onProgress() {},
      signal: cancelled.signal
    }
  );

  const cancelXHR = latest();

  cancelled.abort();

  await assert.rejects(
    cancelUpload,
    error => error.code === "UPLOAD_ABORTED"
  );

  assert.equal(cancelXHR.aborted, true);

  pass("Отмена активной загрузки");

  const alreadyCancelled = new AbortController();

  alreadyCancelled.abort();

  const countBefore = env.requests.length;

  await assert.rejects(
    api.upload(file, "file", {
      onProgress() {},
      signal: alreadyCancelled.signal
    }),
    error => error.code === "UPLOAD_ABORTED"
  );

  assert.equal(
    env.requests.length,
    countBefore
  );

  pass("Предварительная отмена загрузки");

  const serverError = api.upload(
    file,
    "file",
    { onProgress() {} }
  );

  latest().respond(413, {
    error: "File too large"
  });

  await assert.rejects(
    serverError,
    error =>
      error.status === 413 &&
      error.code === "HTTP_ERROR"
  );

  pass("Сохранение HTTP-ошибок");

  const invalid = api.upload(
    file,
    "file",
    { onProgress() {} }
  );

  latest().respond(200, "invalid-json");

  await assert.rejects(
    invalid,
    error => error.code === "INVALID_RESPONSE"
  );

  pass("Проверка некорректного ответа");

  const network = api.upload(
    file,
    "file",
    { onProgress() {} }
  );

  latest().dispatchEvent(new Event("error"));

  await assert.rejects(
    network,
    error => error.code === "NETWORK_ERROR"
  );

  pass("Обработка сетевой ошибки");

  const brokenCallback = api.upload(
    file,
    "file",
    {
      onProgress() {
        throw new Error("UI callback test");
      }
    }
  );

  latest().progress(50, 100);

  latest().respond(200, {
    url: "/uploads/ok.txt"
  });

  const callbackResult = await brokenCallback;

  assert.equal(
    callbackResult.url,
    "/uploads/ok.txt"
  );

  pass("Ошибка интерфейса не прерывает загрузку");

  env.mockFetch(async (url, options) => {
    assert.equal(url, "/api/upload");
    assert.equal(options.method, "POST");

    return {
      status: 200,

      async text() {
        return JSON.stringify({
          url: "/uploads/fetch.txt"
        });
      }
    };
  });

  const fallback = await api.upload(
    file,
    "file"
  );

  assert.equal(
    fallback.url,
    "/uploads/fetch.txt"
  );

  pass("Загрузка без обработчика прогресса");

  env.mockFetch((url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener(
        "abort",
        () => reject(new Error("Aborted")),
        { once: true }
      );
    })
  );

  await assert.rejects(
    api.upload(file, "file", {
      timeoutMs: 20
    }),
    error => error.code === "UPLOAD_TIMEOUT"
  );

  pass("Таймаут загрузки через fetch");

  const fetchController = new AbortController();

  const fetchUpload = api.upload(
    file,
    "file",
    {
      signal: fetchController.signal
    }
  );

  fetchController.abort();

  await assert.rejects(
    fetchUpload,
    error => error.code === "UPLOAD_ABORTED"
  );

  pass("Отмена загрузки через fetch");

  log("");
  log("Локальных тестов пройдено: " + passed);

  return passed;
}

async function install() {
  const originalBuffer = fs.readFileSync(SOURCE);
  const original = originalBuffer.toString("utf8");

  if (fs.existsSync(MANIFEST)) {
    const installed = JSON.parse(
      fs.readFileSync(MANIFEST, "utf8")
    );

    if (
      hash(originalBuffer) === installed.improvedHash
    ) {
      log("LOVEGRAM v2.2.1 уже установлен.");
      return;
    }

    if (
      hash(originalBuffer) !== installed.originalHash
    ) {
      stop("api.js был изменён после обновления.");
    }
  }

  if (!fs.existsSync(PREVIOUS)) {
    stop(
      "Не найден отчёт v2.2. " +
      "Нужно проверить установку предыдущего обновления."
    );
  }

  const previous = JSON.parse(
    fs.readFileSync(PREVIOUS, "utf8")
  );

  if (
    hash(originalBuffer) !== previous.improvedHash
  ) {
    stop(
      "api.js отличается от установленной версии v2.2. " +
      "Замена отменена для сохранения твоих изменений."
    );
  }

  log("OK: подтверждена установка v2.2");

  syntax(original);

  log("OK: исходный api.js");

  const candidate = build(original);

  syntax(candidate);

  log("OK: улучшенный api.js");

  const passed = await tests(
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

  const info = {
    version: "2.2.1",
    created: new Date().toISOString(),
    file: "public/js/api.js",
    originalHash: hash(originalBuffer),
    improvedHash: hash(candidate),
    testsPassed: passed
  };

  if (!fs.existsSync(MANIFEST)) {
    fs.writeFileSync(
      MANIFEST,
      JSON.stringify(info, null, 2),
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
      existing.originalHash !== info.originalHash ||
      existing.improvedHash !== info.improvedHash
    ) {
      stop("Обнаружен другой отчёт обновления.");
    }
  }

  replaceFile(
    candidate,
    info.originalHash
  );

  try {
    const installed = fs.readFileSync(SOURCE);

    if (
      hash(installed) !== info.improvedHash
    ) {
      stop("Не совпадает контрольная сумма.");
    }

    syntax(installed.toString("utf8"));

  } catch (error) {
    if (
      hash(fs.readFileSync(SOURCE)) ===
      info.improvedHash
    ) {
      replaceFile(
        originalBuffer,
        info.improvedHash
      );

      log("Выполнен автоматический откат.");
    }

    throw error;
  }

  log("");
  log("============================================");
  log("      LOVEGRAM v2.2.1 УСТАНОВЛЕН");
  log("============================================");
  log("");
  log("Обновлён: public/js/api.js");
  log("Резервная копия: " + BACKUP);
  log("");
  log(
    "Размер: " +
    (Buffer.byteLength(candidate) / 1024).toFixed(2) +
    " KB"
  );
  log("");
  log("Следующая команда: npm run check");
}

function rollback() {
  if (
    !fs.existsSync(MANIFEST) ||
    !fs.existsSync(BACKUP)
  ) {
    stop("Резервная копия v2.2.1 не найдена.");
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
    log("Версия v2.2 уже установлена.");
    return;
  }

  if (hash(current) !== info.improvedHash) {
    stop(
      "api.js изменён после обновления. " +
      "Автоматический откат отменён."
    );
  }

  syntax(backup.toString("utf8"));

  replaceFile(
    backup,
    info.improvedHash
  );

  assert.equal(
    hash(fs.readFileSync(SOURCE)),
    info.originalHash
  );

  log("Откат выполнен.");
  log("Восстановлена версия API v2.2.");
}

try {
  log("");
  log("============================================");
  log("       LOVEGRAM UPGRADE v2.2.1");
  log("       Attachment Upload Stability");
  log("============================================");
  log("");
  log("Node.js: " + process.version);
  log("Проект: " + ROOT);
  log("");

  if (!fs.existsSync(SOURCE)) {
    stop("Не найден public/js/api.js");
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