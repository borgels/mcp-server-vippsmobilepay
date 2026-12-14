import { Ajv } from 'ajv';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type GatewayJsonObject, vippsToolCatalog } from '../src/gateway.js';
import { addDays, salesByDay, SALES_MAX_PAGES, todayAt } from '../src/vipps/sales-by-day.js';
import { accountingGateway, apiCalls, connect, gateway, OWNER, texts, type Reply, type Route } from './helpers.js';

const originalEnv = { ...process.env };
beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith('VIPPS_')) delete process.env[name];
});
afterEach(() => {
  process.env = { ...originalEnv };
});

/** A fixed clock: 20 November 2026, midday in Denmark. */
const NOW = () => Date.parse('2026-11-20T11:00:00Z');

const DKK_LEDGER = '302321';
const SECOND_DKK_LEDGER = '302322';
const EUR_LEDGER = '402432';

function entry(overrides: Record<string, unknown> = {}) {
  return {
    pspReference: '3343121302',
    time: '2026-11-18T09:12:00.000000Z',
    ledgerDate: '2026-11-18',
    entryType: 'capture',
    reference: 'fjord-order-10042',
    currency: 'DKK',
    amount: 12_500,
    balanceBefore: 0,
    balanceAfter: 12_500,
    recipientHandle: 'DK:90601',
    ...overrides,
  };
}

const closed = (items: unknown[] = []) => ({ items, hasMore: false, tryLater: false });

/** The funds ledger of every ledger and date: the pages given, or a closed empty day. Every request is answered. */
function funds(pages: Record<string, Array<Record<string, unknown>>>): Route {
  return (url: URL): Reply => {
    const [, , , , ledgerId, , , date] = url.pathname.split('/');
    const list = pages[`${ledgerId} ${date}`] ?? [closed()];
    return { body: list[Number(url.searchParams.get('cursor') ?? '0')] };
  };
}

/** The routes of a merchant instance: the ledger list and the funds ledger of the given ledgers. */
function merchantRoutes(ledgers: Array<{ ledgerId: string; currency: string }>, pages: Record<string, Array<Record<string, unknown>>>) {
  const routes: Record<string, Route> = { 'GET /settlement/v1/ledgers': { body: { cursor: '', items: ledgers } } };
  for (const ledger of ledgers) {
    for (let i = -40; i <= 40; i += 1) {
      routes[`GET /report/v2/ledgers/${ledger.ledgerId}/funds/dates/${addDays('2026-11-20', i)}`] = funds(pages);
    }
  }
  return routes;
}

const outputSchema = () => vippsToolCatalog.find(entry => entry.name === 'sales_by_day')?.outputSchema as object;

function checkForm(data: unknown) {
  const validate = new Ajv({ strict: true }).compile(outputSchema());
  expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
}

describe('sales_by_day: the sums', () => {
  it('counts in the currency with the most sales, in whole minor units, and every day of the period', () => {
    const result = salesByDay(
      [
        { date: '2026-11-18', currency: 'DKK', minor: 1_999 },
        { date: '2026-11-18', currency: 'DKK', minor: 1_999 },
        { date: '2026-11-19', currency: 'DKK', minor: 1_999 },
        { date: '2026-11-19', currency: 'EUR', minor: 5_000 },
        { date: '2026-11-19', currency: null, minor: 100 },
      ],
      { today: '2026-11-20', fromDate: '2026-11-18', toDate: '2026-11-20', complete: true, ledgerCurrencies: ['DKK', 'EUR'] },
    );
    expect(result).toEqual({
      currency: 'DKK',
      asOf: '2026-11-20',
      fromDate: '2026-11-18',
      toDate: '2026-11-20',
      complete: true,
      notInCurrency: 2,
      totals: { amount: 59.97, count: 3 },
      byDay: [
        { date: '2026-11-18', amount: 39.98, count: 2 },
        { date: '2026-11-19', amount: 19.99, count: 1 },
        { date: '2026-11-20', amount: 0, count: 0 },
      ],
    });
    checkForm(result);
  });

  it('breaks a tie in the number of sales by the currency code, whatever the order read', () => {
    const sales = [
      { date: '2026-11-20', currency: 'NOK', minor: 100 },
      { date: '2026-11-20', currency: 'EUR', minor: 900 },
    ];
    const options = { today: '2026-11-20', fromDate: '2026-11-20', toDate: '2026-11-20', complete: true, ledgerCurrencies: [] };
    expect(salesByDay(sales, options).currency).toBe('EUR');
    expect(salesByDay([...sales].reverse(), options).currency).toBe('EUR');
  });

  it('gives the ledgers’ currency, or null, when nothing was sold', () => {
    const options = { today: '2026-11-20', fromDate: '2026-11-20', toDate: '2026-11-20', complete: true };
    const empty = salesByDay([], { ...options, ledgerCurrencies: ['NOK', 'NOK'] });
    expect(empty).toMatchObject({ currency: 'NOK', notInCurrency: 0, totals: { amount: 0, count: 0 }, byDay: [{ date: '2026-11-20', amount: 0, count: 0 }] });
    checkForm(empty);
    expect(salesByDay([], { ...options, ledgerCurrencies: ['NOK', 'DKK'] }).currency).toBeNull();
    const none = salesByDay([], { ...options, ledgerCurrencies: [] });
    expect(none.currency).toBeNull();
    checkForm(none);
  });

  it('takes today in Denmark', () => {
    expect(todayAt(Date.parse('2026-11-20T22:59:00Z'))).toBe('2026-11-20');
    expect(todayAt(Date.parse('2026-11-20T23:01:00Z'))).toBe('2026-11-21');
    expect(todayAt(Date.parse('2026-07-01T22:01:00Z'))).toBe('2026-07-02');
  });
});

describe('sales_by_day: the tool', () => {
  it('is a read in the catalog with a fixed form that refuses extra fields', () => {
    const entry = vippsToolCatalog.find(item => item.name === 'sales_by_day');
    expect(entry).toMatchObject({ riskLevel: 'read', enabledByDefault: true, requiresConfirmation: false, keyTypes: ['merchant', 'accounting'] });
    const schema = entry?.outputSchema as Record<string, unknown>;
    expect(schema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(schema.required).toEqual(['currency', 'asOf', 'fromDate', 'toDate', 'complete', 'notInCurrency', 'totals', 'byDay']);
    const validate = new Ajv({ strict: true }).compile(schema);
    const good = salesByDay([], { today: '2026-11-20', fromDate: '2026-11-20', toDate: '2026-11-20', complete: true, ledgerCurrencies: ['DKK'] });
    expect(validate({ ...good, extra: 1 })).toBe(false);
    expect(validate({ ...good, totals: { ...good.totals, extra: 1 } })).toBe(false);
    expect(validate({ ...good, byDay: [{ ...good.byDay[0], extra: 1 }] })).toBe(false);
  });

  it('sums the captures of every ledger for the last seven days, leaves refunds, fees and payouts out and follows the pages', async () => {
    const { gw, calls } = gateway(
      merchantRoutes(
        [
          { ledgerId: DKK_LEDGER, currency: 'DKK' },
          { ledgerId: SECOND_DKK_LEDGER, currency: 'DKK' },
        ],
        {
          [`${DKK_LEDGER} 2026-11-18`]: [
            { items: [entry(), entry({ entryType: 'refund', amount: -5_000 })], hasMore: true, cursor: '1', tryLater: false },
            closed([entry({ amount: 7_550 }), entry({ entryType: 'fees-retained', amount: -300 })]),
          ],
          [`${SECOND_DKK_LEDGER} 2026-11-18`]: [closed([entry({ amount: 1 })])],
          [`${SECOND_DKK_LEDGER} 2026-11-20`]: [
            { items: [entry({ ledgerDate: '2026-11-20', amount: 10_000 }), entry({ entryType: 'payout-scheduled', amount: -20_000 })], hasMore: false, tryLater: true },
          ],
        },
      ),
      { now: NOW },
    );
    const result = await gw.callTool('sales_by_day', {});
    expect(result.isError, texts(result).join(' ')).toBeUndefined();
    expect(result.structuredContent).toEqual({
      currency: 'DKK',
      asOf: '2026-11-20',
      fromDate: '2026-11-14',
      toDate: '2026-11-20',
      // A date still open counts what is there so far: the answer is not cut short by it.
      complete: true,
      notInCurrency: 0,
      totals: { amount: 300.51, count: 4 },
      byDay: [
        { date: '2026-11-14', amount: 0, count: 0 },
        { date: '2026-11-15', amount: 0, count: 0 },
        { date: '2026-11-16', amount: 0, count: 0 },
        { date: '2026-11-17', amount: 0, count: 0 },
        { date: '2026-11-18', amount: 200.51, count: 3 },
        { date: '2026-11-19', amount: 0, count: 0 },
        { date: '2026-11-20', amount: 100, count: 1 },
      ],
    });
    checkForm(result.structuredContent);
    // The text is the same JSON.
    expect(JSON.parse(texts(result)[0]!)).toEqual(result.structuredContent);
    // Nothing but sums: no reference, ledger or customer leaves.
    expect(JSON.stringify(result)).not.toMatch(/fjord-order|302321|DK:90601/);
    const reports = apiCalls(calls).filter(call => call.path.startsWith('/report/'));
    expect(reports).toHaveLength(7 * 2 + 1);
  });

  it('counts sales in another currency apart, and takes the currency with the most sales', async () => {
    const { gw } = gateway(
      merchantRoutes(
        [
          { ledgerId: DKK_LEDGER, currency: 'DKK' },
          { ledgerId: EUR_LEDGER, currency: 'EUR' },
        ],
        {
          [`${DKK_LEDGER} 2026-11-19`]: [closed([entry(), entry()])],
          [`${EUR_LEDGER} 2026-11-19`]: [closed([entry({ currency: 'EUR', amount: 99_900 })])],
        },
      ),
      { now: NOW },
    );
    const result = await gw.callTool('sales_by_day', { fromDate: '2026-11-19', toDate: '2026-11-19' });
    expect(result.structuredContent).toEqual({
      currency: 'DKK',
      asOf: '2026-11-20',
      fromDate: '2026-11-19',
      toDate: '2026-11-19',
      complete: true,
      notInCurrency: 1,
      totals: { amount: 250, count: 2 },
      byDay: [{ date: '2026-11-19', amount: 250, count: 2 }],
    });
  });

  it('does not ask for a date that has not begun, and gives it no sales', async () => {
    const { gw, calls } = gateway(merchantRoutes([{ ledgerId: DKK_LEDGER, currency: 'DKK' }], {}), { now: NOW });
    const result = await gw.callTool('sales_by_day', { fromDate: '2026-11-19', toDate: '2026-11-25' });
    expect(result.structuredContent).toMatchObject({ complete: true, totals: { amount: 0, count: 0 } });
    expect((result.structuredContent as { byDay: unknown[] }).byDay).toHaveLength(7);
    // 19 and 20 November; the 21st has not begun in any market at midday on the 20th.
    expect(apiCalls(calls).filter(call => call.path.startsWith('/report/')).map(call => call.path.split('/').pop())).toEqual([
      '2026-11-19',
      '2026-11-20',
    ]);
  });

  it('stops at the page limit and says complete: false, with the sums of what was read', async () => {
    let n = 0;
    const endless: Route = () => {
      n += 1;
      return { body: { items: [entry({ amount: 100 })], hasMore: true, cursor: `c${n}`, tryLater: false } };
    };
    const routes: Record<string, Route> = {
      'GET /settlement/v1/ledgers': { body: { cursor: '', items: [{ ledgerId: DKK_LEDGER, currency: 'DKK' }] } },
      [`GET /report/v2/ledgers/${DKK_LEDGER}/funds/dates/2026-11-20`]: endless,
    };
    const { gw, calls } = gateway(routes, { now: NOW });
    const result = await gw.callTool('sales_by_day', { days: 1 });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      complete: false,
      totals: { amount: SALES_MAX_PAGES, count: SALES_MAX_PAGES },
    });
    expect(apiCalls(calls).filter(call => call.path.startsWith('/report/'))).toHaveLength(SALES_MAX_PAGES);
  });

  it('refuses a period it cannot read honestly, before anything is sent', async () => {
    const { gw, calls } = gateway({}, { now: NOW });
    for (const input of <GatewayJsonObject[]>[
      { fromDate: '2026-11-01' },
      { toDate: '2026-11-01' },
      { fromDate: '2026-11-01', toDate: '2026-11-02', days: 2 },
      { fromDate: '2026-11-03', toDate: '2026-11-02' },
      { fromDate: '2026-10-01', toDate: '2026-11-02' },
      { days: 0 },
      { days: 32 },
      { fromDate: '2026-02-30', toDate: '2026-03-01' },
    ]) {
      const result = await gw.callTool('sales_by_day', input);
      expect(result.isError, JSON.stringify(input)).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it('with accounting keys reads only the organisation’s ledgers, and says complete: false when a ledger names no owner', async () => {
    const own = { ledgerId: DKK_LEDGER, currency: 'DKK', owner: OWNER, settlesForRecipientHandles: ['DK:90601'] };
    const other = { ledgerId: EUR_LEDGER, currency: 'EUR', owner: { scheme: 'business:DK:CVR', id: '20000022' } };
    const nobody = { ledgerId: SECOND_DKK_LEDGER, currency: 'DKK' };
    const routes = (items: unknown[]): Record<string, Route> => ({
      'GET /settlement/v1/ledgers': { body: { cursor: '', items } },
      [`GET /report/v2/ledgers/${DKK_LEDGER}/funds/dates/2026-11-20`]: funds({
        [`${DKK_LEDGER} 2026-11-20`]: [closed([entry({ ledgerDate: '2026-11-20', name: 'Made Up Customer', message: 'a message' })])],
      }),
    });

    const first = accountingGateway(routes([own, other]), { now: NOW });
    const result = await first.gw.callTool('sales_by_day', { days: 1 }, { owner: OWNER });
    expect(result.isError, texts(result).join(' ')).toBeUndefined();
    expect(result.structuredContent).toEqual({
      currency: 'DKK',
      asOf: '2026-11-20',
      fromDate: '2026-11-20',
      toDate: '2026-11-20',
      complete: true,
      notInCurrency: 0,
      totals: { amount: 125, count: 1 },
      byDay: [{ date: '2026-11-20', amount: 125, count: 1 }],
    });
    expect(JSON.stringify(result)).not.toMatch(/Made Up Customer|a message/);
    expect(apiCalls(first.calls).map(call => call.path)).toEqual(['/settlement/v1/ledgers', `/report/v2/ledgers/${DKK_LEDGER}/funds/dates/2026-11-20`]);

    const second = accountingGateway(routes([own, nobody]), { now: NOW });
    const partial = await second.gw.callTool('sales_by_day', { days: 1 }, { owner: OWNER });
    expect(partial.structuredContent).toMatchObject({ complete: false, totals: { amount: 125, count: 1 } });

    const third = accountingGateway(routes([own]), { now: NOW });
    expect((await third.gw.callTool('sales_by_day', { days: 1 })).isError).toBe(true);
    expect(third.calls).toHaveLength(0);
  });

  it('gives the same form over MCP, as structuredContent', async () => {
    const { mcpClient } = await connect(merchantRoutes([{ ledgerId: DKK_LEDGER, currency: 'DKK' }], {}), { now: NOW });
    const listed = await mcpClient.listTools();
    expect(listed.tools.find(tool => tool.name === 'vipps_sales_by_day')?.outputSchema).toMatchObject({ type: 'object' });
    const result = await mcpClient.callTool({ name: 'vipps_sales_by_day', arguments: { days: 2 } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ currency: 'DKK', fromDate: '2026-11-19', toDate: '2026-11-20', complete: true });
    checkForm(result.structuredContent);
  });
});
