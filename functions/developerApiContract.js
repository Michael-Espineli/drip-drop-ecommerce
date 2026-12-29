const API_PATH = '/api/v1';
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const REQUESTS_PER_MINUTE = 60;
const MAX_KEYS = 20;
const poolRoute = {
  scope: 'pools:read', summary: 'List pools, spas, and other bodies of water.',
  schema: 'PoolPage', collection: 'bodiesOfWater',
};

const routes = {
  '/company': { title: 'Company', scope: 'company:read', summary: 'Get the company connected to this key.', schema: 'Company' },
  '/customers': {
    title: 'Customers', scope: 'customers:read', summary: 'List customer names, IDs, and active status.',
    schema: 'CustomerPage', collection: 'customers',
  },
  '/service-locations': {
    title: 'Service Locations', scope: 'service-locations:read', summary: 'List service sites and link them to customers.',
    schema: 'ServiceLocationPage', collection: 'serviceLocations',
  },
  '/bodies-of-water': { ...poolRoute, title: 'Bodies of Water' },
  '/pools': { ...poolRoute, title: 'Pools', aliasFor: '/bodies-of-water' },
  '/equipment': {
    title: 'Equipment', scope: 'equipment:read', summary: 'List equipment and its pool and site links.',
    schema: 'EquipmentPage', collection: 'equipment',
  },
  '/jobs': {
    title: 'Jobs', scope: 'jobs:read', summary: 'List work orders and their operational status.',
    schema: 'JobPage', collection: 'workOrders',
  },
  '/service-stops': {
    title: 'Service Stops',
    scope: 'service-stops:read',
    summary: 'List completed service stops with recorded readings.',
    schema: 'ServiceStopPage',
    collection: 'serviceStops',
    incremental: true,
  },
};
const scopes = [...new Set(Object.values(routes).map(({ scope }) => scope))];
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const str = { type: 'string' };
const nullable = { type: ['string', 'null'] };
const date = { ...nullable, format: 'date-time' };
const object = properties => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
});
const array = items => ({ type: 'array', items });
const page = name => object({ data: array(ref(name)), nextCursor: nullable });
const response = (description, schema) => ({
  description, content: { 'application/json': { schema: ref(schema) } },
});
const parameter = (name, description, schema) => ({ name, in: 'query', description, schema });
const pagination = [
  parameter('limit', 'Maximum number of records per page.', {
    type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE,
  }),
  parameter('cursor', 'Use the previous nextCursor with the same filters. Continue while nextCursor is present, even when a page has no records.', str),
];
const samplePage = data => ({ data: [data], nextCursor: null });
const examples = {
  '/company': { id: 'company_123', name: 'Example Pool Service' },
  '/customers': samplePage({ id: 'customer_123', name: 'Casey Torres', active: true }),
  '/service-locations': samplePage({
    id: 'location_123', name: 'Main site', customerId: 'customer_123', city: 'Mesa', state: 'AZ', active: true,
  }),
  '/bodies-of-water': samplePage({ id: 'pool_123', name: 'Main pool', serviceLocationId: 'location_123', waterType: 'Pool', gallons: 12000, active: true }),
  '/equipment': samplePage({
    id: 'equipment_123', name: 'Circulation pump', type: 'Pump', make: 'Example', model: 'P100',
    serviceLocationId: 'location_123', bodyOfWaterId: 'pool_123', installedAt: '2026-01-08T16:45:00.000Z', active: true,
  }),
  '/jobs': samplePage({
    id: 'job_123', number: 'J100', type: 'Equipment maintenance', status: 'Scheduled',
    customerId: 'customer_123', serviceLocationId: 'location_123', createdAt: '2026-01-08T16:45:00.000Z',
  }),
  '/service-stops': {
    data: [{
      id: 'stop_123',
      serviceLocationId: 'location_123',
      serviceDate: '2026-01-08T00:00:00.000Z',
      completedAt: '2026-01-08T16:45:00.000Z',
      updatedAt: '2026-01-08T16:46:00.000Z',
      readings: [{ poolId: 'pool_123', name: 'Free chlorine', amount: '3', unit: 'ppm' }],
    }],
    nextCursor: null,
  },
};

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Drip Drop API',
    version: '1.1.0',
    description: `Read operational data for the company associated with the key. Each key has named scopes and a limit of ${REQUESTS_PER_MINUTE} requests per minute. The company may also have daily, monthly, and year-to-date read limits across all its keys.`,
  },
  security: [{ apiKey: [] }],
  paths: Object.fromEntries(Object.entries(routes).map(([path, route]) => [path, {
    get: {
      summary: route.summary,
      description: route.aliasFor ? `Alias for GET ${route.aliasFor}. Requires ${route.scope}.` : `Requires ${route.scope}.`,
      'x-resource-title': route.title,
      'x-required-scope': route.scope,
      parameters: [
        ...(route.collection ? pagination : []),
        ...(route.incremental ? [parameter('updatedSince',
          'Include service stops whose visit record was updated at or after this UTC timestamp. This filter tracks the visit record itself.',
          { type: 'string', format: 'date-time' })] : []),
      ],
      responses: {
        200: {
          description: 'Success',
          content: { 'application/json': { schema: ref(route.schema), example: examples[route.aliasFor || path] } },
        },
        400: response('Invalid query parameters or cursor', 'Error'),
        401: response('The API key is missing, invalid, or revoked', 'Error'),
        403: response('The company API is disabled or this key lacks the required scope', 'Error'),
        429: {
          ...response('A key rate limit or a company read limit was reached. Wait for Retry-After.', 'Error'),
          headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds to wait before retrying.' } },
        },
        500: response('Unexpected server error', 'Error'),
      },
    },
  }])),
  components: {
    securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Company integration API key.' } },
    schemas: {
      Company: object({ id: str, name: str }),
      Customer: object({ id: str, name: str, active: { type: 'boolean' } }),
      CustomerPage: page('Customer'),
      ServiceLocation: object({ id: str, name: str, customerId: nullable, city: nullable, state: nullable, active: { type: 'boolean' } }),
      ServiceLocationPage: page('ServiceLocation'),
      Pool: object({ id: str, name: str, serviceLocationId: nullable, waterType: nullable, gallons: { type: ['number', 'null'] }, active: { type: 'boolean' } }),
      PoolPage: page('Pool'),
      Equipment: object({
        id: str, name: str, type: nullable, make: nullable, model: nullable, serviceLocationId: nullable,
        bodyOfWaterId: nullable, installedAt: date, active: { type: 'boolean' },
      }),
      EquipmentPage: page('Equipment'),
      Job: object({ id: str, number: nullable, type: nullable, status: nullable, customerId: nullable, serviceLocationId: nullable, createdAt: date }),
      JobPage: page('Job'),
      Reading: object({ poolId: nullable, name: str, amount: str, unit: nullable }),
      ServiceStop: object({ id: str, serviceLocationId: nullable, serviceDate: date, completedAt: date, updatedAt: date, readings: array(ref('Reading')) }),
      ServiceStopPage: page('ServiceStop'),
      Error: object({ error: object({ code: str, message: str }) }),
    },
  },
};

module.exports = { API_PATH, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, REQUESTS_PER_MINUTE, MAX_KEYS, openapi, routes, scopes };
