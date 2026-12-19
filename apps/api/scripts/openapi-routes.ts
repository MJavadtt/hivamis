/**
 * An OpenAPI description of every route the API registers, read from its own route table, for the security
 * scanner (HawkScan, stackhawk.yml). Paths and methods only: what each route accepts is checked by its zod
 * schema, which the scanner then probes.
 *
 *   pnpm --filter @hiva/api exec tsx --env-file=.env scripts/openapi-routes.ts > ../../stackhawk-openapi.json
 *
 * Development only; it builds the app without starting it.
 */
import { buildApp } from '../src/app.js';

const app = await buildApp();
await app.ready();
const tree = app.printRoutes({ commonPrefix: false });
await app.close();

const paths: Record<string, Record<string, unknown>> = {};
const stack: string[] = [];
for (const line of tree.split('\n')) {
  const m = /^([│ ]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
  if (!m) continue;
  const depth = m[1]!.length / 4;
  stack.length = depth;
  const full = (stack[depth - 1] ?? '') + m[2]!;
  stack.push(full);
  if (!m[3] || full.includes('*') || !/^\/(api\/v1|health)/.test(full)) continue;
  const path = full.replace(/:(\w+)/g, '{$1}');
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
  for (const method of m[3].split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'head')) {
    (paths[path] ??= {})[method] = {
      responses: { 200: { description: 'ok' } },
      ...(parameters.length ? { parameters } : {}),
      ...(['post', 'put', 'patch'].includes(method) ? { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } } : {}),
    };
  }
}
process.stdout.write(JSON.stringify({
  openapi: '3.0.3', info: { title: 'Hivamis API', version: process.env.APP_VERSION ?? 'dev' }, paths,
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, security: [{ bearer: [] }],
}, null, 1));
process.exit(0);
