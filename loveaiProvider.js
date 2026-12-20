import OpenAI from "openai";

const DEFAULT_MAX_TOKENS = 4096;

const PROVIDER_PRESETS = {
  groq: {
    label: "Groq",
    keyEnv: "GROQ_API_KEY",
    baseURL: "https://api.groq.com/openai/v1",
    models: {
      fast: { id: "llama-3.1-8b-instant", name: "LoveAI Fast (Groq Llama 3.1 8B)" },
      smart: { id: "llama-3.3-70b-versatile", name: "LoveAI Smart (Groq Llama 3.3 70B)" },
      summary: { id: "llama-3.1-8b-instant", name: "LoveAI Summary (Groq)" },
    },
  },
  gemini: {
    label: "Gemini",
    keyEnv: "GEMINI_API_KEY",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    models: {
      fast: { id: "gemini-3.6-flash", name: "LoveAI Fast (Gemini Flash)" },
      smart: { id: "gemini-3.6-flash", name: "LoveAI Smart (Gemini Flash)" },
      summary: { id: "gemini-3.6-flash", name: "LoveAI Summary (Gemini)" },
    },
  },
  openrouter: {
    label: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    baseURL: "https://openrouter.ai/api/v1",
    models: {
      fast: { id: "openrouter/free", name: "LoveAI Fast (OpenRouter Free)" },
      smart: { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "LoveAI Smart (Nemotron Ultra Free)" },
      summary: { id: "inclusionai/ling-3.0-flash:free", name: "LoveAI Summary (Ling Flash Free)" },
    },
    defaultHeaders: {
      "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
      "X-OpenRouter-Title": "LoveGram",
    },
  },
  custom: {
    label: "Custom",
    keyEnv: "LOVEAI_API_KEY",
    baseURL: process.env.LOVEAI_BASE_URL || "",
    models: {
      fast: { id: process.env.LOVEAI_FAST_MODEL || "custom-fast", name: "LoveAI Fast (Custom)" },
      smart: { id: process.env.LOVEAI_SMART_MODEL || "custom-smart", name: "LoveAI Smart (Custom)" },
      summary: { id: process.env.LOVEAI_SUMMARY_MODEL || process.env.LOVEAI_FAST_MODEL || "custom-fast", name: "LoveAI Summary (Custom)" },
    },
  },
};

function cleanEnv(value = "") {
  return String(value || "").trim();
}

function hasUsableKey(value = "") {
  const key = cleanEnv(value);
  return Boolean(key && !key.includes("...") && key !== "not-set");
}

function envFor(providerName, suffix) {
  return cleanEnv(process.env[`LOVEAI_${providerName.toUpperCase()}_${suffix}`]);
}

function modelWithOverrides(providerName, mode, model = {}) {
  const globalModel = cleanEnv(process.env[`LOVEAI_${mode.toUpperCase()}_MODEL`]);
  const providerModel = envFor(providerName, `${mode.toUpperCase()}_MODEL`);
  const id = providerModel || globalModel || model.id;
  const maxTokens = Number(
    envFor(providerName, `${mode.toUpperCase()}_MAX_TOKENS`)
      || process.env[`LOVEAI_${mode.toUpperCase()}_MAX_TOKENS`]
      || DEFAULT_MAX_TOKENS,
  );
  return {
    id,
    name: model.name || `LoveAI ${mode}`,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : DEFAULT_MAX_TOKENS,
  };
}

function normalizeProviderName(value = "") {
  const name = cleanEnv(value).toLowerCase();
  return PROVIDER_PRESETS[name] ? name : "auto";
}

function providerHasKey(providerName) {
  const preset = PROVIDER_PRESETS[providerName];
  return preset && hasUsableKey(process.env[preset.keyEnv]);
}

function pickProviderName() {
  const requested = normalizeProviderName(process.env.LOVEAI_PROVIDER || "auto");
  if (requested !== "auto") return requested;
  return ["groq", "gemini", "openrouter", "custom"].find(providerHasKey) || "groq";
}

export function getLoveAiProvider() {
  const name = pickProviderName();
  const preset = PROVIDER_PRESETS[name] || PROVIDER_PRESETS.groq;
  const apiKey = cleanEnv(process.env[preset.keyEnv]);
  return {
    name,
    label: preset.label,
    keyEnv: preset.keyEnv,
    apiKey,
    hasKey: hasUsableKey(apiKey),
    baseURL: cleanEnv(process.env.LOVEAI_BASE_URL) || preset.baseURL,
    defaultHeaders: preset.defaultHeaders || undefined,
    models: {
      fast: modelWithOverrides(name, "fast", preset.models.fast),
      smart: modelWithOverrides(name, "smart", preset.models.smart),
      summary: modelWithOverrides(name, "summary", preset.models.summary),
    },
  };
}

export function getLoveAiProviderStatus() {
  const provider = getLoveAiProvider();
  return {
    name: provider.name,
    label: provider.label,
    keyEnv: provider.keyEnv,
    hasKey: provider.hasKey,
    baseURL: provider.baseURL,
    models: {
      fast: provider.models.fast.id,
      smart: provider.models.smart.id,
      summary: provider.models.summary.id,
    },
  };
}

export function getLoveAiModels() {
  return getLoveAiProvider().models;
}

export function hasLoveAiKey() {
  const provider = getLoveAiProvider();
  return provider.hasKey && Boolean(provider.baseURL);
}

export function createLoveAiClient() {
  const provider = getLoveAiProvider();
  return new OpenAI({
    apiKey: provider.apiKey || "not-set",
    baseURL: provider.baseURL,
    defaultHeaders: provider.defaultHeaders,
  });
}
