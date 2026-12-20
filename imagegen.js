/**
 * imagegen.js — Flux (NVIDIA) text-to-image generation.
 * Shared by bot.js ("/img" command inside LoveAI chat) and routes/studio.routes.js
 * (the standalone image-generation Studio page).
 */

import fs from "fs";
import path from "path";
import { uid } from "./util.js";
import { optimizeAndGetBasename } from "./imageOptimize.js";

const IMG_API_URL = "https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b";

const GEN_DIR = path.join(process.cwd(), "public", "uploads", "generated");
if (!fs.existsSync(GEN_DIR)) fs.mkdirSync(GEN_DIR, { recursive: true });

export const NSFW_WORDS = [
  "секс", "sex", "nude", "naked", "голая", "голий", "голa", "порно", "porn",
  "еротик", "erotic", "xxx", "nsfw", "hentai", "хентай", "обнажен", "penis",
  "vagina", "breast", "intercourse", "orgasm", "masturbat", "incest", "rape",
  "изнасил", "педофил", "child porn", "underage", "неповнолітн",
];

export function checkNSFW(text) {
  const low = (text || "").toLowerCase();
  return NSFW_WORDS.find(w => low.includes(w)) || null;
}

function cleanPrompt(value, max) {
  return String(value || "").replace(/\u0000/g, "").trim().slice(0, max);
}

function cleanDimension(value, fallback = 1024) {
  const allowed = [512, 768, 1024];
  const numeric = Number(value);
  return allowed.includes(numeric) ? numeric : fallback;
}

/**
 * Generate one image from a text prompt via the Flux API and save it to disk.
 * Returns a local `/uploads/generated/xxx.png` URL.
 */
export async function generateFluxImage({ prompt, negativePrompt = "", width = 1024, height = 1024, steps = 4 }) {
  const cleanPositive = cleanPrompt(prompt, 1500);
  const cleanNegative = cleanPrompt(negativePrompt, 800);
  const safeWidth = cleanDimension(width);
  const safeHeight = cleanDimension(height);
  const safeSteps = Math.min(Math.max(Number(steps) || 4, 1), 4);
  if (!cleanPositive) throw new Error("Промпт пустой");

  if (!process.env.NVIDIA_API_KEY_IMG) {
    const err = new Error("NVIDIA_API_KEY_IMG не налаштовано на сервері");
    err.code = "NO_KEY";
    throw err;
  }
  const hit = checkNSFW(cleanPositive) || checkNSFW(cleanNegative);
  if (hit) {
    const err = new Error("Запит порушує правила використання (NSFW)");
    err.code = "NSFW";
    throw err;
  }

  const r = await fetch(IMG_API_URL, {
    method: "POST",
    headers: {
      Authorization:  `Bearer ${process.env.NVIDIA_API_KEY_IMG}`,
      "Content-Type": "application/json",
      Accept:         "application/json",
    },
    body: JSON.stringify({
      prompt: cleanPositive,
      negative_prompt: cleanNegative || undefined,
      width: safeWidth,
      height: safeHeight,
      steps: safeSteps,
    }),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`NVIDIA ${r.status}: ${txt}`);
  const d = JSON.parse(txt);
  const b64 = d.artifacts?.[0]?.base64 || d.image_base64 || d.output?.[0] || null;
  if (!b64) throw new Error("Немає зображення у відповіді");

  const fileName = `${uid()}.png`;
  fs.writeFileSync(path.join(GEN_DIR, fileName), Buffer.from(b64, "base64"));
  const finalName = await optimizeAndGetBasename(path.join(GEN_DIR, fileName), { kind: "photo" });
  return `/uploads/generated/${finalName}`;
}
