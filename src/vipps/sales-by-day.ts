import { z } from 'zod/v4';
import { encodePathParam } from '../path-params.js';
import type { UpstreamClient } from './client.js';
import { lastBegunLedgerDate, listLedgers, MAX_REPORT_DAYS, MAX_REPORT_PAGES, reportPage } from './reports.js';
import { datesBetween, daysBetween, isIsoDate, LEDGER_ID_PATTERN } from './values.js';
import { ledgerEntriesView } from './views.js';

/*
 * sales_by_day: what the business has sold per day, from the funds ledger of the Report API, for every ledger the
 * keys can read (with accounting keys: every ledger of the organisation of the call). A sale is a `capture` entry:
 * money captured to the business, gross as captured (VAT included, before fees). Refunds, fees and payouts are other
 * entry types and are not counted. Only sums per day and per period leave here: no reference, no customer, no
 * payment details, no ledger id.
 */

/** The number of days counted when the input gives no period: the last seven days up to and including today. */
export const SALES_DEFAULT_DAYS = 7;
/** Pages of the Report API read in one call, across every ledger and date. Past it the answer says complete: false. */
export const SALES_MAX_PAGES = MAX_REPORT_PAGES;

/** The time zone of "today" and of the default period: Denmark's (the ledger dates are the merchant's own days). */
const HOME_TIME_ZONE = 'Europe/Copenhagen';

const homeDate = new Intl.DateTimeFormat('en-GB', { timeZone: HOME_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Today in Denmark, YYYY-MM-DD. */
export function todayAt(now: number): string {
  const parts = Object.fromEntries(homeDate.formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The date a number of days from a date (negative for before). */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

const fromMinor = (minor: number): number => (minor === 0 ? 0 : minor / 100);

export interface SalesDay {
  date: string;
  amount: number;
  count: number;
}

export interface SalesByDay {
  currency: string | null;
  asOf: string;
  fromDate: string;
  toDate: string;
  complete: boolean;
  notInCurrency: number;
  totals: { amount: number; count: number };
  byDay: SalesDay[];
}

/** One sale as it is counted: its ledger date, its currency (null when neither the entry nor the ledger gives one) and its amount in minor units. */
export interface CountedSale {
  date: string;
  currency: string | null;
  minor: number;
}

/**
 * The sales of the period per day, in the currency with the most sales. Sales in any other currency (and sales whose
 * currency is not known) are counted in notInCurrency and left out of every sum and count. A tie in the number of
 * sales goes to the currency first in alphabetical order, so the answer does not depend on the order things were read.
 * With no sale at all the currency is the ledgers' own, when they have one and the same.
 */
export function salesByDay(
  sales: readonly CountedSale[],
  options: { today: string; fromDate: string; toDate: string; complete: boolean; ledgerCurrencies: readonly (string | null)[] },
): SalesByDay {
  const counts = new Map<string, number>();
  for (const sale of sales) {
    if (sale.currency !== null) counts.set(sale.currency, (counts.get(sale.currency) ?? 0) + 1);
  }
  let currency: string | null = null;
  for (const [code, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    if (currency === null || count > (counts.get(currency) ?? 0)) currency = code;
  }
  if (currency === null) {
    const own = [...new Set(options.ledgerCurrencies)];
    currency = own.length === 1 && own[0] !== null ? own[0]! : null;
  }
  const dates = datesBetween(options.fromDate, options.toDate);
  const days = new Map(dates.map(date => [date, { minor: 0, count: 0 }]));
  let notInCurrency = 0;
  for (const sale of sales) {
    const day = days.get(sale.date);
    if (day === undefined) continue;
    if (sale.currency === null || sale.currency !== currency) {
      notInCurrency += 1;
      continue;
    }
    day.minor += sale.minor;
    day.count += 1;
  }
  const byDay = dates.map(date => {
    const day = days.get(date)!;
    return { date, amount: fromMinor(day.minor), count: day.count };
  });
  let totalMinor = 0;
  let totalCount = 0;
  for (const day of days.values()) {
    totalMinor += day.minor;
    totalCount += day.count;
  }
  return {
    currency,
    asOf: options.today,
    fromDate: options.fromDate,
    toDate: options.toDate,
    complete: options.complete,
    notInCurrency,
    totals: { amount: fromMinor(totalMinor), count: totalCount },
    byDay,
  };
}

/** Why the period of the input is refused, or undefined when it is not. "today" is not needed for that. */
export function salesPeriodError(input: { fromDate?: unknown; toDate?: unknown; days?: unknown }): string | undefined {
  const { fromDate, toDate, days } = input;
  if (fromDate === undefined && toDate === undefined) return undefined;
  if (days !== undefined) return 'Give either fromDate and toDate, or days, not both.';
  if (fromDate === undefined || toDate === undefined) return 'Give both fromDate and toDate, or neither.';
  if (!isIsoDate(fromDate) || !isIsoDate(toDate)) return 'fromDate and toDate must be dates written YYYY-MM-DD.';
  if (toDate < fromDate) return 'toDate is before fromDate.';
  if (daysBetween(fromDate, toDate) > MAX_REPORT_DAYS) return `The period is longer than ${MAX_REPORT_DAYS} days.`;
  return undefined;
}

/** The period of sales_by_day: fromDate and toDate when given, otherwise the last `days` days up to and including today. */
export function salesPeriod(input: SalesByDayInput, today: string): { fromDate: string; toDate: string } {
  const error = salesPeriodError(input);
  if (error !== undefined) throw new Error(error);
  if (input.fromDate !== undefined && input.toDate !== undefined) return { fromDate: input.fromDate, toDate: input.toDate };
  return { fromDate: addDays(today, 1 - (input.days ?? SALES_DEFAULT_DAYS)), toDate: today };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function unexpected(what: string): Error {
  return new Error(`Vipps MobilePay answered ${what} in an unexpected form.`);
}

interface LedgerToRead {
  ledgerId: string;
  currency: string | null;
}

/**
 * The ledgers the call can read: with accounting keys those of the organisation of the call (and whether any ledger
 * could not be attributed, so the list may lack one of the organisation's), with the merchant's own keys the whole
 * list. Only the id and the currency are kept.
 */
async function ledgersToRead(client: UpstreamClient): Promise<{ ledgers: LedgerToRead[]; missing: boolean }> {
  let items: unknown[];
  let missing = false;
  if (client.ownLedgers) {
    const own = await client.ownLedgers();
    items = [...own.ledgers];
    missing = own.notAttributed > 0;
  } else {
    items = (asRecord(await listLedgers(client)).ledgers as unknown[] | undefined) ?? [];
  }
  const ledgers = items.map(item => {
    const ledger = asRecord(item);
    if (typeof ledger.ledgerId !== 'string' || !LEDGER_ID_PATTERN.test(ledger.ledgerId)) throw unexpected('the ledger list');
    const currency = typeof ledger.currency === 'string' && CURRENCY_PATTERN.test(ledger.currency) ? ledger.currency : null;
    return { ledgerId: ledger.ledgerId, currency };
  });
  return { ledgers, missing };
}

/** The checked input of the tool, as the handler gets it. */
export interface SalesByDayInput {
  fromDate?: string;
  toDate?: string;
  days?: number;
}

/**
 * Reads the funds ledger of every ledger, date by date (all ledgers of a date before the next date), and counts the
 * captures. A date that has not begun is not asked for (lastBegunLedgerDate) and has no sales. A date Vipps MobilePay
 * has not closed yet counts what is there so far. When SALES_MAX_PAGES pages have been read with more to read, the
 * reading stops and the answer says complete: false; the sums then cover what was read.
 */
export async function readSalesByDay(client: UpstreamClient, input: SalesByDayInput): Promise<SalesByDay> {
  const now = client.currentTime();
  const today = todayAt(now);
  const period = salesPeriod(input, today);
  const { ledgers, missing } = await ledgersToRead(client);
  const lastBegun = lastBegunLedgerDate(now);
  const sales: CountedSale[] = [];
  let pages = 0;
  let complete = !missing;
  reading: for (const date of datesBetween(period.fromDate, period.toDate)) {
    if (date > lastBegun) break;
    for (const ledger of ledgers) {
      const path = `/report/v2/ledgers/${encodePathParam(ledger.ledgerId, 'ledgerId')}/funds/dates/${encodePathParam(date, 'ledgerDate')}`;
      let cursor: string | undefined;
      for (;;) {
        if (pages >= SALES_MAX_PAGES) {
          complete = false;
          break reading;
        }
        pages += 1;
        const page = reportPage(await client.get(path, cursor ? { cursor } : undefined));
        const items = client.ownLedgers ? ledgerEntriesView(page.items) : page.items.map(asRecord);
        for (const item of items) {
          if (item.entryType !== 'capture') continue;
          const amount = item.amount;
          if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) throw unexpected('an amount');
          const currency = typeof item.currency === 'string' && CURRENCY_PATTERN.test(item.currency) ? item.currency : ledger.currency;
          sales.push({ date, currency, minor: amount });
        }
        if (!page.hasMore) break;
        if (page.cursor === cursor) throw unexpected('a report (more pages without a new cursor)');
        cursor = page.cursor;
      }
    }
  }
  return salesByDay(sales, {
    today,
    fromDate: period.fromDate,
    toDate: period.toDate,
    complete,
    ledgerCurrencies: ledgers.map(ledger => ledger.currency),
  });
}

const OUTPUT_DATE = /^\d{4}-\d{2}-\d{2}$/;
const amount = z.number().describe('Amount in the currency of the answer, in major units with at most two decimals (12400.5 is 12,400.50).');
const count = z.number().int().min(0);

/** The fixed form of the answer (MCP outputSchema). */
export const salesByDayOutput = z.strictObject({
  currency: z
    .string()
    .nullable()
    .describe('ISO 4217 code of every sum: the currency with the most sales in the period, or null when it is not known.'),
  asOf: z.string().regex(OUTPUT_DATE).describe('Today in Denmark.'),
  fromDate: z.string().regex(OUTPUT_DATE).describe('The first ledger date counted.'),
  toDate: z.string().regex(OUTPUT_DATE).describe('The last ledger date counted.'),
  complete: z
    .boolean()
    .describe('False when the period held more pages than one call reads, or a ledger could not be attributed to the organisation: the sums then cover only what was read.'),
  notInCurrency: count.describe('Sales in another currency than currency, left out of every sum and count.'),
  totals: z.strictObject({ amount, count }).describe('Every sale of the period in currency: the gross sum and the number of sales.'),
  byDay: z
    .array(z.strictObject({ date: z.string().regex(OUTPUT_DATE), amount, count }))
    .max(MAX_REPORT_DAYS)
    .describe('Every ledger date from fromDate to toDate, oldest first, also days without sales.'),
});
