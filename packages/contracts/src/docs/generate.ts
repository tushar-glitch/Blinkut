import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildAsyncApi } from './asyncapi.js';
import { buildOpenApi } from './openapi.js';

// Writes docs/openapi.json and docs/asyncapi.json from the contract schemas: pnpm --filter
// @blinkut/contracts generate:docs. A test fails if the committed files drift from the schemas.
const docs = resolve(import.meta.dirname, '../../../../docs');
writeFileSync(resolve(docs, 'openapi.json'), `${JSON.stringify(buildOpenApi(), null, 2)}\n`);
writeFileSync(resolve(docs, 'asyncapi.json'), `${JSON.stringify(buildAsyncApi(), null, 2)}\n`);
