"use strict";

const state = {
  status: null,
  busy: false,
};

const $ = (id) => document.getElementById(id);

function setBusy(value) {
  state.busy = value;
  document.querySelectorAll("button").forEach((button) => {
    button.disabled = value;
  });
}

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3600);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `请求失败：${response.status}`);
  }
  return body;
}

function authLabel(auth) {
  if (!auth?.exists) return "未登录";
  if (auth.authMode === "chatgpt") return auth.accountId ? `ChatGPT (${auth.accountId.slice(0, 8)}...)` : "ChatGPT";
  if (auth.authMode === "api") return auth.hasApiKey ? "API key" : "API";
  return auth.authMode || "未知";
}

function dateText(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

async function loadStatus() {
  const data = await request("/api/status");
  state.status = data;
  render(data);
}

function render(data) {
  $("paths").textContent = `Codex home: ${data.codexHome}`;
  $("authMode").textContent = authLabel(data.auth);
  $("cliStatus").textContent = data.cli?.text || "-";
  $("modelName").textContent = [data.config?.modelProvider, data.config?.model].filter(Boolean).join(" / ") || "-";
  $("credentialStore").textContent = data.config?.credentialStore || "default";
  $("profileCount").textContent = `${data.profiles.length}`;

  const container = $("profiles");
  container.innerHTML = "";

  if (!data.profiles.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "还没有保存 profile。先保存当前 ChatGPT 登录，或者新增一个 API Key profile。";
    container.appendChild(empty);
    return;
  }

  data.profiles.forEach((profile) => {
    const row = document.createElement("div");
    row.className = "profile";

    const title = document.createElement("div");
    const h3 = document.createElement("h3");
    h3.textContent = profile.name;
    const meta = document.createElement("div");
    meta.className = "meta";
    const bits = [
      `类型：${profile.mode}`,
      profile.modelProvider ? `Provider：${profile.modelProvider}` : null,
      profile.model ? `Model：${profile.model}` : null,
      profile.apiKeyLast4 ? `Key：...${profile.apiKeyLast4}` : null,
      profile.accountId ? `账号：${profile.accountId.slice(0, 8)}...` : null,
      profile.hasConfig ? "含 config.toml" : "仅 auth.json",
      `更新：${dateText(profile.updatedAt)}`,
      profile.valid ? null : "文件缺失",
    ].filter(Boolean);
    meta.textContent = bits.join("  ·  ");
    title.append(h3, meta);

    const actions = document.createElement("div");
    actions.className = "profileActions";
    const activate = document.createElement("button");
    activate.type = "button";
    activate.textContent = "切换";
    activate.addEventListener("click", () => activateProfile(profile.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "删除";
    remove.addEventListener("click", () => deleteProfile(profile.id, profile.name));
    actions.append(activate, remove);

    row.append(title, actions);
    container.appendChild(row);
  });
}

async function withBusy(fn) {
  if (state.busy) return;
  setBusy(true);
  try {
    await fn();
  } catch (error) {
    toast(error.message);
  } finally {
    setBusy(false);
  }
}

async function activateProfile(id) {
  await withBusy(async () => {
    await request(`/api/profiles/${id}/activate`, { method: "POST", body: "{}" });
    await loadStatus();
    toast("已切换 profile。新开的 Codex 会话会使用这个登录。");
  });
}

async function deleteProfile(id, name) {
  if (!window.confirm(`删除 profile「${name}」？`)) return;
  await withBusy(async () => {
    await request(`/api/profiles/${id}`, { method: "DELETE" });
    await loadStatus();
    toast("已删除 profile。");
  });
}

$("refreshButton").addEventListener("click", () => withBusy(loadStatus));

$("launchChatGpt").addEventListener("click", () =>
  withBusy(async () => {
    await request("/api/chatgpt-login", { method: "POST", body: JSON.stringify({ deviceAuth: false }) });
    toast("已打开登录窗口。登录完成后回到这里刷新状态。");
  }),
);

$("launchDevice").addEventListener("click", () =>
  withBusy(async () => {
    await request("/api/chatgpt-login", { method: "POST", body: JSON.stringify({ deviceAuth: true }) });
    toast("已打开设备码登录窗口。登录完成后回到这里刷新状态。");
  }),
);

$("saveCurrentForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const formEl = event.currentTarget;
  const name = new FormData(formEl).get("name");
  withBusy(async () => {
    await request("/api/profiles/current", { method: "POST", body: JSON.stringify({ name }) });
    formEl.reset();
    await loadStatus();
    toast("已保存当前登录。");
  });
});

$("apiForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const formEl = event.currentTarget;
  const form = new FormData(formEl);
  withBusy(async () => {
    await request("/api/profiles/api", {
      method: "POST",
      body: JSON.stringify({
        name: form.get("name"),
        apiKey: form.get("apiKey"),
      }),
    });
    formEl.reset();
    await loadStatus();
    toast("API profile 已保存并切换为当前登录。");
  });
});

$("fullConfigForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const formEl = event.currentTarget;
  const form = new FormData(formEl);
  withBusy(async () => {
    await request("/api/profiles/full", {
      method: "POST",
      body: JSON.stringify({
        name: form.get("name"),
        configToml: form.get("configToml"),
        authJson: form.get("authJson"),
      }),
    });
    formEl.reset();
    await loadStatus();
    toast("完整配置 profile 已保存。点击 Profile 区域的切换才会生效。");
  });
});

$("loadRightCodeTemplate").addEventListener("click", () => {
  $("fullName").value = "RightCode API";
  $("configToml").value = `model_provider = "rightcode"
model = "gpt-5.5"
model_reasoning_effort = "xhigh"
network_access = "enabled"
disable_response_storage = true
windows_wsl_setup_acknowledged = true
model_verbosity = "high"

[model_providers.rightcode]
name = "rightcode"
base_url = "https://right.codes/codex/v1"
wire_api = "responses"
requires_openai_auth = true
`;
  $("authJson").value = `{
  "OPENAI_API_KEY": "sk-..."
}
`;
});

loadStatus().catch((error) => toast(error.message));
