import type { Migration, MigrationProvider } from 'kysely/migration';
import * as initial from './0001_initial.js';

// An explicit registry instead of a folder scan: works identically on every OS and after bundling.
const migrations: Record<string, Migration> = {
  '0001_initial': initial,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(migrations),
};
