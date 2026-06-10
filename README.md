# Codex Config Manager

本地网页，用来在 Codex 的 ChatGPT 登录和 API key 登录之间切换。

## 运行

```bash
cd /Users/bytedance/Desktop/codex-config-manager
npm start
```

打开 `http://127.0.0.1:4789`。

## 工作方式

- 读取默认 `~/.codex/auth.json` 和 `~/.codex/config.toml`。
- 新增 API profile 时，调用 `codex login --with-api-key`，不手写 Codex 的认证格式。
- 新增完整配置 profile 时，同时保存 `config.toml` 和 `auth.json`，适合自定义 `model_provider`、`base_url`、`requires_openai_auth` 等配置。
- 切换 profile 时，复制对应的本地认证缓存到 `~/.codex/auth.json`；如果 profile 包含 `config.toml`，也会同步复制到 `~/.codex/config.toml`。
- Profile 文件保存在 `~/.codex/config-manager/profiles/`，权限设置为仅当前用户可读写。

切换只影响新启动的 Codex CLI/IDE 会话；已经运行中的会话通常不会自动重载认证缓存。
