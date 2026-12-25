// One login, from "Log in…" to its end. The dialog only draws what this shows.
//
// What the user types passes through and is not kept here.

import type { BrokerLoginAnswer, BrokerLoginStep, DesktopApi } from '@/platform';

export type BrokerLoginApi = Pick<
  DesktopApi,
  'startBrokerLogin' | 'answerBrokerLogin' | 'waitForBrokerBrowser' | 'endBrokerLogin'
>;

export interface BrokerLoginView {
  /** The broker is asked for something, and the user waits. */
  busy: boolean;
  step: BrokerLoginStep | null;
  notes: string[];
  /** Why the login is over without success. */
  over: string | null;
}

export interface BrokerLoginFlow {
  answer(values: Record<string, string>): void;
  /** Ends the login. It resolves when the broker's program has ended. */
  close(): Promise<void>;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const FIRST_LOGIN_VIEW: BrokerLoginView = { busy: true, step: null, notes: [], over: null };

// A login starts only after the one before has ended.
let lastEnd: Promise<void> = Promise.resolve();

export function startBrokerLoginFlow(
  api: BrokerLoginApi,
  brokerId: string,
  show: (view: BrokerLoginView) => void,
): BrokerLoginFlow {
  let view = FIRST_LOGIN_VIEW;
  let login: number | null = null;
  let closed = false;

  const change = (next: BrokerLoginView) => {
    view = next;
    if (!closed) show(next);
  };

  const run = async (call: () => Promise<BrokerLoginAnswer>): Promise<void> => {
    change({ ...view, busy: true });
    try {
      const answer = await call();
      if (closed) {
        // Closed before the program was there: the first call to end it came too early.
        if (answer.step.kind !== 'done') void api.endBrokerLogin(answer.login).catch(() => undefined);
        return;
      }
      login = answer.login;
      const inBrowser = answer.step.kind === 'browser';
      change({ busy: inBrowser, step: answer.step, notes: answer.notes, over: null });
      if (inBrowser) await run(() => api.waitForBrokerBrowser(answer.login));
    } catch (error) {
      change({ busy: false, step: null, notes: [], over: messageOf(error) });
    }
  };

  void run(async () => {
    await lastEnd;
    if (closed) throw new Error('The login was stopped.');
    return api.startBrokerLogin(brokerId);
  });

  return {
    answer: (values) => {
      const number = login;
      if (!view.busy && number !== null) void run(() => api.answerBrokerLogin(number, values));
    },
    close: async () => {
      if (closed) return;
      closed = true;
      // After its end there is no program to stop.
      if (view.over !== null || view.step?.kind === 'done') return;
      const end = api.endBrokerLogin(login);
      lastEnd = end.catch(() => undefined);
      await end;
    },
  };
}
