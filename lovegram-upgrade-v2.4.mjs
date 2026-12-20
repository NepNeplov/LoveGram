import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERSION = "2.4";

const ROOT = path.dirname(
  fileURLToPath(import.meta.url)
);

const TARGET = path.join(
  ROOT,
  "public",
  "js",
  "main.js"
);

const BACKUP_DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.4"
);

const BACKUP = path.join(
  BACKUP_DIR,
  "main.original.js"
);

const MANIFEST = path.join(
  BACKUP_DIR,
  "manifest.json"
);

const MARKER =
  "LOVEGRAM PERFORMANCE TYPING ENGINE v2.4";

const args = process.argv.slice(2);

const mode = args[0] || "--install";

let passed = 0;

function log(message = "") {
  console.log(message);
}

function ok(message) {
  log("[OK] " + message);
}

function banner() {
  log("");
  log("==========================================");
  log(" LOVEGRAM PERFORMANCE ENGINE v2.4");
  log(" Typing / DOM / Timers / WebSocket");
  log("==========================================");
  log("");
}

function fail(message) {
  throw new Error(message);
}

function hash(data) {
  return crypto
    .createHash("sha256")
    .update(data)
    .digest("hex");
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function exists(file) {
  return fs.existsSync(file);
}

function checkSyntax(code, label) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--check"],
    {
      input: code,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024
    }
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    fail(
      label +
      " syntax error:\n" +
      (result.stderr || result.stdout || "")
    );
  }

  ok(label + " syntax");
}

function atomicReplace(file, content, expectedHash) {
  const temp = path.join(
    path.dirname(file),
    ".lovegram-v24-" +
      crypto.randomUUID() +
      ".tmp"
  );

  try {
    fs.writeFileSync(temp, content, {
      encoding: "utf8",
      flag: "wx"
    });

    if (hash(fs.readFileSync(temp)) !== hash(content)) {
      fail("Temporary file verification failed");
    }

    if (hash(fs.readFileSync(file)) !== expectedHash) {
      fail("Target changed during operation");
    }

    fs.renameSync(temp, file);

    if (hash(fs.readFileSync(file)) !== hash(content)) {
      fail("Installed file verification failed");
    }
  } finally {
    if (exists(temp)) {
      fs.unlinkSync(temp);
    }
  }
}

function transaction(file, before, after) {
  const beforeHash = hash(before);
  const afterHash = hash(after);

  try {
    atomicReplace(file, after, beforeHash);

    const installed = read(file);

    checkSyntax(installed, "Installed main.js");

    if (hash(installed) !== afterHash) {
      fail("Final SHA-256 mismatch");
    }
  } catch (error) {
    try {
      if (
        exists(file) &&
        hash(fs.readFileSync(file)) === afterHash
      ) {
        atomicReplace(file, before, afterHash);
        log("[RESTORED] Previous file restored");
      }
    } catch (restoreError) {
      log("[WARNING] Automatic restore failed");
      log(restoreError.message);
      log("Backup: " + BACKUP);
    }

    throw error;
  }
}

function replaceOnce(source, pattern, replacement, label) {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : pattern.flags + "g";

  const check = new RegExp(pattern.source, flags);

  const matches = [...source.matchAll(check)];

  if (matches.length !== 1) {
    fail(
      label +
      ": expected exactly one compatible block, found " +
      matches.length +
      ". No installation performed."
    );
  }

  const match = matches[0];

  const value =
    typeof replacement === "function"
      ? replacement(match)
      : replacement;

  const result =
    source.slice(0, match.index) +
    value +
    source.slice(match.index + match[0].length);

  ok(label);

  return result;
}

function collectInterface(source) {
  return source.match(
    /^\s*(?:import\b[^\r\n]*|export\b[^\r\n]*)/gm
  ) || [];
}

function test(label, callback) {
  callback();
  passed++;
  ok("TEST " + passed + ": " + label);
}

/* =========================================
   NEW TYPING RENDERER
========================================= */

const RENDER_ENGINE = String.raw`
// LOVEGRAM PERFORMANCE TYPING ENGINE v2.4

function lovegramSyncTypingRow() {
  const wrap = $("#messages");

  if (!wrap) return;

  const label = typingLabel() || "";

  const row = wrap.querySelector(
    ".live-typing-row"
  );

  if (!label && !row) return;

  const nearBottom = isMessagesNearBottom();

  const previousTop = wrap.scrollTop;

  let changed = false;

  if (!label) {
    row.remove();
    changed = true;
  } else if (!row) {
    const html = typingRowHtml().trim();

    if (html) {
      wrap.insertAdjacentHTML(
        "beforeend",
        html
      );

      changed = true;
    }
  } else {
    const text = row.querySelector("small");

    const dots = row.querySelector(
      ".typing-dots"
    );

    if (text && text.textContent !== label) {
      text.textContent = label;
      changed = true;
    }

    if (
      dots &&
      dots.getAttribute("aria-label") !== label
    ) {
      dots.setAttribute("aria-label", label);
      changed = true;
    }
  }

  if (!changed) return;

  if (nearBottom) {
    wrap.scrollTop = wrap.scrollHeight;
  } else if (wrap.scrollTop !== previousTop) {
    wrap.scrollTop = previousTop;
  }

  updateScrollDownButton();
}

function renderTypingState() {
  if (!state.activeId || !state.activeDetail) {
    return;
  }

  if (
    state.activeDetail.id != null &&
    String(state.activeDetail.id) !==
      String(state.activeId)
  ) {
    return;
  }

  if (
    $("#chatHeader")?.classList.contains("hidden")
  ) {
    return;
  }

  if (!applyTypingHeaderStatus()) {
    renderChatHeader();
  }

  lovegramSyncTypingRow();
}
`.trim();

/* =========================================
   OUTGOING TYPING ENGINE
========================================= */

const OUTGOING_ENGINE = String.raw`
const LOVEGRAM_TYPING_INTERVAL = 1200;
const LOVEGRAM_TYPING_STOP_DELAY = 2000;

let lovegramOutgoingTyping = null;

function lovegramStopOutgoingTyping() {
  const current = lovegramOutgoingTyping;

  if (!current) return;

  lovegramOutgoingTyping = null;

  clearTimeout(current.timer);

  socket.sendTyping(
    current.conversationId,
    false
  );
}

function lovegramNotifyOutgoingTyping(
  conversationId,
  text
) {
  if (!conversationId) {
    lovegramStopOutgoingTyping();
    return;
  }

  if (!String(text ?? "").trim()) {
    lovegramStopOutgoingTyping();
    return;
  }

  if (
    lovegramOutgoingTyping &&
    String(lovegramOutgoingTyping.conversationId)
      !== String(conversationId)
  ) {
    lovegramStopOutgoingTyping();
  }

  const now = Date.now();

  let current = lovegramOutgoingTyping;

  if (!current) {
    current = {
      conversationId,
      lastSentAt: null,
      timer: null
    };

    lovegramOutgoingTyping = current;
  }

  if (
    current.lastSentAt === null ||
    now < current.lastSentAt ||
    now - current.lastSentAt >=
      LOVEGRAM_TYPING_INTERVAL
  ) {
    socket.sendTyping(conversationId, true);
    current.lastSentAt = now;
  }

  clearTimeout(current.timer);

  current.timer = setTimeout(() => {
    if (lovegramOutgoingTyping !== current) {
      return;
    }

    lovegramStopOutgoingTyping();
  }, LOVEGRAM_TYPING_STOP_DELAY);
}
`.trim();

/* =========================================
   INCOMING TYPING ENGINE
========================================= */

const INCOMING_ENGINE = String.raw`
function showTyping(
  userId,
  isTyping,
  {
    conversationId = state.activeId,
    render = true
  } = {}
) {
  if (!conversationId || !userId) return;

  const convKey = String(conversationId);
  const userKey = String(userId);

  const timerKey = typingTimerKey(
    convKey,
    userKey
  );

  const previousTimer =
    state.typingTimers.get(timerKey);

  if (previousTimer != null) {
    clearTimeout(previousTimer);
  }

  state.typingTimers.delete(timerKey);

  let users = state.typingUsers.get(convKey);

  const wasTyping = !!users?.has(userKey);

  if (isTyping) {
    if (!users) {
      users = new Map();
      state.typingUsers.set(convKey, users);
    }

    if (!wasTyping) {
      users.set(
        userKey,
        typingUserSnapshot(userKey, convKey)
      );
    }

    const timer = setTimeout(() => {
      if (
        state.typingTimers.get(timerKey)
          !== timer
      ) {
        return;
      }

      showTyping(userKey, false, {
        conversationId: convKey
      });
    }, 5200);

    state.typingTimers.set(timerKey, timer);
  } else if (users) {
    users.delete(userKey);

    if (!users.size) {
      state.typingUsers.delete(convKey);
    }
  }

  const changed =
    wasTyping !== Boolean(isTyping);

  if (!render || !changed) return;

  if (
    convKey === String(state.activeId || "")
  ) {
    renderTypingState();
  }

  renderConvList();
}
`.trim();

/* =========================================
   PATCH GENERATOR
========================================= */

function buildImproved(original) {
  const eol = original.includes("\r\n")
    ? "\r\n"
    : "\n";

  const format = text =>
    text.replace(/\r?\n/g, eol);

  let code = original;

  if (code.includes(MARKER)) {
    fail("v2.4 marker already exists");
  }

  const reservedNames = [
    "lovegramSyncTypingRow",
    "lovegramStopOutgoingTyping",
    "lovegramNotifyOutgoingTyping",
    "lovegramOutgoingTyping",
    "LOVEGRAM_TYPING_INTERVAL",
    "LOVEGRAM_TYPING_STOP_DELAY"
  ];

  for (const name of reservedNames) {
    if (code.includes(name)) {
      fail("Unexpected existing identifier: " + name);
    }
  }

  code = replaceOnce(
    code,
    /^function renderTypingState\(\) \{\s*if \(!applyTypingHeaderStatus\(\)\) renderChatHeader\(\);\s*const nearBottom = isMessagesNearBottom\(\);\s*renderMessages\(\{\s*forceBottom:\s*nearBottom,\s*preserveScroll:\s*!nearBottom\s*\}\);\s*\}/m,
    format(
      RENDER_ENGINE +
      "\n\n" +
      OUTGOING_ENGINE
    ),
    "Incremental typing DOM renderer"
  );

  code = replaceOnce(
    code,
    /^function showTyping\(userId, isTyping, \{ conversationId = state\.activeId, render = true \} = \{\}\) \{[\s\S]*?^\}/m,
    match => {
      const block = match[0];

      const required = [
        "typingTimerKey(convKey, userKey)",
        "state.typingTimers",
        "state.typingUsers",
        "typingUserSnapshot(userKey, convKey)",
        "5200",
        "renderTypingState()",
        "renderConvList()"
      ];

      for (const item of required) {
        if (!block.includes(item)) {
          fail("Unexpected showTyping implementation: " + item);
        }
      }

      if (
        block.length > 1800 ||
        /\n(?:async )?function /.test(block)
      ) {
        fail("Unexpected showTyping boundaries");
      }

      return format(INCOMING_ENGINE);
    },
    "Incoming typing event deduplication"
  );

  code = replaceOnce(
    code,
    /^([ \t]*)socket\.sendTyping\(state\.activeId, true\);[ \t]*\r?\n[ \t]*clearTimeout\(input\._stopT\);[ \t]*\r?\n[ \t]*input\._stopT = setTimeout\(\(\) => socket\.sendTyping\(state\.activeId, false\), 2000\);/m,
    match => {
      const indent = match[1];

      return [
        indent + "lovegramNotifyOutgoingTyping(",
        indent + "  state.activeId,",
        indent + "  input.value",
        indent + ");"
      ].join(eol);
    },
    "Outgoing typing throttling and timer ownership"
  );

  code = replaceOnce(
    code,
    /^async function selectConversation\(id\) \{\s*clearMessageSelection\(false\);/m,
    format(
      "async function selectConversation(id) {\n" +
      "  lovegramStopOutgoingTyping();\n" +
      "  clearMessageSelection(false);"
    ),
    "Stop outgoing typing on conversation switch"
  );

  code = replaceOnce(
    code,
    /^function showEmptyChat\(\) \{\s*clearMessageSelection\(\);/m,
    format(
      "function showEmptyChat() {\n" +
      "  lovegramStopOutgoingTyping();\n" +
      "  clearMessageSelection();"
    ),
    "Stop outgoing typing when closing chat"
  );

  code = replaceOnce(
    code,
    /^function sendCurrentMessage\(\) \{\s*return getMessageSendController\(\)\.sendCurrent\(\);\s*\}/m,
    format(
      "function sendCurrentMessage() {\n" +
      "  lovegramStopOutgoingTyping();\n" +
      "  return getMessageSendController().sendCurrent();\n" +
      "}"
    ),
    "Stop pending typing timer on send"
  );

  code = replaceOnce(
    code,
    /^([ \t]*)showTyping\(m\.senderId, false, \{ conversationId: m\.conversationId, render: false \}\);[ \t]*\r?\n[ \t]*renderChatHeader\(\);/m,
    match => {
      const indent = match[1];

      return [
        indent +
          "showTyping(m.senderId, false, { conversationId: m.conversationId, render: false });",
        indent + "renderChatHeader();",
        indent + "lovegramSyncTypingRow();"
      ].join(eol);
    },
    "Clear stale typing row on incoming message"
  );

  return code;
}

/* =========================================
   STATIC VALIDATION
========================================= */

function validate(original, improved) {
  if (original === improved) {
    fail("No modifications detected");
  }

  assert.deepEqual(
    collectInterface(original),
    collectInterface(improved),
    "Module interface changed"
  );

  ok("Imports and exports preserved");

  if (!improved.includes(MARKER)) {
    fail("Performance marker missing");
  }

  if (improved.includes("input._stopT")) {
    fail("Legacy typing timer still exists");
  }

  const required = [
    "function renderMessages(",
    "function renderTypingState(",
    "function typingRowHtml(",
    "function typingLabel(",
    "function applyTypingHeaderStatus(",
    "function showTyping(",
    "function renderChatHeader(",
    "function appendOrUpdateMessage(",
    "function applyMessageUpdate(",
    "function wireSocketEvents(",
    "function renderConvList(",
    "function showEmptyChat(",
    "function sendCurrentMessage(",
    "function lovegramSyncTypingRow(",
    "function lovegramNotifyOutgoingTyping(",
    "function lovegramStopOutgoingTyping(",
    "let notificationAudioContext = null",
    "state.typingTimers",
    "state.typingUsers",
    "getMessageSendController().sendCurrent()",
    "setChatDraft(state.activeId, input.value)"
  ];

  for (const item of required) {
    if (!improved.includes(item)) {
      fail("Required code missing: " + item);
    }
  }

  const renderer = improved.match(
    /^function renderTypingState\(\) \{[\s\S]*?^\}/m
  );

  if (!renderer) {
    fail("Typing renderer not found");
  }

  if (renderer[0].includes("renderMessages(")) {
    fail("Full message rerender remains in typing renderer");
  }

  const originalRender = original.match(
    /^function renderMessages\([^\r\n]*[\s\S]*?^\}/m
  );

  const improvedRender = improved.match(
    /^function renderMessages\([^\r\n]*[\s\S]*?^\}/m
  );

  if (
    !originalRender ||
    !improvedRender ||
    originalRender[0] !== improvedRender[0]
  ) {
    fail("Original renderMessages was modified");
  }

  ok("Original message renderer preserved");
  ok("Legacy unsafe typing timer removed");
  ok("Essential function compatibility");
}

/* =========================================
   LOCAL SIMULATION
========================================= */

function createSimulation() {
  let now = 10000;
  let timerId = 0;

  let row = null;
  let nearBottom = true;
  let label = "";

  let hidden = false;

  const timers = new Map();
  const sent = [];

  const counters = {
    headers: 0,
    lists: 0,
    status: 0,
    inserts: 0,
    removes: 0,
    scrollUpdates: 0,
    fullRenders: 0
  };

  const messageNode = {
    id: "existing-message"
  };

  const audioNode = {
    currentTime: 42.5,
    paused: false
  };

  const wrap = {
    scrollTop: 350,
    scrollHeight: 1000,
    clientHeight: 400,

    messageNode,
    audioNode,

    querySelector(selector) {
      if (selector === ".live-typing-row") {
        return row;
      }

      return null;
    },

    insertAdjacentHTML(position, html) {
      assert.equal(position, "beforeend");

      assert.ok(
        html.includes("live-typing-row")
      );

      const small = {
        textContent: label
      };

      const dots = {
        value: label,

        getAttribute(name) {
          assert.equal(name, "aria-label");
          return this.value;
        },

        setAttribute(name, value) {
          assert.equal(name, "aria-label");
          this.value = value;
        }
      };

      row = {
        small,
        dots,

        querySelector(selector) {
          if (selector === "small") return small;

          if (selector === ".typing-dots") {
            return dots;
          }

          return null;
        },

        remove() {
          row = null;
          counters.removes++;
        }
      };

      counters.inserts++;
    }
  };

  Object.defineProperty(wrap, "innerHTML", {
    set() {
      throw new Error(
        "Full history DOM replacement attempted"
      );
    }
  });

  const state = {
    activeId: "A",

    activeDetail: {
      id: "A"
    },

    typingTimers: new Map(),
    typingUsers: new Map()
  };

  const sandbox = {
    state,

    Date: {
      now: () => now
    },

    socket: {
      sendTyping(id, value) {
        sent.push([id, value]);
      }
    },

    setTimeout(callback, delay) {
      const id = ++timerId;

      timers.set(id, {
        callback,
        due: now + delay
      });

      return id;
    },

    clearTimeout(id) {
      timers.delete(id);
    },

    $(selector) {
      if (selector === "#messages") {
        return wrap;
      }

      if (selector === "#chatHeader") {
        return {
          classList: {
            contains: () => hidden
          }
        };
      }

      return null;
    },

    typingTimerKey(a, b) {
      return a + ":" + b;
    },

    typingUserSnapshot(id, conversationId) {
      return {
        id,
        conversationId
      };
    },

    typingLabel() {
      return label;
    },

    typingRowHtml() {
      return label
        ? '<div class="live-typing-row"></div>'
        : "";
    },

    applyTypingHeaderStatus() {
      counters.status++;
      return !!label;
    },

    renderChatHeader() {
      counters.headers++;
    },

    renderConvList() {
      counters.lists++;
    },

    renderMessages() {
      counters.fullRenders++;

      throw new Error(
        "Unexpected full history render"
      );
    },

    isMessagesNearBottom() {
      return nearBottom;
    },

    updateScrollDownButton() {
      counters.scrollUpdates++;
    }
  };

  const context = vm.createContext(sandbox);

  vm.runInContext(
    [
      RENDER_ENGINE,
      OUTGOING_ENGINE,
      INCOMING_ENGINE
    ].join("\n\n"),
    context,
    {
      timeout: 1000
    }
  );

  function advance(milliseconds) {
    const target = now + milliseconds;

    let guard = 0;

    while (guard++ < 10000) {
      const next = [...timers.entries()]
        .filter(([, timer]) => timer.due <= target)
        .sort((a, b) => a[1].due - b[1].due)[0];

      if (!next) break;

      const [id, timer] = next;

      timers.delete(id);
      now = timer.due;
      timer.callback();
    }

    if (guard >= 10000) {
      fail("Timer simulation overflow");
    }

    now = target;
  }

  return {
    context,
    state,
    timers,
    sent,
    counters,
    wrap,
    messageNode,
    audioNode,
    advance,

    row: () => row,

    label(value) {
      label = value;
    },

    bottom(value) {
      nearBottom = value;
    },

    hide(value) {
      hidden = value;
    }
  };
}

/* =========================================
   PERFORMANCE TESTS
========================================= */

function runTests() {
  log("");
  log("Running local simulation tests...");
  log("");

  test("Typing row inserted without history render", () => {
    const s = createSimulation();

    s.label("Typing...");
    s.context.renderTypingState();

    assert.ok(s.row());
    assert.equal(s.counters.inserts, 1);
    assert.equal(s.counters.fullRenders, 0);
  });

  test("Existing message DOM identity preserved", () => {
    const s = createSimulation();

    s.label("Typing...");
    s.context.renderTypingState();

    assert.equal(
      s.wrap.messageNode,
      s.messageNode
    );
  });

  test("Existing audio element preserved", () => {
    const s = createSimulation();

    s.label("Typing...");
    s.context.renderTypingState();

    s.label("");
    s.context.renderTypingState();

    assert.equal(s.wrap.audioNode, s.audioNode);
    assert.equal(s.audioNode.currentTime, 42.5);
    assert.equal(s.audioNode.paused, false);
  });

  test("Repeated typing does not duplicate row", () => {
    const s = createSimulation();

    s.label("Typing...");

    for (let i = 0; i < 100; i++) {
      s.context.renderTypingState();
    }

    assert.equal(s.counters.inserts, 1);
    assert.equal(s.counters.fullRenders, 0);
  });

  test("Group typing label updates in place", () => {
    const s = createSimulation();

    s.label("Alice");
    s.context.renderTypingState();

    const original = s.row();

    s.label("Alice and Bob");
    s.context.renderTypingState();

    assert.equal(s.row(), original);

    assert.equal(
      s.row().small.textContent,
      "Alice and Bob"
    );
  });

  test("Accessible typing label updated", () => {
    const s = createSimulation();

    s.label("Alice");
    s.context.renderTypingState();

    s.label("Bob");
    s.context.renderTypingState();

    assert.equal(
      s.row().dots.value,
      "Bob"
    );
  });

  test("Typing row removed correctly", () => {
    const s = createSimulation();

    s.label("Typing...");
    s.context.renderTypingState();

    s.label("");
    s.context.renderTypingState();

    assert.equal(s.row(), null);
    assert.equal(s.counters.removes, 1);
  });

  test("Scroll preserved while reading history", () => {
    const s = createSimulation();

    s.bottom(false);
    s.wrap.scrollTop = 123;

    s.label("Typing...");
    s.context.renderTypingState();

    assert.equal(s.wrap.scrollTop, 123);
  });

  test("Bottom position follows typing row", () => {
    const s = createSimulation();

    s.bottom(true);

    s.label("Typing...");
    s.context.renderTypingState();

    assert.equal(
      s.wrap.scrollTop,
      s.wrap.scrollHeight
    );
  });

  test("First outgoing typing sent immediately", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    assert.deepEqual(
      s.sent,
      [["A", true]]
    );
  });

  test("Rapid input events throttled", () => {
    const s = createSimulation();

    for (let i = 0; i < 100; i++) {
      s.context.lovegramNotifyOutgoingTyping(
        "A",
        "Hello " + i
      );

      s.advance(5);
    }

    assert.equal(s.sent.length, 1);
    assert.equal(s.timers.size, 1);
  });

  test("Continuous typing sends refresh event", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "A"
    );

    s.advance(1200);

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "AB"
    );

    assert.deepEqual(
      s.sent,
      [
        ["A", true],
        ["A", true]
      ]
    );
  });

  test("Typing automatically stops after idle", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    s.advance(1999);
    assert.equal(s.sent.length, 1);

    s.advance(1);

    assert.deepEqual(
      s.sent,
      [
        ["A", true],
        ["A", false]
      ]
    );

    assert.equal(s.timers.size, 0);
  });

  test("Timer cannot stop typing in another chat", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    s.state.activeId = "B";

    s.advance(2000);

    assert.deepEqual(
      s.sent,
      [
        ["A", true],
        ["A", false]
      ]
    );
  });

  test("Conversation switch clears old timer", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    s.context.lovegramStopOutgoingTyping();

    s.state.activeId = "B";

    s.context.lovegramNotifyOutgoingTyping(
      "B",
      "World"
    );

    s.advance(2000);

    assert.deepEqual(
      s.sent,
      [
        ["A", true],
        ["A", false],
        ["B", true],
        ["B", false]
      ]
    );
  });

  test("Empty input immediately stops typing", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      ""
    );

    assert.equal(s.timers.size, 0);

    assert.deepEqual(
      s.sent,
      [
        ["A", true],
        ["A", false]
      ]
    );
  });

  test("Repeated stop does not duplicate events", () => {
    const s = createSimulation();

    s.context.lovegramNotifyOutgoingTyping(
      "A",
      "Hello"
    );

    s.context.lovegramStopOutgoingTyping();
    s.context.lovegramStopOutgoingTyping();

    s.advance(5000);

    assert.equal(s.sent.length, 2);
  });

  test("Incoming duplicate events deduplicated", () => {
    const s = createSimulation();

    s.label("Typing...");

    for (let i = 0; i < 100; i++) {
      s.context.showTyping("U1", true);
    }

    assert.equal(s.counters.lists, 1);
    assert.equal(s.counters.inserts, 1);
    assert.equal(s.state.typingTimers.size, 1);
    assert.equal(s.timers.size, 1);
  });

  test("Incoming typing timeout refreshed", () => {
    const s = createSimulation();

    s.context.showTyping("U1", true);

    s.advance(4000);

    s.context.showTyping("U1", true);

    s.advance(4000);

    assert.equal(
      s.state.typingUsers.get("A").size,
      1
    );

    s.advance(1200);

    assert.equal(s.state.typingUsers.size, 0);
    assert.equal(s.state.typingTimers.size, 0);
  });

  test("Independent group typing users", () => {
    const s = createSimulation();

    s.context.showTyping("U1", true);
    s.context.showTyping("U2", true);

    assert.equal(
      s.state.typingUsers.get("A").size,
      2
    );

    s.context.showTyping("U1", false);

    assert.equal(
      s.state.typingUsers.get("A").size,
      1
    );

    assert.ok(
      s.state.typingUsers.get("A").has("U2")
    );
  });

  test("Inactive conversation does not alter history", () => {
    const s = createSimulation();

    s.label("Typing...");

    s.context.showTyping("U1", true, {
      conversationId: "B"
    });

    assert.equal(s.counters.inserts, 0);
    assert.equal(s.counters.status, 0);
    assert.equal(s.counters.lists, 1);
  });

  test("Silent typing cleanup supported", () => {
    const s = createSimulation();

    s.context.showTyping("U1", true);

    const before = s.counters.lists;

    s.context.showTyping("U1", false, {
      conversationId: "A",
      render: false
    });

    assert.equal(s.counters.lists, before);
    assert.equal(s.state.typingUsers.size, 0);
    assert.equal(s.state.typingTimers.size, 0);
  });

  test("Stale incoming timer ignored", () => {
    const s = createSimulation();

    s.context.showTyping("U1", true);

    const oldTimer =
      [...s.timers.values()][0].callback;

    s.context.showTyping("U1", true);

    oldTimer();

    assert.ok(
      s.state.typingUsers.get("A").has("U1")
    );
  });

  test("Hidden chat does not render typing", () => {
    const s = createSimulation();

    s.hide(true);
    s.label("Typing...");

    s.context.renderTypingState();

    assert.equal(s.counters.inserts, 0);
    assert.equal(s.counters.status, 0);
  });

  test("Mismatched chat detail ignored", () => {
    const s = createSimulation();

    s.state.activeDetail.id = "B";

    s.label("Typing...");

    s.context.renderTypingState();

    assert.equal(s.counters.inserts, 0);
    assert.equal(s.counters.status, 0);
  });

  test("All incoming typing timers cleaned", () => {
    const s = createSimulation();

    for (let i = 0; i < 50; i++) {
      s.context.showTyping("U" + i, true);
    }

    assert.equal(s.state.typingTimers.size, 50);

    s.advance(5200);

    assert.equal(s.state.typingTimers.size, 0);
    assert.equal(s.state.typingUsers.size, 0);
    assert.equal(s.timers.size, 0);
  });

  log("");
  log("Local simulation tests passed: " + passed);
  log("");
}

/* =========================================
   BACKUP MANAGEMENT
========================================= */

function loadManifest() {
  if (!exists(MANIFEST) || !exists(BACKUP)) {
    fail("Backup or manifest not found");
  }

  const manifest = JSON.parse(read(MANIFEST));

  if (
    manifest.version !== VERSION ||
    manifest.target !== "public/js/main.js"
  ) {
    fail("Incompatible manifest");
  }

  const backupContent = read(BACKUP);

  if (hash(backupContent) !== manifest.originalHash) {
    fail("Backup SHA-256 mismatch");
  }

  return manifest;
}

function createBackup(original, improved) {
  fs.mkdirSync(BACKUP_DIR, {
    recursive: true
  });

  if (exists(BACKUP) || exists(MANIFEST)) {
    fail(
      "Backup directory already contains files. " +
      "Existing backups will not be overwritten."
    );
  }

  const manifest = {
    version: VERSION,

    target: "public/js/main.js",

    createdAt: new Date().toISOString(),

    originalHash: hash(original),

    improvedHash: hash(improved),

    originalBytes: Buffer.byteLength(original),

    improvedBytes: Buffer.byteLength(improved),

    localTests: passed,

    backup: "main.original.js",

    changes: [
      "Incremental typing renderer",
      "Outgoing event throttling",
      "Conversation-owned typing timers",
      "Incoming typing deduplication",
      "Typing cleanup on conversation switch",
      "Typing cleanup on chat close",
      "Typing cleanup on message send",
      "Typing cleanup on incoming message"
    ]
  };

  fs.writeFileSync(BACKUP, original, {
    encoding: "utf8",
    flag: "wx"
  });

  if (hash(fs.readFileSync(BACKUP)) !== hash(original)) {
    fail("Backup verification failed");
  }

  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(manifest, null, 2),
    {
      encoding: "utf8",
      flag: "wx"
    }
  );

  const verified = loadManifest();

  if (verified.improvedHash !== hash(improved)) {
    fail("Manifest verification failed");
  }

  ok("Original file backed up");
  ok("Backup SHA-256 verified");
  ok("Manifest created");

  return manifest;
}

/* =========================================
   INSTALLATION
========================================= */

function install(dryRun = false) {
  if (!exists(TARGET)) {
    fail("main.js not found: " + TARGET);
  }

  const current = read(TARGET);

  if (
    hash(fs.readFileSync(TARGET)) !== hash(current)
  ) {
    fail("main.js is not valid UTF-8");
  }

  log("Target: " + TARGET);

  log(
    "Current size: " +
    (Buffer.byteLength(current) / 1024)
      .toFixed(2) +
    " KB"
  );

  log("");

  checkSyntax(current, "Current main.js");

  let previousManifest = null;

  if (exists(BACKUP) || exists(MANIFEST)) {
    previousManifest = loadManifest();

    if (
      hash(current) === previousManifest.improvedHash
    ) {
      if (!current.includes(MARKER)) {
        fail("Installed marker missing");
      }

      ok("LoveGram v2.4 already installed");
      ok("Installed file SHA-256 verified");
      ok("Backup verified");

      log("");
      log("No files modified.");

      return;
    }

    if (
      hash(current) !== previousManifest.originalHash
    ) {
      fail(
        "main.js differs from both saved versions. " +
        "Refusing to overwrite newer or manual changes."
      );
    }
  }

  if (
    !current.includes(
      "let notificationAudioContext = null"
    )
  ) {
    fail("Expected main.js v1.0 marker missing");
  }

  ok("Existing main.js improvements detected");

  log("");
  log("Preparing performance improvements...");
  log("");

  const improved = buildImproved(current);

  checkSyntax(improved, "Improved main.js");

  validate(current, improved);

  runTests();

  if (dryRun) {
    log("==========================================");
    log(" DRY RUN SUCCESSFUL");
    log(" No project files modified");
    log("==========================================");

    return;
  }

  if (previousManifest) {
    if (
      previousManifest.improvedHash !== hash(improved)
    ) {
      fail(
        "Generated version differs from existing manifest"
      );
    }

    ok("Existing verified backup reused");
  } else {
    createBackup(current, improved);
  }

  transaction(TARGET, current, improved);

  const finalCode = read(TARGET);

  if (hash(finalCode) !== hash(improved)) {
    fail("Post-install verification failed");
  }

  ok("Original main.js replaced");
  ok("Installed SHA-256 verified");

  log("");
  log("==========================================");
  log(" LOVEGRAM v2.4 INSTALLED SUCCESSFULLY");
  log("==========================================");
  log("");

  log("Performance typing engine: INSTALLED");
  log("Incremental DOM updates: ENABLED");
  log("Outgoing throttling: ENABLED");
  log("Conversation timer protection: ENABLED");
  log("Incoming deduplication: ENABLED");
  log("Local simulation tests: " + passed + " PASSED");

  log("");

  log(
    "Previous size: " +
    (Buffer.byteLength(current) / 1024)
      .toFixed(2) +
    " KB"
  );

  log(
    "Installed size: " +
    (Buffer.byteLength(improved) / 1024)
      .toFixed(2) +
    " KB"
  );

  log("");
  log("Backup:");
  log(BACKUP);

  log("");
  log("Manifest:");
  log(MANIFEST);

  log("");
  log("SHA-256:");
  log(hash(improved));

  log("");
  log("Next commands:");
  log("npm run check");
  log("npm test");
  log("npm start");

  log("");
  log("Rollback:");
  log("node .\\lovegram-upgrade-v2.4.mjs --rollback");

  log("");
}

/* =========================================
   ROLLBACK
========================================= */

function rollback() {
  if (!exists(TARGET)) {
    fail("Current main.js not found");
  }

  const manifest = loadManifest();

  const current = read(TARGET);
  const original = read(BACKUP);

  if (hash(current) === manifest.originalHash) {
    ok("Original main.js already restored");
    return;
  }

  if (hash(current) !== manifest.improvedHash) {
    fail(
      "Current main.js has newer or manual changes. " +
      "Rollback refused to protect those changes."
    );
  }

  checkSyntax(original, "Backup main.js");

  transaction(TARGET, current, original);

  if (
    hash(fs.readFileSync(TARGET)) !==
    manifest.originalHash
  ) {
    fail("Rollback verification failed");
  }

  log("");
  log("==========================================");
  log(" LOVEGRAM v2.4 ROLLBACK COMPLETE");
  log("==========================================");
  log("");

  ok("Previous main.js restored");
  ok("Original SHA-256 verified");
  ok("Backup retained");
}

/* =========================================
   STATUS
========================================= */

function status() {
  if (!exists(TARGET)) {
    fail("main.js not found");
  }

  const current = read(TARGET);

  checkSyntax(current, "Current main.js");

  log("");

  if (!exists(MANIFEST) && !exists(BACKUP)) {
    log("v2.4: no installation manifest");

    log(
      "Marker: " +
      (current.includes(MARKER)
        ? "FOUND"
        : "NOT FOUND")
    );

    return;
  }

  const manifest = loadManifest();

  const currentHash = hash(current);

  if (currentHash === manifest.improvedHash) {
    ok("v2.4 INSTALLED AND VERIFIED");
  } else if (currentHash === manifest.originalHash) {
    ok("ORIGINAL VERSION RESTORED");
  } else {
    log("[INFO] FILE MODIFIED AFTER v2.4");
  }

  ok("Backup SHA-256 verified");

  log("Current SHA-256: " + currentHash);
}

/* =========================================
   ENTRY POINT
========================================= */

try {
  banner();

  if (args.length > 1) {
    fail("Too many arguments");
  }

  switch (mode) {
    case "--install":
      install(false);
      break;

    case "--dry-run":
      install(true);
      break;

    case "--rollback":
      rollback();
      break;

    case "--status":
      status();
      break;

    default:
      fail(
        "Available options: " +
        "--install, --dry-run, --rollback, --status"
      );
  }
} catch (error) {
  log("");
  log("==========================================");
  log(" LOVEGRAM v2.4 OPERATION STOPPED");
  log("==========================================");
  log("");

  console.error(
    error.stack || error.message || error
  );

  log("");
  log("Do not delete existing backups.");
  log("Send the error output for review.");

  process.exitCode = 1;
}