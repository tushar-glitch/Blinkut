import { describe, expect, it } from 'vitest';
import { AdmissionQueue } from './admission.js';
import { ProblemException } from './problem.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('AdmissionQueue', () => {
  it('runs up to maxActive at once, queues up to maxWaiting, turns the rest away', async () => {
    const queue = new AdmissionQueue({
      name: 'test',
      maxActive: 2,
      maxWaiting: 1,
      maxWaitMs: 5000,
    });
    const gate = deferred();
    const started: number[] = [];
    const task = (id: number) => () => {
      started.push(id);
      return gate.promise.then(() => id);
    };

    const runs = [1, 2, 3].map((id) => queue.run(task(id)));
    const turnedAway = queue.run(task(4)).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual([1, 2]);

    const rejected = await turnedAway;
    expect(rejected).toBeInstanceOf(ProblemException);
    expect((rejected as ProblemException).getStatus()).toBe(429);
    expect((rejected as ProblemException).retryAfterSeconds).toBe(1);

    gate.resolve();
    expect(await Promise.all(runs)).toEqual([1, 2, 3]);
    expect(started).toEqual([1, 2, 3]);
  });

  it('turns a waiter away once it has waited too long, and frees its place', async () => {
    const queue = new AdmissionQueue({ name: 'test', maxActive: 1, maxWaiting: 1, maxWaitMs: 20 });
    const gate = deferred();
    const busy = queue.run(() => gate.promise);

    await expect(queue.run(() => Promise.resolve('late'))).rejects.toBeInstanceOf(ProblemException);

    gate.resolve();
    await busy;
    expect(await queue.run(() => Promise.resolve('after'))).toBe('after');
  });

  it('releases the slot when the work throws', async () => {
    const queue = new AdmissionQueue({ name: 'test', maxActive: 1, maxWaiting: 0, maxWaitMs: 20 });
    await expect(queue.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await queue.run(() => Promise.resolve('ok'))).toBe('ok');
  });
});
