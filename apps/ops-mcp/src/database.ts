import pg from 'pg';

// Every session is read-only and time-boxed: whatever an assistant asks, the tools can only look.
export function createReadOnlyPool(url: string): pg.Pool {
  return new pg.Pool({
    connectionString: url,
    max: 3,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000',
  });
}
