/**
 * Safe remote media import for direct public file links.
 *
 * Direct media files are saved by LoveGram itself. Platform pages are sent to
 * the optional local Media Extractor module when MEDIA_EXTRACTOR_URL is set.
 */

import fs from "fs";
import path from "path";
import dns from "dns/promises";
import net from "net";
import { uid } from "./util.js";
import { optimizeAndGetBasename } from "./imageOptimize.js";

const IMPORT_DIR = path.join(process.cwd(), "public", "uploads", "media-imports");
if (!fs.existsSync(IMPORT_DIR)) fs.mkdirSync(IMPORT_DIR, { recursive: true });

const MAX_BYTES = 60 * 1024 * 1024;
const FETCH_TIMEOUT = 20000;
const MAX_REDIRECTS = 3;
const EXTRACTOR_TIMEOUT = 190000;

const PLATFORM_HOSTS = [
  "youtube.com", "youtu.be", "youtube-nocookie.com",
  "instagram.com", "cdninstagram.com",
  "tiktok.com", "tiktokv.com", "tiktokcdn.com",
  "soundcloud.com", "snd.sc",
  "bandcamp.com",
];

const SPOTIFY_HOSTS = ["open.spotify.com", "spotify.com", "spotify.link"];

const EXT_BY_TYPE = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
};

const EXT_BY_SUFFIX = new Map([
  [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".png", "image/png"], [".webp", "image/webp"], [".gif", "image/gif"],
  [".mp4", "video/mp4"], [".webm", "video/webm"], [".mov", "video/quicktime"], [".m4v", "video/mp4"],
  [".mp3", "audio/mpeg"], [".m4a", "audio/mp4"], [".aac", "audio/aac"], [".ogg", "audio/ogg"], [".wav", "audio/wav"],
]);

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === "::1" || low.startsWith("fc") || low.startsWith("fd") || low.startsWith("fe80");
  }
  return true;
}

function cleanMime(value = "") {
  return String(value || "").split(";")[0].trim().toLowerCase();
}

function cleanName(value = "media") {
  return String(value || "media")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "media";
}

function platformFromHost(hostname = "") {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  return PLATFORM_HOSTS.find((platformHost) => host === platformHost || host.endsWith(`.${platformHost}`)) || "";
}

function spotifyFromHost(hostname = "") {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  return SPOTIFY_HOSTS.find((spotifyHost) => host === spotifyHost || host.endsWith(`.${spotifyHost}`)) || "";
}

function mediaExtractorConfig() {
  const url = String(process.env.MEDIA_EXTRACTOR_URL || "").trim().replace(/\/+$/, "");
  const token = String(process.env.MEDIA_EXTRACTOR_TOKEN || "").trim();
  return { url, token, enabled: Boolean(url && token) };
}

function parseHttpUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Некорректная ссылка");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Разрешены только http(s)-ссылки");
  return url;
}

async function assertPublicUrl(rawUrl) {
  const url = parseHttpUrl(rawUrl);
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Нестандартные порты не поддерживаются");
  if (url.username || url.password) throw new Error("Ссылки с логином и паролем не поддерживаются");
  if (url.hostname.toLowerCase() === "localhost") throw new Error("Эта ссылка недоступна");

  const platform = platformFromHost(url.hostname);
  if (platform && !mediaExtractorConfig().enabled) {
    throw new Error(`Это ссылка ${platform}, а не прямой файл. Для таких платформ нужен отдельный серверный обработчик.`);
  }

  let addresses;
  try {
    addresses = await dns.lookup(url.hostname, { all: true });
  } catch {
    throw new Error("Не удалось определить адрес по ссылке");
  }
  if (addresses.some((address) => isPrivateIp(address.address))) throw new Error("Эта ссылка недоступна");
  return url;
}

function cleanExtractorResult(data = {}, sourceUrl = "") {
  const url = String(data.url || "");
  if (!/^\/uploads(?:\/[a-zA-Z0-9_-]+)*\/[a-zA-Z0-9_.-]+$/.test(url)) {
    throw new Error("Media Extractor вернул некорректный файл");
  }
  return {
    ok: true,
    url,
    sourceUrl,
    finalUrl: String(data.finalUrl || data.sourceUrl || sourceUrl),
    name: cleanName(data.name || path.basename(url)),
    size: Number(data.size || 0),
    mime: String(data.mime || "application/octet-stream").slice(0, 120),
    type: ["image", "video", "audio", "file"].includes(data.type) ? data.type : "file",
  };
}

function cleanMode(value) {
  const mode = String(value || "auto").trim().toLowerCase();
  return ["auto", "video", "audio"].includes(mode) ? mode : "auto";
}

function spotifyKindFromUrl(url) {
  const parts = url.pathname.toLowerCase().split("/").filter(Boolean);
  const kind = parts[0] || "spotify";
  return ["track", "album", "playlist", "artist", "episode", "show"].includes(kind) ? kind : "spotify";
}

async function fetchSpotifyOembed(url) {
  const endpoint = new URL("https://open.spotify.com/oembed");
  endpoint.searchParams.set("url", url.href);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(endpoint.href, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "LoveGramMediaSaver/1.0",
      },
    });
    if (!response.ok) return null;
    return await response.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function importSpotifyReference(url) {
  const data = await fetchSpotifyOembed(url);
  const kind = spotifyKindFromUrl(url);
  const title = cleanName(data?.title || `Spotify ${kind}`);
  return {
    ok: true,
    url: url.href,
    sourceUrl: url.href,
    finalUrl: url.href,
    externalUrl: url.href,
    name: title,
    size: 0,
    mime: "text/x-spotify",
    type: "link",
    provider: "spotify",
    kind,
    thumbnail: data?.thumbnail_url || "",
    embedHtml: data?.html || "",
  };
}

async function importViaMediaExtractor(rawUrl, { mode = "auto" } = {}) {
  const config = mediaExtractorConfig();
  if (!config.enabled) throw new Error("Media Extractor не настроен в .env");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXTRACTOR_TIMEOUT);
  try {
    const response = await fetch(`${config.url}/extract`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.token}`,
      },
      body: JSON.stringify({ url: rawUrl, mode: cleanMode(mode) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error || `Media Extractor ответил ${response.status}`);
    }
    return cleanExtractorResult(data, rawUrl);
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Media Extractor не успел скачать файл");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithLimits(url) {
  let currentUrl = String(url);
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    await assertPublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
    try {
      const response = await fetch(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; LoveGramMediaSaver/1.0)",
          Accept: "video/*,audio/*,image/*;q=0.9,*/*;q=0.5",
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw new Error("Некорректный редирект");
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }
      const length = Number(response.headers.get("content-length") || 0);
      if (length && length > MAX_BYTES) throw new Error("Файл слишком большой для тестового Media Saver");
      return { response, finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Слишком много редиректов");
}

function extensionFromUrl(url = "") {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    return EXT_BY_SUFFIX.has(ext) ? ext : "";
  } catch {
    return "";
  }
}

function mediaTypeFromMime(mime = "") {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

function allowedMedia({ mime, ext }) {
  if (EXT_BY_TYPE[mime]) return { mime, ext: EXT_BY_TYPE[mime] };
  if (EXT_BY_SUFFIX.has(ext)) return { mime: EXT_BY_SUFFIX.get(ext), ext };
  return null;
}

export async function importMediaFromUrl(rawUrl, options = {}) {
  const initialUrl = parseHttpUrl(rawUrl);
  if (spotifyFromHost(initialUrl.hostname)) {
    return importSpotifyReference(initialUrl);
  }
  if (platformFromHost(initialUrl.hostname) && mediaExtractorConfig().enabled) {
    return importViaMediaExtractor(initialUrl.href, options);
  }

  const safeUrl = await assertPublicUrl(rawUrl);
  if (platformFromHost(safeUrl.hostname)) {
    return importViaMediaExtractor(safeUrl.href, options);
  }

  const { response, finalUrl } = await fetchWithLimits(safeUrl.href);
  if (!response.ok) throw new Error(`Не удалось загрузить файл (${response.status})`);

  const mime = cleanMime(response.headers.get("content-type"));
  const ext = extensionFromUrl(finalUrl);
  const media = allowedMedia({ mime, ext });
  if (!media) throw new Error("По ссылке не найден прямой медиа-файл mp4/webm/mov/mp3/m4a/jpg/png/webp");

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_BYTES) throw new Error("Файл слишком большой для тестового Media Saver");

  const tempName = `${uid()}${media.ext}`;
  const tempPath = path.join(IMPORT_DIR, tempName);
  fs.writeFileSync(tempPath, buffer);

  let fileName = tempName;
  if (media.mime.startsWith("image/")) {
    fileName = await optimizeAndGetBasename(tempPath, { kind: "photo" });
  }

  const finalPath = path.join(IMPORT_DIR, fileName);
  const size = fs.existsSync(finalPath) ? fs.statSync(finalPath).size : buffer.length;
  return {
    ok: true,
    url: `/uploads/media-imports/${fileName}`,
    sourceUrl: safeUrl.href,
    finalUrl,
    name: cleanName(path.basename(new URL(finalUrl).pathname) || fileName),
    size,
    mime: media.mime,
    type: mediaTypeFromMime(media.mime),
  };
}
