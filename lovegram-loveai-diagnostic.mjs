import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(
  fileURLToPath(import.meta.url)
);

dotenv.config({
  path: path.join(ROOT, ".env"),
  quiet: true
});

const {
  getLoveAiProvider,
  getLoveAiModels
} = await import("./loveaiProvider.js");

const provider = getLoveAiProvider();
const models = getLoveAiModels();

const results = [];

function log(text = "") {
  console.log(text);
}

function line() {
  log("========================================");
}

function safeText(value) {
  let text = String(value ?? "");

  if (provider.apiKey) {
    text = text
      .split(provider.apiKey)
      .join("[REDACTED]");
  }

  return text
    .replace(
      /(?:sk-or-v1-|sk-proj-|sk-|gsk_|nvapi-)[a-zA-Z0-9._-]+/gi,
      "[REDACTED]"
    )
    .replace(
      /Bearer\s+[a-zA-Z0-9._~+/=-]+/gi,
      "Bearer [REDACTED]"
    )
    .replace(
      /https?:\/\/[^\s"']+/gi,
      "[URL HIDDEN]"
    )
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 450);
}

function classifyError(status, reason) {
  const text = String(reason || "")
    .toLowerCase();

  if (
    text.includes("alternat") ||
    text.includes("consecutive") ||
    text.includes("role order")
  ) {
    return "MESSAGE_ROLE_ORDER";
  }

  if (
    text.includes("system role") ||
    text.includes("system message") ||
    text.includes("system prompt")
  ) {
    return "SYSTEM_MESSAGE";
  }

  if (
    text.includes("context length") ||
    text.includes("maximum context") ||
    text.includes("too many tokens")
  ) {
    return "CONTEXT_LIMIT";
  }

  if (
    text.includes("max_tokens") ||
    text.includes("max completion") ||
    text.includes("max_completion_tokens")
  ) {
    return "TOKEN_PARAMETER";
  }

  if (
    text.includes("temperature") ||
    text.includes("top_p") ||
    text.includes("unsupported parameter")
  ) {
    return "GENERATION_PARAMETER";
  }

  if (
    text.includes("no endpoints") ||
    text.includes("no available") ||
    text.includes("provider unavailable")
  ) {
    return "PROVIDER_UNAVAILABLE";
  }

  if (
    text.includes("model not found") ||
    text.includes("invalid model") ||
    text.includes("not a valid model")
  ) {
    return "MODEL_NOT_FOUND";
  }

  if (
    text.includes("privacy") ||
    text.includes("data policy")
  ) {
    return "PROVIDER_PRIVACY_SETTINGS";
  }

  if (status === 401) return "AUTHENTICATION";
  if (status === 402) return "BALANCE";
  if (status === 403) return "ACCESS_DENIED";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMIT";
  if (status >= 500) return "PROVIDER_SERVER_ERROR";
  if (status === 400) return "BAD_REQUEST";

  return "UNKNOWN";
}

function readErrorDetails(data) {
  const error = data?.error || {};

  let raw = error?.metadata?.raw;

  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      // Keep plain text provider error.
    }
  }

  const upstreamMessage =
    typeof raw === "string"
      ? raw
      : raw?.error?.message ||
        raw?.message ||
        raw?.detail ||
        "";

  const message =
    typeof error === "string"
      ? error
      : error?.message || "";

  return {
    message: safeText(message),

    upstream:
      typeof upstreamMessage === "string"
        ? safeText(upstreamMessage)
        : "",

    providerName: safeText(
      error?.metadata?.provider_name || ""
    )
  };
}

async function checkCatalog() {
  line();
  log(" CHECKING FREE MODEL CONFIGURATION");
  line();

  const response = await fetch(
    "https://openrouter.ai/api/v1/models",
    {
      signal: AbortSignal.timeout(20000),
      redirect: "error"
    }
  );

  if (!response.ok) {
    throw new Error(
      "Catalog HTTP " + response.status
    );
  }

  const data = await response.json();

  const catalog = Array.isArray(data.data)
    ? data.data
    : [];

  if (!catalog.length) {
    throw new Error("Model catalog is empty");
  }

  const available = {};

  for (const mode of [
    "fast",
    "smart",
    "summary"
  ]) {
    const id = models[mode]?.id;

    const model = catalog.find(
      item => item.id === id
    );

    const free = Boolean(
      model &&
      model.pricing?.prompt != null &&
      model.pricing?.completion != null &&
      Number(model.pricing.prompt) === 0 &&
      Number(model.pricing.completion) === 0 &&
      (
        id === "openrouter/free" ||
        id.endsWith(":free")
      )
    );

    available[mode] = free;

    log("");
    log("Mode: " + mode);
    log("Model: " + safeText(id));

    if (!model) {
      log("[NOT FOUND] Missing from catalog");
    } else if (!free) {
      log("[SKIP] Not confirmed as free");
    } else {
      log("[OK] Free model listed");
    }
  }

  return available;
}

let stopRequests = false;

async function runTest({
  number,
  name,
  model,
  messages,
  options = {}
}) {
  if (stopRequests) {
    log("[SKIP] " + name);
    return null;
  }

  log("");
  line();
  log(" TEST " + number + ": " + name);
  line();

  log("Model: " + safeText(model));
  log("Messages: " + messages.length);
  log(
    "Roles: " +
    messages.map(m => m.role).join(" -> ")
  );

  const started = Date.now();

  try {
    const response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",

        redirect: "error",

        headers: {
          "Content-Type": "application/json",

          Authorization:
            "Bearer " + provider.apiKey,

          "HTTP-Referer":
            "http://localhost:3000",

          "X-OpenRouter-Title":
            "LoveGram Diagnostics"
        },

        body: JSON.stringify({
          model,
          messages,
          max_tokens: 256,
          ...options
        }),

        signal: AbortSignal.timeout(60000)
      }
    );

    const rawText = await response.text();

    let data;

    try {
      data = JSON.parse(rawText);
    } catch {
      data = {
        error: {
          message: "Non-JSON response"
        }
      };
    }

    const duration = Date.now() - started;

    log("HTTP: " + response.status);
    log("Duration: " + duration + " ms");

    if (!response.ok || data?.error) {
      const details = readErrorDetails(data);

      const category = classifyError(
        response.status,
        [
          details.message,
          details.upstream
        ].join(" ")
      );

      log("[FAILED]");
      log("Category: " + category);

      if (details.message) {
        log("Message: " + details.message);
      }

      if (details.providerName) {
        log(
          "Upstream provider: " +
          details.providerName
        );
      }

      if (details.upstream) {
        log(
          "Upstream reason: " +
          details.upstream
        );
      }

      results.push({
        test: number,
        name,
        status: response.status,
        result: category
      });

      if (
        [401, 402, 403, 429]
          .includes(response.status)
      ) {
        stopRequests = true;

        log(
          "Further requests stopped to protect quota."
        );
      }

      return false;
    }

    const choice = data?.choices?.[0];

    const content = choice?.message?.content;

    const hasText =
      typeof content === "string" &&
      content.trim().length > 0;

    if (hasText) {
      log("[SUCCESS] Text response received");
    } else {
      log("[WARNING] No visible text received");
    }

    log(
      "Finish reason: " +
      safeText(choice?.finish_reason || "unknown")
    );

    log(
      "Actual model: " +
      safeText(data?.model || model)
    );

    if (data?.usage) {
      log(
        "Prompt tokens: " +
        (data.usage.prompt_tokens ?? "unknown")
      );

      log(
        "Completion tokens: " +
        (data.usage.completion_tokens ?? "unknown")
      );
    }

    results.push({
      test: number,
      name,
      status: response.status,

      result: hasText
        ? "SUCCESS"
        : "EMPTY_OR_REASONING_ONLY"
    });

    return hasText;

  } catch (error) {
    const category =
      error.name === "TimeoutError" ||
      error.name === "AbortError"
        ? "TIMEOUT"
        : "NETWORK_ERROR";

    log("[FAILED] " + category);

    results.push({
      test: number,
      name,
      status: "-",
      result: category
    });

    return false;
  }
}

function sleep(ms) {
  return new Promise(resolve =>
    setTimeout(resolve, ms)
  );
}

async function main() {
  log("");
  line();
  log(" LOVEGRAM LOVEAI DIAGNOSTICS v2.0");
  line();

  log("");
  log("Provider: " + provider.name);
  log("API key: " + (
    provider.hasKey
      ? "CONFIGURED"
      : "MISSING"
  ));

  if (provider.name !== "openrouter") {
    throw new Error(
      "This diagnostic supports OpenRouter only."
    );
  }

  if (!provider.hasKey) {
    throw new Error(
      "OpenRouter key is missing."
    );
  }

  const endpoint =
    provider.baseURL.replace(/\/+$/, "");

  if (
    endpoint !==
    "https://openrouter.ai/api/v1"
  ) {
    throw new Error(
      "Unexpected API endpoint. Requests cancelled."
    );
  }

  const available = await checkCatalog();

  if (!process.argv.includes("--run")) {
    log("");
    line();
    log(" CONFIGURATION CHECK COMPLETE");
    line();

    log("No generation requests performed.");
    log("Use --run to start live tests.");

    return;
  }

  log("");
  log("Live generation tests enabled.");
  log("Maximum generation requests: 4");
  log("No real conversation history used.");

  const userMessage = {
    role: "user",
    content: "Привет! Ответь одним словом."
  };

  const compactHistory = [
    {
      role: "system",
      content:
        "You are LoveAI, a friendly assistant. " +
        "Respond in the user's language."
    },
    {
      role: "user",
      content: "Як тебе звуть і хто ти?"
    },
    {
      role: "assistant",
      content:
        "Я LoveAI, дружній AI-асистент."
    },
    userMessage
  ];

  if (available.smart) {
    await runTest({
      number: 1,

      name: "SMART MINIMAL REQUEST",

      model: models.smart.id,

      messages: [userMessage]
    });

    if (!stopRequests) {
      await sleep(3500);
    }

    await runTest({
      number: 2,

      name: "SMART CLEAN HISTORY",

      model: models.smart.id,

      messages: compactHistory,

      options: {
        temperature: 0.7,
        top_p: 0.9
      }
    });

    if (!stopRequests) {
      await sleep(3500);
    }

    await runTest({
      number: 3,

      name: "SMART DUPLICATED USER ROLE",

      model: models.smart.id,

      messages: [
        ...compactHistory,
        {
          ...userMessage
        }
      ],

      options: {
        temperature: 0.7,
        top_p: 0.9
      }
    });

  } else {
    log("");
    log(
      "[SKIP] SMART model not confirmed as free."
    );
  }

  if (available.fast && !stopRequests) {
    if (results.length > 0) {
      await sleep(3500);
    }

    await runTest({
      number: 4,

      name: "FAST FREE ROUTER",

      model: models.fast.id,

      messages: compactHistory,

      options: {
        temperature: 0.7,
        top_p: 0.9
      }
    });
  }

  log("");
  line();
  log(" DIAGNOSTIC SUMMARY");
  line();

  for (const result of results) {
    log(
      "TEST " + result.test +
      " | HTTP " + result.status +
      " | " + result.result
    );
  }

  const success = results.filter(
    item => item.result === "SUCCESS"
  ).length;

  log("");
  log("Requests performed: " + results.length);
  log("Successful text responses: " + success);

  log("");
  log("Project files modified: NO");
  log("Database modified: NO");
  log("Real chat history used: NO");
  log("API key displayed: NO");

  line();
  log(" DIAGNOSTICS FINISHED");
  line();

  log("");
}

main().catch(error => {
  log("");
  log("[DIAGNOSTIC STOPPED]");
  log(safeText(error.message));
  process.exitCode = 1;
});