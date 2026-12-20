/**
 * imageOptimize.js — resize/compress images before they hit disk.
 * Keeps chat photos, avatars, imported and generated images from
 * bloating storage the way raw phone/Instagram photos would.
 */

import sharp from "sharp";
import fs from "fs";
import path from "path";

const MAX_DIMENSION = 1920;   // chat photos / imported images
const AVATAR_DIMENSION = 512; // profile pictures
const CHAT_DIMENSION = 2560;  // chat photos should feel close to original quality
const JPEG_QUALITY = 82;
const WEBP_QUALITY = 82;
const CHAT_JPEG_QUALITY = 92;
const CHAT_WEBP_QUALITY = 92;
const TINY_IMAGE_SKIP_BYTES = 96 * 1024;
const CHAT_SKIP_BYTES = 4 * 1024 * 1024;
const OPTIMIZE_RETRY_DELAYS = [0, 25, 75, 150];

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readImageMetadata(filePath) {
  let lastError;
  for (const delay of OPTIMIZE_RETRY_DELAYS) {
    if (delay) await wait(delay);
    try {
      return await sharp(filePath).metadata();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Resize+recompress an image file in place (skips GIFs to preserve animation).
 * `kind`: "photo" (max 1920px) or "avatar" (square-ish, max 512px).
 */
export async function optimizeImageFile(filePath, { kind = "photo" } = {}) {
  try {
    const initialSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    const meta = await readImageMetadata(filePath);
    if (meta.format === "gif") return; // keep animated GIFs untouched

    const max = kind === "avatar" ? AVATAR_DIMENSION : kind === "chat" ? CHAT_DIMENSION : MAX_DIMENSION;
    const skipBytes = kind === "chat" ? CHAT_SKIP_BYTES : 600 * 1024;
    if (initialSize > 0 && initialSize < TINY_IMAGE_SKIP_BYTES && (meta.width || 0) <= max && (meta.height || 0) <= max) {
      return filePath;
    }
    if ((meta.width || 0) <= max && (meta.height || 0) <= max && initialSize < skipBytes) {
      return; // already small enough, don't burn CPU re-encoding
    }

    const inputBuffer = fs.readFileSync(filePath);
    let pipeline = sharp(inputBuffer).rotate().resize(max, max, { fit: "inside", withoutEnlargement: true });
    let outPath = filePath;

    if (kind === "chat" && meta.format === "png") {
      pipeline = pipeline.png({ compressionLevel: 7, adaptiveFiltering: true });
    } else if (kind === "chat" && meta.format === "webp") {
      pipeline = pipeline.webp({ quality: CHAT_WEBP_QUALITY });
    } else if (meta.format === "png" && meta.hasAlpha) {
      pipeline = pipeline.png({ compressionLevel: 8, adaptiveFiltering: true });
    } else if (meta.format === "webp") {
      pipeline = pipeline.webp({ quality: kind === "chat" ? CHAT_WEBP_QUALITY : WEBP_QUALITY });
    } else {
      // Flatten to JPEG for everything else (jpg, png-without-alpha, heic, etc.)
      pipeline = pipeline.flatten({ background: "#ffffff" }).jpeg({ quality: kind === "chat" ? CHAT_JPEG_QUALITY : JPEG_QUALITY, mozjpeg: true });
      outPath = filePath.replace(/\.[^.]+$/, ".jpg");
    }

    const buf = await pipeline.toBuffer();
    fs.writeFileSync(outPath, buf);
    if (outPath !== filePath) fs.unlinkSync(filePath);
    return outPath;
  } catch (e) {
    console.error("⚠️ image optimize skipped:", e.message);
    return filePath; // never block an upload just because optimization failed
  }
}

/** Convenience: optimize a file and return just its (possibly changed) basename. */
export async function optimizeAndGetBasename(filePath, opts) {
  const finalPath = (await optimizeImageFile(filePath, opts)) || filePath;
  return path.basename(finalPath);
}
