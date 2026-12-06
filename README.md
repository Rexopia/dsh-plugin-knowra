<p align="center"><img src="icon.png" width="96" alt="Knowra"></p>

# dsh-plugin-knowra

[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/rexopia/dsh-plugin-knowra)

[Knowra](https://knowra.app/) for [DeepSeek Harness](https://www.deepseek.com/harness/): connect your Knowra account so your agent can search arXiv papers by topic, author or exact dates, read **Scout** reports on each paper's methods, evidence and limitations, browse public and personal **Digests**, and view or update your **Research Focus**.

中文说明见[下方](#中文)。

## Install

In DSH: **Plugins → Add plugin**, enter `dsh-plugin-knowra`, then **Install**.

Or from the command line:

```sh
dsh plugin --profile web add dsh-plugin-knowra
```

Requires DSH **0.2.0-rc.2 or newer in the 0.2.x series**. After enabling the plugin, open **Plugins → Knowra → Connect Knowra**. Sign in to your Knowra account (free accounts work) and approve access in your browser, then return to DSH. If the browser does not open, use the authorization link shown on the plugin page.

Once connected, the plugin exposes one MCP server, `knowra`, with six tools:

| Tool | What it does |
| --- | --- |
| `mcp__knowra__search_papers` | Search arXiv titles, authors and abstracts, with optional UTC date windows (from 2025-08-01) |
| `mcp__knowra__get_scout` | Read the Scout report for a paper from search results or digests |
| `mcp__knowra__get_usage` | Check your Scout allowance and reset time |
| `mcp__knowra__get_digest` | Browse public weekly digest series or your delivered personal weekly/monthly digests (catalog, issue list, and full issue content) |
| `mcp__knowra__get_research_focus` | View your saved Research Focus (`scope`, `preferences`), eligible digest cadences, and remaining monthly MCP update allowance |
| `mcp__knowra__set_research_focus` | Update your Research Focus (`scope` up to 128 chars, `preferences` up to 512 chars) on Lite/Pro accounts (once per UTC calendar month via MCP; unlimited on [knowra.app/account](https://knowra.app/account)) |

See [Knowra MCP on Glama](https://glama.ai/mcp/connectors/app.knowra/knowra) for the server status and tool ratings.

Try:
- *"Find papers on memory for LLM agents from the past week, shortlist the relevant ones and read their Scout reports."*
- *"Show me the latest public digest on LLM agents and harnesses, or check my latest delivered personal digest."*
- *"Check my current Research Focus and help me draft an updated scope and preferences before saving."*

## Connect your Knowra account

All Knowra MCP tools require a Knowra account (OAuth 2.1 in DSH, or a personal API key `knowra_...` in other MCP clients). Free accounts include paper search, public weekly digests, and **5 new Scout reports per day**, resetting at **00:00 UTC**. Personal digests and Research Focus configuration are available on Lite and Pro plans.
Connection guide: https://knowra.app/mcp#connect.

- Authorization in DSH uses OAuth 2.1 with PKCE and requests `scout:access`, `usage:read`, `digest:read`, `research_focus:read`, `research_focus:write`, and `offline_access`. You never paste a key or token into DSH or a chat.
- Tokens are stored by DSH's credential service and refreshed automatically. Your connection survives restarts.
- **Disconnect** cancels a pending sign-in or removes the local connection and revokes its authorization. If the server is unreachable during disconnect, the page tells you to revoke it from your [Knowra account](https://knowra.app/account).
- The browser and DSH must run on the same computer for the local callback. This release targets Desktop and local Web UI; a remote/headless sign-in flow is not included.

**Upgrading from 0.2.x:** Knowra MCP 0.10.0 requires sign-in for all tools and adds Digest and Research Focus scopes (`digest:read`, `research_focus:read`, `research_focus:write`). Existing connections remain valid for search, Scout, and usage; open **Plugins → Knowra → Reconnect Knowra** to grant the new permissions. Deleting credential files is not required.

**Upgrading from 0.1.x:** remove any `mcp-knowra` overrides you previously added to `~/.dsh/cordis.patch.yml` or a profile patch. This version uses OAuth only and does not read `KNOWRA_API_KEY`. Revoke the old personal key in your Knowra account if you no longer use it elsewhere.

## What this package contains

The package includes a DSH host plugin, a Desktop/Web account page, and an OAuth-aware MCP connection to `https://mcp.knowra.app/mcp`. It uses the official MCP SDK for authorization and DSH's official tool adapter for results. Tokens stay in DSH's local credential store, outside profile configuration, tool arguments and chat messages. The default DSH store is a file readable by your OS account; it is not an OS keychain.

Knowra receives the tool requests your agent sends, not your conversation. See the [privacy policy](https://knowra.app/privacy).

## Development and verification

Version 0.3.0 aligns with Knowra MCP 0.10.0: it removes anonymous `/mcp` assumptions, requests the full 6-scope OAuth set (`scout:access`, `usage:read`, `digest:read`, `research_focus:read`, `research_focus:write`, `offline_access`), handles `401`/`403` re-authorization for existing grants, and documents all six Knowra tools.

```sh
npm ci --legacy-peer-deps
npx playwright install chromium
npm run check
npm test
npm run test:compat -- 0.2.0-rc.2
npm run test:compat -- 0.2.1-rc.3
npm pack
```

Tests exercise real local HTTP authorization/token endpoints, PKCE/state validation, refresh-token rotation, restart recovery, revocation, insufficient-scope re-authorization, DSH credential persistence and strict Remote descriptors, MCP tool calls across all six tools, and the built browser module in headless Chromium with DSH's real Remote service and Cordis dependency checks. They use isolated fixtures and do not contact real accounts. `npm pack` builds the host and browser artifacts before packaging; installing the tarball requires no build scripts.

`test:compat` installs the selected full DSH runtime in a temporary directory, checks its installer compatibility rules and built host metadata, then type-checks and runs the same tests against its actual host packages. CI covers both listed runtimes on Linux and Windows. To reuse an existing isolated runtime, set `KNOWRA_COMPAT_RUNTIME_DIR` to its directory.

For a local Web profile, install the resulting tarball with `dsh plugin --profile web add /absolute/path/dsh-plugin-knowra-0.3.0.tgz`. Desktop uses its own profile: install through its Plugins page, or fully quit Desktop and use the Desktop-provided CLI with `--profile desktop`. A fresh real Desktop connection still needs sign-in and approval through the deployed Knowra page.

## Contact

- Website: [knowra.app](https://knowra.app/)
- Email: support@knowra.app
- X: [@knowra_app](https://x.com/knowra_app)
- Xiaohongshu (小红书): [Knowra](https://xhslink.cn/o/3hsTWQKz9pf), ID `knowra_app`
- Issues: [GitHub Issues](https://github.com/Rexopia/dsh-plugin-knowra/issues)

---

## 中文

连接你的 Knowra 账号后，DSH 里的 Agent 可直接检索 arXiv 论文（按主题、作者或精确日期）、阅读 **Scout** 报告（方法、证据和局限）、浏览公开周报与已送达的个人 **Digest**（周报/月报），以及查看或更新你的 **Research Focus**。

**安装**：需要 DSH **0.2.0-rc.2 或更新的 0.2.x 版本**。DSH → 插件 → 添加插件，填 `dsh-plugin-knowra`，安装并启用。

**连接 Knowra**：所有 Knowra MCP 工具均需连接 Knowra 账号（DSH 内通过 OAuth 一键登录；其他 MCP 客户端亦可使用个人 API key `knowra_...`）。安装并启用后，打开「插件 → Knowra」，点击「连接 Knowra」，在浏览器中登录并授权后返回 DSH。浏览器未自动打开时，点击插件页的授权链接。

连接后插件提供 6 个工具：
- `mcp__knowra__search_papers`：检索 arXiv 论文标题、作者与摘要（支持 UTC 日期区间）
- `mcp__knowra__get_scout`：读取论文的 Scout 深度报告
- `mcp__knowra__get_usage`：查看 Scout 额度与重置时间
- `mcp__knowra__get_digest`：浏览公开周报系列或你已送达的个人周报/月报（目录、期次列表与正文）
- `mcp__knowra__get_research_focus`：查看当前 Research Focus（`scope`、`preferences`）、可用周期与本月 MCP 修改余量
- `mcp__knowra__set_research_focus`：更新 Research Focus（Lite/Pro 账号可用；通过 MCP 每 UTC 自然月最多保存 1 次，网页端 [knowra.app/account](https://knowra.app/account) 不限次数）

免费账户支持论文检索、公开周报以及每天 **5 份新的 Scout 报告**（**UTC 00:00** 重置）。接入指南：https://knowra.app/mcp#connect。

授权自动续期，重启后仍可使用；点击「断开连接」可取消登录或撤销连接。本版本支持桌面端和同机运行的 Web UI，浏览器必须能访问 DSH 所在电脑的本机回调地址。

**从 0.2.x 升级**：0.3.0 适配 Knowra MCP 0.10.0，所有工具均需登录，并新增 Digest 与 Research Focus 权限（`digest:read`、`research_focus:read`、`research_focus:write`）。旧授权仍可继续使用检索、Scout 与额度查询；打开「插件 → Knowra → 重新连接 Knowra」即可补充新权限，无需手动删除凭据文件。

**从 0.1.x 升级**：删除以前手动加入 home／profile patch 的 `mcp-knowra` 配置。新版只使用 OAuth，不再读取 `KNOWRA_API_KEY`。不再使用的旧 key 可在 Knowra 账户页撤销。

**联系我们**：官网 [knowra.app](https://knowra.app/) · support@knowra.app · X [@knowra_app](https://x.com/knowra_app) · 小红书 [Knowra](https://xhslink.cn/o/3hsTWQKz9pf)（小红书号 knowra_app） · [GitHub Issues](https://github.com/Rexopia/dsh-plugin-knowra/issues)
