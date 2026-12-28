# Optional Zero-Knowledge E2EE Relay（可选自托管阅后即焚中继）

> **本目录为 0 字节进构建产物的可选组件**：主站 `human-atlas.html` 与 PWA `dist/` 默认完全离线、零联网、零后端，标准 `HA4-` / `HA4J-` 短码仍是默认主路径。

## 零知识威胁模型

1. 浏览器本地使用原生 `Web Crypto API (AES-256-GCM, 96-bit IV, 128-bit Auth Tag)` 加密白名单信封（仅允许 `HA3-` / `HA4-` / `HA4J-` 短码、截断昵称与关系标签；**严禁**含 `state.notes` 或 BYOK API Key）。
2. AAD 绑定 `human-atlas:room:v1:${roomId}:${role}`，杜绝跨房挪用或主客密文互换。
3. 256-bit 随机对称密钥**严格置于 URL `#key=<base64url>` Fragment 中**（RFC 3986：Fragment 永不随 HTTP 请求发送到服务器或中继，也不进入 `Referer` 与日志）。
4. 中继仅保存不透明密文对象 `{ v: 1, alg: "A256GCM", iv, ct }`（上限 4 KB/条、每房最多 12 位访客、最长 24 小时 TTL 自动焚毁），删除房间需常量时间比对 `X-Host-Token`。

## REST 协议

| 端点 | 请求 | 说明 |
| --- | --- | --- |
| `POST /rooms` | `{ roomId, hostBlob, ttlSec }` | 建房，返回 `201 { ok, roomId, hostToken, expiresAt }` |
| `GET /rooms/:id` | 无 | 拉取不透明密文，`Cache-Control: no-store` |
| `POST /rooms/:id/guests` | `{ guestBlob }` | 追加访客密文（≤12 条） |
| `DELETE /rooms/:id` | Header `X-Host-Token` | 房主鉴权立即焚毁房间 |

## 本地运行（零依赖 Node 18+）

```bash
node optional-relay/local-relay.mjs --port=8787
```

然后在双人合盘或乔哈里窗的「端到端加密协同房 · 阅后即焚」面板中填入 `http://127.0.0.1:8787` 即可跨标签/本机测试真实 HTTP 零知识中继。

## Cloudflare Workers + KV 自托管部署

```bash
cd optional-relay
npx wrangler kv namespace create ATLAS_ROOMS
# 将返回的 namespace id 填入 wrangler.toml
npx wrangler deploy
```

仅需提供 HTTPS 域名即可，浏览器客户端会强制拒绝非 `https://` 的公网中继地址（仅允许 `127.0.0.1` / `localhost` 走本机 `http://`）。
