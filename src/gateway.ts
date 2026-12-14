import { z } from 'zod/v4';
import { UNTRUSTED_CONTENT_NOTE } from './vipps/annotations.js';
import { readLedgerOwners, type LedgerOwners } from './vipps/owner-binding.js';
import {
  VippsMobilePayClient,
  type VippsClientOptions,
  type VippsEnvironment,
  type VippsKeyType,
} from './vipps/client.js';
import {
  resolveInstancePolicy,
  runInCallScope,
  TOOL_PREFIX,
  type InstancePolicy,
} from './vipps/policy.js';
import { ConfigError } from './config-env.js';
import {
  listWebhooks,
  PAYMENT_EVENTS,
  registerPaymentEvents,
  removeWebhook,
  type PaymentEvent,
  type Webhook,
  type WebhookRegistration,
} from './vipps/webhooks.js';
import { failureInForm, failureMetadata, formatUnknownError, redactDeep, SecretRedactor, type FailureMetadata } from './errors.js';
import { fixedOutputs, withheldResult } from './fallbacks.js';
import { admitsKey, keyRefusedText, leaksSecret, sealedError } from './key-admission.js';
import {
  auditRejectedCall,
  compactJson,
  connectionFailureOutcome,
  enabledTools,
  executeTool,
  findTool,
  logFieldValue,
  validateStartupConfig,
  VIPPS_TOOLS,
  type CallContext,
  type ConnectionFailureOutcome,
  type ToolDefinition,
  type UpstreamOperation,
  type VippsChangeAction,
  type VippsChangeRecord,
  type VippsChangeSpec,
  type VippsLogField,
  type VippsLogFieldType,
} from './tools/vipps.js';

/**
 * Embeddable entry point (package export `./gateway`): an embedding host,
 * such as an MCP gateway that does its own per-user authorization, lists
 * `tools` and invokes `callTool`. Tool definitions, input validation,
 * instance policy and audit are shared with the MCP server in
 * src/tools/vipps.ts.
 *
 * One instance per merchant (sales unit). Several instances can run in one
 * process: each uses only the keys passed to createVippsMobilePayGateway
 * (never VIPPS_* credentials from the environment), keeps its own access
 * token, and redacts with its own secrets only.
 *
 * An instance with accounting keys (keyType accounting) is not one
 * merchant's: its token reads every business that has given the accounting
 * partner access. Such an instance offers only the Report and Sales tools,
 * and every call must name the organisation the caller may see
 * (`context.owner`). The call reads the ledgers owned by exactly that
 * organisation and nothing else, and a call without it is refused before
 * anything is sent (src/vipps/owner-binding.ts). The instance keeps the
 * token and nothing about any organisation: one instance can serve calls for
 * many organisations, and nothing read for one call is there for the next.
 *
 * Instance policy comes from the host when it passes `policy`: that instance
 * then reads none of VIPPS_ENABLE_WRITES, VIPPS_DISABLED_TOOLS,
 * VIPPS_AUDIT_LOG or VIPPS_ALLOW_CUSTOM_BASE_URL. Limits (timeouts, retries)
 * are still read from the environment and apply to every instance.
 *
 * What no policy can turn on: a request outside the client's fixed list
 * (src/vipps/client.ts, ALLOWED_REQUESTS). There is no tool that creates an
 * agreement, or changes merchant or sales unit settings or the keys.
 */

export type { AuditSink, InstancePolicy } from './vipps/policy.js';
export type { VippsEnvironment, VippsKeyType } from './vipps/client.js';
export type {
  ConnectionFailureOutcome,
  VippsChangeAction,
  VippsChangeRecord,
  VippsChangeSpec,
  VippsLogField,
  VippsLogFieldType,
} from './tools/vipps.js';
export type { PaymentEvent, Webhook, WebhookRegistration } from './vipps/webhooks.js';
export type { LedgerOwnerCount, LedgerOwners } from './vipps/owner-binding.js';
/** The ePayment events a host can register its address for (registerPaymentEvents). */
export const VIPPS_PAYMENT_EVENTS: readonly PaymentEvent[] = Object.freeze([...PAYMENT_EVENTS]);

export type GatewayRiskLevel = 'read' | 'write' | 'destructive';
export type GatewayJsonValue = string | number | boolean | null | GatewayJsonValue[] | { [key: string]: GatewayJsonValue };
export type GatewayJsonObject = { [key: string]: GatewayJsonValue };

export interface GatewayToolDefinition {
  name: string;
  title: string;
  description: string;
  riskLevel: GatewayRiskLevel;
  enabledByDefault: boolean;
  inputSchema: GatewayJsonObject;
  /**
   * The fixed form of the tool's answer (MCP outputSchema), as JSON Schema with an object root, on the tools whose
   * answer the server composes itself (sales_by_day). A successful call returns its data as `structuredContent` in
   * this form, and its text is the same JSON. Absent on the tools that pass Vipps MobilePay's records on.
   */
  outputSchema?: GatewayJsonObject;
}

/**
 * Metadata about a failed call, on an error result whose cause is known: the request's method and path template, the
 * HTTP status the upstream API answered with, the vendor's own request id when a response header gives one as a UUID
 * or hex id, and Vipps MobilePay's error code and trace id from the body in their fixed forms. For a host that logs
 * and counts failures without reading their text. Never the response body, the vendor's message, an id or query value
 * from the path, or the input.
 */
export type GatewayFailure = FailureMetadata;

export interface GatewayToolResult {
  content: Array<{ type: 'text'; text: string }>;
  /**
   * The data of a successful call. One error result has it too: a connection check with accounting keys that did
   * not end in a working connection gives `{ connected: false, outcome }` (see ConnectionFailureOutcome).
   */
  structuredContent?: GatewayJsonValue;
  isError?: boolean;
  /** On an error result from the upstream API only: method, path template, status, ids and error code (see GatewayFailure). */
  failure?: GatewayFailure;
}

export type GatewayCallContext = CallContext;

/** Deeply read-only JSON, as found in the frozen tool catalog. */
export type GatewayReadonlyJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly GatewayReadonlyJsonValue[]
  | { readonly [key: string]: GatewayReadonlyJsonValue };

/** One upstream request a tool may make (method and path template relative to the base URL). */
export type GatewayUpstreamOperation = Readonly<UpstreamOperation>;

/** A tool catalog entry: the gateway definition plus the upstream requests the tool may make. */
export interface GatewayToolCatalogEntry {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly riskLevel: GatewayRiskLevel;
  readonly enabledByDefault: boolean;
  readonly inputSchema: { readonly [key: string]: GatewayReadonlyJsonValue };
  /** The fixed form of the tool's answer, when it has one (see GatewayToolDefinition.outputSchema). */
  readonly outputSchema?: { readonly [key: string]: GatewayReadonlyJsonValue };
  readonly upstream: readonly GatewayUpstreamOperation[];
  /** True when the tool can read more than its name says. False for every tool here. */
  readonly broad: boolean;
  /**
   * The key types the tool works with. The list of sales units needs the merchant's own keys; the Report tools
   * work with those and with accounting keys, the Sales tools with accounting keys only, and with accounting keys
   * no other tool works.
   */
  readonly keyTypes: readonly VippsKeyType[];
  /**
   * The environments the tool works in. The two sales unit tools work in
   * production only: Vipps MobilePay has no Management API in the test
   * environment.
   */
  readonly environments: readonly VippsEnvironment[];
  /**
   * Vipps MobilePay addition: true for every write tool. A capture, refund,
   * cancellation or new Recurring charge moves or releases money, a payment
   * request reaches a customer, and a change or stop of an agreement changes
   * what the customer has agreed to: a host should have a person confirm
   * each call before it runs. `change.movesMoney` tells the kinds apart.
   */
  readonly requiresConfirmation: boolean;
  /**
   * Write tools only: what the change does, for a host that logs a change
   * before it is sent. `logFields` are the input fields that identify it,
   * each with the one type its value must have (amounts in minor units, ISO
   * currency codes, flags and the delivery of a payment request in clear;
   * references, agreement and charge ids and idempotency keys only as
   * pseudonyms; never names, phone numbers or free text).
   * `resolveVippsChange` returns their values.
   */
  readonly change?: VippsChangeSpec;
}

export interface VippsGatewayOptions
  extends Omit<VippsClientOptions, 'clientId' | 'clientSecret' | 'subscriptionKey' | 'merchantSerialNumber' | 'environment' | 'credentialEnv'> {
  /** client_id of this instance. Required; never read from the environment. */
  clientId: string;
  /** client_secret of this instance. Required; never read from the environment. */
  clientSecret: string;
  /** Ocp-Apim-Subscription-Key of this instance. Required; never read from the environment. */
  subscriptionKey: string;
  /** Merchant-Serial-Number of the merchant's sales unit (4-10 digits). Required. */
  merchantSerialNumber: string;
  /** test or production. Required: an instance never guesses the environment. */
  environment: VippsEnvironment;
  /**
   * merchant (default): the sales unit's own keys. partner: a partner's keys
   * used for this merchant's MSN; production only, and without the Report
   * API tools (Vipps MobilePay does not accept partner keys there). For
   * accounting keys use VippsAccountingGatewayOptions: with them a
   * subscriptionKey or a merchantSerialNumber is refused.
   */
  keyType?: VippsKeyType;
  /**
   * Instance policy from the host: enableWrites, disabledTools,
   * allowedTools and audit. When given, the instance reads no policy or
   * audit variables from the environment. A host serving several merchants
   * should always pass it.
   */
  policy?: InstancePolicy;
}

/**
 * The options of an instance with an accounting partner's keys: a client id
 * and a client secret, and nothing else. There is no subscription key and no
 * Merchant-Serial-Number, and giving one is refused; the keys work in
 * production only. Every call to such an instance must carry
 * `context.owner`.
 */
export interface VippsAccountingGatewayOptions
  extends Omit<VippsGatewayOptions, 'subscriptionKey' | 'merchantSerialNumber' | 'environment' | 'keyType'> {
  keyType: 'accounting';
  /** Accounting keys exist in production only. */
  environment: 'production';
  subscriptionKey?: undefined;
  merchantSerialNumber?: undefined;
}

/** What a write tool call will change, resolved from its input before anything is sent. */
export interface VippsChange {
  readonly tool: string;
  readonly action: VippsChangeAction;
  readonly record: VippsChangeRecord;
  /** Whether the call itself moves or releases money (false for a new payment request and a change or stop of an agreement). */
  readonly movesMoney: boolean;
  /**
   * The values of the tool's `logFields` that are present and have their
   * field's type. A value of the wrong type is left out, so a name or a free
   * text can never reach the values.
   */
  readonly values: Readonly<Record<string, string | number | boolean>>;
}

export type VippsChangeResolution =
  | { readonly ok: true; readonly change: VippsChange }
  | { readonly ok: false; readonly reason: string };

/**
 * JSON Schema for a gateway tool, derived from the tool's zod schema.
 * `format` is dropped: validators such as Ajv reject unknown formats in
 * strict mode unless format plugins are installed, and zod already checks
 * these values when the call runs. A numeric bound of six digits or more
 * (the amount limit, or the safe-integer limit zod adds to an integer) is
 * dropped too, for the same reason zod still checks it: every text in the
 * tool list is compared with the keys, and a run of six digits is a piece a
 * hex key can hold (test/fixed-corpus.test.ts).
 */
function toGatewayJsonSchema(tool: ToolDefinition): GatewayJsonObject {
  return jsonSchemaOf(tool.inputSchema, 'input');
}

function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output'): GatewayJsonObject {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    override: ctx => {
      const node = ctx.jsonSchema as Record<string, unknown>;
      delete node.format;
      for (const bound of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
        if (typeof node[bound] === 'number' && Math.abs(node[bound]) >= 100_000) delete node[bound];
      }
    },
  }) as Record<string, unknown>;
  return json as GatewayJsonObject;
}

function stripPrefix(name: string): string {
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name;
}

function riskLevel(tool: ToolDefinition): GatewayRiskLevel {
  return tool.annotations.readOnlyHint ? 'read' : tool.annotations.destructiveHint ? 'destructive' : 'write';
}

function toGatewayDefinition(tool: ToolDefinition): GatewayToolDefinition {
  return {
    name: stripPrefix(tool.name),
    title: tool.title,
    description: tool.description,
    riskLevel: riskLevel(tool),
    enabledByDefault: tool.annotations.readOnlyHint,
    inputSchema: toGatewayJsonSchema(tool),
    ...(tool.outputSchema ? { outputSchema: jsonSchemaOf(tool.outputSchema, 'output') } : {}),
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

/** All tools, as gateway definitions (names without the prefix). */
export const vippsGatewayTools: GatewayToolDefinition[] = VIPPS_TOOLS.map(toGatewayDefinition);

/**
 * The tool catalog: every tool with its gateway definition, the upstream
 * requests it may make, the key types it works with, whether it needs a
 * person's confirmation, and (write tools) what it changes. Generated from
 * the same tool table as the MCP server, and deeply frozen.
 */
export const vippsToolCatalog: readonly GatewayToolCatalogEntry[] = deepFreeze(
  VIPPS_TOOLS.map(tool => ({
    ...toGatewayDefinition(tool),
    upstream: tool.upstream.map(operation => ({ ...operation })),
    broad: tool.broad === true,
    keyTypes: [...tool.keyTypes],
    environments: [...(tool.environments ?? (['test', 'production'] as const))],
    requiresConfirmation: tool.change !== undefined,
    ...(tool.change
      ? { change: { ...tool.change, logFields: tool.change.logFields.map(field => ({ ...field })) } }
      : {}),
  })),
);

function toolByGatewayName(toolName: unknown): ToolDefinition | undefined {
  const name = typeof toolName === 'string' ? toolName.trim() : '';
  return name ? findTool(`${TOOL_PREFIX}${stripPrefix(name)}`) : undefined;
}

/**
 * Resolves what a write tool call will change, for a host that logs the
 * change (and asks a person to confirm it) before the call runs: the action,
 * the record kind, whether the call itself moves money and the values of the
 * tool's `logFields` that are present and well-formed. Identifiers the
 * caller chose (reference, agreement and
 * charge id, idempotency key) come back only as pseudonyms: HMAC-SHA-256 with
 * `options.pseudonymKey` when the host gives one (recommended: a reference
 * such as an order number is easy to guess from a plain hash), otherwise
 * SHA-256; 16 hex characters with an `hmac:` or `sha256:` prefix. Amounts,
 * currency and flags are in clear. Refuses read tools, unknown tools and
 * invalid input, as callTool does.
 */
export function resolveVippsChange(
  toolName: string,
  input: GatewayJsonObject = {},
  options: { pseudonymKey?: string | Uint8Array } = {},
): VippsChangeResolution {
  const tool = toolByGatewayName(toolName);
  if (!tool) return { ok: false, reason: 'Unsupported Vipps MobilePay gateway tool.' };
  if (!tool.change) return { ok: false, reason: `${stripPrefix(tool.name)} is not a write tool.` };
  const parsed = tool.inputSchema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, reason: `Invalid input for ${stripPrefix(tool.name)}.` };
  const data = parsed.data as Record<string, unknown>;
  const values: Record<string, string | number | boolean> = {};
  for (const field of tool.change.logFields) {
    const value = logFieldValue(field.type, data[field.name], options.pseudonymKey);
    if (value !== undefined) values[field.name] = value;
  }
  return {
    ok: true,
    change: Object.freeze({
      tool: stripPrefix(tool.name),
      action: tool.change.action,
      record: tool.change.record,
      movesMoney: tool.change.movesMoney,
      values: Object.freeze(values),
    }),
  };
}

const SECRET_OPTIONS = ['clientId', 'clientSecret', 'subscriptionKey'] as const;
type SecretOption = (typeof SECRET_OPTIONS)[number];
/** Accounting keys have no subscription key. */
const ACCOUNTING_SECRET_OPTIONS = ['clientId', 'clientSecret'] as const;

function requiredSecret(options: Partial<VippsGatewayOptions> | undefined, name: SecretOption): string {
  const value: unknown = options?.[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(
      `createVippsMobilePayGateway requires options.${name}. A gateway inside a host does not read credentials from the environment.`,
    );
  }
  // Key admission (src/key-admission.ts): printable ASCII of 16 characters or more, sharing no piece with any text of
  // ours. Checked before anything is built from the key; the refusal is a fixed text that holds no piece of it.
  if (!admitsKey(value.trim())) {
    throw new ConfigError(keyRefusedText(value.trim()));
  }
  return value.trim();
}

/**
 * Create one gateway instance for one merchant. clientId, clientSecret,
 * subscriptionKey, merchantSerialNumber and environment are required and are
 * the only credentials the instance uses; a missing value fails here.
 *
 * With `keyType: 'accounting'` the instance is an accounting partner's:
 * clientId, clientSecret and `environment: 'production'` are required, and a
 * subscription key or a Merchant-Serial-Number is refused.
 */
export function createVippsMobilePayGateway(options: VippsGatewayOptions | VippsAccountingGatewayOptions) {
  const given = options as Partial<VippsGatewayOptions> | undefined;
  const accounting = (given as { keyType?: unknown } | undefined)?.keyType === 'accounting';
  const required: readonly SecretOption[] = accounting ? ACCOUNTING_SECRET_OPTIONS : SECRET_OPTIONS;
  // What the host gave, admitted or not: every error is masked against it.
  const secrets = SECRET_OPTIONS.flatMap(name => {
    const value: unknown = given?.[name];
    return typeof value === 'string' ? [value, value.trim()] : [];
  });
  let guard: SecretRedactor | undefined;
  try {
    if (accounting && (given?.subscriptionKey !== undefined || given?.merchantSerialNumber !== undefined)) {
      throw new ConfigError(
        'Accounting keys are a client id and a client secret only: give no subscriptionKey and no merchantSerialNumber with them.',
      );
    }
    const admitted = Object.fromEntries(required.map(name => [name, requiredSecret(given, name)])) as Partial<Record<SecretOption, string>>;
    guard = new SecretRedactor();
    for (const name of required) guard.addSecret(admitted[name]);
    if (accounting) {
      // The two keys are also sent joined, as HTTP Basic credentials: that form is a secret of the instance too. Its
      // beginning is base64 of the client id, so it is matched whole only (addDerived).
      guard.addDerived(Buffer.from(`${admitted.clientId}:${admitted.clientSecret}`, 'utf8').toString('base64'));
    }
    // Our own fixed texts, the tool list and a construction error are checked by piece (forRecords): none of them
    // holds text from a caller or from the system.
    // The fixed outputs of the sink check (src/fallbacks.ts) must hold no piece of a key.
    if (leaksSecret(fixedOutputs(), guard.forRecords)) {
      throw new ConfigError(keyRefusedText(''));
    }
    const gateway = buildGateway(options as VippsGatewayOptions, admitted, accounting);
    // The tool list leaves the gateway as it is: a key that shares a piece with it is refused.
    if (leaksSecret(gateway.tools, guard.forRecords)) {
      throw new ConfigError(keyRefusedText(''));
    }
    return gateway;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    let message = raw;
    if (guard) {
      message = guard.forRecords.redact(raw);
      if (leaksSecret(message, guard.forRecords)) message = keyRefusedText('');
    }
    // A fresh error in final form: no cause, a stack without frames, and name, message and stack masked against
    // every key given. Then the sink check on the finished object.
    const final = sealedError(error instanceof ConfigError ? new ConfigError(message) : new Error(message), ...secrets);
    if (guard && leaksSecret(final, guard.forRecords)) {
      throw sealedError(new ConfigError(keyRefusedText('')), ...secrets);
    }
    throw final;
  }
}

function buildGateway(options: VippsGatewayOptions, secrets: Partial<Record<SecretOption, string>>, accounting: boolean) {
  const {
    policy: hostPolicy,
    clientId: _clientId,
    clientSecret: _clientSecret,
    subscriptionKey: _subscriptionKey,
    merchantSerialNumber,
    environment,
    keyType: _keyType,
    ...clientOptions
  } = options;
  if (environment !== 'test' && environment !== 'production') {
    throw new ConfigError('createVippsMobilePayGateway requires options.environment: "test" or "production".');
  }
  if (accounting && environment !== 'production') {
    throw new ConfigError('Accounting keys work only in the production environment: options.environment must be "production".');
  }
  if (!accounting && (typeof merchantSerialNumber !== 'string' || !/^\d{4,10}$/.test(merchantSerialNumber))) {
    throw new ConfigError('createVippsMobilePayGateway requires options.merchantSerialNumber: 4 to 10 digits.');
  }
  const policy = hostPolicy === undefined ? undefined : resolveInstancePolicy(hostPolicy, VIPPS_TOOLS.map(tool => tool.name));
  if (policy === undefined) {
    // In a scope of its own: a gateway created from inside another instance's call validates against the
    // environment, never against that instance's policy.
    runInCallScope({}, () => validateStartupConfig());
  }
  const client = new VippsMobilePayClient({
    ...clientOptions,
    ...secrets,
    // The key type as the host gave it; an unknown one is refused by the client.
    ...(accounting ? { keyType: 'accounting' as const } : { keyType: options.keyType ?? 'merchant', merchantSerialNumber }),
    environment,
    credentialEnv: {},
    // Under a host's policy nothing is read from the environment, this switch included.
    ...(policy ? { allowCustomBaseUrl: clientOptions.allowCustomBaseUrl ?? false } : {}),
  });
  const redactor: SecretRedactor = client.redactor;
  const underPolicy = <T>(work: () => T): T => runInCallScope(policy ? { policy, redactor } : { redactor }, work);
  /**
   * Set when a registration answer could not be masked in full (seen() was told it is incomplete, or masking itself
   * threw): from then on this instance gives nothing more on, neither a host value nor a tool result, since what it
   * would give could carry a secret it does not know. A new instance (new keys from the host) starts clean.
   */
  let withholdAll = false;
  /** The registration secrets this instance has given on: the same one again is a repeat, not a leak. */
  const givenSigningValues = new Set<string>();
  /**
   * What a host function returns, as a tool result is returned: with this instance's secrets redacted everywhere, then
   * the sink check. A value that still holds a whole secret is withheld whole, as a failure in our own words. A value
   * that only shares some characters with a secret is the system's data and is given on as it came.
   */
  const guarded = <T>(value: T): T => {
    if (withholdAll) throw new Error(HOST_ANSWER_WITHHELD);
    if (value === undefined) return value;
    const final = JSON.parse(JSON.stringify(redactDeep(redactDeep(value, redactor), redactor))) as T;
    if (leaksSecret(final, redactor)) throw new Error(HOST_ANSWER_WITHHELD);
    return final;
  };
  /**
   * Every host function goes through here: its value through `guarded`, its failure as our own text, redacted, without
   * the cause. Nothing a host function returns or throws skips either.
   */
  const hostCall = async <T>(work: () => Promise<T>, after?: (value: T) => void, guard = true): Promise<T> => {
    try {
      const raw = await underPolicy(work);
      const value = guard ? guarded(raw) : raw;
      after?.(value);
      return value;
    } catch (error) {
      // Once the instance withholds everything, its failures say nothing but that.
      throw sealedError(new Error(withholdAll ? HOST_ANSWER_WITHHELD : formatUnknownError(error, redactor)));
    }
  };

  return {
    /** Tools offered on this instance: not disabled or outside allowedTools, and usable with its keys. */
    tools: underPolicy(() =>
      enabledTools(client.keyType, client.environment).map(toGatewayDefinition),
    ),
    /** The environment and key type of this instance. */
    environment: client.environment,
    keyType: client.keyType,
    /**
     * Host only, never a tool: register `address` (https, the host's own) for this sales unit's ePayment `events`.
     * Returns the registration's id and the secret that signs every event sent there; the secret is given only here, only
     * when it does not hold a whole secret the instance already knows (or is exactly an earlier registration's), and
     * the instance masks it from the moment the answer arrives, also when the answer is then refused. Registering the same address and set of events again sends the same operation
     * key (Vipps MobilePay does not document it for this API).
     */
    registerPaymentEvents(address: string, events: readonly PaymentEvent[]): Promise<WebhookRegistration> {
      // The secret is the one value given on unmasked, because it is what the host asked for, and only when it does not
      // hold a whole secret of this instance (it would be an echo of the key); one that only shares some characters with
      // a key is the system's value and goes on as it came. The same
      // secret as an earlier registration of this instance is a repeat and goes on. It is masked from here on, before
      // the rest of the answer is checked, so an id that holds it is withheld too; and from then on everywhere: every
      // later error, failure metadata, result, host value and audit record.
      return hostCall(async () => {
        // Whether the value may be given on is decided against every secret the instance knows (its keys, the access
        // tokens it has had, the registration secrets before this one), before the value itself is added; then every
        // text in the field is masked from here on, whatever becomes of the answer. The one exception is the exact value
        // of an earlier registration of this instance: a repeat.
        let mayGiveOn = false;
        const registration = await underPolicy(() =>
          registerPaymentEvents(client, address, events, signing => {
            try {
              if (signing.incomplete) withholdAll = true;
              const value = signing.value;
              mayGiveOn = value !== undefined && (givenSigningValues.has(value) || !redactor.matches(value));
              for (const text of signing.texts) redactor.addSecret(text);
            } catch (error) {
              // Masking that did not finish: nothing more leaves this instance.
              withholdAll = true;
              mayGiveOn = false;
              throw error;
            }
          }),
        );
        if (withholdAll) throw new Error(HOST_ANSWER_WITHHELD);
        if (!mayGiveOn) throw new Error(HOST_ANSWER_WITHHELD);
        givenSigningValues.add(registration.secret);
        // The rest of the answer, the id, as any other value the instance returns: one that holds a whole secret (by the
        // redactor, as for a tool result, the registration's own secret included) is withheld.
        const { id } = guarded({ id: registration.id });
        if (id !== registration.id || redactor.matches(registration.id)) throw new Error(HOST_ANSWER_WITHHELD);
        return { id, secret: registration.secret };
      }, undefined, false);
    },
    /**
     * Host only, never a tool, and accounting keys only: which organisations have given the accounting partner access,
     * by the owner each ledger names, with the number of their ledgers and sales units. For the host's operator, to see
     * that an access has arrived and whose it is. Nothing else of a ledger is returned (no ids, names or accounts), and
     * nothing is bound to an organisation: never give it to a customer or to an AI.
     */
    ledgerOwners(): Promise<LedgerOwners> {
      return hostCall(async () => {
        if (client.keyType !== 'accounting') throw new Error('ledgerOwners works with accounting keys only.');
        return readLedgerOwners(client);
      });
    },
    /** Host only, never a tool: the registrations of this sales unit, as id, address and events (no secret). */
    listWebhooks(): Promise<Webhook[]> {
      return hostCall(() => listWebhooks(client));
    },
    /** Host only, never a tool: remove one registration by its id. */
    removeWebhook(id: string): Promise<void> {
      return hostCall(async () => {
        if (withholdAll) throw new Error(HOST_ANSWER_WITHHELD);
        await removeWebhook(client, id);
      });
    },
    callTool(toolName: string, input: GatewayJsonObject = {}, context?: GatewayCallContext): Promise<GatewayToolResult> {
      // The whole result, text and data (keys included, numbers by their string form), with this instance's secrets
      // redacted, then the sink check: a result that still holds a whole key anywhere is withheld whole. Only a whole
      // secret (as it is, URL-encoded, JSON-escaped or base64) is matched here, never a piece of one: the system's data
      // is passed on as it came, and a text that only shares some characters with a key is ordinary data. Pieces are
      // redacted in audit records only (SecretRedactor.forRecords).
      return underPolicy(() =>
        runCall(toolName, input, context).then(result => {
          if (withholdAll) return withheldResult();
          const final = withFailureInForm(
            JSON.parse(JSON.stringify(redactDeep(redactDeep(result, redactor), redactor))) as GatewayToolResult,
          );
          return leaksSecret(final, redactor) ? withheldResult() : final;
        }),
      );
    },
  };

  async function runCall(
    toolName: string,
    input: GatewayJsonObject,
    context: GatewayCallContext | undefined,
  ): Promise<GatewayToolResult> {
    try {
      const tool = toolByGatewayName(toolName);
      if (!tool) {
        // Redacted before it is cut short: a cut key would no longer match the redactor.
        const reason = `Unsupported Vipps MobilePay gateway tool: ${redactor.redact(String(toolName)).slice(0, 100)}`;
        await auditRejectedCall(undefined, input, 'unsupported tool', context);
        return errorResult(redactor.redact(reason));
      }
      const parsed = tool.inputSchema.safeParse(input ?? {});
      if (!parsed.success) {
        const reason = `Invalid input for ${stripPrefix(tool.name)}: ${z.prettifyError(parsed.error)}`;
        await auditRejectedCall(tool, input, 'invalid input', context);
        return errorResult(redactor.redact(reason));
      }
      const data = await executeTool(tool, client, parsed.data as Record<string, unknown>, context ?? undefined);
      // A tool with a fixed form: the text is the JSON of the data, so a client that reads only the text has it all.
      if (tool.outputSchema) return jsonResult(compactJson(data), data);
      // What the answer lacks and why goes into the text too, not only into the data: a reader of the text alone
      // must not take a part for the whole.
      const note = tool.resultNote?.(data);
      const said = note ? `${tool.summary} ${note}` : tool.summary;
      const text = tool.returnsUpstreamContent ? `${said} ${UNTRUSTED_CONTENT_NOTE}` : said;
      return jsonResult(text, data);
    } catch (error) {
      const result = errorResult(formatUnknownError(error, redactor), failureMetadata(error));
      // A connection check with accounting keys says in data, too, what it ended in.
      return client.keyType === 'accounting' && toolByGatewayName(toolName)?.name === CONNECTION_CHECK
        ? { ...result, structuredContent: { connected: false, outcome: connectionFailureOutcome(error) satisfies ConnectionFailureOutcome } }
        : result;
    }
  }
}

/** A host function's value that held a whole secret after redaction: withheld whole. */
const HOST_ANSWER_WITHHELD = 'The answer from Vipps MobilePay was withheld: it held a key of this instance.';

/** The connection check: with accounting keys its failures carry an outcome in their data. */
const CONNECTION_CHECK = `${TOOL_PREFIX}check_connection`;

/** One gateway instance, as returned by createVippsMobilePayGateway. */
export type VippsMobilePayGateway = ReturnType<typeof createVippsMobilePayGateway>;

function jsonResult(text: string, structuredContent: unknown): GatewayToolResult {
  return {
    content: [{ type: 'text', text }],
    structuredContent: (structuredContent ?? null) as GatewayJsonValue,
  };
}

function errorResult(text: string, failure?: GatewayFailure): GatewayToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text }],
    ...(failure ? { failure } : {}),
  };
}

/**
 * The failure metadata as it must be after redaction: on an error result only, a status of 100-599 and a request id
 * still in the form of one (redaction can have changed it). Anything else is dropped, never passed on.
 */
function withFailureInForm(result: GatewayToolResult): GatewayToolResult {
  const { failure, ...rest } = result;
  if (!result.isError) return rest;
  const inForm = failureInForm(failure);
  return inForm === undefined ? rest : { ...rest, failure: inForm };
}
