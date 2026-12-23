import { PostgreSqlContainer } from '@testcontainers/postgresql';

export interface TestPostgres {
  url: string;
  stop: () => Promise<void>;
}

// Same major version as production; correctness tests must never run against a lookalike.
// Durability off makes commits fast on Docker Desktop's slow fsync; locking and isolation are unchanged.
export async function startTestPostgres(): Promise<TestPostgres> {
  const container = await new PostgreSqlContainer('postgres:19.0-alpine')
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off'])
    .start();
  return {
    url: container.getConnectionUri(),
    stop: async () => {
      await container.stop();
    },
  };
}
