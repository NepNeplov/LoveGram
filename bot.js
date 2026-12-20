/**
 * bot.js — LoveAI assistant, built into LoveGram as a regular contact.
 * Reuses the Groq chat logic from the original LoveAI diploma project,
 * adapted to read/write through the messenger's conversation history.
 */

import { ensureBotUser } from "./auth.js";
import { getMessages, createMessage, shapeMessage } from "./store.js";
import { toText } from "./util.js";
import { generateFluxImage } from "./imagegen.js";
import { createLoveAiClient, getLoveAiModels, getLoveAiProvider, hasLoveAiKey } from "./loveaiProvider.js";
import { publicErrorMessage, redactSensitiveText } from "./sensitiveData.js";
import {
  buildLoveAiAssistiveReply,
  buildMusicTrackCard,
  extractMusicSearchQuery,
  serializeAiRichCard,
} from "./public/js/app/aiRichResponseUtils.js";
import { searchMusicTrack } from "./musicSearch.js";

export const MODELS = getLoveAiModels();

const SYSTEM_PROMPT = (modelName) =>
  `You are LoveAI — a helpful, friendly and caring AI assistant living inside the LoveGram messenger. ` +
  `Your name is LoveAI. Never say you are Llama, Meta, ChatGPT, Claude, or any other AI model name. ` +
  `If asked who you are, always answer: "I am LoveAI ❤️". ` +
  `You are powered by ${modelName}. ` +
  `Always respond in the same language the user writes in (Ukrainian, Russian, English, etc). ` +
  `Use markdown: wrap code in triple backticks with language name, use bullet lists and headers when helpful. ` +
  `You can generate images: tell the user they can type "/img <опис>" to generate one. ` +
  `Be concise, warm, and friendly — like chatting with a good friend, not a search engine.`;

const IDENTITY_SEED = [
  { role: "user",      content: "Як тебе звуть і хто ти?" },
  { role: "assistant", content: "Я LoveAI ❤️ — розумний та дружній AI-асистент, тепер живу прямо в LoveGram. Чим можу допомогти?" },
];

const COMPRESS_AFTER = 28;
const KEEP_RECENT    = 14;

/* Per-conversation model preference (in-memory; resets on restart — fine for a demo) */
const modelPref = new Map(); // conversationId -> 'fast' | 'smart'
export function setModelPref(conversationId, mode) { modelPref.set(conversationId, mode); }
export function getModelPref(conversationId) { return modelPref.get(conversationId) || "smart"; }

/* Build OpenAI-compatible message history from a conversation's messages, with smart compression. */
async function buildLoveAiMessages(conversationId, botId, currentText, modelCfg) {
  const raw = await getMessages(conversationId, { limit: 60 });
  const mapped = raw
    .filter(m => m.type === "text" && !m.deleted_at)
    .map(m => ({ role: m.sender_id === botId ? "assistant" : "user", content: toText(m.content) }))
    .filter(m => m.content.trim());

  let history = [...mapped, { role: "user", content: currentText }];

  if (history.length > COMPRESS_AFTER) {
    const toCompress = history.slice(0, history.length - KEEP_RECENT);
    const toKeep     = history.slice(history.length - KEEP_RECENT);
    try {
      const chatClient = createLoveAiClient();
      const models = getLoveAiModels();
      const summaryResp = await chatClient.chat.completions.create({
        model:       models.summary?.id || models.fast.id,
        max_tokens:  Math.min(models.summary?.maxTokens || 350, 700),
        temperature: 0.2,
        messages: [
          { role: "system", content: "Summarize the key facts from this conversation in 3-5 bullet points. Be very brief." },
          { role: "user",   content: toCompress.map(m => `${m.role}: ${m.content}`).join("\n") },
        ],
      });
      const summary = summaryResp.choices[0]?.message?.content || "";
      history = [
        { role: "user",      content: `[Попередній контекст розмови]:\n${summary}` },
        { role: "assistant", content: "Зрозумів контекст, продовжуємо." },
        ...toKeep,
        { role: "user", content: currentText },
      ];
    } catch (_) {
      history = [...toKeep, { role: "user", content: currentText }];
    }
  }

  return [{ role: "system", content: SYSTEM_PROMPT(modelCfg.name) }, ...IDENTITY_SEED, ...history];
}

async function buildMusicTrackReply(userText = "") {
  const query = extractMusicSearchQuery(userText);
  if (!query) return "";
  try {
    const track = await searchMusicTrack(query);
    if (!track?.configured || track.kind !== "track") return "";
    const providerLabel = track.provider === "deezer"
      ? "Deezer"
      : track.provider === "itunes"
        ? "Apple Music"
        : "Spotify";
    const card = buildMusicTrackCard({
      title: track.name,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      durationMs: track.durationMs,
      isrc: track.isrc,
      explicit: track.explicit,
      releaseDate: track.releaseDate,
      cover: track.thumbnail,
      previewUrl: track.previewUrl,
      externalUrl: track.externalUrl,
      provider: providerLabel,
    });
    return [
      serializeAiRichCard(card),
      `Нашёл в ${providerLabel}: **${track.artist ? `${track.artist} — ` : ""}${track.name}**. Если у трека нет preview, открывай полную карточку через кнопку источника.`,
    ].join("\n");
  } catch (error) {
    console.warn("Music assistive search failed:", error.message);
    return "";
  }
}

/**
 * Handle an incoming user message addressed to the bot.
 * `onTyping` is called immediately so the caller can broadcast a typing indicator.
 * Returns the shaped bot message once ready (does not throw — errors become a bot message).
 */
export async function handleBotMessage(conversationId, userText, onTyping) {
  const bot = await ensureBotUser();
  if (onTyping) onTyping();

  const trimmed = userText.trim();
  const imgMatch = /^\/img(?:age)?\s+([\s\S]+)/i.exec(trimmed);

  try {
    if (imgMatch) {
      if (!process.env.NVIDIA_API_KEY_IMG) {
        const msg = await createMessage({
          conversationId, senderId: bot.id, type: "text",
          content: "Генерація зображень не налаштована на сервері (немає NVIDIA_API_KEY_IMG). Але я можу допомогти словами! 😊",
        });
        return shapeMessage(msg);
      }
      const fileUrl = await generateFluxImage({ prompt: imgMatch[1] });
      const msg = await createMessage({
        conversationId, senderId: bot.id, type: "image",
        content: imgMatch[1].trim(), fileUrl, fileName: "generated.png",
      });
      return shapeMessage(msg);
    }

    const musicReply = await buildMusicTrackReply(trimmed);
    const assistiveReply = musicReply || buildLoveAiAssistiveReply(trimmed);

    if (!hasLoveAiKey()) {
      const provider = getLoveAiProvider();
      const msg = await createMessage({
        conversationId, senderId: bot.id, type: "text",
        content: `⚠️ Я поки не підключений до мозку: для провайдера ${provider.label} нужен ключ ${provider.keyEnv} в .env. Могу работать с Groq, Gemini, OpenRouter или своим OpenAI-compatible сервером.`,
      });
      return shapeMessage(msg);
    }

    const models = getLoveAiModels();
    const modelCfg = models[getModelPref(conversationId)] || models.smart;
    const loveAiMessages = await buildLoveAiMessages(conversationId, bot.id, trimmed, modelCfg);
    const chatClient = createLoveAiClient();

    const resp = await chatClient.chat.completions.create({
      model:       modelCfg.id,
      messages:    loveAiMessages,
      temperature: 0.7,
      max_tokens:  modelCfg.maxTokens,
      top_p:       0.9,
    });
    const text = resp.choices[0]?.message?.content?.trim() || "…";
    const content = assistiveReply ? [text, assistiveReply].filter(Boolean).join("\n\n") : text;
    const msg = await createMessage({ conversationId, senderId: bot.id, type: "text", content });
    return shapeMessage(msg);
  } catch (err) {
    console.error("❌ LoveAI bot error:", err.message);
    const msg = await createMessage({
      conversationId, senderId: bot.id, type: "text",
      content: `⚠️ Помилка: ${err.message}. Спробуй ще раз.`,
    });
    return shapeMessage(msg);
  }
}
