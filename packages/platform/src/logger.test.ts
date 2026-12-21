import { describe, expect, it } from 'vitest';
import { correlationIdFrom, runWithCorrelation } from './correlation.js';
import { createLogger } from './logger.js';

function capturingLogger() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger('inventory', {
    destination: {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });
  return { logger, lines };
}

describe('createLogger', () => {
  it('writes structured JSON with service, level label and ISO time', () => {
    const { logger, lines } = capturingLogger();
    logger.info('ready');
    expect(lines[0]).toMatchObject({ service: 'inventory', level: 'info', msg: 'ready' });
    expect(new Date(String(lines[0]?.time)).toISOString()).toBe(lines[0]?.time);
  });

  it('stamps the correlation context onto every line, across async boundaries', async () => {
    const { logger, lines } = capturingLogger();
    await runWithCorrelation({ correlationId: 'corr-1', causationId: 'evt-1' }, async () => {
      await Promise.resolve();
      logger.info('inside');
    });
    logger.info('outside');
    expect(lines[0]).toMatchObject({ correlationId: 'corr-1', causationId: 'evt-1' });
    expect(lines[1]).not.toHaveProperty('correlationId');
  });

  it('redacts credentials', () => {
    const { logger, lines } = capturingLogger();
    logger.info({ req: { headers: { authorization: 'Bearer secret' } }, user: { token: 't' } });
    expect(lines[0]).toMatchObject({
      req: { headers: { authorization: '[redacted]' } },
      user: { token: '[redacted]' },
    });
  });
});

describe('correlationIdFrom', () => {
  it('keeps a safe client-supplied id', () => {
    expect(correlationIdFrom('abc-123_x.y')).toBe('abc-123_x.y');
  });

  it.each([
    ['missing', undefined],
    ['an array', ['a', 'b']],
    ['empty', ''],
    ['a log-injection attempt', 'abc\n{"level":"fatal"}'],
    ['too long', 'a'.repeat(129)],
  ])('replaces a %s value with a fresh UUID', (_case, value) => {
    expect(correlationIdFrom(value)).toMatch(/^[0-9a-f-]{36}$/);
  });
});
