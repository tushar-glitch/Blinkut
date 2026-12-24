#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { commaSeparatedSchema } from '@blinkut/platform';
import pg from 'pg';
import { listDeadLetters, redriveDeadLetters } from './ops/dead-letters.js';
import { isOutboxSchema, rebuildCatalog, replayOutbox } from './ops/replay.js';

const USAGE = `blinkut-ops <command>

  dlq list --topic <topic>                 show dead-lettered messages and why
  dlq redrive --topic <topic>              send them back to <topic> once the cause is fixed
  outbox replay --schema <inventory|checkout> [--from <position>]
                                           republish events from a position (default: all)
  catalog rebuild                          empty the read model and replay every inventory event

Environment: DATABASE_URL, KAFKA_BROKERS (default localhost:19092).`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { topic: { type: 'string' }, schema: { type: 'string' }, from: { type: 'string' } },
});
const brokers = commaSeparatedSchema.parse(process.env.KAFKA_BROKERS ?? 'localhost:19092');
const database = () => new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

async function main(): Promise<string> {
  const [group, command] = positionals;
  if (group === 'dlq' && values.topic && command === 'list') {
    return JSON.stringify(await listDeadLetters(brokers, values.topic), null, 2);
  }
  if (group === 'dlq' && values.topic && command === 'redrive') {
    return `redrove ${String(await redriveDeadLetters(brokers, values.topic))} message(s) to ${values.topic}`;
  }
  if (
    group === 'outbox' &&
    command === 'replay' &&
    values.schema &&
    isOutboxSchema(values.schema)
  ) {
    const db = database();
    try {
      const count = await replayOutbox(db, values.schema, Number(values.from ?? 0));
      return `${String(count)} ${values.schema} event(s) queued for republishing`;
    } finally {
      await db.end();
    }
  }
  if (group === 'catalog' && command === 'rebuild') {
    const db = database();
    try {
      return `catalog emptied; ${String(await rebuildCatalog(db))} inventory event(s) queued for replay`;
    } finally {
      await db.end();
    }
  }
  process.exitCode = 2;
  return USAGE;
}

console.log(await main());
