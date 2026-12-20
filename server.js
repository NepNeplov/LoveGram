import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import http from "http";
import path from "path";
import fs from "fs";
import { pathToFileURL } from "url";

import { isDbAvailable } from "./db.js";
import { ensureStorageSchema } from "./store.js";
import { ensureBotUser } from "./auth.js";
import { getLoveAiProviderStatus } from "./loveaiProvider.js";
import { attachWebSocketServer } from "./ws.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import {
  apiOnly, blockSensitivePaths, corsOptions, createRateLimit, privacyHeaders, securityHeaders, writeOnly,
} from "./middleware/security.js";

import authRoutes from "./routes/auth.routes.js";
import usersRoutes from "./routes/users.routes.js";
import conversationsRoutes from "./routes/conversations.routes.js";
import messagesRoutes from "./routes/messages.routes.js";
import uploadRoutes from "./routes/upload.routes.js";
import studioRoutes from "./routes/studio.routes.js";
import socialRoutes from "./routes/social.routes.js";
import mediaRoutes from "./routes/media.routes.js";

dotenv.config();

const PORT = process.env.PORT || 3000;

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  const globalApiLimit = createRateLimit({ windowMs: 60_000, max: 420 });
  const writeApiLimit = createRateLimit({ windowMs: 60_000, max: 150 });
  const authLimit = createRateLimit({
    windowMs: 15 * 60_000,
    max: 35,
    message: "Слишком много попыток входа или регистрации. Подожди немного.",
    keyGenerator: (req) => `auth:${req.ip || req.socket?.remoteAddress || "unknown"}:${req.path}`,
  });
  const uploadLimit = createRateLimit({
    windowMs: 60_000,
    max: 30,
    message: "Слишком много загрузок подряд. Подожди минуту.",
  });
  const heavyActionLimit = createRateLimit({
    windowMs: 60_000,
    max: 20,
    message: "Слишком много тяжёлых действий подряд. Подожди немного.",
  });

  app.use(blockSensitivePaths);
  app.use(securityHeaders);
  app.use(privacyHeaders);
  app.use(cors(corsOptions()));
  app.use(express.json({ limit: "2mb", strict: true }));
  app.use(apiOnly(globalApiLimit));
  app.use(apiOnly(writeOnly(writeApiLimit)));
  app.use(["/auth/login", "/auth/register", "/auth/forgot", "/auth/reset"], authLimit);
  app.use("/api/upload", uploadLimit);
  app.use(["/api/studio", "/api/media/import", "/api/media/music/search", "/api/media/spotify/search", "/api/reels/upload", "/api/creator/ideas"], heavyActionLimit);

  const uploadDir = path.join(process.cwd(), "public", "uploads");
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

  app.use(express.static("public"));

  app.use(authRoutes);
  app.use(usersRoutes);
  app.use(conversationsRoutes);
  app.use(messagesRoutes);
  app.use(uploadRoutes);
  app.use(studioRoutes);
  app.use(mediaRoutes);
  app.use(socialRoutes);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", storage: isDbAvailable() ? "postgresql" : "json-files" });
  });

  app.get(/^\/(?!api|auth|health|ws|uploads).*/, (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.sendFile(path.join(process.cwd(), "public", "index.html"));
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export async function startServer({ port = PORT, host } = {}) {
  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketServer(server);
  await ensureStorageSchema();
  await ensureBotUser();
  await new Promise((resolve) => server.listen(port, host, resolve));
  return server;
}

async function startFromCli() {
  await startServer({ port: PORT });
  const loveAi = getLoveAiProviderStatus();
  console.log(`\nLoveGram -> http://localhost:${PORT}`);
  console.log(`Storage: ${isDbAvailable() ? "PostgreSQL" : "JSON files (./data/)"}`);
  console.log(`LoveAI bot: ${loveAi.hasKey ? "connected" : "fallback mode"} via ${loveAi.label} (${loveAi.keyEnv})`);
  console.log(`LoveAI models: fast=${loveAi.models.fast}, smart=${loveAi.models.smart}`);
  console.log(`Image generation: ${process.env.NVIDIA_API_KEY_IMG ? "enabled" : "disabled, no NVIDIA_API_KEY_IMG"}`);
}

const isCliRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCliRun) {
  startFromCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
