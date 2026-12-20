import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");

const faviconPath = path.join(PUBLIC, "favicon.ico");

const svg = `
<svg xmlns="http://www.w3.org/2000/svg"
     width="256"
     height="256"
     viewBox="0 0 256 256">

  <defs>
    <linearGradient id="bg"
      x1="0%" y1="0%"
      x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ff75a6"/>
      <stop offset="50%" stop-color="#f43f76"/>
      <stop offset="100%" stop-color="#b91c53"/>
    </linearGradient>

    <linearGradient id="shine"
      x1="0%" y1="0%"
      x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>

    <linearGradient id="heart"
      x1="0%" y1="0%"
      x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#ffe7ef"/>
    </linearGradient>
  </defs>

  <rect
    x="4"
    y="4"
    width="248"
    height="248"
    rx="65"
    fill="url(#bg)"
  />

  <rect
    x="7"
    y="7"
    width="242"
    height="242"
    rx="62"
    fill="url(#shine)"
  />

  <path
    d="M128 209
       C108 192 43 153 43 100
       C43 72 64 52 91 52
       C108 52 121 61 128 74
       C135 61 148 52 165 52
       C192 52 213 72 213 100
       C213 153 148 192 128 209Z"
    fill="#950c3c"
    opacity="0.16"
    transform="translate(0 6)"
  />

  <path
    d="M128 209
       C108 192 43 153 43 100
       C43 72 64 52 91 52
       C108 52 121 61 128 74
       C135 61 148 52 165 52
       C192 52 213 72 213 100
       C213 153 148 192 128 209Z"
    fill="url(#heart)"
  />

</svg>
`;

async function createFavicon() {
  console.log("");
  console.log("====================================");
  console.log("   LOVEGRAM FAVICON FIX v1.0");
  console.log("====================================");
  console.log("");

  if (!fs.existsSync(PUBLIC)) {
    throw new Error("Не найдена папка public");
  }

  if (fs.existsSync(faviconPath)) {
    console.log("favicon.ico уже существует.");
    console.log("Существующая иконка не изменена.");
    return;
  }

  const sizes = [16, 32, 48, 64, 128, 256];

  const images = [];

  for (const size of sizes) {
    const png = await sharp(Buffer.from(svg))
      .resize(size, size)
      .png()
      .toBuffer();

    images.push({
      size,
      data: png
    });

    console.log(`OK: создан размер ${size}x${size}`);
  }

  const header = Buffer.alloc(6 + images.length * 16);

  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = header.length;

  for (let i = 0; i < images.length; i++) {
    const image = images[i];
    const pos = 6 + i * 16;

    header.writeUInt8(
      image.size === 256 ? 0 : image.size,
      pos
    );

    header.writeUInt8(
      image.size === 256 ? 0 : image.size,
      pos + 1
    );

    header.writeUInt8(0, pos + 2);
    header.writeUInt8(0, pos + 3);

    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);

    header.writeUInt32LE(
      image.data.length,
      pos + 8
    );

    header.writeUInt32LE(offset, pos + 12);

    offset += image.data.length;
  }

  const ico = Buffer.concat([
    header,
    ...images.map(image => image.data)
  ]);

  fs.writeFileSync(faviconPath, ico, {
    flag: "wx"
  });

  console.log("");
  console.log("====================================");
  console.log("   LOVEGRAM FAVICON CREATED");
  console.log("====================================");
  console.log("");
  console.log("Файл:", faviconPath);
  console.log("Размер:", (ico.length / 1024).toFixed(2), "KB");
  console.log("Формат: ICO");
  console.log("Количество разрешений:", images.length);
  console.log("");
  console.log("Существующие файлы проекта не изменены.");
  console.log("Готово!");
}

createFavicon().catch(error => {
  console.error("Ошибка:", error.message);
  process.exitCode = 1;
});