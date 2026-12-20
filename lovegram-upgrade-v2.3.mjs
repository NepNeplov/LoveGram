import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const APP = path.join(
  ROOT,
  "public",
  "js",
  "app"
);

const DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.3"
);

const MANIFEST = path.join(DIR, "manifest.json");

const FILES = [
  "messageSendController.js",
  "localMessageDelivery.js"
];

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

function syntax(code, label) {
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
      "Ошибка синтаксиса " +
      label +
      "\n" +
      (result.stderr || result.error?.message || "")
    );
  }
}

function normalize(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ");
}

function restoreLines(text, original) {
  if (original.includes("\r\n")) {
    return text.replace(/\n/g, "\r\n");
  }

  return text;
}

function replaceOnce(text, oldText, newText, label) {
  const index = text.indexOf(oldText);

  if (
    index < 0 ||
    text.indexOf(oldText, index + oldText.length) >= 0
  ) {
    stop(
      "Не найден однозначный фрагмент: " + label
    );
  }

  log("OK: " + label);

  return (
    text.slice(0, index) +
    newText +
    text.slice(index + oldText.length)
  );
}

function atomicReplace(target, content, expectedHash) {
  const temporary =
    target + "." + crypto.randomUUID() + ".tmp";

  try {
    fs.writeFileSync(temporary, content, {
      flag: "wx"
    });

    if (
      hash(fs.readFileSync(temporary)) !== hash(content)
    ) {
      stop("Не удалось проверить временный файл.");
    }

    if (
      hash(fs.readFileSync(target)) !== expectedHash
    ) {
      stop(
        "Файл изменился во время установки: " +
        target
      );
    }

    fs.renameSync(temporary, target);

  } finally {
    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}

const SEND_CURRENT = String.raw`  // LOVEGRAM MESSAGE STABILITY v2.3

  async function sendCurrent() {
    if (state.isSendingMessage) return;

    const activeConversationId = state.activeId;

    if (
      activeConversationId == null ||
      activeConversationId === ""
    ) {
      return;
    }

    if (state.isUploadingAttachment) {
      toast("Дождись загрузки вложения");
      return;
    }

    if (isActiveChatBlocked()) {
      toast("Пользователь заблокирован локально");
      return;
    }

    const input = $("#msgInput");

    if (!input) return;

    const originalInput = input.value;
    const text = originalInput.trim();

    const editingId = state.editingId;

    if (editingId) {
      if (!text) return;

      state.isSendingMessage = true;

      try {
        refreshSendEnabled();

        const shaped = await api.editMessage(
          editingId,
          text
        );

        if (!shaped || shaped.id == null) {
          throw new Error(
            "Не удалось подтвердить изменение сообщения."
          );
        }

        applyMessageUpdate(shaped);

        const sameConversation =
          state.activeId === activeConversationId;

        const sameEdit =
          state.editingId === editingId;

        const sameInput =
          $("#msgInput") === input;

        if (
          sameConversation &&
          sameEdit &&
          sameInput &&
          input.value === originalInput
        ) {
          cancelComposerAux();

          input.value = "";

          autoGrow(input);
        }

      } catch (error) {
        toast(
          error?.message ||
          "Не удалось изменить сообщение"
        );

      } finally {
        state.isSendingMessage = false;
        refreshSendEnabled();
      }

      return;
    }

    const attachments = attachmentDraftList();

    if (!text && !attachments.length) return;

    state.isSendingMessage = true;

    let hasFailedPayload = false;
    let startedSending = false;

    try {
      refreshSendEnabled();

      const shouldAutoTitleAiChat =
        shouldAutoTitleActiveAiChat(text);

      const payloads = buildOutgoingMessagePayloads({
        text,
        attachments,
        replyToId: state.replyTo?.id || null
      });

      if (!payloads.length) return;

      if (state.activeId !== activeConversationId) {
        return;
      }

      input.value = "";
      autoGrow(input);

      clearChatDraft(activeConversationId);

      Object.assign(
        state,
        clearAttachmentDraftState()
      );

      const preview = $("#attachPreview");

      if (preview) {
        preview.innerHTML = "";
      }

      cancelComposerAux();
      refreshSendEnabled();

      startedSending = true;

      for (const payload of payloads) {
        const message = await sendPayloadOptimistically(
          activeConversationId,
          payload
        );

        if (!message) {
          hasFailedPayload = true;
        }
      }

      if (
        shouldAutoTitleAiChat &&
        !hasFailedPayload &&
        state.activeId === activeConversationId
      ) {
        try {
          const result = autoTitleActiveAiChat(text);

          if (
            result &&
            typeof result.then === "function"
          ) {
            Promise.resolve(result).catch(() => {});
          }

        } catch {
          // Title generation must not fail message delivery.
        }
      }

    } catch (error) {
      toast(
        error?.message ||
        "Не удалось отправить сообщение"
      );

    } finally {
      state.isSendingMessage = false;

      if (startedSending) {
        try {
          socket.sendTyping(
            activeConversationId,
            false
          );
        } catch {
          // Sending a typing event is optional.
        }
      }

      refreshSendEnabled();
    }

    if (hasFailedPayload) {
      toast(
        "Не удалось отправить. Нажми «Повторить» в сообщении."
      );
    }
  }`;

function updateSendController(original) {
  let text = normalize(original);

  if (text.includes("MESSAGE STABILITY v2.3")) {
    stop("messageSendController уже обновлён.");
  }

  const startMarker = "  async function sendCurrent() {";

  const endMarker = "  return {\n    sendCurrent,";

  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start);

  if (
    start < 0 ||
    end <= start ||
    text.lastIndexOf(startMarker) !== start
  ) {
    stop("Не найдена исходная функция sendCurrent.");
  }

  const block = text.slice(start, end);

  const expected = [
    "if (state.isSendingMessage) return;",
    "if (state.isUploadingAttachment)",
    "if (isActiveChatBlocked())",
    "if (state.editingId)",
    "await api.editMessage(state.editingId, text)",
    "applyMessageUpdate(shaped)",
    "const attachments = attachmentDraftList()",
    "const activeConversationId = state.activeId",
    "buildOutgoingMessagePayloads(",
    "clearChatDraft(state.activeId)",
    "clearAttachmentDraftState()",
    "await sendPayloadOptimistically(",
    "autoTitleActiveAiChat(text)",
    "socket.sendTyping(activeConversationId, false)"
  ];

  for (const marker of expected) {
    if (!block.includes(marker)) {
      stop(
        "Исходный sendCurrent отличается: " +
        marker
      );
    }
  }

  if (block.length > 3500) {
    stop(
      "sendCurrent содержит дополнительные изменения."
    );
  }

  const additionalFunctions = block.match(
    /\bfunction\s+\w+\s*\(/g
  ) || [];

  if (additionalFunctions.length !== 1) {
    stop("Найдены дополнительные функции в sendCurrent.");
  }

  text =
    text.slice(0, start) +
    SEND_CURRENT +
    "\n\n" +
    text.slice(end);

  log("OK: сохранение текста при ошибке редактирования");
  log("OK: проверка активного диалога");
  log("OK: проверка состояния поля ввода");
  log("OK: контроль автоматического заголовка LoveAI");
  log("OK: сброс состояния отправки");

  return restoreLines(text, original);
}

function updateDelivery(original) {
  let text = normalize(original);

  if (text.includes("DELIVERY STABILITY v2.3")) {
    stop("localMessageDelivery уже обновлён.");
  }

  text = replaceOnce(
    text,

    "  function replace(tempId, realMessage) {",

    "  // LOVEGRAM DELIVERY STABILITY v2.3\n" +
    "  const pendingRetries = new Set();\n\n" +
    "  function replace(tempId, realMessage) {",

    "Добавлен контроль активных повторных отправок"
  );

  const oldRetry = `  async function retry(tempId) {
    const message = findMessage(tempId);
    const payload = message?._retryPayload;
    const conversationId = message?.conversationId || state.activeId;
    if (!message || !payload || !conversationId) return;
    updateStatus(conversationId, tempId, "sending", payload);
    try {
      const sent = await api.sendMessage(conversationId, payload);
      replace(tempId, sent);
      bumpConversation(conversationId, sent, conversationId === state.activeId);
    } catch (error) {
      updateStatus(conversationId, tempId, "failed", payload, error.message);
      toast(error.message || "Не удалось отправить сообщение");
    }
  }`;

  const newRetry = `  async function retry(tempId) {
    if (tempId == null) return;

    const message = findMessage(tempId);

    const payload = message?._retryPayload;

    const conversationId =
      message?.conversationId || state.activeId;

    if (
      !message ||
      !payload ||
      !conversationId ||
      message.localStatus === "sending"
    ) {
      return;
    }

    const retryKey = JSON.stringify([
      String(conversationId),
      String(tempId)
    ]);

    if (pendingRetries.has(retryKey)) {
      return;
    }

    pendingRetries.add(retryKey);

    try {
      updateStatus(
        conversationId,
        tempId,
        "sending",
        payload
      );

      let sent;

      try {
        sent = await api.sendMessage(
          conversationId,
          payload
        );

      } catch (error) {
        const description =
          error?.message ||
          "Не удалось отправить сообщение";

        updateStatus(
          conversationId,
          tempId,
          "failed",
          payload,
          description
        );

        toast(description);

        return;
      }

      if (
        !sent ||
        sent.id == null ||
        sent.conversationId == null ||
        String(sent.conversationId) !== String(conversationId)
      ) {
        const description =
          "Сервер не подтвердил отправку. Проверь историю чата.";

        updateStatus(
          conversationId,
          tempId,
          "failed",
          payload,
          description
        );

        toast(description);

        return;
      }

      replace(tempId, sent);

      bumpConversation(
        conversationId,
        sent,
        conversationId === state.activeId
      );

    } finally {
      pendingRetries.delete(retryKey);
    }
  }`;

  text = replaceOnce(
    text,
    oldRetry,
    newRetry,
    "Защита от параллельной повторной отправки"
  );

  text = replaceOnce(
    text,

    "    bumpConversation(conversationId, localMessage, true);",

    "    bumpConversation(\n" +
    "      conversationId,\n" +
    "      localMessage,\n" +
    "      conversationId === state.activeId\n" +
    "    );",

    "Учёт активного диалога при локальной отправке"
  );

  text = replaceOnce(
    text,

    "      bumpConversation(conversationId, msg, true);",

    "      bumpConversation(\n" +
    "        conversationId,\n" +
    "        msg,\n" +
    "        conversationId === state.activeId\n" +
    "      );",

    "Учёт активного диалога после ответа сервера"
  );

  return restoreLines(text, original);
}

async function importCandidate(code) {
  const rewritten = code.replace(
    /from\s+["'](\.\/[^"']+)["']/g,

    (_, relativePath) => {
      const fullPath = path.resolve(
        APP,
        relativePath
      );

      if (!fs.existsSync(fullPath)) {
        stop("Не найден импорт: " + relativePath);
      }

      return (
        "from " +
        JSON.stringify(
          pathToFileURL(fullPath).href
        )
      );
    }
  );

  const url =
    "data:text/javascript;base64," +
    Buffer.from(rewritten, "utf8").toString("base64");

  return import(url);
}

function deferred() {
  let resolve;
  let reject;

  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });

  return {
    promise,
    resolve,
    reject
  };
}

async function runTests(sendCode, deliveryCode) {
  log("");
  log("Запуск локальных тестов сообщений...");
  log("");

  const sendModule = await importCandidate(sendCode);

  const deliveryModule = await importCandidate(
    deliveryCode
  );

  const createSend =
    sendModule.createMessageSendController;

  const createDelivery =
    deliveryModule.createLocalMessageDeliveryController;

  assert.equal(typeof createSend, "function");
  assert.equal(typeof createDelivery, "function");

  let passed = 0;

  function pass(name) {
    passed++;
    log("PASS: " + name);
  }

  function setup() {
    const input = { value: "Привет" };
    const preview = { innerHTML: "" };

    const state = {
      activeId: "chat-1",
      editingId: null,
      isSendingMessage: false,
      isUploadingAttachment: false,
      attachments: [],
      attachment: null,
      replyTo: null
    };

    const calls = {
      sends: [],
      edits: [],
      toasts: [],
      titles: [],
      typing: [],
      cleared: []
    };

    const dependencies = {
      state,

      api: {
        async editMessage(id, text) {
          calls.edits.push({ id, text });

          return {
            id,
            content: text,
            conversationId: "chat-1"
          };
        }
      },

      socket: {
        sendTyping(id, value) {
          calls.typing.push({ id, value });
        }
      },

      $(selector) {
        if (selector === "#msgInput") return input;
        if (selector === "#attachPreview") return preview;

        return null;
      },

      toast(message) {
        calls.toasts.push(message);
      },

      autoGrow() {},

      refreshSendEnabled() {},

      isActiveChatBlocked() {
        return false;
      },

      applyMessageUpdate() {},

      cancelComposerAux() {
        state.editingId = null;
        state.replyTo = null;
      },

      attachmentDraftList() {
        return state.attachments;
      },

      clearChatDraft(id) {
        calls.cleared.push(id);
      },

      async sendPayloadOptimistically(id, payload) {
        calls.sends.push({ id, payload });

        return {
          id: "message-1",
          conversationId: id
        };
      },

      shouldAutoTitleActiveAiChat() {
        return false;
      },

      autoTitleActiveAiChat(text) {
        calls.titles.push(text);
      }
    };

    return {
      state,
      input,
      calls,
      dependencies
    };
  }

  {
    const t = setup();

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 1);
    assert.equal(t.calls.sends[0].id, "chat-1");

    assert.equal(
      t.calls.sends[0].payload.content,
      "Привет"
    );

    assert.equal(t.input.value, "");
    assert.equal(t.state.isSendingMessage, false);

    pass("Обычная отправка сообщения");
  }

  {
    const t = setup();

    t.state.editingId = "m1";

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.edits.length, 1);
    assert.equal(t.calls.sends.length, 0);
    assert.equal(t.input.value, "");
    assert.equal(t.state.editingId, null);

    pass("Успешное редактирование");
  }

  {
    const t = setup();

    t.state.editingId = "m1";

    t.dependencies.api.editMessage = async () => {
      throw new Error("Network test");
    };

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.input.value, "Привет");
    assert.equal(t.state.editingId, "m1");
    assert.equal(t.state.isSendingMessage, false);
    assert.equal(t.calls.toasts.length, 1);

    pass("Сохранение текста при ошибке");
  }

  {
    const t = setup();

    t.state.editingId = "m1";

    const operation = deferred();

    t.dependencies.api.editMessage =
      () => operation.promise;

    const pending =
      createSend(t.dependencies).sendCurrent();

    t.state.activeId = "chat-2";
    t.state.editingId = null;
    t.input.value = "Новый текст";

    operation.resolve({
      id: "m1",
      conversationId: "chat-1"
    });

    await pending;

    assert.equal(t.input.value, "Новый текст");
    assert.equal(t.state.activeId, "chat-2");

    pass("Защита поля ввода другого чата");
  }

  {
    const t = setup();

    t.state.editingId = "m1";

    const operation = deferred();

    t.dependencies.api.editMessage =
      () => operation.promise;

    const pending =
      createSend(t.dependencies).sendCurrent();

    t.input.value = "Изменено ещё раз";

    operation.resolve({
      id: "m1",
      conversationId: "chat-1"
    });

    await pending;

    assert.equal(
      t.input.value,
      "Изменено ещё раз"
    );

    pass("Сохранение нового текста во время запроса");
  }

  {
    const t = setup();

    t.state.activeId = null;

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 0);
    assert.equal(t.input.value, "Привет");

    pass("Нет отправки без получателя");
  }

  {
    const t = setup();

    t.state.isUploadingAttachment = true;

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 0);
    assert.equal(t.calls.toasts.length, 1);

    pass("Блокировка отправки во время загрузки");
  }

  {
    const t = setup();

    t.dependencies.isActiveChatBlocked = () => true;

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 0);

    pass("Сохранение локальной блокировки");
  }

  {
    const t = setup();

    const operation = deferred();

    let count = 0;

    t.dependencies.sendPayloadOptimistically = () => {
      count++;
      return operation.promise;
    };

    const controller = createSend(t.dependencies);

    const first = controller.sendCurrent();

    await controller.sendCurrent();

    assert.equal(count, 1);

    operation.resolve({
      id: "m1",
      conversationId: "chat-1"
    });

    await first;

    assert.equal(t.state.isSendingMessage, false);

    pass("Защита от двойной отправки");
  }

  {
    const t = setup();

    t.dependencies.shouldAutoTitleActiveAiChat =
      () => true;

    const operation = deferred();

    t.dependencies.sendPayloadOptimistically =
      () => operation.promise;

    const pending =
      createSend(t.dependencies).sendCurrent();

    t.state.activeId = "chat-2";

    operation.resolve({
      id: "m1",
      conversationId: "chat-1"
    });

    await pending;

    assert.equal(t.calls.titles.length, 0);

    pass("Защита заголовка другого диалога LoveAI");
  }

  {
    const t = setup();

    t.dependencies.shouldAutoTitleActiveAiChat =
      () => true;

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.titles.length, 1);

    pass("Сохранение автоматического заголовка LoveAI");
  }

  {
    const t = setup();

    t.state.attachments = [
      {
        type: "image",
        url: "/uploads/a.jpg",
        name: "a.jpg",
        size: 1200
      },
      {
        type: "image",
        url: "/uploads/b.jpg",
        name: "b.jpg",
        size: 1300
      }
    ];

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 2);

    assert.equal(
      t.calls.sends[0].payload.content,
      "Привет"
    );

    assert.equal(
      t.calls.sends[1].payload.content,
      ""
    );

    assert.equal(t.state.attachments.length, 0);

    pass("Несколько вложений с подписью");
  }

  {
    const t = setup();

    t.dependencies.shouldAutoTitleActiveAiChat =
      () => {
        throw new Error("Preparation test");
      };

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.state.isSendingMessage, false);
    assert.equal(t.input.value, "Привет");

    pass("Сброс состояния при ошибке подготовки");
  }

  {
    const t = setup();

    t.dependencies.$ = () => null;

    await createSend(t.dependencies).sendCurrent();

    assert.equal(t.calls.sends.length, 0);

    pass("Обработка отсутствующего поля ввода");
  }

  {
    const state = {
      activeId: "chat-1",
      me: { id: "user-1" },

      messagesCache: new Map([
        [
          "chat-1",
          [
            {
              id: "local-1",
              conversationId: "chat-1",
              senderId: "user-1",
              localStatus: "failed",

              _retryPayload: {
                content: "Retry",
                type: "text"
              }
            }
          ]
        ]
      ])
    };

    const operation = deferred();

    let count = 0;

    const delivery = createDelivery({
      state,

      api: {
        sendMessage() {
          count++;
          return operation.promise;
        }
      },

      renderMessages() {},
      appendOrUpdateMessage() {},
      bumpConversation() {},
      toast() {},

      findMessage(id) {
        return state.messagesCache
          .get("chat-1")
          .find(message => message.id === id);
      }
    });

    const first = delivery.retry("local-1");

    await delivery.retry("local-1");
    await delivery.retry("local-1");

    assert.equal(count, 1);

    pass("Одна повторная отправка одновременно");

    operation.resolve({
      id: "real-1",
      conversationId: "chat-1",
      senderId: "user-1",
      content: "Retry"
    });

    await first;

    const messages = state.messagesCache.get("chat-1");

    assert.equal(messages.length, 1);
    assert.equal(messages[0].id, "real-1");

    pass("Замена временного сообщения настоящим");
  }

  {
    const state = {
      activeId: "chat-1",
      me: { id: "user-1" },

      messagesCache: new Map([
        [
          "chat-1",
          [
            {
              id: "local-2",
              conversationId: "chat-1",
              localStatus: "failed",
              _retryPayload: { content: "Retry" }
            }
          ]
        ]
      ])
    };

    let attempts = 0;

    const delivery = createDelivery({
      state,

      api: {
        async sendMessage() {
          attempts++;
          throw new Error("Network test");
        }
      },

      renderMessages() {},
      appendOrUpdateMessage() {},
      bumpConversation() {},
      toast() {},

      findMessage(id) {
        return state.messagesCache
          .get("chat-1")
          .find(message => message.id === id);
      }
    });

    await delivery.retry("local-2");
    await delivery.retry("local-2");

    assert.equal(attempts, 2);

    assert.equal(
      state.messagesCache.get("chat-1")[0].localStatus,
      "failed"
    );

    pass("Повторная попытка после завершившейся ошибки");
  }

  log("");
  log("Локальных тестов пройдено: " + passed);

  return passed;
}

function readManifest() {
  const info = JSON.parse(
    fs.readFileSync(MANIFEST, "utf8")
  );

  if (info.version !== "2.3") {
    stop("Некорректный отчёт обновления.");
  }

  for (const name of FILES) {
    if (
      !info.files?.[name]?.originalHash ||
      !info.files?.[name]?.improvedHash
    ) {
      stop("Не хватает данных в отчёте: " + name);
    }
  }

  return info;
}

async function install() {
  const items = [];

  const previous = fs.existsSync(MANIFEST)
    ? readManifest()
    : null;

  if (previous) {
    const installed = FILES.every(name => {
      const target = path.join(APP, name);

      return (
        hash(fs.readFileSync(target)) ===
        previous.files[name].improvedHash
      );
    });

    if (installed) {
      log("LOVEGRAM v2.3 уже установлен.");
      return;
    }
  }

  for (const name of FILES) {
    const target = path.join(APP, name);

    if (!fs.existsSync(target)) {
      stop("Не найден файл: " + target);
    }

    const original = fs.readFileSync(target);
    const originalText = original.toString("utf8");

    if (
      previous &&
      hash(original) !== previous.files[name].originalHash
    ) {
      stop(
        "Обнаружены другие изменения в " +
        name +
        ". Проверь состояние файлов или выполни откат."
      );
    }

    syntax(originalText, name);

    log("OK: исходный " + name);

    const candidate =
      name === "messageSendController.js"
        ? updateSendController(originalText)
        : updateDelivery(originalText);

    syntax(candidate, name);

    log("OK: новый синтаксис " + name);

    items.push({
      name,
      target,
      original,
      candidate,
      backup: path.join(DIR, name),
      originalHash: hash(original),
      improvedHash: hash(candidate)
    });
  }

  const passed = await runTests(
    items[0].candidate,
    items[1].candidate
  );

  fs.mkdirSync(DIR, { recursive: true });

  const manifest = {
    version: "2.3",
    created: new Date().toISOString(),
    testsPassed: passed,
    files: {}
  };

  for (const item of items) {
    if (!fs.existsSync(item.backup)) {
      fs.writeFileSync(
        item.backup,
        item.original,
        { flag: "wx" }
      );
    }

    if (
      hash(fs.readFileSync(item.backup)) !==
      item.originalHash
    ) {
      stop(
        "Ошибка проверки резервной копии: " +
        item.name
      );
    }

    if (
      previous &&
      previous.files[item.name].improvedHash !==
      item.improvedHash
    ) {
      stop("Отличается предыдущая версия обновления.");
    }

    manifest.files[item.name] = {
      originalHash: item.originalHash,
      improvedHash: item.improvedHash
    };

    log("BACKUP OK: " + item.name);
  }

  if (!fs.existsSync(MANIFEST)) {
    fs.writeFileSync(
      MANIFEST,
      JSON.stringify(manifest, null, 2),
      {
        flag: "wx",
        encoding: "utf8"
      }
    );
  }

  for (const item of items) {
    if (
      hash(fs.readFileSync(item.target)) !==
      item.originalHash
    ) {
      stop("Исходник изменился: " + item.name);
    }
  }

  const changed = [];

  try {
    for (const item of items) {
      atomicReplace(
        item.target,
        item.candidate,
        item.originalHash
      );

      changed.push(item);

      const installed = fs.readFileSync(item.target);

      if (hash(installed) !== item.improvedHash) {
        stop("Ошибка установки: " + item.name);
      }

      syntax(installed.toString("utf8"), item.name);

      log("INSTALLED: " + item.name);
    }

  } catch (error) {
    log("Ошибка установки. Попытка отката...");

    for (const item of changed.reverse()) {
      try {
        if (
          hash(fs.readFileSync(item.target)) ===
          item.improvedHash
        ) {
          atomicReplace(
            item.target,
            item.original,
            item.improvedHash
          );

          log("RESTORED: " + item.name);

        } else {
          log("CHECK REQUIRED: " + item.name);
        }

      } catch (rollbackError) {
        console.error(
          "Ошибка отката:",
          item.name,
          rollbackError.message
        );
      }
    }

    throw error;
  }

  log("");
  log("============================================");
  log("       LOVEGRAM v2.3 УСТАНОВЛЕН");
  log("============================================");
  log("");
  log("Обновлено файлов: " + items.length);
  log("Локальных тестов: " + passed);
  log("");
  log("Резервные копии:");
  log(DIR);
  log("");
  log("Далее: npm run check");
}

function rollback() {
  if (!fs.existsSync(MANIFEST)) {
    stop("Не найден отчёт v2.3.");
  }

  const info = readManifest();

  const items = [];

  for (const name of FILES) {
    const fileInfo = info.files[name];

    const target = path.join(APP, name);
    const backupPath = path.join(DIR, name);

    const backup = fs.readFileSync(backupPath);
    const current = fs.readFileSync(target);

    if (hash(backup) !== fileInfo.originalHash) {
      stop("Повреждена резервная копия: " + name);
    }

    if (
      hash(current) !== fileInfo.originalHash &&
      hash(current) !== fileInfo.improvedHash
    ) {
      stop(
        "Файл дополнительно изменён: " +
        name +
        ". Откат отменён."
      );
    }

    syntax(backup.toString("utf8"), name);

    items.push({
      name,
      target,
      backup,
      currentHash: hash(current),
      originalHash: fileInfo.originalHash
    });
  }

  for (const item of items) {
    if (item.currentHash === item.originalHash) {
      log("ORIGINAL: " + item.name);
      continue;
    }

    atomicReplace(
      item.target,
      item.backup,
      item.currentHash
    );

    assert.equal(
      hash(fs.readFileSync(item.target)),
      item.originalHash
    );

    log("RESTORED: " + item.name);
  }

  log("");
  log("Откат v2.3 выполнен.");
}

try {
  log("");
  log("============================================");
  log("       LOVEGRAM UPGRADE v2.3");
  log("       Message Delivery Stability");
  log("============================================");
  log("");
  log("Node.js: " + process.version);
  log("Проект: " + ROOT);
  log("");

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