"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4789);
const CODEX_HOME = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
const AUTH_PATH = path.join(CODEX_HOME, "auth.json");
const CONFIG_PATH = path.join(CODEX_HOME, "config.toml");
const MANAGER_DIR = path.join(CODEX_HOME, "config-manager");
const PROFILE_DIR = path.join(MANAGER_DIR, "profiles");
const META_PATH = path.join(MANAGER_DIR, "profiles.json");
const PUBLIC_DIR = path.join(__dirname, "public");

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function ensureStore() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(MANAGER_DIR, 0o700);
  fs.chmodSync(PROFILE_DIR, 0o700);
  if (!fs.existsSync(META_PATH)) {
    writePrivateFile(META_PATH, JSON.stringify({ profiles: [] }, null, 2));
  }
}

function writePrivateFile(filePath, content) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  fs.chmodSync(filePath, 0o600);
}

function copyPrivateFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  fs.copyFileSync(from, to);
  fs.chmodSync(to, 0o600);
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function loadMeta() {
  ensureStore();
  const meta = readJsonSafe(META_PATH, { profiles: [] });
  if (!Array.isArray(meta.profiles)) meta.profiles = [];
  return meta;
}

function saveMeta(meta) {
  meta.profiles.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  writePrivateFile(META_PATH, JSON.stringify(meta, null, 2));
}

function nowIso() {
  return new Date().toISOString();
}

function readAuthSummary() {
  if (!fs.existsSync(AUTH_PATH)) {
    return {
      exists: false,
      authMode: "none",
      hasApiKey: false,
      hasTokens: false,
      accountId: null,
      lastRefresh: null,
    };
  }

  const auth = readJsonSafe(AUTH_PATH, {});
  const hasApiKey = Boolean(auth.OPENAI_API_KEY);
  const hasTokens = Boolean(auth.tokens?.access_token || auth.tokens?.refresh_token || auth.tokens?.id_token);
  return {
    exists: true,
    authMode: auth.auth_mode || (hasApiKey ? "api" : "unknown"),
    hasApiKey,
    hasTokens,
    accountId: auth.tokens?.account_id || null,
    lastRefresh: auth.last_refresh || null,
  };
}

function summarizeAuthFile(filePath) {
  const auth = readJsonSafe(filePath, {});
  const key = typeof auth.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY : "";
  const hasTokens = Boolean(auth.tokens?.access_token || auth.tokens?.refresh_token || auth.tokens?.id_token);
  return {
    mode: auth.auth_mode || (key ? "api" : "unknown"),
    hasApiKey: Boolean(key),
    apiKeyLast4: key ? key.slice(-4) : null,
    hasTokens,
    accountId: auth.tokens?.account_id || null,
    lastRefresh: auth.last_refresh || null,
  };
}

function codexLoginStatus() {
  const result = spawnSync("codex", ["login", "status"], {
    encoding: "utf8",
    timeout: 5000,
    env: process.env,
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
  return {
    ok: result.status === 0,
    text: output || (result.error ? result.error.message : "No status output"),
  };
}

function readConfigSummary() {
  const config = fs.existsSync(CONFIG_PATH) ? fs.readFileSync(CONFIG_PATH, "utf8") : "";
  return summarizeConfigText(config);
}

function summarizeConfigFile(filePath) {
  return fs.existsSync(filePath) ? summarizeConfigText(fs.readFileSync(filePath, "utf8")) : {};
}

function summarizeConfigText(config) {
  const pick = (key) => {
    const match = config.match(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*\"?([^\"\\n#]+)\"?`, "m"));
    return match ? match[1].trim() : null;
  };
  const provider = pick("model_provider");
  const requiresOpenAIAuth = provider
    ? new RegExp(`^\\[model_providers\\.${provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\][\\s\\S]*?^requires_openai_auth\\s*=\\s*true`, "m").test(config)
    : false;

  return {
    exists: Boolean(config),
    model: pick("model"),
    modelProvider: provider,
    credentialStore: pick("cli_auth_credentials_store") || "default",
    forcedLoginMethod: pick("forced_login_method"),
    requiresOpenAIAuth,
  };
}

function publicProfile(profile) {
  const authPath = path.join(PROFILE_DIR, profile.id, "auth.json");
  const configPath = path.join(PROFILE_DIR, profile.id, "config.toml");
  const summary = fs.existsSync(authPath) ? summarizeAuthFile(authPath) : {};
  const config = summarizeConfigFile(configPath);
  return {
    id: profile.id,
    name: profile.name,
    mode: profile.mode || summary.mode || "unknown",
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    source: profile.source || "saved-auth-cache",
    apiKeyLast4: profile.apiKeyLast4 || summary.apiKeyLast4 || null,
    accountId: profile.accountId || summary.accountId || null,
    lastRefresh: summary.lastRefresh || null,
    hasConfig: fs.existsSync(configPath),
    model: profile.model || config.model || null,
    modelProvider: profile.modelProvider || config.modelProvider || null,
    requiresOpenAIAuth: profile.requiresOpenAIAuth || config.requiresOpenAIAuth || false,
    valid: fs.existsSync(authPath),
  };
}

function getProfiles() {
  const meta = loadMeta();
  return meta.profiles.map(publicProfile);
}

function backupCurrentAuth(reason = "manual") {
  if (!fs.existsSync(AUTH_PATH)) return null;
  const summary = readAuthSummary();
  if (!summary.exists || summary.authMode === "none") return null;

  const meta = loadMeta();
  const mode = summary.authMode === "chatgpt" ? "chatgpt" : "api";
  const defaultName = mode === "chatgpt" ? "ChatGPT 当前账号" : "API 当前配置";
  let profile = meta.profiles.find((p) => p.mode === mode && p.source === "auto-current");

  if (!profile) {
    profile = {
      id: crypto.randomUUID(),
      name: defaultName,
      mode,
      source: "auto-current",
      createdAt: nowIso(),
    };
    meta.profiles.push(profile);
  }

  const target = path.join(PROFILE_DIR, profile.id, "auth.json");
  copyPrivateFile(AUTH_PATH, target);
  copyConfigIfPresent(profile.id);
  const saved = summarizeAuthFile(target);
  const config = summarizeConfigFile(path.join(PROFILE_DIR, profile.id, "config.toml"));
  profile.updatedAt = nowIso();
  profile.reason = reason;
  profile.apiKeyLast4 = saved.apiKeyLast4;
  profile.accountId = saved.accountId;
  profile.model = config.model || null;
  profile.modelProvider = config.modelProvider || null;
  profile.requiresOpenAIAuth = config.requiresOpenAIAuth || false;
  saveMeta(meta);
  return publicProfile(profile);
}

function saveCurrentProfile(name) {
  if (!fs.existsSync(AUTH_PATH)) {
    throw httpError(400, "当前没有可保存的 Codex 认证缓存。");
  }
  const summary = readAuthSummary();
  const meta = loadMeta();
  const profile = {
    id: crypto.randomUUID(),
    name: cleanProfileName(name) || (summary.authMode === "chatgpt" ? "ChatGPT Profile" : "API Profile"),
    mode: summary.authMode,
    source: "user-saved",
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  meta.profiles.push(profile);
  const target = path.join(PROFILE_DIR, profile.id, "auth.json");
  copyPrivateFile(AUTH_PATH, target);
  copyConfigIfPresent(profile.id);
  const saved = summarizeAuthFile(target);
  const config = summarizeConfigFile(path.join(PROFILE_DIR, profile.id, "config.toml"));
  profile.apiKeyLast4 = saved.apiKeyLast4;
  profile.accountId = saved.accountId;
  profile.model = config.model || null;
  profile.modelProvider = config.modelProvider || null;
  profile.requiresOpenAIAuth = config.requiresOpenAIAuth || false;
  saveMeta(meta);
  return publicProfile(profile);
}

function createApiProfile(name, apiKey) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) throw httpError(400, "请输入 API key。");
  if (cleanKey.length < 20) throw httpError(400, "API key 看起来太短，请检查后再试。");

  const previousAuth = fs.existsSync(AUTH_PATH) ? fs.readFileSync(AUTH_PATH) : null;
  backupCurrentAuth("before-api-login");

  const result = spawnSync("codex", ["login", "--with-api-key"], {
    input: `${cleanKey}\n`,
    encoding: "utf8",
    timeout: 15000,
    env: process.env,
  });

  if (result.status !== 0) {
    if (previousAuth) writePrivateFile(AUTH_PATH, previousAuth);
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    throw httpError(500, output || "codex login --with-api-key 执行失败。");
  }

  const meta = loadMeta();
  const profile = {
    id: crypto.randomUUID(),
    name: cleanProfileName(name) || `API Key ...${cleanKey.slice(-4)}`,
    mode: "api",
    source: "user-saved",
    apiKeyLast4: cleanKey.slice(-4),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  meta.profiles.push(profile);
  const target = path.join(PROFILE_DIR, profile.id, "auth.json");
  copyPrivateFile(AUTH_PATH, target);
  copyConfigIfPresent(profile.id);
  saveMeta(meta);
  return publicProfile(profile);
}

function createFullProfile(name, configToml, authJson) {
  const configText = String(configToml || "").trim();
  const authText = String(authJson || "").trim();
  if (!configText) throw httpError(400, "请输入 config.toml 内容。");
  if (!authText) throw httpError(400, "请输入 auth.json 内容。");

  const auth = parseAuthJson(authText);
  validateConfigText(configText);
  const config = summarizeConfigText(configText);
  const key = typeof auth.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY : "";
  const mode = auth.auth_mode || (key ? "api" : "unknown");

  const meta = loadMeta();
  const profile = {
    id: crypto.randomUUID(),
    name: cleanProfileName(name) || `${config.modelProvider || mode} ${config.model || "Profile"}`,
    mode,
    source: "full-config",
    apiKeyLast4: key ? key.slice(-4) : null,
    model: config.model || null,
    modelProvider: config.modelProvider || null,
    requiresOpenAIAuth: config.requiresOpenAIAuth || false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  meta.profiles.push(profile);

  const dir = path.join(PROFILE_DIR, profile.id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFile(path.join(dir, "config.toml"), `${configText}\n`);
  writePrivateFile(path.join(dir, "auth.json"), `${JSON.stringify(auth, null, 2)}\n`);
  saveMeta(meta);
  return publicProfile(profile);
}

function activateProfile(id) {
  const meta = loadMeta();
  const profile = meta.profiles.find((p) => p.id === id);
  if (!profile) throw httpError(404, "找不到这个 profile。");

  const source = path.join(PROFILE_DIR, profile.id, "auth.json");
  if (!fs.existsSync(source)) throw httpError(404, "这个 profile 的认证缓存文件不存在。");
  const configSource = path.join(PROFILE_DIR, profile.id, "config.toml");

  backupCurrentAuth(`before-activate-${id}`);
  copyPrivateFile(source, AUTH_PATH);
  if (fs.existsSync(configSource)) {
    copyPrivateFile(configSource, CONFIG_PATH);
  }
  profile.updatedAt = nowIso();
  saveMeta(meta);
  return publicProfile(profile);
}

function copyConfigIfPresent(profileId) {
  if (!fs.existsSync(CONFIG_PATH)) return;
  copyPrivateFile(CONFIG_PATH, path.join(PROFILE_DIR, profileId, "config.toml"));
}

function parseAuthJson(authText) {
  let auth;
  try {
    auth = JSON.parse(authText);
  } catch {
    throw httpError(400, "auth.json 不是有效 JSON。");
  }
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    throw httpError(400, "auth.json 顶层必须是对象。");
  }
  const hasApiKey = typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY.trim();
  const hasToken = Boolean(auth.tokens?.access_token || auth.tokens?.refresh_token || auth.tokens?.id_token);
  if (!hasApiKey && !hasToken) {
    throw httpError(400, "auth.json 至少需要 OPENAI_API_KEY 或 ChatGPT tokens。");
  }
  if (hasApiKey) auth.OPENAI_API_KEY = auth.OPENAI_API_KEY.trim();
  return auth;
}

function validateConfigText(configText) {
  if (!/^model\s*=/m.test(configText)) {
    throw httpError(400, "config.toml 需要包含 model。");
  }
  const provider = summarizeConfigText(configText).modelProvider;
  if (provider && !new RegExp(`^\\[model_providers\\.${provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "m").test(configText)) {
    throw httpError(400, `config.toml 里声明了 model_provider="${provider}"，但没有对应的 [model_providers.${provider}]。`);
  }
}

function deleteProfile(id) {
  const meta = loadMeta();
  const index = meta.profiles.findIndex((p) => p.id === id);
  if (index === -1) throw httpError(404, "找不到这个 profile。");
  const [profile] = meta.profiles.splice(index, 1);
  fs.rmSync(path.join(PROFILE_DIR, profile.id), { recursive: true, force: true });
  saveMeta(meta);
  return { deleted: true };
}

function launchChatGptLogin(deviceAuth = false) {
  const scriptPath = path.join(MANAGER_DIR, deviceAuth ? "codex-device-login.command" : "codex-chatgpt-login.command");
  const args = deviceAuth ? "login --device-auth" : "login";
  const script = `#!/bin/bash\nclear\nprintf 'Running: codex ${args}\\n\\n'\ncodex ${args}\nprintf '\\nFinished. Return to Codex Config Manager and refresh status.\\n'\nread -r -p 'Press Enter to close this window...'\n`;
  writePrivateFile(scriptPath, script);
  fs.chmodSync(scriptPath, 0o700);

  if (process.platform === "darwin") {
    const result = spawnSync("open", ["-a", "Terminal", scriptPath], { encoding: "utf8", timeout: 5000 });
    if (result.status !== 0) {
      const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
      throw httpError(500, output || "无法打开 Terminal。");
    }
    return { launched: true, command: `codex ${args}` };
  }

  const child = spawn("sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return { launched: true, command: `codex ${args}` };
}

function cleanProfileName(name) {
  return String(name || "").trim().slice(0, 80);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(httpError(413, "请求内容太大。"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(httpError(400, "JSON 请求格式无效。"));
      }
    });
    req.on("error", reject);
  });
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/status") {
    return sendJson(res, 200, {
      codexHome: CODEX_HOME,
      authPath: AUTH_PATH,
      configPath: CONFIG_PATH,
      auth: readAuthSummary(),
      cli: codexLoginStatus(),
      config: readConfigSummary(),
      profiles: getProfiles(),
    });
  }

  if (req.method === "POST" && url.pathname === "/api/profiles/current") {
    const body = await readBody(req);
    return sendJson(res, 200, { profile: saveCurrentProfile(body.name) });
  }

  if (req.method === "POST" && url.pathname === "/api/profiles/api") {
    const body = await readBody(req);
    return sendJson(res, 200, { profile: createApiProfile(body.name, body.apiKey), status: readAuthSummary() });
  }

  if (req.method === "POST" && url.pathname === "/api/profiles/full") {
    const body = await readBody(req);
    return sendJson(res, 200, { profile: createFullProfile(body.name, body.configToml, body.authJson) });
  }

  const activateMatch = url.pathname.match(/^\/api\/profiles\/([^/]+)\/activate$/);
  if (req.method === "POST" && activateMatch) {
    return sendJson(res, 200, { profile: activateProfile(activateMatch[1]), status: readAuthSummary() });
  }

  const deleteMatch = url.pathname.match(/^\/api\/profiles\/([^/]+)$/);
  if (req.method === "DELETE" && deleteMatch) {
    return sendJson(res, 200, deleteProfile(deleteMatch[1]));
  }

  if (req.method === "POST" && url.pathname === "/api/chatgpt-login") {
    const body = await readBody(req);
    return sendJson(res, 200, launchChatGptLogin(Boolean(body.deviceAuth)));
  }

  throw httpError(404, "API 不存在。");
}

function serveStatic(req, res, url) {
  if (url.pathname === "/favicon.ico") {
    res.writeHead(204, { "cache-control": "no-store" });
    res.end();
    return;
  }

  const requestPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requestPath));
  if (!filePath.startsWith(PUBLIC_DIR)) throw httpError(403, "禁止访问。");
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw httpError(404, "文件不存在。");

  const ext = path.extname(filePath);
  res.writeHead(200, {
    "content-type": CONTENT_TYPES[ext] || "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (error) {
    sendJson(res, error.status || 500, { error: error.message || "服务器错误。" });
  }
});

ensureStore();
server.listen(PORT, HOST, () => {
  console.log(`Codex Config Manager: http://${HOST}:${PORT}`);
  console.log(`CODEX_HOME: ${CODEX_HOME}`);
});
