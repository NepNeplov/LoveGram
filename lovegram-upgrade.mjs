/**
 * LoveGram Upgrade
 * Версия 1.0 — точечные исправления main.js
 *
 * Оригинальный main.js не перезаписывается.
 * Дополнительные npm-пакеты не требуются.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const SOURCE = path.join(
  ROOT,
  "public",
  "js",
  "main.js"
);

const OUTPUT = path.join(
  ROOT,
  "public",
  "js",
  "main.improved.js"
);

const BACKUP_DIR = path.join(
  ROOT,
  "lovegram-backups"
);

const timestamp = new Date()
  .toISOString()
  .replace(/[:.]/g, "-");

const BACKUP = path.join(
  BACKUP_DIR,
  `main-${timestamp}.js`
);

const REPORT = path.join(
  BACKUP_DIR,
  `report-${timestamp}.txt`
);

const changes = [];

function log(message = "") {
  console.log(message);
}

function stop(message) {
  throw new Error(message);
}

function hash(data) {
  return crypto
    .createHash("sha256")
    .update(data)
    .digest("hex");
}

function checkSyntax(code) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--check"],
    {
      input: code,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024
    }
  );

  if (result.error) {
    stop(result.error.message);
  }

  if (result.status !== 0) {
    stop(
      "Ошибка синтаксиса JavaScript:\n" +
      (result.stderr || result.stdout || "")
    );
  }
}

function run() {
  log();
  log("========================================");
  log("       LOVEGRAM UPGRADE v1.0");
  log("========================================");
  log();

  if (!fs.existsSync(SOURCE)) {
    stop(`Не найден исходный файл:\n${SOURCE}`);
  }

  if (fs.existsSync(OUTPUT)) {
    stop(
      "main.improved.js уже существует.\n" +
      "Переименуй его перед повторным запуском."
    );
  }

  const originalBuffer = fs.readFileSync(SOURCE);

  const original = originalBuffer.toString("utf8");

  const originalHash = hash(originalBuffer);

  const lineEnding = original.includes("\r\n")
    ? "\r\n"
    : "\n";

  let code = original.replace(/\r\n/g, "\n");

  log("Исходный файл:");
  log(SOURCE);

  log();
  log(
    `Размер: ${(originalBuffer.length / 1024).toFixed(2)} КБ`
  );

  log(`Количество строк: ${code.split("\n").length}`);

  log(`Node.js: ${process.version}`);

  log();

  if (
    !code.includes("function selectConversation(") ||
    !code.includes("function renderMessages(") ||
    !code.includes("function wireSocketEvents(") ||
    !code.includes("function setupLoveUniverse(")
  ) {
    stop(
      "Структура main.js отличается от ожидаемой. " +
      "Изменения отменены."
    );
  }

  log("Проверяю синтаксис оригинала...");

  checkSyntax(original);

  log("OK: исходный JavaScript прошёл проверку синтаксиса.");

  fs.mkdirSync(BACKUP_DIR, {
    recursive: true
  });

  fs.writeFileSync(BACKUP, originalBuffer, {
    flag: "wx"
  });

  if (hash(fs.readFileSync(BACKUP)) !== originalHash) {
    stop("Не удалось подтвердить целостность резервной копии.");
  }

  log("OK: резервная копия создана.");

  log();

  function replaceOnce(name, before, after) {
    const first = code.indexOf(before);

    if (first === -1) {
      stop(
        `Не найден ожидаемый фрагмент: ${name}.\n` +
        "Сборка остановлена. Оригинал не изменён."
      );
    }

    const second = code.indexOf(
      before,
      first + before.length
    );

    if (second !== -1) {
      stop(
        `Найдено несколько совпадений: ${name}.\n` +
        "Автоматическая замена отменена."
      );
    }

    code =
      code.slice(0, first) +
      after +
      code.slice(first + before.length);

    changes.push(name);

    log(`OK: ${name}`);
  }

  // ============================================
  // 1. Передача параметров мини-профиля
  // ============================================

  replaceOnce(
    "Исправлена передача параметров мини-профиля",

`function renderChatMiniProfileBody(user, profile = null) {
  return renderChatMiniProfileBodyHtml(user, profile, {
    avatarHtml,
    escapeHtml: socialEscape,
    formatNumber: fmtNum,
    lastSeenLabel,
  });
}`,

`function renderChatMiniProfileBody(user, profile = null, options = {}) {
  return renderChatMiniProfileBodyHtml(user, profile, {
    avatarHtml,
    escapeHtml: socialEscape,
    formatNumber: fmtNum,
    lastSeenLabel,
    ...options,
  });
}`
  );

  // ============================================
  // 2. Кнопка открытия медиа
  // ============================================

  replaceOnce(
    "Исправлено открытие медиа чата",

    `$("#chatMediaBtn")?.addEventListener("click", openChatMediaModal);`,

    `$("#chatMediaBtn")?.addEventListener("click", () => openChatMediaModal("all"));`
  );

  // ============================================
  // 3. Оптимизация выделения сообщений
  // ============================================

  replaceOnce(
    "Оптимизирован поиск выделенных сообщений",

`function syncMessageSelectionRows() {
  const active = state.messageSelectionMode;
  $("#chatPane")?.classList.toggle("message-selection-active", active);
  $$(".msg-row", $("#messages")).forEach((row) => {
    const message = findMessage(row.dataset.msgId);`,

`function syncMessageSelectionRows() {
  const active = state.messageSelectionMode;

  const messageIndex = new Map(
    (state.messagesCache.get(state.activeId) || [])
      .map(message => [String(message.id), message])
  );

  $("#chatPane")?.classList.toggle("message-selection-active", active);

  $$(".msg-row", $("#messages")).forEach((row) => {
    const message = messageIndex.get(String(row.dataset.msgId));`
  );

  // ============================================
  // 4. Счётчик публикаций
  // ============================================

  replaceOnce(
    "Исправлено обновление количества публикаций",

`    profile.posts = (profile.posts || []).filter((post) => String(post.id) !== id);
    profile.savedPosts = (profile.savedPosts || []).filter((post) => String(post.id) !== id);
    profile.postsCount = profile.posts?.length || profile.postsCount || 0;`,

`    const previousPosts = profile.posts || [];

    const removedFromPosts = previousPosts.some(
      post => String(post.id) === id
    );

    profile.posts = previousPosts.filter(
      post => String(post.id) !== id
    );

    profile.savedPosts = (profile.savedPosts || []).filter(
      post => String(post.id) !== id
    );

    if (removedFromPosts) {
      profile.postsCount = Math.max(
        0,
        (Number(profile.postsCount) || previousPosts.length) - 1
      );
    }`
  );

  // ============================================
  // 5. Двойная реакция
  // ============================================

  replaceOnce(
    "Устранено дублирование двойной реакции",

`    row.addEventListener("dblclick", (e) => {
      if (e.target.closest("button,a,audio,video,input,textarea,.reply-quote,.msg-image")) return;
      e.preventDefault();
      e.stopPropagation();
      quickHeartMessage(row);
    });`,

`    // Двойное нажатие уже обрабатывается через lastTapAt.
    // Повторный вызов quickHeartMessage здесь не нужен.`
  );

  // ============================================
  // 6. Звуковые уведомления
  // ============================================

  replaceOnce(
    "Оптимизированы звуковые уведомления",

`function notifySound() {
  if (state.appSettings?.soundEffects === false) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine"; o.frequency.value = 720;
    g.gain.setValueAtTime(0.08, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.25);
  } catch (_) {}
}`,

`let notificationAudioContext = null;

async function notifySound() {
  if (state.appSettings?.soundEffects === false) return;

  try {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) return;

    if (
      !notificationAudioContext ||
      notificationAudioContext.state === "closed"
    ) {
      notificationAudioContext = new AudioContextClass();
    }

    const ctx = notificationAudioContext;

    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    if (ctx.state !== "running") return;

    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();

    const now = ctx.currentTime;

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(720, now);

    gain.gain.setValueAtTime(0.08, now);

    gain.gain.exponentialRampToValueAtTime(
      0.001,
      now + 0.25
    );

    oscillator.connect(gain);
    gain.connect(ctx.destination);

    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };

    oscillator.start(now);
    oscillator.stop(now + 0.25);

  } catch (error) {
    console.debug("Звук уведомления недоступен:", error);
  }
}`
  );

  // ============================================
  // 7. Проверка состояния заголовка чата
  // ============================================

  replaceOnce(
    "Добавлена проверка состояния заголовка чата",

`function renderChatHeader() {
  const d = state.activeDetail;
  const entity = d.type === "direct"`,

`function renderChatHeader() {
  const d = state.activeDetail;

  if (!d || !state.activeId) return;

  const entity = d.type === "direct"`
  );

  // ============================================
  // 8. Проверка функции свайпов
  // ============================================

  const swipeName = "shouldOpenConversationSwipe";

  const swipeOccurrences =
    code.match(/\bshouldOpenConversationSwipe\b/g) || [];

  if (
    swipeOccurrences.length === 1 &&
    code.includes(
      "shouldOpenConversationSwipe(offset, CONVERSATION_SWIPE_SHEET_THRESHOLD)"
    )
  ) {
    replaceOnce(
      "Добавлена функция определения порога свайпа",

`function conversationSwipeLimits() {`,

`function shouldOpenConversationSwipe(offset, threshold = 36) {
  const distance = Math.abs(Number(offset) || 0);
  return distance >= threshold;
}

function conversationSwipeLimits() {`
    );
  } else {
    log(
      `Пропуск: ${swipeName} уже существует ` +
      "или структура кода отличается."
    );
  }

  // ============================================
  // 9. Двойной экспорт LoveAI
  // ============================================

  const exportActions =
    code.match(/if \(action === 'export-page'\)/g) || [];

  if (exportActions.length === 2) {
    replaceOnce(
      "Устранено двойное выполнение экспорта LoveAI",

      `if (action === 'export-page') { const text =`,

      `if (action === 'copy-page') { const text =`
    );
  } else {
    log(
      "Пропуск: количество обработчиков экспорта " +
      "отличается от ожидаемого."
    );
  }

  // ============================================
  // 10. Отмена фотографии для истории
  // ============================================

  replaceOnce(
    "Исправлена отмена фотографии для истории",

`      if (!edited) { box.classList.add("hidden"); box.innerHTML = ""; return; }
      selectedStoryFile = edited;`,

`      if (!edited) {
        selectedStoryFile = null;
        fileInput.value = "";
        box.classList.add("hidden");
        box.innerHTML = "";
        return;
      }

      selectedStoryFile = edited;`
  );

  // ============================================
  // Контрольная проверка
  // ============================================

  log();
  log("Проверяю исправленную версию...");

  if (code === original.replace(/\r\n/g, "\n")) {
    stop("Изменения отсутствуют.");
  }

  if (
    code.length < original.replace(/\r\n/g, "\n").length * 0.95
  ) {
    stop(
      "Обнаружено неожиданное уменьшение файла. " +
      "Сохранение отменено."
    );
  }

  const finalCode =
    lineEnding === "\r\n"
      ? code.replace(/\n/g, "\r\n")
      : code;

  checkSyntax(finalCode);

  log("OK: синтаксис исправленного JavaScript корректен.");

  if (hash(fs.readFileSync(SOURCE)) !== originalHash) {
    stop(
      "Оригинальный файл изменился во время работы скрипта."
    );
  }

  const report = [
    "LOVEGRAM UPGRADE REPORT",
    "=======================",
    "",
    `Дата: ${new Date().toLocaleString("ru-RU")}`,
    `Node.js: ${process.version}`,
    "",
    `Исходный файл: ${SOURCE}`,
    `Резервная копия: ${BACKUP}`,
    `Исправленный файл: ${OUTPUT}`,
    "",
    `SHA-256 оригинала: ${originalHash}`,
    `SHA-256 новой версии: ${hash(finalCode)}`,
    "",
    `Количество исправлений: ${changes.length}`,
    "",
    ...changes.map(
      (item, index) => `${index + 1}. ${item}`
    ),
    "",
    "Синтаксис оригинала: OK",
    "Синтаксис новой версии: OK",
    "Оригинальный main.js не изменён.",
    "",
    "Функциональное тестирование приложения",
    "не выполнялось автоматически."
  ].join("\n");

  fs.writeFileSync(OUTPUT, finalCode, {
    encoding: "utf8",
    flag: "wx"
  });

  fs.writeFileSync(REPORT, report, {
    encoding: "utf8",
    flag: "wx"
  });

  log();
  log("========================================");
  log("           СБОРКА ЗАВЕРШЕНА");
  log("========================================");
  log();

  log(`Внесено исправлений: ${changes.length}`);

  log();
  log("Исправленный файл:");
  log(OUTPUT);

  log();
  log("Резервная копия:");
  log(BACKUP);

  log();
  log("Отчёт:");
  log(REPORT);

  log();
  log("Оригинальный main.js НЕ ИЗМЕНЁН.");
  log("Перед заменой проверь новую версию.");
  log();
}

try {
  run();
} catch (error) {
  console.error();
  console.error("========================================");
  console.error("          СБОРКА ОСТАНОВЛЕНА");
  console.error("========================================");
  console.error();
  console.error(error.message);
  console.error();
  console.error("Скрипт не перезаписывает main.js.");
  console.error();

  process.exitCode = 1;
}