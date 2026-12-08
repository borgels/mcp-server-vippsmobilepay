# Configuration

Keys, environments, all settings, Docker and HTTP.

## Keys and authentication

The server uses the Access Token API (`POST /accesstoken/get`, standard authentication) with these headers, and sends the token as `Authorization: Bearer` together with the subscription key and MSN on every API call:

- `client_id`, `client_secret`, `Ocp-Apim-Subscription-Key`: from the business portal ([portal.vippsmobilepay.com](https://portal.vippsmobilepay.com/)), *Developer* section, for the sales unit.
- `Merchant-Serial-Number`: the sales unit's MSN.
- `Vipps-System-Name`, `Vipps-System-Version`, `Vipps-System-Plugin-Name` and `Vipps-System-Plugin-Version`, all four on every request ([required of partners and plugins](https://developer.vippsmobilepay.com/docs/knowledge-base/http-headers/)). On its own the server sends `mcp-server-vippsmobilepay` and the package version as both the system and the plugin. An embedding host that gives `systemName` and `systemVersion` (its own solution) is sent as the system, and the server as the plugin. A host that gives `systemPluginName` instead (the older use) is sent as the plugin, with the server as the system; without `systemPluginVersion` the plugin version is `0` (`DEFAULT_PLUGIN_VERSION`). `systemName` is given with `systemVersion`, and a version never without its name. Each value is at most 30 letters, digits, dots, dashes or underscores, and none may share text with the keys: the headers are sent in clear on every request, so such a value is refused at construction, without quoting it.

The token is kept until five minutes before it expires (Vipps MobilePay: one hour in test, 24 hours in production) and shared by concurrent calls. A call answered with 401 gets a new token and is sent once more (a write with the same `Idempotency-Key`); a second 401 is reported.

**Environments.** `test` uses `https://apitest.vipps.no` with the test keys; `production` uses `https://api.vipps.no`. The keys are never sent to another host (a loopback URL is allowed for a local mock).

**Partner keys.** Set `VIPPS_KEY_TYPE=partner` (gateway: `keyType: 'partner'`) to use a partner's `client_id`, `client_secret` and subscription key with the merchant's MSN, which is then required. Vipps MobilePay documents partner keys for the main APIs and the Management API, in production only, and not for the Report API; with partner keys the three report tools are not offered, and neither is `list_sales_units`, which would list the sales units of every merchant of the partner. Accounting keys are described in [accounting-keys.md](accounting-keys.md).

## Configuration

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Vipps MobilePay

| Variable | Default | Description |
|---|---|---|
| `VIPPS_CLIENT_ID` | – | **Required.** `client_id`. |
| `VIPPS_CLIENT_SECRET` | – | **Required.** `client_secret`. |
| `VIPPS_SUBSCRIPTION_KEY` | – | **Required.** `Ocp-Apim-Subscription-Key`. |
| `VIPPS_MERCHANT_SERIAL_NUMBER` | – | The sales unit's MSN (4-10 digits). Required with partner keys; recommended always (the Report API needs it with the merchant's own keys). |
| `VIPPS_ENVIRONMENT` | `test` | `test` or `production`. |
| `VIPPS_KEY_TYPE` | `merchant` | `merchant` or `partner` (production only). |
| `VIPPS_BASE_URL` | from the environment | Override for a local mock: a loopback URL, or `api.vipps.no` / `apitest.vipps.no` over https. |
| `VIPPS_ALLOW_CUSTOM_BASE_URL` | `false` | Allow another https host. |
| `VIPPS_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `VIPPS_MAX_CONCURRENCY` | `4` | Maximum concurrent upstream requests. |
| `VIPPS_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `VIPPS_ENABLE_WRITES` | `false` | Enable the write tools. |
| `VIPPS_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `vipps_` prefix. |
| `VIPPS_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with ledger ids, dates, amounts and currency in clear text, payment references, agreement and charge ids and idempotency keys as `sha256:` pseudonyms, a description hashed (a refund's with SHA-256, a payment request's with a keyed hash that cannot be tested against a guess without the client secret), the delivery and deadline of a payment request in clear text (never its phone number, return address or order lines), duration, status, and the caller passed by an embedding host as a pseudonym only (`hmac:` and 16 hex characters with a random key per process). The request id is the server's own. A call rejected before it runs (an unknown tool or invalid input) is recorded with a fixed reason, the tool as `unknown_tool` when it does not exist, and of the input only the field names the tool's schema has, plus a count of the others. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-vippsmobilepay`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name vippsmobilepay-mcp -p 127.0.0.1:3000:3000 \
  -e VIPPS_CLIENT_ID=<client_id> -e VIPPS_CLIENT_SECRET=<client_secret> \
  -e VIPPS_SUBSCRIPTION_KEY=<subscription key> -e VIPPS_MERCHANT_SERIAL_NUMBER=<msn> \
  -e VIPPS_ENVIRONMENT=test \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-vippsmobilepay:latest

claude mcp add --transport http vippsmobilepay http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `VIPPS_AUDIT_LOG` into it (e.g. `-v vippsmobilepay-audit:/audit -e VIPPS_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.
