// What goes back to the caller is matched against whole secrets only (docs/security.md, "Threat model"). The system's data is
// passed on as it came: a text that only shares some characters with a key, the access token or a registration secret
// is ordinary data, so nothing in it is replaced and nothing is withheld, and the answer is the same whatever the keys
// of the instance. The whole secret, in each of its forms (as it is, URL-encoded, JSON-escaped, base64), is still
// removed, and audit records still have every piece of a key redacted. A value derived from a key and something that is
// not secret (the Basic credential of accounting keys, base64 of `key:`) is matched whole only, in records too.
import { describe, expect, it } from 'vitest';
import { FRAGMENT_LENGTH, redactDeep, SecretRedactor } from '../src/errors.js';
import { fakeKey, gateway, KEYS, makeClient, payment, stubFetch, TOKEN } from './helpers.js';

const REFERENCE = 'fjord-order-10042';
const PAYMENT = `GET /epayment/v1/payments/${REFERENCE}`;
const EVENTS = `GET /epayment/v1/payments/${REFERENCE}/events`;
const MARKER = '‹redacted›';
/** Other made-up keys, for a second instance. */
const OTHER_KEYS = {
  clientId: fakeKey('elvebakeriet-id', 36),
  clientSecret: fakeKey('elvebakeriet-secret', 34),
  subscriptionKey: fakeKey('elvebakeriet-subscription', 32),
} as const;
const SECRETS = { clientId: KEYS.clientId, clientSecret: KEYS.clientSecret, subscriptionKey: KEYS.subscriptionKey, accessToken: TOKEN };

/** Every piece of FRAGMENT_LENGTH characters of a value. */
function pieces(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + FRAGMENT_LENGTH <= value.length; i += 1) out.push(value.slice(i, i + FRAGMENT_LENGTH));
  return out;
}

/** The parts of a secret that are not the whole of it: 6 and 12 characters, and all but one character at each end. */
const partsOf = (secret: string) => [secret.slice(0, 6), secret.slice(5, 17), secret.slice(0, -1), secret.slice(1)];

function readPayment(texts: { reference: string; pspReference: string }, keys: Record<string, string> = {}, records?: unknown[]) {
  return gateway(
    { [PAYMENT]: { body: payment(texts) }, [EVENTS]: { body: [] } },
    { ...keys, ...(records ? { policy: { audit: record => void records.push(record) } } : {}) },
  ).gw.callTool('get_payment', { reference: REFERENCE });
}

describe('an answer that holds a piece of a secret', () => {
  it('is passed on unchanged, for every secret of the instance', async () => {
    for (const [name, secret] of Object.entries(SECRETS)) {
      for (const part of partsOf(secret)) {
        const texts = { reference: `ref ${part} end`, pspReference: part };
        const result = await readPayment(texts);
        expect(result.isError, `${name}: ${part}`).toBeFalsy();
        expect(result.structuredContent, `${name}: ${part}`).toMatchObject({ payment: texts });
        expect(JSON.stringify(result), `${name}: ${part}`).toContain(JSON.stringify(part));
        expect(JSON.stringify(result), `${name}: ${part}`).not.toContain(MARKER);
      }
    }
  });

  it('is the same answer whatever the keys of the instance', async () => {
    // Many short values that share five characters with the client secret; one of them shares six.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const values = [...alphabet].map(next => `${KEYS.clientSecret.slice(10, 15)}${next}`);
    const texts = { reference: values.join(' '), pspReference: KEYS.clientSecret.slice(0, -1) };
    const result = await readPayment(texts);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ payment: texts });
    expect(result).toEqual(await readPayment(texts, OTHER_KEYS));
  });

  it('is not changed in an error text either: an unknown tool and an unknown field are named as they came', async () => {
    const piece = KEYS.clientSecret.slice(8, 20);
    for (const call of [
      (gw: ReturnType<typeof gateway>['gw']) => gw.callTool(`get_payment_${piece}`, {}),
      (gw: ReturnType<typeof gateway>['gw']) => gw.callTool('get_payment', { reference: REFERENCE, [piece]: 1 }),
    ]) {
      const result = await call(gateway().gw);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(MARKER);
      expect(result).toEqual(await call(gateway({}, OTHER_KEYS).gw));
    }
  });
});

describe('the whole secret', () => {
  it('is still removed in each of its forms, for every secret of the instance', async () => {
    for (const [name, secret] of Object.entries(SECRETS)) {
      const forms = [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];
      if (name !== 'accessToken') forms.push(Buffer.from(secret).toString('base64').replace(/=+$/, ''));
      for (const form of forms) {
        const result = await readPayment({ reference: `ref ${form} end`, pspReference: form });
        expect(JSON.stringify(result), `${name}: ${form}`).not.toContain(form);
      }
    }
  });

  it('is still removed from an error text', async () => {
    const result = await gateway().gw.callTool(`get_payment ${KEYS.clientSecret}`, {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(MARKER);
    expect(JSON.stringify(result)).not.toContain(KEYS.clientSecret);
  });
});

describe('a registration secret', () => {
  const ADDRESS = 'https://events.example.com/fjordbakeriet';
  const SIGNING = 'whsig_QmvZrLpTxKwYbN-Ht5Ld8';

  it('is removed whole from every later answer, and a piece of it is passed on as it came', async () => {
    let texts = { reference: 'fjord-order-10042', pspReference: '1234567890' };
    const { gw } = gateway({
      'POST /webhooks/v1/webhooks': { body: { id: 'reg-fjord-one', secret: SIGNING } },
      [PAYMENT]: () => ({ body: payment(texts) }),
      [EVENTS]: { body: [] },
    });
    expect(await gw.registerPaymentEvents(ADDRESS, ['epayments.payment.captured.v1'])).toEqual({ id: 'reg-fjord-one', secret: SIGNING });
    for (const part of partsOf(SIGNING)) {
      texts = { reference: `ref ${part} end`, pspReference: part };
      const result = await gw.callTool('get_payment', { reference: REFERENCE });
      expect(result.isError, part).toBeFalsy();
      expect(result.structuredContent, part).toMatchObject({ payment: texts });
    }
    texts = { reference: `ref ${SIGNING} end`, pspReference: SIGNING };
    expect(JSON.stringify(await gw.callTool('get_payment', { reference: REFERENCE }))).not.toContain(SIGNING);
  });
});

describe('audit records', () => {
  it('still have every piece of a key redacted: they never go back to the caller', async () => {
    const records: unknown[] = [];
    const piece = KEYS.clientSecret.slice(10, 20);
    const { gw } = gateway({ [PAYMENT]: { body: payment() }, [EVENTS]: { body: [] } }, { policy: { audit: record => void records.push(record) } });
    await gw.callTool('get_payment', { reference: REFERENCE }, { caller: `person ${piece}`, requestId: 'r1' });
    await gw.callTool(`get_payment_${piece}`, {}, { caller: 'person-1', requestId: 'r2' });
    expect(records.length).toBeGreaterThan(2);
    const written = JSON.stringify(records);
    expect(written).not.toContain(piece);
  });
});

describe('SecretRedactor', () => {
  const KEY = 'Zq7pX2vK9mWb4TnR8yLc3HdJ6fGs1QeU'; // gitleaks:allow

  it('matches and redacts whole secrets only; forRecords also takes every piece', () => {
    const redactor = new SecretRedactor().addSecret(KEY);
    const piece = KEY.slice(0, 12);
    expect(redactor.matches(piece)).toBe(false);
    expect(redactor.redact(`a ${piece} b`)).toBe(`a ${piece} b`);
    expect(redactDeep({ [piece]: [piece] }, redactor)).toEqual({ [piece]: [piece] });
    expect(redactor.matches(`a ${KEY} b`)).toBe(true);
    expect(redactor.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);

    expect(redactor.forRecords.matches(piece)).toBe(true);
    expect(redactor.forRecords.redact(`a ${piece} b`)).toBe(`a ${MARKER} b`);
    expect(redactor.forRecords.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);
    expect(redactDeep({ [piece]: [piece] }, redactor.forRecords)).toEqual({ [MARKER]: [MARKER] });
  });

  it('matches the base64 forms of a key whole; in records a piece of base64 of the key alone, never of `key:`', () => {
    const redactor = new SecretRedactor().addSecret(KEY);
    const alone = Buffer.from(KEY).toString('base64').replace(/=+$/, '');
    const withColon = Buffer.from(`${KEY}:`).toString('base64').replace(/=+$/, '');
    for (const form of [alone, alone.replace(/\+/g, '-').replace(/\//g, '_'), withColon]) {
      expect(redactor.matches(`a ${form} b`), form).toBe(true);
      expect(redactor.redact(`a ${form} b`), form).not.toContain(form);
    }
    expect(redactor.matches(alone.slice(0, 12))).toBe(false);
    expect(redactor.forRecords.matches(alone.slice(4, 16))).toBe(true);
    // The end of base64 of `key:` encodes the known colon: none of its own pieces is looked for, in records either.
    const tail = withColon.slice(-6);
    expect(alone).not.toContain(tail);
    expect(redactor.matches(tail)).toBe(false);
    expect(redactor.forRecords.matches(tail)).toBe(false);
  });

  it('matches an access token whole only, in records too', () => {
    const redactor = new SecretRedactor().addExactSecret(TOKEN);
    expect(redactor.matches(`a ${TOKEN} b`)).toBe(true);
    for (const view of [redactor, redactor.forRecords]) {
      expect(view.matches(TOKEN.slice(2, 20))).toBe(false);
      expect(view.redact(`a ${TOKEN.slice(2, 20)} b`)).toBe(`a ${TOKEN.slice(2, 20)} b`);
    }
  });

  it('replaces the longer of two secrets first, so one that contains another is removed whole', () => {
    const redactor = new SecretRedactor().addSecret(KEY.slice(0, 16)).addSecret(KEY);
    expect(redactor.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);
    expect(redactor.redact(`a ${KEY.slice(0, 16)} b`)).toBe(`a ${MARKER} b`);
  });

  it('matches a derived value whole and never by piece, in records either', () => {
    // Base64 of a public id and the secret: its beginning is known to anyone who knows the id.
    const derived = Buffer.from(`public-client-id:${KEY}`).toString('base64');
    const redactor = new SecretRedactor().addSecret(KEY).addDerived(derived);
    expect(redactor.matches(derived)).toBe(true);
    expect(redactor.redact(`Basic ${derived}`)).toBe(`Basic ${MARKER}`);
    for (const view of [redactor, redactor.forRecords]) {
      for (const part of [derived.slice(0, 12), derived.slice(8, 30), derived.slice(-12)]) {
        expect(view.matches(part), part).toBe(false);
        expect(view.redact(`a ${part} b`), part).toBe(`a ${part} b`);
      }
    }
    // The secret itself is still taken by piece in records.
    expect(redactor.forRecords.matches(KEY.slice(0, 8))).toBe(true);
  });
});

describe('the Basic credential of accounting keys', () => {
  // Made-up accounting keys without a repeating pattern, so that only the credential itself can match.
  const ID = 'Kd8Rw3Nz6Tq1Vb5Xm9Lc2Hp7Ga4';
  const SECRET = 'Yf2Js7Pe4Wu9Mh1Ck6Zr3Bn8Qx5'; // gitleaks:allow
  const client = () =>
    makeClient(stubFetch().fetchImpl, {
      clientId: ID,
      clientSecret: SECRET,
      subscriptionKey: undefined,
      merchantSerialNumber: undefined,
      keyType: 'accounting',
      environment: 'production',
    });
  const basic = Buffer.from(`${ID}:${SECRET}`).toString('base64');

  it('is removed whole', () => {
    const { redactor } = client();
    expect(redactor.matches(`x ${basic} y`)).toBe(true);
    expect(redactor.redact(`x ${basic} y`)).not.toContain(basic);
  });

  it('is never matched by a piece of its own, in records either', () => {
    const { redactor } = client();
    // Past the client id: these characters encode the colon and the client secret, shifted by one byte against the
    // base64 of the client secret alone.
    const start = Math.floor(ID.length / 3) * 4 + 4;
    for (const part of [basic.slice(start, start + 12), basic.slice(-12)]) {
      for (const view of [redactor, redactor.forRecords]) {
        expect(view.matches(part), part).toBe(false);
        expect(view.redact(`a ${part} b`), part).toBe(`a ${part} b`);
      }
    }
    expect(pieces(basic).length).toBeGreaterThan(0);
  });
});
