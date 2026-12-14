# Accounting keys

Reading the Report and Sales APIs for many businesses with an accounting partner's keys, through the gateway only. The rest of the gateway is described in [embedding.md](embedding.md).

## Accounting keys

An accounting partner approved by Vipps MobilePay has one set of accounting keys: a client id and a client secret, nothing else. With them the partner reads the [Report API](https://developer.vippsmobilepay.com/docs/APIs/report-api/) and the [Sales API](https://developer.vippsmobilepay.com/docs/APIs/sales-api/) for every sales unit whose business has given the partner access in the business portal. The keys exist in production only.

```ts
const gateway = createVippsMobilePayGateway({
  clientId: partner.clientId,
  clientSecret: partner.clientSecret,
  keyType: 'accounting',
  environment: 'production',
  policy: { audit: record => log(record) },
});

// Every call names the organisation the caller may see, as the Report API names an owner.
const result = await gateway.callTool('list_sales', { ledgerId: '302321', ledgerDate: '2026-11-03' }, {
  caller: 'user-17',
  owner: { scheme: 'business:DK:CVR', id: company.confirmedCvr },
});
```

- **Only the gateway.** Accounting keys are taken from the host only, never from `VIPPS_*` variables, and the stdio and HTTP servers refuse them: an MCP call names no organisation. A `subscriptionKey` or `merchantSerialNumber` given with them is refused, and so is the test environment.
- **Token.** `POST /miami/v1/token` with `Authorization: Basic base64(clientId:clientSecret)` and the form body `grant_type=client_credentials`. No `Ocp-Apim-Subscription-Key` and no `Merchant-Serial-Number` is sent on any request. The token is the partner's, kept until five minutes before it expires and shared by every call of the instance. The Basic form of the keys is a secret of the instance, like the keys themselves.
- **Tools.** `check_connection`, `list_ledgers`, `get_funds_summary`, `list_transactions`, `sales_by_day`, `list_sales` and `get_sale`. Every other tool is left out of `tools` and refused before anything is sent. The fixed list of requests for these keys holds six GET requests and nothing else: the ledger list, the funds ledger and the fees ledger of a date, and the sales of a ledger by date, by `reference` and by `pspReference`.

**The owner binding.** The token reads every business that has given the partner access, so it says nothing about whose data a call may see. The host does, in `context.owner`: a scheme of the form `business:<country>:<register>` and the number under it, for example the company's confirmed CVR number. The binding (`src/vipps/owner-binding.ts`) works like this:

1. A call without an owner, or with one in another form, is refused before anything is sent, the token request included. The two texts are taken exactly as given: nothing is trimmed or folded.
2. For every call the whole ledger list is read before anything else: every page, ending on an empty cursor, or on an empty page that gives back the cursor it was asked with. A page with ledgers under a cursor that does not move, a page in another form, and a list that does not end within 200 pages refuse the call: a part of the list is never taken for the whole.
3. A ledger is the organisation's only when its `owner` has exactly that scheme and exactly that id. The same number under another scheme is another organisation. A ledger whose owner cannot be read, or whose sales unit names another organisation than its owner, is nobody's: it is left out and counted, and the answer says the list may lack ledgers (`ledgersNotAttributed`). A ledger of the organisation in another form than the specification refuses the whole list.
4. A report or sales request is sent only for a ledger in that set. Any other ledger id is refused with one fixed text, whether it belongs to another organisation or does not exist, and nothing is asked for it. A ledger id, MSN or number from the caller is never proof of anything.
5. Nothing is kept between calls. The set is read anew for each call and lives only in that call's view of the client; the client, with the token, is shared and never learns an owner or a ledger. No answer is cached. A ledger the organisation stops owning is not readable at the next call.

**What is passed on.** Every answer read with accounting keys passes a typed allow-list that is read strictly: an unknown field is left out, and a known field in another type, or a missing field the specification requires, refuses the whole answer; no list item is ever an empty object. `payoutBankAccount` is never passed on, in whole or in part. Ledger entries leave out the payer's name, message and phone number; sales leave out `customer` and `completeness.hasCustomerIdentity`. A field the specification lets be null is absent from the answer when it is null, and never refuses it: in a sale `orderDate`, `pspReference` (null for cash), `classification` and both its fields, `amounts.net`, `amounts.vat`, `lines` and every field of a line but `quantity`, and the page's `cursor`; in a ledger entry `reference` and `recipientHandle`. A field that may not be null refuses the answer when it is. VAT rates are in hundredths of a percent (2500 is 25 %), amounts in minor units.

**Connection check.** With accounting keys `check_connection` reads the ledger list. It is connected (`{ connected: true, outcome: 'connected', ledgers }`) only when at least one ledger of the call's organisation is visible. Otherwise the error result carries `structuredContent: { connected: false, outcome }`, with `outcome` one of `no_ledger_for_owner` (the keys work, and the business has not given access, or has given it for another organisation), `keys_refused` (the token request answered 400, 401 or 403, or the ledger list 401 or 403), `unavailable` (anything else) and `owner_missing` (the host named no organisation).

**Who has given access (host only).** `gateway.ledgerOwners()` is a host function, never a tool, for the operator of the host: it reads the whole ledger list as a call does and returns `{ owners: [{ scheme, id, ledgers, salesUnits }], notAttributed }`, one entry per owner with the number of its ledgers and of the sales units they settle for. Nothing else of a ledger is returned: no ledger id, no name or number of a sales unit, no currency and nothing of the payout account. It is bound to no organisation, so it is for checking that an access has arrived and whose it is, never for a customer or an AI. With other keys it is refused before anything is sent.

**Ledger dates of sales.** `list_sales` refuses a date that has not begun. The Sales API does not say when a ledger date is closed, so for the two newest dates `complete` is `false` and `note` says that more sales can come.

**Observed in production** (25 November 2026, one token request and one read of the ledger list; only statuses, content types, field names, types and lengths were recorded):

- `POST https://api.vipps.no/miami/v1/token` with Basic credentials, the form body `grant_type=client_credentials` and no subscription key or MSN answered HTTP 200 `application/json` with exactly `access_token` (a text in three dot-separated parts, about 640 characters), `expires_in` (the number 900) and `token_type` (`Bearer`).
- `GET https://api.vipps.no/settlement/v1/ledgers` answered HTTP 200 `application/json` with exactly `{"cursor":"","items":[]}`: no business had given access yet.

The test environment has neither. Everything else is from the specifications (Report 2.0, Sales 1.0).

**Not verified:**

- a ledger in the list: the form of `owner`, `salesUnits` and `businessIdentifier`, and whether the owner of a Danish company is written `business:DK:CVR`;
- a list with more than one page, and whether the last page always has an empty cursor;
- any answer of the Report API funds or fees ledgers with accounting keys;
- any answer of the Sales API, its paging (`cursor` and `hasMore`), and whether `customer` is always empty as documented;
- how a request for a ledger the partner may not read is answered;
- a token request refused for wrong keys (400, 401 or 403), and throttling;
- the lifetime of a token beyond the one `expires_in` observed.
