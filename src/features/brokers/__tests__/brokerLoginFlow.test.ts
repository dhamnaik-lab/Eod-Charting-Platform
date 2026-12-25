import { describe, expect, it, vi } from 'vitest';
import type { BrokerLoginAnswer, BrokerLoginStep } from '@/platform';
import { startBrokerLoginFlow, type BrokerLoginView } from '../brokerLoginFlow';

const PIN = 'hidden-4711';
const FORM: BrokerLoginStep = {
  kind: 'form', fields: [{ name: 'pin', label: 'PIN', secret: true }], help: '', problem: null,
};
const DONE: BrokerLoginStep = { kind: 'done', endsAtUs: null, kept: 'saved', problem: null };
const answer = (step: BrokerLoginStep, login = 7): BrokerLoginAnswer => ({ login, step, notes: [] });

/** A broker whose answers the test gives, one after another. */
async function setup() {
  const waiting: Array<{ resolve: (value: BrokerLoginAnswer) => void; reject: (reason: unknown) => void }> = [];
  const ask = () => new Promise<BrokerLoginAnswer>((resolve, reject) => waiting.push({ resolve, reject }));
  const api = {
    startBrokerLogin: vi.fn(ask),
    answerBrokerLogin: vi.fn(ask),
    waitForBrokerBrowser: vi.fn(ask),
    endBrokerLogin: vi.fn(async () => undefined),
  };
  const views: BrokerLoginView[] = [];
  const flow = startBrokerLoginFlow(api, 'sample', (view) => views.push(view));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const reply = async (step: BrokerLoginStep, login?: number) => {
    waiting.shift()!.resolve(answer(step, login));
    await settle();
  };
  const fail = async (reason: unknown) => {
    waiting.shift()!.reject(reason);
    await settle();
  };
  await settle();
  return { api, flow, views, reply, fail, settle, last: () => views[views.length - 1] };
}

describe('a login to a broker', () => {
  it('goes from the form over a wrong PIN and a question to its end', async () => {
    const { api, flow, views, reply, last } = await setup();
    expect(api.startBrokerLogin).toHaveBeenCalledWith('sample');
    flow.answer({ pin: 'too early' });
    expect(api.answerBrokerLogin).not.toHaveBeenCalled();
    await reply(FORM);
    expect(last()).toMatchObject({ busy: false, step: { kind: 'form' }, over: null });

    flow.answer({ pin: PIN });
    flow.answer({ pin: 'pressed twice' });
    expect(api.answerBrokerLogin.mock.calls).toEqual([[7, { pin: PIN }]]);
    expect(last().busy).toBe(true);
    await reply({ ...FORM, problem: 'Wrong PIN.' });
    expect(last().step).toMatchObject({ problem: 'Wrong PIN.' });
    flow.answer({ pin: PIN });
    await reply({ kind: 'question', fields: [{ name: 'code', label: 'Code', secret: true }] });
    flow.answer({ code: '123456' });
    await reply(DONE);
    expect(last()).toMatchObject({ busy: false, step: { kind: 'done' } });
    // What was typed is in nothing that is shown.
    expect(JSON.stringify(views)).not.toMatch(/4711|123456/);

    await flow.close();
    expect(api.endBrokerLogin).not.toHaveBeenCalled();
  });

  it('waits for the browser by itself', async () => {
    const { api, reply, last } = await setup();
    await reply({ kind: 'browser', host: 'login.example.com' });
    expect(api.waitForBrokerBrowser).toHaveBeenCalledWith(7);
    expect(last()).toMatchObject({ busy: true, step: { kind: 'browser', host: 'login.example.com' } });
    await reply(DONE);
    expect(last().step?.kind).toBe('done');
  });

  it('says why it is over, and then there is no program to end', async () => {
    const { api, flow, fail, last } = await setup();
    await fail('The program has ended.');
    expect(last()).toEqual({ busy: false, step: null, notes: [], over: 'The program has ended.' });
    await flow.close();
    expect(api.endBrokerLogin).not.toHaveBeenCalled();
  });

  it('ends the program when the window is closed, and shows nothing after that', async () => {
    const { api, flow, views, reply } = await setup();
    await reply(FORM);
    flow.answer({ pin: PIN });
    const shown = views.length;
    await flow.close();
    await flow.close();
    expect(api.endBrokerLogin.mock.calls).toEqual([[7]]);
    await reply(DONE);
    expect(views.length).toBe(shown);
  });

  it('ends a program that was only just started when the window was closed', async () => {
    const { api, flow, reply } = await setup();
    await flow.close();
    await reply(FORM, 9);
    expect(api.endBrokerLogin.mock.calls).toEqual([[null], [9]]);
  });

  it('starts the next login only after the one before has ended', async () => {
    const first = await setup();
    let ended!: () => void;
    first.api.endBrokerLogin.mockReturnValue(new Promise<undefined>((resolve) => { ended = () => resolve(undefined); }));
    const closing = first.flow.close();
    const second = await setup();
    expect(second.api.startBrokerLogin).not.toHaveBeenCalled();
    ended();
    await closing;
    await second.settle();
    expect(second.api.startBrokerLogin).toHaveBeenCalledTimes(1);
  });
});
