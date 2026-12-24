import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { counter, gauge } from './metrics.js';
import { ProblemException } from './problem.js';

const waitingGauge = gauge('admission_waiting', 'Requests waiting in the waiting room', ['queue']);
const activeGauge = gauge('admission_active', 'Requests being worked on', ['queue']);
const shedCounter = counter('admission_shed_total', 'Requests turned away with 429', [
  'queue',
  'reason',
]);

export interface AdmissionOptions {
  name: string;
  // Requests worked on at once: sized to what the database pool can actually serve.
  maxActive: number;
  // Requests allowed to wait for a slot; beyond this they are turned away immediately.
  maxWaiting: number;
  // How long a request may wait before it is turned away.
  maxWaitMs: number;
}

const overloaded = () =>
  new ProblemException(429, 'OVERLOADED', 'Too many requests right now, try again shortly', 1);

// A bounded waiting room in front of an expensive path. A burst queues briefly and is served in
// arrival order; past the queue's size or wait limit, requests get 429 + Retry-After at once,
// instead of piling onto the database and timing out together.
export class AdmissionQueue {
  private active = 0;
  private readonly waiting: { admit: () => void; timer: NodeJS.Timeout }[] = [];

  constructor(private readonly options: AdmissionOptions) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    await this.enter();
    this.report();
    try {
      return await work();
    } finally {
      this.leave();
      this.report();
    }
  }

  private report(): void {
    activeGauge.labels(this.options.name).set(this.active);
    waitingGauge.labels(this.options.name).set(this.waiting.length);
  }

  private shed(reason: 'full' | 'timeout'): ProblemException {
    shedCounter.labels(this.options.name, reason).inc();
    return overloaded();
  }

  private enter(): Promise<void> {
    if (this.active < this.options.maxActive) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.options.maxWaiting) return Promise.reject(this.shed('full'));
    return new Promise((resolve, reject) => {
      const entry = {
        admit: resolve,
        timer: setTimeout(() => {
          this.waiting.splice(this.waiting.indexOf(entry), 1);
          this.report();
          reject(this.shed('timeout'));
        }, this.options.maxWaitMs),
      };
      this.waiting.push(entry);
      this.report();
    });
  }

  // A finishing request hands its slot straight to the longest waiter.
  private leave(): void {
    const next = this.waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.admit();
    } else {
      this.active--;
    }
  }
}

export const ADMISSION_QUEUE = Symbol('ADMISSION_QUEUE');

@Injectable()
export class AdmissionInterceptor implements NestInterceptor {
  constructor(@Inject(ADMISSION_QUEUE) private readonly queue: AdmissionQueue) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(this.queue.run(() => lastValueFrom(next.handle())));
  }
}
