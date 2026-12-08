# Security

How the server protects the keys and the data it reads, and where the responsibility of the client or host begins.

## Threat model

**Scope.** The guarantees apply to the embeddable gateway. The standalone MCP server, configured from the environment for one merchant, keeps best-effort redaction.

**Secrets.** `client_id`, `client_secret` and the subscription key are the instance's keys; the access token becomes a secret of the instance when it is issued. The MSN is not secret.

**Guaranteed:**

- **(a) No key reaches anything persisted or shared:** audit sinks and the audit log file, logs, error texts. Everything a gateway instance returns is redacted with the instance's own keys (each key, the access token and every registration secret as a whole: as it is, URL-encoded, JSON-escaped and, for a key, base64) and then checked at the sink: a result that still holds a whole key is replaced by a fixed fallback. Only the whole secret is matched in what goes back to the caller (a result, its data, an error text, a value a host function returns): the system's data is passed on as it came, and a text that only shares some characters with a key is ordinary data. Audit records, stderr lines and construction errors also have every piece of a key of 6 characters or more redacted (`SecretRedactor.forRecords`). A value derived from a key and something public (the Basic credential of accounting keys, base64 of `key:`) is added with `addDerived`, so it is only ever matched whole.
- **(b) No vendor-controlled free text in errors.** An error carries our own text, the HTTP status and a parsed Retry-After; never a response body, a vendor message or code, or a redirect's `Location`.
- **(c) Results go only to the merchant whose keys they are.** One gateway instance per merchant; every call runs in a scope of its own. With accounting keys one instance serves many organisations, and a call's results come only from ledgers owned by the organisation the host names for that call (see [Accounting keys](accounting-keys.md)).

**The customer's link.** The `link` or `qrCode` of a payment request is the one text of Vipps MobilePay passed on with a token in it: the address the customer opens, which is what the request exists to hand over. It is passed on only as an https address of URL characters (no spaces, so no sentence), without a user name or password and at most 4 096 characters; anything else is left out. The masking of token-shaped text is set aside for it, since the customer's token has that shape; the check at the sink is not, so a link that holds a key or the access token withholds the whole result.

**Not guaranteed:** a vendor that echoes a key back otherwise transformed (cut short, split into pieces, re-encoded). Such data reaches only the merchant whose key it is. The access token is redacted only as a whole, in records too, since pieces of a JWT are common in other base64 text such as report cursors.

**Key admission.** A gateway accepts only keys of printable ASCII of at least 16 characters that share no piece of 6 characters with this server's own texts; the refusal never repeats the key.

## Security model

- **One identity per instance.** Every caller acts with the rights of the configured keys. Per-user authorization belongs to the host or a gateway in front of the server.
- **Writes are off by default.** They are not annotated destructive (each adds a payment request, a charge, a capture, a refund or a cancellation, or changes or stops an agreement, and deletes nothing), but a capture, refund or cancellation moves or releases money and cannot be undone, a payment request reaches a customer, and stopping an agreement cannot be undone: `requiresConfirmation` is true for every write, and a host should have a person confirm each call outside the chat. Read-only tools get a client that refuses POST, PATCH and DELETE. When an audit log or sink is configured, a write does not run unless its start record is written.
- **The keys stay on the Vipps MobilePay hosts.** Redirects are never followed, and the base URL must be `api.vipps.no` or `apitest.vipps.no` over https (or loopback).
- **The HTTP transport fails closed**: token required off loopback, constant-time comparison, throttled failures, `Origin` and `Host` checks, capped bodies.

Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).
