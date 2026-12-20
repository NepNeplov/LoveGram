import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import dotenv from "dotenv";

import {
  fileURLToPath
} from "node:url";

import {
  spawnSync
} from "node:child_process";

const ROOT = path.dirname(
  fileURLToPath(import.meta.url)
);

const VERSION = "2.4.0.1";

const ENV_FILE = path.join(
  ROOT,
  ".env"
);

const PROVIDER_FILE = path.join(
  ROOT,
  "loveaiProvider.js"
);

const BACKUP_DIR = path.join(
  ROOT,
  "lovegram-backups",
  "v2.4.0.1"
);

const MANIFEST = path.join(
  BACKUP_DIR,
  "manifest.json"
);

const BACKUP = path.join(
  BACKUP_DIR,
  "models.original.json"
);

const OLD = {
  LOVEAI_SMART_MODEL:
    "nvidia/nemotron-3-ultra-550b-a55b:free",

  LOVEAI_SUMMARY_MODEL:
    "inclusionai/ling-3.0-flash:free"
};

const NEXT = {
  LOVEAI_SMART_MODEL:
    "z-ai/glm-5.3:free",

  LOVEAI_SUMMARY_MODEL:
    "z-ai/glm-5.3:free"
};

const KEYS = Object.keys(OLD);

const MODE =
  process.argv[2] || "--install";

let testsPassed = 0;

function log(text = "") {
  console.log(text);
}

function ok(text) {
  log("[OK] " + text);
}

function fail(text) {
  throw new Error(text);
}

function line() {
  log("==========================================");
}

function hash(content) {
  return crypto
    .createHash("sha256")
    .update(content)
    .digest("hex");
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function exists(file) {
  return fs.existsSync(file);
}

function parse(content) {
  return dotenv.parse(content);
}

function test(name, callback) {
  try {
    callback();
  } catch {
    fail("Local test failed: " + name);
  }

  testsPassed++;
  ok("TEST " + testsPassed + ": " + name);
}

function checkFiles() {
  if (!exists(ENV_FILE)) {
    fail(".env not found");
  }

  if (!exists(PROVIDER_FILE)) {
    fail("loveaiProvider.js not found");
  }

  if (
    !fs.lstatSync(ENV_FILE).isFile()
  ) {
    fail(".env must be a regular file");
  }

  const bytes = fs.readFileSync(ENV_FILE);
  const text = bytes.toString("utf8");

  if (!Buffer.from(text, "utf8").equals(bytes)) {
    fail(".env must use valid UTF-8 encoding");
  }

  if (text.includes("\u0000")) {
    fail("Unexpected null character in .env");
  }

  ok("Configuration file found");
  ok("UTF-8 encoding verified");
  ok("LoveAI provider module found");
}

function checkSyntax() {
  const result = spawnSync(
    process.execPath,
    ["--check", PROVIDER_FILE],
    {
      encoding: "utf8",
      cwd: ROOT
    }
  );

  if (result.error || result.status !== 0) {
    fail("loveaiProvider.js syntax check failed");
  }

  ok("Provider module syntax");
}

function findSetting(content, key) {
  const pattern = new RegExp(
    "^([\\t ]*(?:export[\\t ]+)?" +
    key +
    "[\\t ]*=[\\t ]*)" +
    "([\"']?)" +
    "([A-Za-z0-9._:/@+-]+)" +
    "\\2" +
    "([\\t ]*(?:#[^\\r\\n]*)?)" +
    "(?=\\r?$)",
    "gm"
  );

  const occurrences = new RegExp(
    "^[\\t ]*(?:export[\\t ]+)?" +
    key +
    "[\\t ]*=",
    "gm"
  );

  const all = [
    ...content.matchAll(occurrences)
  ];

  const matches = [
    ...content.matchAll(pattern)
  ];

  if (
    all.length !== 1 ||
    matches.length !== 1
  ) {
    fail(
      "Missing, duplicated or unsupported setting: " +
      key
    );
  }

  return matches[0];
}

function replaceSettings(
  content,
  expected,
  replacement
) {
  let result = content;

  for (const key of KEYS) {
    const found = findSetting(
      result,
      key
    );

    const currentValue = found[3];

    if (
      currentValue !== expected[key]
    ) {
      fail(
        "Unexpected original value for " +
        key +
        ". Refusing to overwrite."
      );
    }

    const nextLine =
      found[1] +
      found[2] +
      replacement[key] +
      found[2] +
      found[4];

    result =
      result.slice(0, found.index) +
      nextLine +
      result.slice(
        found.index + found[0].length
      );
  }

  const before = parse(content);
  const after = parse(result);

  if (
    Object.keys(before).length !==
    Object.keys(after).length
  ) {
    fail("Configuration key count changed");
  }

  for (const key of Object.keys(before)) {
    if (KEYS.includes(key)) {
      if (after[key] !== replacement[key]) {
        fail("Model replacement verification failed");
      }
    } else if (before[key] !== after[key]) {
      fail(
        "Unrelated configuration setting changed"
      );
    }
  }

  for (const key of KEYS) {
    if (
      before[key] !== expected[key] ||
      after[key] !== replacement[key]
    ) {
      fail("Parsed model settings do not match");
    }
  }

  return result;
}

function validateConfiguration(content) {
  const settings = parse(content);

  if (
    String(settings.LOVEAI_PROVIDER || "")
      .trim()
      .toLowerCase() !== "openrouter"
  ) {
    fail(
      "Expected LOVEAI_PROVIDER=openrouter"
    );
  }

  if (
    !String(
      settings.OPENROUTER_API_KEY || ""
    ).trim()
  ) {
    fail(
      "OpenRouter API key is not configured"
    );
  }

  const conflicts = [
    "LOVEAI_OPENROUTER_SMART_MODEL",
    "LOVEAI_OPENROUTER_SUMMARY_MODEL"
  ];

  for (const key of conflicts) {
    if (
      String(settings[key] || "").trim() ||
      String(process.env[key] || "").trim()
    ) {
      fail(
        "Provider-specific override detected: " +
        key
      );
    }
  }

  for (const key of KEYS) {
    if (
      Object.hasOwn(process.env, key)
    ) {
      fail(
        "External environment override detected: " +
        key +
        ". Open a clean PowerShell window."
      );
    }
  }

  const envProvider =
    process.env.LOVEAI_PROVIDER;

  if (
    envProvider !== undefined &&
    envProvider.trim().toLowerCase()
      !== "openrouter"
  ) {
    fail("External provider override detected");
  }

  const base = String(
    process.env.LOVEAI_BASE_URL ??
    settings.LOVEAI_BASE_URL ??
    ""
  ).trim().replace(/\/+$/, "");

  if (
    base &&
    base !== "https://openrouter.ai/api/v1"
  ) {
    fail(
      "Unexpected OpenRouter base URL"
    );
  }

  ok("OpenRouter configured");
  ok("API key present");
  ok("No conflicting model overrides");
}

function verifyProvider(content) {
  const settings = parse(content);

  const childCode = `
    import { getLoveAiProvider }
      from "./loveaiProvider.js";

    const provider = getLoveAiProvider();

    const valid =
      provider.name === "openrouter" &&
      provider.hasKey &&
      provider.baseURL.replace(/\\/+$/, "") ===
        "https://openrouter.ai/api/v1" &&
      provider.models.smart.id ===
        "z-ai/glm-5.3:free" &&
      provider.models.summary.id ===
        "z-ai/glm-5.3:free";

    process.exit(valid ? 0 : 1);
  `;

  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      childCode
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 15000,

      env: {
        ...process.env,

        LOVEAI_PROVIDER: "openrouter",

        OPENROUTER_API_KEY:
          "local-validation-only",

        LOVEAI_SMART_MODEL:
          settings.LOVEAI_SMART_MODEL,

        LOVEAI_SUMMARY_MODEL:
          settings.LOVEAI_SUMMARY_MODEL,

        LOVEAI_FAST_MODEL:
          settings.LOVEAI_FAST_MODEL ||
          "openrouter/free",

        LOVEAI_BASE_URL:
          "https://openrouter.ai/api/v1"
      }
    }
  );

  if (result.error || result.status !== 0) {
    fail(
      "Actual provider module rejected new settings"
    );
  }

  ok("LoveAI provider model resolution");
}

function atomicReplace(
  newContent,
  expectedHash
) {
  const temp = path.join(
    ROOT,
    ".lovegram-env-" +
    crypto.randomUUID() +
    ".tmp"
  );

  try {
    fs.writeFileSync(
      temp,
      newContent,
      {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600
      }
    );

    if (
      hash(fs.readFileSync(temp)) !==
      hash(newContent)
    ) {
      fail("Temporary file verification failed");
    }

    if (
      hash(fs.readFileSync(ENV_FILE)) !==
      expectedHash
    ) {
      fail(
        ".env changed during operation"
      );
    }

    fs.renameSync(temp, ENV_FILE);

    if (
      hash(fs.readFileSync(ENV_FILE)) !==
      hash(newContent)
    ) {
      fail("Installed configuration hash mismatch");
    }

  } finally {
    if (exists(temp)) {
      fs.unlinkSync(temp);
    }
  }
}

function transaction(
  before,
  after,
  verify
) {
  try {
    atomicReplace(
      after,
      hash(before)
    );

    const installed = read(ENV_FILE);

    if (hash(installed) !== hash(after)) {
      fail("Final configuration mismatch");
    }

    verify(installed);

  } catch (error) {
    try {
      if (
        exists(ENV_FILE) &&
        hash(fs.readFileSync(ENV_FILE)) ===
        hash(after)
      ) {
        atomicReplace(
          before,
          hash(after)
        );

        log(
          "[RESTORED] Previous configuration restored"
        );
      }
    } catch {
      log(
        "[WARNING] Automatic restoration failed"
      );

      log(
        "Do not remove backup information."
      );
    }

    throw error;
  }
}

function createBackup(
  before,
  after
) {
  fs.mkdirSync(
    BACKUP_DIR,
    { recursive: true }
  );

  if (
    exists(BACKUP) ||
    exists(MANIFEST)
  ) {
    fail(
      "Backup already exists. Refusing overwrite."
    );
  }

  const backupData = {
    version: VERSION,
    models: OLD
  };

  const backupText = JSON.stringify(
    backupData,
    null,
    2
  );

  const manifest = {
    version: VERSION,

    createdAt:
      new Date().toISOString(),

    target: ".env",

    originalHash: hash(before),

    improvedHash: hash(after),

    backupHash: hash(backupText),

    changedKeys: KEYS,

    originalModels: OLD,

    improvedModels: NEXT,

    testsPassed
  };

  fs.writeFileSync(
    BACKUP,
    backupText,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    }
  );

  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(manifest, null, 2),
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    }
  );

  const verified = loadBackup();

  if (
    verified.originalHash !== hash(before) ||
    verified.improvedHash !== hash(after)
  ) {
    fail("Backup manifest mismatch");
  }

  ok("Original model settings saved");
  ok("Manifest SHA-256 verified");
  ok("API keys excluded from backup");
}

function loadBackup() {
  if (
    !exists(BACKUP) ||
    !exists(MANIFEST)
  ) {
    fail("Backup or manifest missing");
  }

  const manifest = JSON.parse(
    read(MANIFEST)
  );

  const backupText = read(BACKUP);

  if (
    manifest.version !== VERSION ||
    manifest.target !== ".env"
  ) {
    fail("Incompatible manifest");
  }

  if (
    hash(backupText) !==
    manifest.backupHash
  ) {
    fail("Model backup SHA-256 mismatch");
  }

  const backup = JSON.parse(backupText);

  if (backup.version !== VERSION) {
    fail("Incompatible model backup");
  }

  for (const key of KEYS) {
    if (
      backup.models?.[key] !== OLD[key] ||
      manifest.originalModels?.[key]
        !== OLD[key] ||
      manifest.improvedModels?.[key]
        !== NEXT[key]
    ) {
      fail("Unexpected backup model configuration");
    }
  }

  return manifest;
}

function runTests() {
  log("");
  line();
  log(" LOCAL CONFIGURATION TESTS");
  line();
  log("");

  const sample = [
    "LOVEAI_PROVIDER=openrouter",
    "OPENROUTER_API_KEY=local-test-value",
    "LOVEAI_FAST_MODEL=openrouter/free",
    "LOVEAI_SMART_MODEL=" +
      OLD.LOVEAI_SMART_MODEL,
    "LOVEAI_SUMMARY_MODEL=" +
      OLD.LOVEAI_SUMMARY_MODEL,
    "UNRELATED_SETTING=unchanged"
  ].join("\r\n");

  test("Smart model replacement", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      parse(result).LOVEAI_SMART_MODEL,
      NEXT.LOVEAI_SMART_MODEL
    );
  });

  test("Summary model replacement", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      parse(result).LOVEAI_SUMMARY_MODEL,
      NEXT.LOVEAI_SUMMARY_MODEL
    );
  });

  test("Fast mode preserved", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      parse(result).LOVEAI_FAST_MODEL,
      "openrouter/free"
    );
  });

  test("API key preserved", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      parse(result).OPENROUTER_API_KEY,
      "local-test-value"
    );
  });

  test("Unrelated settings preserved", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      parse(result).UNRELATED_SETTING,
      "unchanged"
    );
  });

  test("Windows line endings preserved", () => {
    const result = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.equal(
      result.split("\r\n").length,
      sample.split("\r\n").length
    );
  });

  test("Quoted model names supported", () => {
    const quoted = sample.replace(
      OLD.LOVEAI_SMART_MODEL,
      '"' + OLD.LOVEAI_SMART_MODEL + '"'
    );

    const result = replaceSettings(
      quoted,
      OLD,
      NEXT
    );

    assert.ok(
      result.includes(
        '"' + NEXT.LOVEAI_SMART_MODEL + '"'
      )
    );
  });

  test("Comments preserved", () => {
    const commented = sample.replace(
      OLD.LOVEAI_SMART_MODEL,
      OLD.LOVEAI_SMART_MODEL +
      " # Smart model"
    );

    const result = replaceSettings(
      commented,
      OLD,
      NEXT
    );

    assert.ok(
      result.includes("# Smart model")
    );
  });

  test("Duplicate settings rejected", () => {
    const duplicated =
      sample +
      "\r\nLOVEAI_SMART_MODEL=" +
      OLD.LOVEAI_SMART_MODEL;

    assert.throws(() => {
      replaceSettings(
        duplicated,
        OLD,
        NEXT
      );
    });
  });

  test("Unknown model protected", () => {
    const modified = sample.replace(
      OLD.LOVEAI_SMART_MODEL,
      "another/model"
    );

    assert.throws(() => {
      replaceSettings(
        modified,
        OLD,
        NEXT
      );
    });
  });

  test("Exact rollback reconstruction", () => {
    const improved = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    const restored = replaceSettings(
      improved,
      NEXT,
      OLD
    );

    assert.equal(restored, sample);
    assert.equal(
      hash(restored),
      hash(sample)
    );
  });

  test("Repeated installation protected", () => {
    const improved = replaceSettings(
      sample,
      OLD,
      NEXT
    );

    assert.throws(() => {
      replaceSettings(
        improved,
        OLD,
        NEXT
      );
    });
  });

  log("");
  log(
    "Local tests passed: " +
    testsPassed
  );
}

function install(
  dryRun = false
) {
  checkFiles();
  checkSyntax();

  const before = read(ENV_FILE);

  validateConfiguration(before);

  let existing = null;

  if (
    exists(BACKUP) ||
    exists(MANIFEST)
  ) {
    existing = loadBackup();

    if (
      hash(before) === existing.improvedHash
    ) {
      verifyProvider(before);

      log("");
      ok("LoveAI Recovery already installed");
      ok("Configuration SHA-256 verified");
      ok("Backup verified");

      log("No files modified.");

      return;
    }

    if (
      hash(before) !== existing.originalHash
    ) {
      fail(
        ".env has newer or manual changes. " +
        "Installation cancelled."
      );
    }
  }

  runTests();

  const after = replaceSettings(
    before,
    OLD,
    NEXT
  );

  const restored = replaceSettings(
    after,
    NEXT,
    OLD
  );

  if (
    !Buffer.from(restored).equals(
      Buffer.from(before)
    )
  ) {
    fail(
      "Exact restoration simulation failed"
    );
  }

  ok("Exact rollback reconstruction verified");

  verifyProvider(after);

  if (dryRun) {
    log("");
    line();
    log(" DRY RUN SUCCESSFUL");
    log(" No project files modified");
    line();

    return;
  }

  if (existing) {
    if (
      existing.improvedHash !== hash(after)
    ) {
      fail(
        "Generated settings differ from manifest"
      );
    }

    ok("Existing verified backup reused");

  } else {
    createBackup(
      before,
      after
    );
  }

  transaction(
    before,
    after,
    verifyProvider
  );

  const finalSettings = parse(
    read(ENV_FILE)
  );

  log("");
  line();

  log(" LOVEGRAM v2.4.0.1 INSTALLED");
  log(" LOVEAI MODEL RECOVERY");

  line();
  log("");

  ok("Provider: OpenRouter");
  ok("Smart model: " +
    finalSettings.LOVEAI_SMART_MODEL);

  ok("Summary model: " +
    finalSettings.LOVEAI_SUMMARY_MODEL);

  ok("Fast model unchanged");
  ok("API keys preserved");
  ok("Other settings preserved");
  ok("Source files unchanged");
  ok("Database unchanged");

  log("");
  log("Local tests: " + testsPassed);
  log("Live AI tests: NOT PERFORMED");

  log("");
  log("Backup directory:");
  log(BACKUP_DIR);

  log("");
  log("Next command:");
  log("npm start");

  log("");
  log("Rollback:");
  log(
    "node .\\lovegram-upgrade-v2.4.0.1.mjs --rollback"
  );

  log("");
}

function rollback() {
  checkFiles();

  const manifest = loadBackup();

  const current = read(ENV_FILE);

  if (
    hash(current) === manifest.originalHash
  ) {
    ok("Original settings already restored");
    return;
  }

  if (
    hash(current) !== manifest.improvedHash
  ) {
    fail(
      ".env contains newer or manual changes. " +
      "Rollback cancelled to protect them."
    );
  }

  const restored = replaceSettings(
    current,
    NEXT,
    OLD
  );

  if (
    hash(restored) !== manifest.originalHash
  ) {
    fail(
      "Original configuration cannot be reconstructed"
    );
  }

  transaction(
    current,
    restored,
    content => {
      if (
        hash(content) !== manifest.originalHash
      ) {
        fail("Rollback verification failed");
      }
    }
  );

  log("");
  line();
  log(" LOVEAI RECOVERY ROLLBACK COMPLETE");
  line();

  ok("Original model configuration restored");
  ok("Original SHA-256 verified");
  ok("Backup retained");
}

function status() {
  checkFiles();

  const current = read(ENV_FILE);

  const settings = parse(current);

  log("");
  line();
  log(" LOVEAI RECOVERY STATUS");
  line();

  for (const key of KEYS) {
    if (settings[key] === NEXT[key]) {
      ok(key + ": GLM 5.3");

    } else if (settings[key] === OLD[key]) {
      log("[ORIGINAL] " + key);

    } else {
      log("[OTHER] " + key);
    }
  }

  if (
    exists(BACKUP) &&
    exists(MANIFEST)
  ) {
    const manifest = loadBackup();

    if (
      hash(current) === manifest.improvedHash
    ) {
      ok("v2.4.0.1 INSTALLED AND VERIFIED");

    } else if (
      hash(current) === manifest.originalHash
    ) {
      ok("ORIGINAL CONFIGURATION RESTORED");

    } else {
      log(
        "[INFO] Configuration changed after installation"
      );
    }

    ok("Model settings backup verified");

  } else {
    log("No complete installation manifest");
  }
}

try {
  log("");
  line();

  log(" LOVEGRAM LOVEAI RECOVERY v2.4.0.1");

  line();
  log("");

  if (process.argv.length > 3) {
    fail("Unexpected arguments");
  }

  switch (MODE) {
    case "--install":
      install(false);
      break;

    case "--dry-run":
      install(true);
      break;

    case "--rollback":
      rollback();
      break;

    case "--status":
      status();
      break;

    default:
      fail(
        "Use --install, --dry-run, --rollback or --status"
      );
  }

} catch (error) {
  log("");
  line();
  log(" OPERATION STOPPED");
  line();

  if (
    error instanceof SyntaxError ||
    error instanceof TypeError
  ) {
    log(
      "Configuration or backup format error."
    );
  } else {
    log(
      String(error.message || "Unknown error")
        .replace(
          /(?:sk-|gsk_|nvapi-)[A-Za-z0-9._-]+/gi,
          "[REDACTED]"
        )
    );
  }

  log("");
  log("Do not delete existing backups.");
  log("Do not share your .env file.");

  process.exitCode = 1;
}