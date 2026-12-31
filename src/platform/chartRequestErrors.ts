/** An obsolete read must never publish data or be mistaken for a source failure. */
export class ChartDataRequestSupersededError extends Error {
  constructor(message = 'Chart data request was superseded.') {
    super(message);
    this.name = 'ChartDataRequestSupersededError';
  }
}

/** The pauses before each new try. While past prices are saved, one save can follow the other for some seconds. */
const RETRY_PAUSES_MS = [0, 100, 200, 400, 800, 1_500, 2_500, 4_000];

/** Retry a still-owned read, joining the newer read rather than forcing it out. */
export async function readLatestChartData<T>(
  read: (retry: boolean) => Promise<T>,
  isCurrent: () => boolean,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read(attempt > 0);
    } catch (error) {
      if (!(error instanceof ChartDataRequestSupersededError) || !isCurrent()) throw error;
      const pause = RETRY_PAUSES_MS[attempt];
      if (pause === undefined) throw new Error('Chart data changed repeatedly during refresh. Please reload this chart.');
      if (pause > 0) {
        await new Promise((resolve) => { setTimeout(resolve, pause); });
        if (!isCurrent()) throw error;
      }
    }
  }
}
