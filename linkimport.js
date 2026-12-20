/**
 * linkimport.js - "Import a photo by link" utility.
 *
 * Fetches a public image URL directly, or reads one public HTML page and imports
 * its og:image. Private/local network addresses are blocked before every fetch,
 * including redirects.
 */

import fs from "fs";
import path from "path";
import dns from "dns/promises";
import net from "net";
import { uid } from "./util.js";
import { optimizeAndGetBasename } from "./imageOptimize.js";

const IMPORT_DIR = path.join(process.cwd(), "public", "uploads", "imported");
if (!fs.existsSync(IMPORT_DIR)) fs.mkdirSync(IMPORT_DIR, { recursive: true });

const MAX_BYTES = 15 * 1024 * 1024; // 15MB
const FETCH_TIMEOUT = 12000;
const MAX_REDIRECTS = 3;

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

async function assertPublicUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Некорректная ссылка");
  }

  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Разрешены только http(s) ссылки");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Нестандартные порты не поддерживаются");
  if (url.username || url.password) throw new Error("Ссылки с логином и паролем не поддерживаются");
  if (url.hostname.toLowerCase() === "localhost") throw new Error("Эта ссылка недоступна");

  let addresses;
  try {
    addresses = await dns.lookup(url.hostname, { all: true });
  } catch {
    throw new Error("Не удалось определить адрес по ссылке");
  }
  if (addresses.some((address) => isPrivateIp(address.address))) throw new Error("Эта ссылка недоступна");
  return url;
}

async function fetchWithLimits(url, { accept } = {}) {
  let currentUrl = String(url);
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    await assertPublicUrl(currentUrl);
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
    try {
      const response = await fetch(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; LoveGramLinkPreview/1.0)",
          ...(accept ? { Accept: accept } : {}),
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw new Error("Некорректный редирект");
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }

      const len = Number(response.headers.get("content-length") || 0);
      if (len && len > MAX_BYTES) throw new Error("Файл слишком большой");
      return response;
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error("Слишком много редиректов");
}

function extFromContentType(ct) {
  if (/png/.test(ct)) return ".png";
  if (/jpe?g/.test(ct)) return ".jpg";
  if (/webp/.test(ct)) return ".webp";
  if (/gif/.test(ct)) return ".gif";
  return ".jpg";
}

async function saveImageResponse(response) {
  const ct = response.headers.get("content-type") || "";
  if (!/^image\//.test(ct)) throw new Error("По ссылке нет изображения");
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("Файл слишком большой");
  const fileName = `${uid()}${extFromContentType(ct)}`;
  const fullPath = path.join(IMPORT_DIR, fileName);
  fs.writeFileSync(fullPath, buf);
  const finalName = await optimizeAndGetBasename(fullPath, { kind: "photo" });
  return `/uploads/imported/${finalName}`;
}

export async function importImageFromUrl(rawUrl) {
  const safeUrl = await assertPublicUrl(rawUrl);

  const response = await fetchWithLimits(safeUrl.href, { accept: "text/html,image/*;q=0.9,*/*;q=0.8" });
  if (!response.ok) throw new Error(`Не удалось загрузить (${response.status})`);
  const ct = response.headers.get("content-type") || "";

  if (/^image\//.test(ct)) {
    const localUrl = await saveImageResponse(response);
    return { url: localUrl, sourceUrl: safeUrl.href };
  }

  if (/text\/html/.test(ct)) {
    const html = await response.text();
    const match =
      html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    if (!match) throw new Error("На странице не найдено изображение (og:image)");
    const imageUrl = new URL(match[1], safeUrl).href;
    await assertPublicUrl(imageUrl);
    const imageResponse = await fetchWithLimits(imageUrl);
    if (!imageResponse.ok) throw new Error(`Не удалось загрузить изображение (${imageResponse.status})`);
    const localUrl = await saveImageResponse(imageResponse);
    return { url: localUrl, sourceUrl: safeUrl.href };
  }

  throw new Error("По этой ссылке нет изображения");
}
