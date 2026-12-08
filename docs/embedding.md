# Embedding

Running the tools inside your own application.

## Embedding (`./gateway`)

A host application can run the tools in-process instead of over MCP, one instance per merchant:

```ts
import { createVippsMobilePayGateway, resolveVippsChange, vippsToolCatalog } from 'mcp-server-vippsmobilepay/gateway';

const gateway = createVippsMobilePayGateway({
  clientId: merchant.clientId,
  clientSecret: merchant.clientSecret,
  subscriptionKey: merchant.subscriptionKey,
  merchantSerialNumber: merchant.msn,
  environment: 'production',
  keyType: 'merchant',
  systemName: 'acme-host',
  systemVersion: '2.1',
  policy: { enableWrites: true, allowedTools: ['get_payment', 'refund_payment'], audit: record => log(record) },
});

// The host chooses the operation key, stores it with the pending change, and reuses it on every retry.
const input = { reference: 'acme-order-10042', amount: 12550, currency: 'DKK', idempotencyKey: crypto.randomUUID() };

// Before a write: what it will change, for the host's log and a person's confirmation.
const change = resolveVippsChange('refund_payment', input, { pseudonymKey: hostSecret });
// → { ok: true, change: { tool: 'refund_payment', action: 'refund', record: 'payment', movesMoney: true,
//      values: { reference: 'hmac:3f9c…', amount: 12550, currency: 'DKK', idempotencyKey: 'hmac:81ad…' } } }

const result = await gateway.callTool('refund_payment', input, { caller: 'user-17' });
// result.structuredContent.idempotencyKey === input.idempotencyKey
```

- **Explicit credentials.** `clientId`, `clientSecret`, `subscriptionKey`, `merchantSerialNumber` and `environment` are required (with accounting keys: `clientId`, `clientSecret` and `environment: 'production'` only); a missing value throws when the gateway is created. A gateway never reads `VIPPS_*` credentials from the environment. Each key must be printable ASCII of at least 16 characters (see [key admission](security.md#threat-model)).
- **Host policy.** `policy` takes `enableWrites` (default false), `disabledTools`, `allowedTools` (an allow-list: when given, only these tools are offered, reads included; it must name known tools and must not be empty) and `audit`, a function that receives each audit record (a write does not run if the sink throws on its start record). Unknown tool names and malformed values throw at creation. An instance with `policy` reads none of `VIPPS_ENABLE_WRITES`, `VIPPS_DISABLED_TOOLS`, `VIPPS_AUDIT_LOG` or `VIPPS_ALLOW_CUSTOM_BASE_URL`.
- **Events for the host.** `registerPaymentEvents(address, events)`, `listWebhooks()` and `removeWebhook(id)` on an instance register the host's own https address for the sales unit's ePayment events (`VIPPS_PAYMENT_EVENTS`, such as `epayments.payment.authorized.v1`), list the registrations (id, address and events) and remove one (Webhooks API, `/webhooks/v1/webhooks`). They are host functions, never tools: no AI client can call them. `registerPaymentEvents` returns the registration's `id` and the `secret` that signs every event sent to the address; Vipps MobilePay gives the secret only then, so keep it like a key. The instance masks the answer's `secret` the moment the answer arrives, also when it then refuses the answer (when `secret` is not one text, every text anywhere in the answer, and the answer is refused), and gives the secret on only when it does not hold a secret the instance already knows (its keys, access tokens and earlier registration secrets, whole) or is exactly an earlier registration's. A secret that only shares some characters with one of them is Vipps MobilePay's value and is given on as it came. The address must be https on a public host name: an IP literal, a single label, a non-default port and local or internal names (`localhost`, `.local`, `.internal`, `.lan`, `.home.arpa` and the like) are refused before anything is sent. The check is on the name's form only: it does not look the name up in DNS or prove who owns it, so a public name that points to an internal address is not caught here. Every value the host functions return, the list of registrations included, goes through the same redaction and leak check as a tool result. The same address and set of events always send the same operation key, but Vipps MobilePay does not document `Idempotency-Key` for this API, so list the registrations and remove a duplicate when unsure. Checking an event's signature and reading it is the host's part, since the host receives it.
- **What no policy turns on.** Requests outside the fixed list in `src/vipps/client.ts`: creating or force accepting an agreement, changing merchant or sales unit settings or keys, creating, changing or deleting a QR code, adding or changing a receipt, category or image, ordering a product, reading another merchant, and any other DELETE.
- **Tool catalog.** `vippsToolCatalog` is a frozen list of every tool: `name` (without the `vipps_` prefix), `title`, `description`, `riskLevel` (`read` or `write`; no tool is `destructive`, as none deletes a record: `stop_agreement` ends an agreement for good, and says so in its description), `enabledByDefault` (false for every write), `inputSchema` (JSON Schema), `upstream` (the API requests the tool may make), `broad` (false for all), `keyTypes`, `environments` (`test` and `production`; the two sales unit tools work in production only), `requiresConfirmation` (true for every write: a host should have a person confirm the call outside the chat) and, for write tools, `change`: `action` (`create`, `capture`, `refund`, `cancel`, `update`, `stop`), `record` (`payment`, `charge` or `agreement`), `movesMoney` (true when the call itself moves or releases money; false for `create_payment`, which only asks the customer to pay, and for `update_agreement` and `stop_agreement`) and `logFields`, each with the one type its value must have:

  | Type | Fields | Value |
  |---|---|---|
  | `amountMinor` | `amount`, `price`, `suggestedMaxAmount` | in clear: a whole number of minor units, 1 to 65 000 000 |
  | `currency` | `currency` | in clear: `NOK`, `DKK` or `EUR` |
  | `flag` | `cancelTransactionOnly` | in clear: true or false |
  | `delivery` | `delivery` | in clear: `link`, `qr` or `phone` (never the phone number) |
  | `pseudonym` | `reference`, `agreementId`, `chargeId`, `orderId`, `idempotencyKey` | never in clear: `hmac:` and 16 hex characters of HMAC-SHA-256 with the host's `pseudonymKey`, or `sha256:` and 16 hex characters of SHA-256 without one |

  The identifiers are pseudonyms because the caller chooses them: a reference may be any text of the allowed characters, a person's name among them. The same identifier always gets the same pseudonym, so log lines can be matched; give a `pseudonymKey` (a secret of the host) so that a guessable reference such as an order number cannot be found from its hash. Names, phone numbers and free text are never log fields (a `description` is sent to Vipps MobilePay and only hashed in the audit log). `resolveVippsChange(tool, input, { pseudonymKey })` validates the input as `callTool` does, the operation key included, and returns the values.
- **For a host that logs and confirms changes.** Create the operation key when the change is drafted, keep it with the draft and in the log before the call, and call the tool with that same key when the person approves it and on every retry. `create_payment`, `create_charge`, `capture_charge`, `update_agreement` and `stop_agreement` need no key from the host: repeat them with the same input. Log `resolveVippsChange(...).change.values`, never the raw input. Pass the `link` or `qrCode` of a result on as it is: it holds the customer's token for that one payment, and a host that masks token-shaped text would leave a link that opens nothing.
- **Call context.** `callTool(name, input, { caller, requestId })`: the audit writes `caller` only as a pseudonym (`hmac:` and 16 hex characters, with a key that is random per process, so the same caller can be followed within one process and not across restarts). The host's `requestId` is accepted and not written; each call gets the server's own request id, shared by its start, finish and error records. With accounting keys the context also carries `owner` (see [Accounting keys](accounting-keys.md)); it is not written to the audit.
- **Failure metadata.** An error result has only its text, and, when Vipps MobilePay (the API or the Access Token API) answered with an HTTP error, `failure: { httpStatus, method?, pathTemplate?, errorCode?, traceId?, requestId? }`: the status; the method; the path as a template from the server's fixed list of requests, such as `/epayment/v1/payments/{reference}/capture`, with every reference, id, date and number as a `{name}` and never a query; Vipps MobilePay's error code, digits only (ePayment gives it in `extraDetails` as `ErrorCode`, such as `6080`); its trace id, ePayment's `traceId` only as a W3C trace context and Recurring's `contextId` only as a UUID; and the vendor's request id from a response header (`REQUEST_ID_HEADERS` in `src/errors.ts`) only when it is a hex id of 8 to 64 characters (one run of hex digits, or groups of four or more joined by single hyphens, as in a UUID) and does not hold the shape of a personal number. The error code and trace id are the only values read from an error body, and only from a JSON body of at most 16 KiB; anything out of form is dropped. These are what Vipps MobilePay's checklist asks a partner to log about an error, and what its support asks for. A host can log and count failures from them without reading their text. Never the rest of the response body, the vendor's message or title, field names or reasons, or the input. The path template is kept only when it is one of the fixed list's. The audit's error record carries the same fields, with the vendor's request id as `vendorRequestId`: its `requestId` stays the server's own, shared by the call's start and error records.
- **Several merchants in one process.** Each instance keeps its own access token and redacts with its own keys; nothing is kept in process-wide state.
