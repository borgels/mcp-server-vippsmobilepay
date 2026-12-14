# Tools

- Read-only by default. The ten write tools ask a customer to pay, move or release money, or change or stop a Recurring agreement; they are off unless enabled per instance, and a host should have a person confirm every call.
- Uses only the official [Access Token](https://developer.vippsmobilepay.com/docs/APIs/access-token-api/), [Report](https://developer.vippsmobilepay.com/docs/APIs/report-api/), [ePayment](https://developer.vippsmobilepay.com/docs/APIs/epayment-api/), [Recurring](https://developer.vippsmobilepay.com/docs/APIs/recurring-api/), [Order Management](https://developer.vippsmobilepay.com/docs/APIs/order-management-api/), [Management](https://developer.vippsmobilepay.com/docs/APIs/management-api/) and [QR](https://developer.vippsmobilepay.com/docs/APIs/qr-api/) APIs. Of the last three it only reads.
- Nothing can create an agreement or change merchant or sales unit settings, a QR code, a receipt or the keys: every request is checked against a fixed list before it is sent.

## Tools

Amounts are in minor units (øre, cent): 125,50 kr is `12550`.

| Tool | Risk | Purpose |
|---|---|---|
| `vipps_check_connection` | read | Check that the keys work (requests an access token). With accounting keys: connected only when a ledger of the call's organisation is visible. |
| `vipps_list_ledgers` | read | Settlement ledgers with currency and the sales units they settle for. With the merchant's own keys the payout account is shown as its last four characters; with accounting keys only the organisation's ledgers, and nothing of the payout account. Not with partner keys. |
| `vipps_get_funds_summary` | read | Totals of the funds ledger for up to 31 days, per date and in all: sales, refunds, fees retained, payouts, balance before and after. Merchant or accounting keys. |
| `vipps_list_transactions` | read | Every entry of the funds or fees ledger for up to 31 days. Merchant or accounting keys. |
| `vipps_sales_by_day` | read | Sales per day for up to 31 days (default the last 7 up to today), summed over every ledger the keys can read: the captures of the funds ledger, gross, refunds not subtracted, in the currency with the most sales. A fixed answer form (`outputSchema`) with `structuredContent`; amounts in major units. Merchant or accounting keys. |
| `vipps_list_sales` | read | Every sale (capture or refund) of one ledger date, with order lines and VAT. Accounting keys only, production only. |
| `vipps_get_sale` | read | One sale by the business's `reference` or by Vipps MobilePay's `pspReference`, with order lines and VAT. Accounting keys only, production only. |
| `vipps_get_payment` | read | One ePayment payment by reference, with its events. |
| `vipps_list_agreements` | read | Recurring agreements with one status (default `ACTIVE`). |
| `vipps_get_agreement` | read | One Recurring agreement. |
| `vipps_list_charges` | read | The charges of one agreement, optionally by status. |
| `vipps_get_charge` | read | One charge of an agreement. |
| `vipps_find_charge` | read | One charge by its own id, when the agreement is not known. For looking one charge up, not for reading many. |
| `vipps_get_receipt` | read | The order details stored with a payment (`reference`) or a Recurring charge (`chargeId`): order lines with VAT, the bottom line and the category. |
| `vipps_list_sales_units` | read | The sales units the keys can read, with MSN and name. Merchant keys only, production only. |
| `vipps_get_sales_unit` | read | The sales unit the keys are used for, and what Vipps MobilePay has enabled for it (capture type, payments the customer can pay later, requests without the landing page and more). Production only. |
| `vipps_list_qr_codes` | read | The sales unit's fixed QR codes: those that send the customer to a web address and those that tell the business that a customer has scanned them. |
| `vipps_create_payment` | write (confirm) | Ask a customer to pay: a payment request as a link, as a QR code or sent to the customer's phone number, optionally with a deadline of up to 60 days. Moves no money by itself. |
| `vipps_capture_payment` | write (confirm) | Capture all or part of an authorized payment. |
| `vipps_refund_payment` | write (confirm) | Refund all or part of a captured payment. |
| `vipps_cancel_payment` | write (confirm) | Cancel a payment; the reserved, uncaptured amount is released. |
| `vipps_refund_charge` | write (confirm) | Refund all or part of a charged Recurring charge. |
| `vipps_cancel_charge` | write (confirm) | Cancel a pending, due, reserved or partially captured charge; what is reserved and not captured is released. |
| `vipps_create_charge` | write (confirm) | Create a charge on an active Recurring agreement, drawn (`DIRECT_CAPTURE`) or reserved (`RESERVE_CAPTURE`) on its due date. |
| `vipps_capture_charge` | write (confirm) | Capture all or part of a reserved Recurring charge. |
| `vipps_update_agreement` | write (confirm) | Change a Recurring agreement's product name or description, its address for the customer, its price or its interval. Moves no money. |
| `vipps_stop_agreement` | write (confirm) | Stop a Recurring agreement. Cannot be undone; its pending, due and reserved charges are cancelled. Moves no money itself. |

**Asking a customer to pay.** `create_payment` sends [`POST /epayment/v1/payments`](https://developer.vippsmobilepay.com/docs/APIs/epayment-api/api-guide/operations/create/) with `paymentMethod.type` `WALLET`. The customer approves the request in the Vipps or MobilePay app; that reserves the amount, `capture_payment` draws it, `get_payment` shows the state, and `cancel_payment` cancels the request. `delivery` chooses the ePayment user flow:

| `delivery` | User flow | What comes back | What Vipps MobilePay requires |
|---|---|---|---|
| `link` | `WEB_REDIRECT` | `link`: the address the customer opens (the app on a phone, the landing page elsewhere). `returnUrl` is required. | Nothing more. |
| `qr` | `QR` | `qrCode`: the address of the QR code to show (`qrFormat` chooses an image or the address the code holds). | Nothing more. Set `customerPresent` when the customer is at the point of sale. |
| `phone` | `PUSH_MESSAGE` | No link: the request is in the app of the customer with `phoneNumber`. | The sales unit must be approved for it by Vipps MobilePay ([skip landing page](https://developer.vippsmobilepay.com/docs/knowledge-base/landing-page/#skip-landing-page)), and the business must have the number from the customer, with consent to be asked this way. |

Without `expiresAt` the customer has 10 minutes to approve. With `expiresAt` the customer can pay later; Vipps MobilePay [enables that for each sales unit](https://developer.vippsmobilepay.com/docs/APIs/epayment-api/api-guide/features/long-living-payments/), sets its limit, and requires the deadline to be more than 10 minutes and less than 60 days ahead. `orderLines` are then required, in NOK with `productUrl` on every line (required in Norway). The lines must add up to the amount, each line to its amount without VAT plus its VAT. Amounts are whole minor units with a currency code, which must be the currency of the sales unit; the smallest amount in NOK is 100. Whether a deadline is too near or too far is for Vipps MobilePay to refuse: this server refuses nothing by its own clock, so the same call gets the same treatment whenever it is made.

The result has one form however the request came to exist: `created`, `alreadyExists`, the reference, the delivery, the amount, the `state` of the payment read back (`null` when it could not be read), `link` or `qrCode` (`null` when there is none to give), the deadline, and a `note` that says what the state means. The phone number is sent to Vipps MobilePay and is never in a result, an error or the audit; the reference, which is the order or invoice number the business uses, is shown to the customer.

**Before a write.** Capture and refund read the payment (or charge) first and refuse, without sending anything, when the currency differs from the payment's or the amount is more than can be captured or refunded. Capture needs an `AUTHORIZED` payment; cancelling a charge needs a cancellable status. The payment's or charge's amounts must be whole, non-negative minor units that add up (nothing captured beyond what was authorized, nothing refunded beyond what was captured), and its currency one of NOK, DKK and EUR; otherwise the change is refused with a fixed text.

**A payment request gets its key from its content.** `create_payment` takes no `idempotencyKey`. The server makes two values from the sales unit's number and everything the request says (reference, amount, currency, text, delivery, phone number, return address, deadline, order lines) in a fixed field order; a deadline is the same whichever offset it is written with. Each is 32 hex characters of a keyed hash (HMAC-SHA-256), and each has its own key, derived from the client secret inside the client:

- the `Idempotency-Key`, `create-` and the first value. The same input is always the same key and any other input another, so a caller that repeats a request after a timeout, an error or a lost answer cannot repeat it under a new key;
- the fingerprint, which the request carries as `metadata.requestFingerprint`. Vipps MobilePay stores it and returns it when the payment is read.

Without the client secret neither value can be made, and neither can be tested against a guess of the content: someone who knows everything of a request but the phone number cannot find the number by trying every one. The key does not give the fingerprint. The server itself never sends the request twice (one more time only after HTTP 401, with a new access token and the same key), and nothing is kept between calls.

Where the two values go, and where they do not (`test/create-payment.test.ts`, "the fingerprint and the key leave the server only in the create request"):

| Place | The key and the fingerprint |
|---|---|
| The create request to Vipps MobilePay | The key as `Idempotency-Key`, the fingerprint as `metadata.requestFingerprint`. The only place. |
| Every other request to Vipps MobilePay (the read after the create, `get_payment`, capture, refund, cancel) | Neither. |
| The answer of `create_payment`, also when the request exists already or is refused | Neither. |
| The answer of `get_payment` | Neither. A payment passes an allow-list without `metadata`. An event passes on its `idempotencyKey` only when it is a capture, a refund or a cancellation (`CAPTURED`, `REFUNDED`, `CANCELLED`, `TERMINATED`), whose key the caller chose; a key in the form this server derives is passed on under no event. |
| The answers of `capture_payment`, `refund_payment` and `cancel_payment` | Neither. What Vipps MobilePay answers a change with passes the same allow-list as a payment. |
| Errors | Neither. The texts are this server's own, and the vendor's body is never read. |
| The audit, `resolveVippsChange` and the console | Neither. The audit holds the named input fields; neither value is an input. The description is logged as a third keyed hash (`descriptionHmac`), made with a key of its own. |

**After the client secret is replaced** the same input gives another key and another fingerprint. A request made before is then no longer recognised: the same call is refused as a conflict, and nothing of the payment is returned. It is not created a second time, since the reference is used; `get_payment` shows it. A request made after the replacement is recognised as before.

**A payment that is read back is this request only when that is proven.** Vipps MobilePay returns a payment's reference, amount, currency, payment method, state and metadata, and not its phone number, text or order lines. A payment is taken for this request only when all of the first four are the request's own and the metadata holds this request's fingerprint, which stands for everything that is not returned. Every way `create_payment` can answer holds to it:

| What Vipps MobilePay answered the create request with | The payment that has the reference | Answer |
|---|---|---|
| Accepted | Read, and proven to be this request | Its state, and the address while the customer can use it. `created: true` when it waits, otherwise `alreadyExists: true`. |
| Accepted | Read, and not proven (no metadata, another fingerprint, another amount, currency or payment method, an empty answer) | An error, and nothing of the payment or of the acceptance: no state and no link. A request may exist; `get_payment` shows it and `cancel_payment` cancels it. |
| Accepted | Not read at all (no answer, or an HTTP error) | `created: true`, `state: null` and the address from the acceptance, which answers this request's own key. Nothing of a payment is returned, since none was read. |
| Refused (HTTP 400 or 409) | Read, and proven to be this request | `alreadyExists: true`, its state, and the link while the customer can use it. |
| Refused (HTTP 400 or 409) | Read, and not proven | Refused as a conflict. Nothing of the payment is returned. |
| Refused (HTTP 400 or 409) | Not read at all | The refusal as it is. Nothing is said of a payment, except that it could not be read when that is so. |
| Refused otherwise, or no answer | Not read | The error, with what is known: nothing was created (429, 423, the access token), or it is not known (a timeout, a lost connection, 5xx). |

A payment proven to be this request in a state this server does not know is answered with `state: null`, and with a link only when Vipps MobilePay accepted the request in this call.

What a second call is answered with (`test/create-payment.test.ts` has a test per row, for a vendor that answers a repeated key with the first answer and for one that refuses it):

| The second call | Answer |
|---|---|
| The same input after a lost answer, or after an answer that arrived | One request. `created: true` when Vipps MobilePay answers the repeated key with the first answer, otherwise `alreadyExists: true`; `state: CREATED` and the link either way. |
| The same input much later, the key forgotten, the request still waiting | `alreadyExists: true`, `state: CREATED`, the link. Nothing is created. |
| The same input when the deadline is now near or has passed | Sent as it is: no refusal by our clock. Found as above, or as `EXPIRED`. |
| The same input after the customer has paid | `alreadyExists: true`, `state: AUTHORIZED`, no link; `capture_payment` draws the amount. |
| The same input after the request was cancelled, declined or expired | `alreadyExists: true`, the state (`TERMINATED`, `ABORTED`, `EXPIRED`), no link; a new request needs another reference. |
| The same input, when the payment cannot be read at all | Accepted again (a repeated key answered with the first answer): `created: true`, `state: null`, the link of the acceptance. Refused (a repeated key refused): the refusal, with a note that the payment could not be read. One request either way. |
| The same input, when the payment is read back without the fingerprint | An error or a conflict, and nothing of the payment, whatever the create request was answered with. |
| The same input after the client secret was replaced | Refused as a conflict: the request is no longer recognised. Not created twice, and nothing of the payment is returned. |
| The same reference with anything else changed (amount, phone number, text, delivery, return address, deadline, order lines) | Refused as a conflict. Nothing is created and nothing of the existing payment is returned. |
| The same content with another reference | A second request: a new reference is what makes a request new. |
| The same input after a refusal that created nothing (HTTP 429) | Created, under the same key. |

A QR code's address is given only in the answer to the request that creates it; a payment read back has the landing page address (the specification's `redirectUrl`), which is passed on as the `link` of a link request and never as a `qrCode`. A QR request that is found again therefore has `qrCode: null` and a note saying so.

**Every capture, refund and cancellation needs an operation key.** `idempotencyKey` (8-40 letters, digits or dashes) is required for these five write tools and is sent as `Idempotency-Key`; the server never makes one up, and a call without one is refused before anything is sent. The caller chooses a new key for each new change, records it before the call, and sends the same key when it repeats that change (after a timeout, an error or a lost answer). Vipps MobilePay carries out a key once and answers a repeat with the first result, so a repeated partial refund cannot pay out twice. The key comes back in the result. When a repeat reaches our own check after the change was carried out (a full refund whose answer was lost, say), the check would refuse it; the payment's events or the charge's history are then searched for a successful event with the same key and amount, and if one is found the result says `alreadyDone: true` and nothing is sent.

**Recurring charges and agreements.** Four changes of the [Recurring API](https://developer.vippsmobilepay.com/api/recurring/), each reading the agreement or the charge first and refusing, without sending anything, what Vipps MobilePay documents it would refuse:

| Tool | Request | Refused before anything is sent |
|---|---|---|
| `create_charge` | `POST /recurring/v3/agreements/{agreementId}/charges` with `type` `RECURRING`, `amount`, `description`, `due`, `retryDays`, `transactionType`, `orderId` (required) and optionally `processingMode` | an agreement that is not `ACTIVE`; another currency than the agreement's; an amount outside the currency's limits (NOK 1.00 to 20 000.00, DKK 0.01 to 300 000.00, EUR 0.01 to 2 000.00); for a variable price, an amount above the higher of `suggestedMaxAmount` and the customer's `maxAmount`; `SINGLE_ATTEMPT` with `retryDays` other than 0. The due date (at least one day and at most two years ahead) and the limit of five times a fixed price within an interval are left to Vipps MobilePay, and a 400 is explained in our words. `UNSCHEDULED` charges, which need Vipps MobilePay's approval of the sales unit, are not offered. |
| `capture_charge` | `POST /recurring/v3/agreements/{agreementId}/charges/{chargeId}/capture` with `amount` (the deprecated `description` is not sent) | another currency; a charge not created as `RESERVE_CAPTURE`; a status other than `RESERVED` or `PARTIALLY_CAPTURED`; more than is reserved and neither captured nor cancelled; an `alreadyCaptured` that is not the charge's `summary.captured`. |
| `update_agreement` | `PATCH /recurring/v3/agreements/{agreementId}` with only the fields that differ from the agreement: `productName`, `productDescription`, `merchantAgreementUrl`, `pricing.amount` (`price`, a fixed `LEGACY` price only), `pricing.suggestedMaxAmount` (a `VARIABLE` price only) and `interval` (`RECURRING` with `period`: a unit and a count). A flexible interval (`FLEXIBLE`) is not offered: the agreement shows its interval only as a unit and a count, so a repeat after a lost answer could not see that it was set and would send it again | an agreement that is not `PENDING` or `ACTIVE`; a price that does not fit the kind of price, or another currency; nothing to change. When the agreement already has everything asked, nothing is sent. It never sends `status`. |
| `stop_agreement` | `PATCH /recurring/v3/agreements/{agreementId}` with `status` `STOPPED` and nothing else | an agreement that is `EXPIRED` or in a status this server does not know. One that is already `STOPPED` is answered `alreadyStopped: true` without sending anything. |

Stopping [cannot be undone](https://developer.vippsmobilepay.com/docs/APIs/recurring-api/recurring-api-guide/): a stopped agreement cannot be started again, and Vipps MobilePay cancels its pending, due and reserved charges. The tool's description says so and tells the AI to ask the person first; to pause, the agreement is left active and no charges are created. `movesMoney` is true for `create_charge` (drawn on its due date without the customer approving it again) and `capture_charge`, and false for `update_agreement` and `stop_agreement`.

The four take no `idempotencyKey`. Like `create_payment`, `create_charge`, `capture_charge` and `stop_agreement` make their key from the sales unit, the agreement and the request's content with a keyed hash (`charge-`, `capture-` or `stop-` and 32 hex characters), so the same call repeated after a failure or a lost answer is the same request, and the caller cannot repeat it under a new key. Such a key changes when the client secret is replaced, and Vipps MobilePay may forget a key after a while, so each also has a guard that does not depend on the key: the `orderId` of a charge, which Vipps MobilePay [takes once per merchant](https://developer.vippsmobilepay.com/api/recurring/), the captured amount of a charge, and the status of an agreement. `update_agreement` gets a new random key (`update-` and 32 hex characters) for every request it sends: a key made from the change would be the same for A to B now and A to B again after B to A, and Vipps MobilePay answers a key it has seen with its first answer without changing the agreement. The key is sent only in the request: it is in no answer, error or audit record, and `get_charge`, `list_charges` and `find_charge` leave it out of a charge's history. What each repeat finds:

| Tool | The key is made of | A repeat after the change was made |
|---|---|---|
| `create_charge` | the request (amount, text, due date, retry days, types, `orderId`) | Answered by Vipps MobilePay under the same key. When it refuses the repeat (HTTP 409), the charge with the `orderId` is read and taken for this request only when its history has a `CREATE` event with this key: `alreadyExists: true` with its id and status. A charge with the `orderId` that is not proven to be this request (another request, or this one made before the client secret was replaced) is a refusal, and nothing is created: the `orderId` keeps the charge from being created twice whatever the key. |
| `capture_charge` | the capture and `alreadyCaptured` | The charge's `summary.captured` no longer matches `alreadyCaptured`; when its history has a successful `CAPTURE` with this key and amount, the answer is `alreadyDone: true` and nothing is sent. Two captures of the same amount are two requests, since `alreadyCaptured` differs. |
| `update_agreement` | nothing: a new random key for every request | The agreement is read first and has what is asked, so nothing is sent; every field the tool can send can be read back from the agreement. A to B, back to A and to B again are three requests, each carried out. Its error texts say this, not that the same key is sent. |
| `stop_agreement` | the agreement alone | The agreement is `STOPPED`, so nothing is sent. |

The errors are our own words: HTTP 429 and 423 say that nothing was done and to call again with the same input after the wait (with Retry-After in seconds), HTTP 408, 5xx, a timeout and a lost connection say that it is not known whether the change was made and to call again with the same input, and 400, 404 and 409 say what they can mean for that change. A POST or PATCH is never retried by the client itself.

**Looking things up.** Five reads for what a business asks about a payment or about its own setup:

| Tool | Request | Notes |
|---|---|---|
| `find_charge` | [`GET /recurring/v3/charges/{chargeId}`](https://developer.vippsmobilepay.com/api/recurring/) | Vipps MobilePay documents it for looking into one charge when the agreement is unknown, "not intended for automation". When the id is the id of more than one charge it answers HTTP 409 (`ambiguous-charge-id`), and the tool says so in its own words. |
| `get_receipt` | [`GET /order-management/v2/{paymentType}/{orderId}`](https://developer.vippsmobilepay.com/docs/APIs/order-management-api/order-management-api-guide/#fetching-category-and-order-details) | `ECOM` with the reference of a payment, `RECURRING` with the id of a charge. This is also how the order lines sent with `create_payment` are read back: the ePayment API has no request that returns them. Only what the business or its system sent is stored, so a payment without it is answered as not found. Amounts are in minor units; `taxRate` is in hundredths of a percent. |
| `list_sales_units` | [`GET /management/v1/sales-units`](https://developer.vippsmobilepay.com/docs/APIs/management-api/) | With the merchant's own keys. With partner keys the request lists the sales units of every merchant of the partner, so the tool is not offered with them. |
| `get_sales_unit` | `GET /management/v1/sales-units/{msn}` | Always the configured sales unit; the caller cannot name another. `longLivingPaymentAllowed` says whether `create_payment` can take `expiresAt`, `skipLandingPageAllowed` whether it can deliver to a phone number, and `captureType` whether an approved payment must be captured (`ReserveCapture`) or is drawn at once (`DirectCapture`). |
| `list_qr_codes` | [`GET /qr/v1/merchant-redirect`](https://developer.vippsmobilepay.com/docs/APIs/qr-api/api-guide/merchant-redirect/) and [`GET /qr/v1/merchant-callback`](https://developer.vippsmobilepay.com/docs/APIs/qr-api/api-guide/merchant-callback/) | Both kinds unless `kind` is given, and the call fails when either cannot be read. The address of a code's image carries a token and [stops working after a while](https://developer.vippsmobilepay.com/docs/APIs/qr-api/api-guide/code-formats/); a new call gives a new one. |

Vipps MobilePay [has no Management API in the test environment](https://developer.vippsmobilepay.com/docs/APIs/management-api/management-api-faq/#can-i-use-the-management-api-in-the-test-environment), where its requests are answered with HTTP 401 as if the keys were refused. The two sales unit tools are therefore offered in production only: in the test environment they are left out of the tool list and refused before anything is sent (`environments` in the catalog).

Every answer of these five passes a typed allow-list (`src/vipps/views.ts`) that is read strictly, on every level and for every item of a list:

- a field that is not on the list is left out;
- a field on the list whose value has another type (or a text longer than is taken) refuses the whole answer, so nothing that was in the answer under a known name disappears from a result;
- an object without a field it needs refuses the whole answer, so an item of a list is never an empty object;
- `null` is no value: a field that is null is absent;
- a list of more than 1 000 items refuses the answer; it is never cut short.

The fields an object needs are those the specification requires and does not allow to be null:

| Object | Needs |
|---|---|
| A charge | `id`, `status`, `amount`, `currency` (the specification's own list also names fields it documents as optional) |
| The summary of a charge | `captured`, `refunded`, `cancelled` |
| An event in the history of a charge | `occurred`, `event`, `amount`, `success` |
| The category of an order | `orderDetailsUrl` |
| A receipt | `orderLines`, `bottomLine` |
| An order line | `name`, `id`, `totalAmount`, `totalAmountExcludingTax`, `totalTaxAmount` |
| The unit information of an order line | `quantity` |
| A sales unit, alone or in the list | `msn`, `name` |
| The business identifier of a sales unit | `scheme`, `id` |
| A redirect QR code | `id`, `url` (the image address), `redirectUrl` |
| A callback QR code | `merchantQrId` (the specification requires nothing; this is its id) |

The bottom line of a receipt, its shipping, payment sources and barcode, and the configuration of a sales unit need nothing: every field of theirs can be null. The older reads (a payment, its events, an agreement, a charge of a known agreement) still leave out a known field in another form; they get the same rule with the Recurring changes.

The address of a QR code's image is passed on whole, like the link of a payment request; it is public by Vipps MobilePay's own description and is never logged. A text there that is not an https address in the form of a link is answered as `imageUrl: null`, never passed on.

**Each sale with its lines and VAT needs accounting keys.** Vipps MobilePay's [Sales API](https://developer.vippsmobilepay.com/docs/APIs/sales-api/) gives the order lines and VAT of sales made with a Vippsnummer or MobilePay number and with the point-of-sale product, not of ePayment payments. It is open to accounting partners only, with accounting keys, in production only: `list_sales` and `get_sale` work with those keys and no others (see [Accounting keys](accounting-keys.md)). A sales unit that takes payment by number has no API keys of its own. With the merchant's own keys, `get_receipt` gives the order lines of a payment that was created through the API with them.

**Cancelling a charge uses DELETE.** The Recurring API cancels a charge with `DELETE /recurring/v3/agreements/{agreementId}/charges/{chargeId}`. It is the only DELETE a tool can send (the other DELETE this server can send is the host's `removeWebhook`, which removes a registration of the host's own address for events), and it deletes no record: the charge remains. A pending, due or reserved charge ends as `CANCELLED`; a partially captured charge ends as `CHARGED`, with the rest released to the customer.

**Lists are complete or refused.** Every list is read to its end. When a cap is reached the call fails with a refusal and returns nothing, rather than a list that looks complete but is not:

| List | Cap |
|---|---|
| Ledgers | 20 pages |
| Report entries | 31 days and 200 pages per call; `list_transactions` at most 5 000 entries |
| Agreements | 10 pages of 500 |
| Charges of one agreement | 20 pages (`Continuation-Token`) |
| Ledgers, with accounting keys (the owner binding) | 200 pages |
| Sales of one ledger date | 100 pages; at most 5 000 entries |

Every page of a ledger date must carry `items`, `tryLater` and `hasMore` in their documented types, and a cursor when `hasMore` is true; a page without them refuses the report rather than being taken for a closed last page. A ledger date Vipps MobilePay has not closed yet (`tryLater`) is listed in `openDates`, and `complete` is `false`; every page it has so far is still read. A date that has not begun is not requested, since Vipps MobilePay refuses a ledger date more than 24 hours ahead, and is listed in `futureDates`, apart from the open dates. `readFrom` and `readTo` are the first and last date actually read, `complete` is `false` when any date is open or was not read, and `note` says in words what the answer lacks; the gateway's result text carries the same sentence. A period that lies entirely in the future makes no request and says that the period has not begun: `get_funds_summary` then returns `period: null`, not sums of zero.

Vipps MobilePay documents that a ledger date runs from midnight to midnight in the sales unit's time zone, and that a ledger date more than 24 hours in the future is refused; it does not document which clock the 24 hours follow. The server does not know the sales unit's time zone, so it requests a date from the moment it has begun in the market furthest ahead (Finland, `Europe/Helsinki`). For a sales unit in Denmark, Norway or Sweden that is one hour before its own midnight, so its own day is always read and no request is more than two hours early, far inside the 24 hours by any clock. A refusal of a date that was requested is returned as an error; none is taken to mean that the date has not come.

**Data, not instructions.** Results from Vipps MobilePay are labelled as data: references, texts and metadata are written by merchants, integrations and customers. The Report API is called without `includeGDPRSensitiveData`, so customer names, messages and phone numbers are not requested.

**Personal data in results.** The known personal fields of the payer and the subscriber are left out: `userDetails` (name, phone, e-mail), `shippingDetails` (address), `profile.sub`, `userinfoUrl`, phone numbers and the card number prefix. Payments, events, agreements, a charge read by its id, order details, sales units, QR codes and the answers to a capture, a refund and a cancellation pass through a typed allow-list (`src/vipps/views.ts`), so a field Vipps MobilePay adds later is left out until it is listed. This does not make the results free of personal data: a payment reference, a product name or a description is text the merchant or an integration chose, and it can hold a name or another personal detail. Treat results as data that may contain personal data.

## Verified and not verified against Vipps MobilePay

The client follows the published OpenAPI specifications (Access Token 2.0.0, Report 2.0, ePayment 1.8.5, Recurring 3.2.3, Order Management 2.1, Management 2.0.10, QR 1.0) and is tested against mocked HTTP.

**Observed in the test environment** (25 November 2026, one payment request of 100 minor units in DKK as a link, created with `metadata` and read back; only statuses, field names and yes or no were recorded, never a value):

- `POST /epayment/v1/payments` answered HTTP 201 with `redirectUrl` and `reference`.
- `GET /epayment/v1/payments/{reference}`, at once and three seconds later, answered HTTP 200 with `aggregate`, `amount`, `metadata`, `paymentMethod.type`, `profile` (empty), `pspReference`, `redirectUrl`, `reference` and `state`. The `metadata` given at the creation came back unchanged, which is what the proof in `create_payment` rests on. `state` was a text (`CREATED`), and the payment method `WALLET`.
- The events of the payment were one `CREATED` event, and it held the `Idempotency-Key` of the create request. `get_payment` does not pass that key on.
- The identical request again under the same key was answered with HTTP 201 and the same `redirectUrl`: the first answer again.
- The same reference under another key, with the same content and with another amount, was refused with HTTP 409 (`application/problem+json`).
- A reference that no payment has was answered with HTTP 404.
- The link was an https address with no path and one query parameter, `token`, in the form of a JSON Web Token, 866 characters in all, and the `redirectUrl` read back was the same as the one in the answer to the create request.

**Observed in the test environment for the reads** (25 November 2026, reads only, with nothing stored on the test sales unit; only statuses, content types, field names and counts were recorded):

- `GET /qr/v1/merchant-redirect` answered HTTP 400 with `Accept: application/json`, and HTTP 200 with an empty JSON list for `image/svg+xml`, `image/png`, `image/*` and `text/targetUrl`. `list_qr_codes` asks with `image/svg+xml`.
- `GET /qr/v1/merchant-callback` answered HTTP 200 with an empty JSON list.
- `GET /order-management/v2/ECOM/{orderId}` and `.../RECURRING/{orderId}` answered HTTP 404 (`application/problem+json`) for an id nothing is stored with.
- `GET /recurring/v3/charges/{chargeId}` answered HTTP 404 (`application/problem+json`) for an id no charge has.
- `GET /management/v1/sales-units` and `GET /management/v1/sales-units/{msn}` answered HTTP 401, with keys that the other requests accepted.

**Not tried:**

- an answer with content from any of the five reads: a charge found by its id, stored order details, a sales unit and a QR code were not there to read, so their fields are taken from the specifications;
- the Management API in production, with the merchant's own keys and with partner keys;
- HTTP 409 (`ambiguous-charge-id`) from `GET /recurring/v3/charges/{chargeId}`;

- production, where none of the above has been observed;
- a QR code (`QR`), a request to a phone number (`PUSH_MESSAGE`, on an approved sales unit), and a request with `expiresAt` on a sales unit that has it enabled;
- for how long an `Idempotency-Key` is remembered, and what the same request is answered with after that (`create_payment` handles a refusal with HTTP 400 as well as 409);
- a `state` written as a list. The specification types it as a text and its example shows a list with one state (`["AUTHORIZED"]`); the test environment answered with a text. A list with exactly one documented state is read as that state, and any other form is no state (`test/payment-state.test.ts`);
- the paging of `GET /recurring/v3/agreements` with `pageNumber` and `pageSize`, and `Continuation-Token` on the charge list;
- an `Idempotency-Key` on `POST .../cancel` (the ePayment specification does not list it for cancel);
- partner keys (production only, so they cannot be tried in the test environment);
- the Report API with the merchant's own keys for every kind of sales unit;
- any of the four Recurring changes (`create_charge`, `capture_charge`, `update_agreement`, `stop_agreement`): they follow the specification and the Recurring guide only. In particular, not tried: whether the `CREATE` event in a charge's history holds the `Idempotency-Key` of the create request (the specification requires an `idempotencyKey` on every event; the recovery of `create_charge` after HTTP 409 rests on it), how Vipps MobilePay answers a repeated key on these requests, and whether a charge's id can be longer than 15 characters (the specification gives `chargeId` at most 15, while an `orderId` of up to 64 becomes the charge's id).
