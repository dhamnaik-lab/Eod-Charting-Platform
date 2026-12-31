// The days on which the exchanges are closed, as far as the open database knows them. They are used
// to give a time to a place after the last bar of a chart, and for the dates on its time axis.

let holidays: ReadonlyMap<string, ReadonlySet<number>> = new Map();

const keyOf = (exchange: string) => exchange.trim().toUpperCase();

/** Holidays by exchange name, each as days since 1 January 1970. They replace the ones held before. */
export function setMarketHolidays(byExchange: ReadonlyMap<string, ReadonlySet<number>>): void {
  holidays = new Map([...byExchange].map(([exchange, days]) => [keyOf(exchange), days]));
}

export function marketHolidaysOf(exchange: string | null | undefined): ReadonlySet<number> | undefined {
  return typeof exchange === 'string' ? holidays.get(keyOf(exchange)) : undefined;
}
