# mcp-server-vippsmobilepay

A [Model Context Protocol](https://modelcontextprotocol.io) server for the Vipps MobilePay APIs. It lets Claude, or any other MCP-capable assistant, answer a business's questions about its settlements, payouts, fees, payments and Recurring agreements, and, when changes are turned on, ask a customer to pay, capture, refund or cancel payments and charges, and change or stop Recurring agreements.

> This is an independent, unofficial project. It is not developed, endorsed or supported by Vipps MobilePay.

- **Reads by default.** The write tools are off unless enabled, and a host should have a person confirm every call.
- **A fixed list of requests.** Nothing can create an agreement or change merchant or sales unit settings, a QR code, a receipt or the keys.
- **Less personal data.** Payer names, phone numbers, e-mail addresses and addresses are left out of results.
- **Built to be run for others.** The keys are kept out of errors, logs and results, and a host can embed the tools, including with an accounting partner's keys for many businesses.

## What you can ask

The answers below are shortened. The business and numbers are made up.

**"What was paid out to us last week, and what did we pay in fees?"**
> Sales 84,320.00 kr., refunds 1,250.00 kr., fees 1,180.40 kr. Three payouts for 81,889.60 kr. in total.

Uses `vipps_get_funds_summary`.

**"Show every MobilePay entry from Tuesday."**
> 46 entries: 43 sales, 2 refunds and the fee for the day. The largest sale was 2,400.00 kr.

Uses `vipps_list_transactions`.

**"What have we sold this week?"**
> 23,480.00 kr. from 214 sales in the last seven days. Saturday was the best day with 6,120.00 kr.

Uses `vipps_sales_by_day`.

**"Has order 10482 been paid?"**
> Yes. The customer approved 649.00 kr. on Monday at 14.02, and it was captured the same day.

Uses `vipps_get_payment`.

**"Send a payment link for invoice 2026-118, 1,250.00 kr."**
> A payment request for 1,250.00 kr. with reference 2026-118 has been created. The customer pays through this link; nothing has been drawn yet.

Uses `vipps_create_payment`.

**"Refund 200 kr. of order 10477."**
> 200.00 kr. refunded. 449.00 kr. of the payment is still captured.

Uses `vipps_refund_payment`.

**"How many active subscriptions do we have?"**
> 318 active Recurring agreements, most of them at 99.00 kr. a month.

Uses `vipps_list_agreements`.

## What it covers

| Area | What the assistant can do |
|---|---|
| Settlements and fees | Ledgers, daily totals, every entry of the funds and fees ledgers |
| Sales with VAT | Every sale with order lines and VAT (accounting keys) |
| ePayment | Read payments with their events; ask a customer to pay by link, QR code or phone; capture, refund and cancel |
| Recurring | Read agreements and charges; create, capture, refund and cancel charges; change or stop an agreement |
| Receipts, sales units and QR codes | Read order details, sales unit settings and fixed QR codes |

Every tool, with what it checks before a change, is in [docs/tools.md](docs/tools.md). Amounts are in minor units (øre, cent).

## Quick start

Requires Node.js 22 or later and the sales unit's keys from the business portal ([how](docs/configuration.md#keys-and-authentication)). Build from source:

```bash
git clone https://github.com/borgels/mcp-server-vippsmobilepay.git
cd mcp-server-vippsmobilepay
npm ci
npm run build
# the stdio server is then: node dist/transports/stdio.js
```

Claude Code:

```bash
claude mcp add vippsmobilepay \
  --env VIPPS_CLIENT_ID=<client_id> --env VIPPS_CLIENT_SECRET=<client_secret> \
  --env VIPPS_SUBSCRIPTION_KEY=<subscription key> --env VIPPS_MERCHANT_SERIAL_NUMBER=<msn> \
  --env VIPPS_ENVIRONMENT=test \
  -- node /path/to/mcp-server-vippsmobilepay/dist/transports/stdio.js
```

Claude Desktop (`claude_desktop_config.json`), or any client that launches stdio servers:

```json
{
  "mcpServers": {
    "vippsmobilepay": {
      "command": "node",
      "args": ["/path/to/mcp-server-vippsmobilepay/dist/transports/stdio.js"],
      "env": {
        "VIPPS_CLIENT_ID": "<client_id>",
        "VIPPS_CLIENT_SECRET": "<client_secret>",
        "VIPPS_SUBSCRIPTION_KEY": "<subscription key>",
        "VIPPS_MERCHANT_SERIAL_NUMBER": "<msn>",
        "VIPPS_ENVIRONMENT": "test"
      }
    }
  }
}
```

Set `VIPPS_ENVIRONMENT=production` for real data, and `VIPPS_ENABLE_WRITES=true` to allow changes. All settings and the Docker image are in [docs/configuration.md](docs/configuration.md).

## Security in short

- Every caller acts with the rights of one set of keys. Put per-user access control in a gateway in front of the server.
- The keys are sent only to the Vipps MobilePay API hosts, and are kept out of errors, logs, the audit log and every result.
- Text from Vipps MobilePay (references, descriptions, metadata) is written by merchants, integrations and customers and is untrusted input; results that carry it label it as data, not instructions.
- A payment reference or product name can still hold personal data, which reaches the language model your client uses.

The security model and threat model are in [docs/security.md](docs/security.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Documentation

- [docs/tools.md](docs/tools.md): every tool, payment requests, checks before a change, and what has and has not been verified against Vipps MobilePay.
- [docs/configuration.md](docs/configuration.md): keys, environments, partner keys, all settings, Docker and HTTP.
- [docs/accounting-keys.md](docs/accounting-keys.md): an accounting partner's keys and the owner binding.
- [docs/security.md](docs/security.md): threat model and security model.
- [docs/embedding.md](docs/embedding.md): running the tools inside your own application (`./gateway`).
- [docs/development.md](docs/development.md): development, project layout and releasing.
- [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.
- **Earlier versions:** versions released before 0.3.0 were licensed under Apache-2.0 and remain so.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them. See also [NOTICE](NOTICE).
