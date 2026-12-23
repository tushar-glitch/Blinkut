import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import {
  paymentSchema,
  paymentWebhookEventSchema,
  type PaymentWebhookEvent,
} from '@blinkut/contracts';
import { createLogger, verifyWebhookSignature } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { providerConfigSchema } from './config.js';

const API_KEY = 'test-provider-key-that-is-long-enough';
const SECRET = 'whsec_aiopen_r2_test';

interface Delivery {
  event: PaymentWebhookEvent;
  signatureValid: boolean;
}

describe('mock payment provider', () => {
  let receiver: Server;
  let webhookUrl: string;
  const deliveries: Delivery[] = [];
  let failNext = 0;
  let app: NestFastifyApplication | undefined;

  beforeAll(async () => {
    receiver = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (failNext > 0) {
          failNext--;
          res.writeHead(500).end();
          return;
        }
        const body = Buffer.concat(chunks);
        const header = req.headers['x-signature'];
        deliveries.push({
          event: paymentWebhookEventSchema.parse(JSON.parse(body.toString())),
          signatureValid: verifyWebhookSignature(SECRET, String(header), body).valid,
        });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    webhookUrl = `http://127.0.0.1:${String((receiver.address() as AddressInfo).port)}/hook`;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    deliveries.length = 0;
    failNext = 0;
  });

  afterAll(async () => {
    await new Promise((resolve) => receiver.close(resolve));
  });

  async function start(rates: Record<string, string> = {}): Promise<NestFastifyApplication> {
    const config = providerConfigSchema.parse({
      PROVIDER_API_KEY: API_KEY,
      WEBHOOK_URL: webhookUrl,
      PAYMENT_FAILURE_RATE: '0',
      WEBHOOK_DROP_RATE: '0',
      WEBHOOK_DUPLICATE_RATE: '0',
      SETTLE_DELAY_MIN_MS: '10',
      SETTLE_DELAY_MAX_MS: '20',
      ...rates,
    });
    app = await createHttpApp(
      AppModule.forRoot(config, () => 0.5),
      createLogger('t', { level: 'silent' }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  async function createPayment(provider: NestFastifyApplication, orderId = randomUUID()) {
    const res = await provider.inject({
      method: 'POST',
      url: '/v1/payments',
      headers: { 'x-internal-token': API_KEY },
      payload: { order_id: orderId, amount_minor: 49_900, currency: 'INR' },
    });
    return paymentSchema.parse(res.json());
  }

  async function paymentOf(provider: NestFastifyApplication, id: string) {
    const res = await provider.inject({
      method: 'GET',
      url: `/v1/payments/${id}`,
      headers: { 'x-internal-token': API_KEY },
    });
    return paymentSchema.parse(res.json());
  }

  async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('settles a payment and reports it with a valid signature', async () => {
    const provider = await start();
    const orderId = randomUUID();

    const payment = await createPayment(provider, orderId);
    expect(payment.status).toBe('PENDING');
    expect((await createPayment(provider, orderId)).id).toBe(payment.id);

    await until(() => deliveries.length === 1);
    expect(deliveries[0]?.signatureValid).toBe(true);
    expect(deliveries[0]?.event).toMatchObject({
      type: 'payment.succeeded',
      data: { id: payment.id, order_id: orderId, status: 'SUCCEEDED' },
    });
    expect((await paymentOf(provider, payment.id)).status).toBe('SUCCEEDED');
  });

  it('declines a payment when told to fail', async () => {
    const provider = await start({ PAYMENT_FAILURE_RATE: '1' });
    const payment = await createPayment(provider);
    await until(() => deliveries.length === 1);
    expect(deliveries[0]?.event).toMatchObject({
      type: 'payment.failed',
      data: { status: 'FAILED', failure_reason: 'card_declined' },
    });
    expect((await paymentOf(provider, payment.id)).status).toBe('FAILED');
  });

  it('can lose the webhook while still settling the payment', async () => {
    const provider = await start({ WEBHOOK_DROP_RATE: '1' });
    const payment = await createPayment(provider);
    await until(async () => (await paymentOf(provider, payment.id)).status === 'SUCCEEDED');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(deliveries).toHaveLength(0);
  });

  it('can deliver the same event twice', async () => {
    const provider = await start({ WEBHOOK_DUPLICATE_RATE: '1' });
    await createPayment(provider);
    await until(() => deliveries.length === 2);
    expect(deliveries[0]?.event.id).toBe(deliveries[1]?.event.id);
  });

  it('retries a webhook the merchant rejected', async () => {
    failNext = 1;
    const provider = await start();
    await createPayment(provider);
    await until(() => deliveries.length === 1);
    expect(deliveries[0]?.event.type).toBe('payment.succeeded');
  });

  it('refunds a settled payment and says so', async () => {
    const provider = await start();
    const payment = await createPayment(provider);
    await until(() => deliveries.length === 1);

    const res = await provider.inject({
      method: 'POST',
      url: `/v1/payments/${payment.id}/refund`,
      headers: { 'x-internal-token': API_KEY },
    });

    expect(paymentSchema.parse(res.json()).status).toBe('REFUNDED');
    await until(() => deliveries.length === 2);
    expect(deliveries[1]?.event.type).toBe('payment.refunded');
  });

  it('requires the API key', async () => {
    const provider = await start();
    const res = await provider.inject({ method: 'GET', url: '/v1/payments/x' });
    expect(res.statusCode).toBe(401);
  });
});
