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
  getLoveAiProvider
} = await import("./loveaiProvider.js");

const provider = getLoveAiProvider();

const MODELS = [
  {
    name: "GLM 5.3",
    id: "z-ai/glm-5.3:free"
  },
  {
    name: "Google Gemma 4 31B",
    id: "google/gemma-4-31b-it:free"
  },
  {
    name: "Google Gemma 4 26B",
    id: "google/gemma-4-26b-a4b-it:free"
  },
  {
    name: "OpenRouter Free",
    id: "openrouter/free"
  },
  {
    name: "NVIDIA Lightning",
    id: "nvidia/nemotron-3.5-lightning:free"
  }
];

const results = [];

const MAX_TOKENS = 4096;
const TIMEOUT = 90000;
const REQUEST_DELAY = 4500;

const LIVE = process.argv.includes("--run");

const API =
  "https://openrouter.ai/api/v1/chat/completions";

function log(text = "") {
  console.log(text);
}

function line() {
  log("==========================================");
}

function sleep(ms) {
  return new Promise(resolve =>
    setTimeout(resolve, ms)
  );
}

function safe(value) {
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
    .slice(0, 300);
}

function classify(status, reason) {
  const value = String(reason || "")
    .toLowerCase();

  if (value.includes("degraded")) {
    return "PROVIDER_DEGRADED";
  }

  if (
    value.includes("no endpoints") ||
    value.includes("provider unavailable")
  ) {
    return "NO_AVAILABLE_PROVIDER";
  }

  if (
    value.includes("alternat") ||
    value.includes("consecutive")
  ) {
    return "MESSAGE_FORMAT_ERROR";
  }

  if (
    value.includes("context length") ||
    value.includes("too many tokens")
  ) {
    return "CONTEXT_LIMIT";
  }

  if (
    value.includes("unsupported parameter") ||
    value.includes("temperature") ||
    value.includes("top_p")
  ) {
    return "PARAMETER_ERROR";
  }

  if (status === 401) return "AUTH_ERROR";
  if (status === 402) return "BALANCE_ERROR";
  if (status === 403) return "ACCESS_DENIED";
  if (status === 404) return "MODEL_NOT_FOUND";
  if (status === 429) return "RATE_LIMIT";
  if (status >= 500) return "SERVER_ERROR";

  return "REQUEST_ERROR";
}

function errorReason(data) {
  const error = data?.error;

  let raw = error?.metadata?.raw;

  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      // Plain text provider error.
    }
  }

  const reason =
    typeof raw === "string"
      ? raw
      : raw?.error?.message ||
        raw?.message ||
        error?.message ||
        "Unknown provider error";

  return safe(reason);
}

async function catalog() {
  const response = await fetch(
    "https://openrouter.ai/api/v1/models",
    {
      redirect: "error",
      signal: AbortSignal.timeout(25000)
    }
  );

  if (!response.ok) {
    throw new Error(
      "Catalog HTTP " + response.status
    );
  }

  const data = await response.json();

  if (!Array.isArray(data?.data)) {
    throw new Error("Invalid model catalog");
  }

  return data.data;
}

function isFree(model) {
  if (!model) return false;

  const pricing = model.pricing;

  if (
    pricing?.prompt == null ||
    pricing?.completion == null
  ) {
    return false;
  }

  return (
    Number(pricing.prompt) === 0 &&
    Number(pricing.completion) === 0 &&
    (
      model.id.endsWith(":free") ||
      model.id === "openrouter/free"
    )
  );
}

function messages() {
  return [
    {
      role: "system",
      content:
        "You are LoveAI, a friendly and caring " +
        "assistant inside the LoveGram messenger. " +
        "Always respond in the user's language. " +
        "Be concise and helpful."
    },
    {
      role: "user",
      content: "Як тебе звуть і хто ти?"
    },
    {
      role: "assistant",
      content:
        "Я LoveAI ❤️ — дружній AI-асистент."
    },
    {
      role: "user",
      content:
        "Привет! Ответь коротко на русском " +
        "языке, что ты готов помочь."
    }
  ];
}

async function checkModel(model, index) {
  line();

  log(
    " TEST " + index + ": " + model.name
  );

  line();

  log("Model: " + model.id);
  log("Max tokens: " + MAX_TOKENS);

  const started = Date.now();

  try {
    const response = await fetch(API, {
      method: "POST",

      redirect: "error",

      headers: {
        Authorization:
          "Bearer " + provider.apiKey,

        "Content-Type": "application/json",

        "HTTP-Referer":
          "http://localhost:3000",

        "X-OpenRouter-Title":
          "LoveGram AI Model Check"
      },

      body: JSON.stringify({
        model: model.id,
        messages: messages(),
        temperature: 0.7,
        top_p: 0.9,
        max_tokens: MAX_TOKENS
      }),

      signal: AbortSignal.timeout(TIMEOUT)
    });

    const duration = Date.now() - started;

    let data;

    try {
      data = await response.json();
    } catch {
      data = {
        error: {
          message: "Invalid JSON response"
        }
      };
    }

    log("HTTP: " + response.status);
    log("Duration: " + duration + " ms");

    if (!response.ok || data?.error) {
      const reason = errorReason(data);

      const status = classify(
        response.status,
        reason
      );

      log("[FAILED] " + status);
      log("Reason: " + reason);

      return {
        name: model.name,
        id: model.id,
        success: false,
        duration,
        status,
        http: response.status
      };
    }

    const choice = data?.choices?.[0];

    const content =
      typeof choice?.message?.content === "string"
        ? choice.message.content.trim()
        : "";

    const finishReason =
      choice?.finish_reason || "unknown";

    const actualModel =
      safe(data?.model || model.id);

    const promptTokens =
      data?.usage?.prompt_tokens;

    const completionTokens =
      data?.usage?.completion_tokens;

    const reasoningTokens =
      data?.usage?.completion_tokens_details
        ?.reasoning_tokens;

    log("Actual model: " + actualModel);
    log("Finish reason: " + safe(finishReason));

    log(
      "Prompt tokens: " +
      (promptTokens ?? "unknown")
    );

    log(
      "Completion tokens: " +
      (completionTokens ?? "unknown")
    );

    log(
      "Reasoning tokens: " +
      (reasoningTokens ?? "unknown")
    );

    log("Visible characters: " + content.length);

    const complete =
      content.length > 0 &&
      finishReason === "stop";

    let status;

    if (complete) {
      status = "SUCCESS";

      log("[SUCCESS] Complete text response");
      log("Reply: " + safe(content));

    } else if (content.length > 0) {
      status = "INCOMPLETE_RESPONSE";

      log("[WARNING] Incomplete response");
      log("Reply: " + safe(content));

    } else {
      status = "EMPTY_RESPONSE";

      log("[WARNING] No visible answer");
    }

    return {
      name: model.name,
      id: model.id,
      success: complete,
      duration,
      status,
      http: response.status,
      actualModel,
      finishReason,
      reasoningTokens,
      completionTokens
    };

  } catch (error) {
    const duration = Date.now() - started;

    const status =
      error.name === "TimeoutError" ||
      error.name === "AbortError"
        ? "TIMEOUT"
        : "NETWORK_ERROR";

    log("[FAILED] " + status);

    log(
      "Duration: " + duration + " ms"
    );

    return {
      name: model.name,
      id: model.id,
      success: false,
      duration,
      status,
      http: null
    };
  }
}

async function main() {
  log("");
  line();

  log(" LOVEGRAM AI MODEL CHECK v3.0");

  line();

  log("");

  if (provider.name !== "openrouter") {
    throw new Error(
      "OpenRouter provider required."
    );
  }

  if (
    provider.baseURL.replace(/\/+$/, "") !==
    "https://openrouter.ai/api/v1"
  ) {
    throw new Error(
      "Unexpected provider endpoint."
    );
  }

  if (!provider.hasKey) {
    throw new Error(
      "OpenRouter API key missing."
    );
  }

  log("[OK] Provider: OpenRouter");
  log("[OK] API key configured");

  log("");
  log("Loading public model catalog...");

  const list = await catalog();

  log("[OK] Models: " + list.length);
  log("");

  const available = [];

  for (const item of MODELS) {
    const model = list.find(
      entry => entry.id === item.id
    );

    if (!model) {
      log("[MISSING] " + item.name);
      continue;
    }

    if (!isFree(model)) {
      log("[SKIP] Price not confirmed as free: " +
        item.name);
      continue;
    }

    log("[FREE] " + item.name);

    available.push(item);
  }

  log("");

  if (!LIVE) {
    log("Configuration check completed.");
    log("Use --run for live generation tests.");
    return;
  }

  log("Live requests: up to " + available.length);
  log("Real user history: NOT USED");
  log("Automatic retries: DISABLED");

  log("");

  for (let i = 0; i < available.length; i++) {
    if (i > 0) {
      await sleep(REQUEST_DELAY);
    }

    const result = await checkModel(
      available[i],
      i + 1
    );

    results.push(result);

    log("");

    if (
      [401, 402, 403, 429].includes(result.http)
    ) {
      log(
        "Stopped to protect account and quota."
      );

      break;
    }
  }

  const working = results
    .filter(item => item.success)
    .sort((a, b) => a.duration - b.duration);

  log("");
  line();

  log(" MODEL CHECK RESULTS");

  line();

  log("");

  for (const result of results) {
    const icon = result.success
      ? "[OK]"
      : "[FAILED]";

    log(
      icon + " " +
      result.name +
      " | " +
      result.status +
      " | " +
      result.duration +
      " ms"
    );
  }

  log("");
  line();

  log(" WORKING MODELS");

  line();

  if (!working.length) {
    log("No complete text responses received.");
  } else {
    for (const item of working) {
      log("");
      log("Name: " + item.name);
      log("ID: " + item.id);

      log(
        "Response time: " +
        item.duration +
        " ms"
      );

      if (item.actualModel) {
        log("Actual model: " + item.actualModel);
      }
    }
  }

  log("");
  line();

  log(" SUMMARY");

  line();

  log("Requests: " + results.length);
  log("Working: " + working.length);

  log(
    "Failed or incomplete: " +
    (results.length - working.length)
  );

  log("Source files modified: NO");
  log("Database modified: NO");
  log("Real chat history used: NO");
  log("Configuration modified: NO");

  line();

  log(" MODEL CHECK FINISHED");

  line();

  log("");
}

main().catch(error => {
  log("");
  log("[ERROR] " + safe(error.message));
  process.exitCode = 1;
});