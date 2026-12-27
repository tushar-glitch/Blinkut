import {
  reserveNearestRequestSchema,
  reserveNearestResponseSchema,
  reserveRequestSchema,
  reserveResponseSchema,
} from '../http/cart.js';
import { nearestStoresResponseSchema, storeProductsResponseSchema } from '../http/catalog.js';
import { checkoutRequestSchema, orderResponseSchema } from '../http/checkout.js';
import { evalSetupRequestSchema, evalSetupResponseSchema } from '../http/eval.js';
import { holdReservationRequestSchema, holdReservationResponseSchema } from '../http/internal.js';
import { problemSchema } from '../http/problem.js';
import { paymentWebhookEventSchema } from '../payments/provider.js';
import { jsonSchema } from './json-schema.js';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string) => ({ content: { 'application/json': { schema: ref(name) } } });
const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: ref('Problem') } },
});
const retryAfter = {
  'Retry-After': { description: 'Seconds to wait before retrying', schema: { type: 'integer' } },
};
const bearer = [{ bearer: [] }];

export function buildOpenApi() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Blinkut Flash Sale API',
      version: '1.0.0',
      description:
        'Public API behind the gateway. Bodies are snake_case; money is integer paise; every response carries x-correlation-id. Errors are RFC 9457 problem details with a stable `code`.',
    },
    servers: [{ url: '/', description: 'The gateway' }],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT (HS256, sub = user id)' },
        internalToken: { type: 'apiKey', in: 'header', name: 'x-internal-token' },
      },
      schemas: {
        Problem: jsonSchema(problemSchema),
        StoreProductsResponse: jsonSchema(storeProductsResponseSchema),
        NearestStoresResponse: jsonSchema(nearestStoresResponseSchema),
        ReserveRequest: jsonSchema(reserveRequestSchema, 'input'),
        ReserveNearestRequest: jsonSchema(reserveNearestRequestSchema, 'input'),
        ReserveNearestResponse: jsonSchema(reserveNearestResponseSchema),
        ReserveResponse: jsonSchema(reserveResponseSchema),
        CheckoutRequest: jsonSchema(checkoutRequestSchema, 'input'),
        Order: jsonSchema(orderResponseSchema),
        PaymentWebhookEvent: jsonSchema(paymentWebhookEventSchema, 'input'),
        EvalSetupRequest: jsonSchema(evalSetupRequestSchema, 'input'),
        EvalSetupResponse: jsonSchema(evalSetupResponseSchema),
        HoldReservationRequest: jsonSchema(holdReservationRequestSchema, 'input'),
        HoldReservationResponse: jsonSchema(holdReservationResponseSchema),
      },
    },
    paths: {
      '/api/stores/{storeId}/products': {
        get: {
          operationId: 'listStoreProducts',
          security: [],
          tags: ['catalog'],
          summary:
            "A store's products and stock, from the read model (cached, never calls inventory)",
          parameters: [{ name: 'storeId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'Products, ordered by product_id',
              ...json('StoreProductsResponse'),
            },
            '404': problem('NOT_FOUND: unknown route'),
          },
        },
      },
      '/api/products/{productId}/nearest-stores': {
        get: {
          operationId: 'nearestStores',
          security: [],
          tags: ['catalog'],
          summary: 'The closest dark stores with the product in stock, from the read model',
          parameters: [
            { name: 'productId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'lat',
              in: 'query',
              required: true,
              schema: { type: 'number', minimum: -90, maximum: 90 },
              description: 'Latitude of the buyer',
            },
            {
              name: 'lng',
              in: 'query',
              required: true,
              schema: { type: 'number', minimum: -180, maximum: 180 },
              description: 'Longitude of the buyer',
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
              description: 'Most stores to return',
            },
          ],
          responses: {
            '200': { description: 'Stores, nearest first', ...json('NearestStoresResponse') },
            '400': problem('VALIDATION_FAILED'),
          },
        },
      },
      '/api/cart/reserve': {
        post: {
          operationId: 'reserve',
          tags: ['inventory'],
          summary: 'Reserve units for the caller, for RESERVATION_TTL_SECONDS',
          security: bearer,
          requestBody: { required: true, ...json('ReserveRequest') },
          responses: {
            '201': { description: 'Reserved', ...json('ReserveResponse') },
            '400': problem('VALIDATION_FAILED'),
            '401': problem('UNAUTHORIZED'),
            '404': problem('NOT_FOUND: the store does not sell this product'),
            '409': problem('SOLD_OUT'),
            '429': {
              ...problem('OVERLOADED: rate limited or the waiting room is full'),
              headers: retryAfter,
            },
          },
        },
      },
      '/api/cart/reserve-nearest': {
        post: {
          operationId: 'reserveNearest',
          tags: ['inventory'],
          summary:
            'Reserve from the nearest store that has the product, trying up to five stores in distance order',
          security: bearer,
          requestBody: { required: true, ...json('ReserveNearestRequest') },
          responses: {
            '201': {
              description: 'Reserved at the store named',
              ...json('ReserveNearestResponse'),
            },
            '400': problem('VALIDATION_FAILED'),
            '401': problem('UNAUTHORIZED'),
            '409': problem('SOLD_OUT: no nearby store has enough left'),
            '429': {
              ...problem('OVERLOADED: rate limited or the waiting room is full'),
              headers: retryAfter,
            },
            '503': { ...problem('OVERLOADED: store lookup unavailable'), headers: retryAfter },
          },
        },
      },
      '/api/checkout': {
        post: {
          operationId: 'checkout',
          tags: ['checkout'],
          summary:
            'Start the payment saga for a reservation; retries with the same key return the same order',
          security: bearer,
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              schema: { type: 'string', minLength: 1, maxLength: 255 },
            },
          ],
          requestBody: { required: true, ...json('CheckoutRequest') },
          responses: {
            '201': {
              description: 'The order, PENDING_PAYMENT until the payment settles',
              ...json('Order'),
            },
            '400': problem('VALIDATION_FAILED or IDEMPOTENCY_KEY_REQUIRED'),
            '401': problem('UNAUTHORIZED'),
            '409': problem('RESERVATION_UNAVAILABLE or IDEMPOTENCY_CONFLICT'),
            '503': { ...problem('OVERLOADED: a dependency is unavailable'), headers: retryAfter },
          },
        },
      },
      '/api/orders/{id}': {
        get: {
          operationId: 'getOrder',
          tags: ['checkout'],
          summary: 'An order, to its owner: CONFIRMED once paid, FAILED with a reason otherwise',
          security: bearer,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            '200': { description: 'The order', ...json('Order') },
            '404': problem('NOT_FOUND'),
          },
        },
      },
      '/api/payments/webhook': {
        post: {
          operationId: 'receivePaymentWebhook',
          security: [],
          tags: ['checkout'],
          summary: 'Payment provider callback',
          description:
            'X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>, checked on the raw bytes with a 5-minute tolerance. Each event id takes effect once; duplicates are acknowledged.',
          parameters: [
            { name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } },
          ],
          requestBody: { required: true, ...json('PaymentWebhookEvent') },
          responses: {
            '200': { description: 'Received (also for duplicates and unknown orders)' },
            '400': problem('INVALID_SIGNATURE or VALIDATION_FAILED'),
          },
        },
      },
      '/api/eval/setup': {
        post: {
          operationId: 'evalSetup',
          security: [],
          tags: ['eval'],
          summary:
            'Test hook (EVAL_ENABLED only): reset a product to `stock` units and mint `users` tokens',
          requestBody: { required: true, ...json('EvalSetupRequest') },
          responses: {
            '200': { description: 'Users and their bearer tokens', ...json('EvalSetupResponse') },
            '400': problem('VALIDATION_FAILED'),
          },
        },
      },
      '/api/eval/inventory/{storeId}/{productId}': {
        get: {
          operationId: 'evalInventory',
          security: [],
          tags: ['eval'],
          summary: "Test hook (EVAL_ENABLED only): inventory's ledger, read in one snapshot",
          parameters: [
            { name: 'storeId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'productId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'available + reserved + sold always equals the seeded stock',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      available: { type: 'integer' },
                      reserved: { type: 'integer' },
                      sold: { type: 'integer' },
                    },
                    required: ['available', 'reserved', 'sold'],
                  },
                },
              },
            },
            '404': problem('NOT_FOUND'),
          },
        },
      },
      '/internal/reservations/{id}/hold': {
        post: {
          operationId: 'holdReservation',
          tags: ['internal'],
          summary:
            'Service-to-service (never routed by the gateway): hold a reservation for an order',
          security: [{ internalToken: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: { required: true, ...json('HoldReservationRequest') },
          responses: {
            '200': {
              description: 'Held (again, for the same order)',
              ...json('HoldReservationResponse'),
            },
            '401': problem('UNAUTHORIZED'),
            '409': problem('RESERVATION_UNAVAILABLE'),
          },
        },
      },
    },
  };
}
