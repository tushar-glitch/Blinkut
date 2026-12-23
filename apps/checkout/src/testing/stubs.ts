import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Handler = (req: IncomingMessage, body: unknown) => { status: number; body?: unknown };

export interface StubServer {
  url: string;
  calls: { method: string; url: string; body: unknown }[];
  respond: (handler: Handler) => void;
  stop: () => Promise<void>;
}

// A programmable HTTP dependency for tests: the real client code runs against it unchanged.
export async function startStub(initial: Handler): Promise<StubServer> {
  let handler = initial;
  const calls: StubServer['calls'] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      const body: unknown = text ? JSON.parse(text) : undefined;
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const result = handler(req, body);
      res.writeHead(result.status, { 'content-type': 'application/json' });
      res.end(result.body === undefined ? '' : JSON.stringify(result.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    calls,
    respond: (next) => {
      handler = next;
    },
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export const holdOk =
  (unitPriceMinor = 49_900, qty = 2): Handler =>
  (req) => ({
    status: 200,
    body: {
      reservation_id: /reservations\/([^/]+)\/hold/.exec(req.url ?? '')?.[1],
      store_id: 's1',
      product_id: 'p1',
      qty,
      unit_price_minor: unitPriceMinor,
    },
  });

export const paymentOk: Handler = (_req, body) => ({
  status: 200,
  body: {
    id: `pay_${randomUUID()}`,
    order_id: (body as { order_id: string }).order_id,
    amount_minor: (body as { amount_minor: number }).amount_minor,
    currency: 'INR',
    status: 'PENDING',
    failure_reason: null,
  },
});
