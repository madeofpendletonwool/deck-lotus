/**
 * Every route the API registers, read from src/server.js and src/routes/*.js, as
 * "METHOD /full/path". Test-only: the sidecar image doesn't carry the API's source.
 */
import { readFileSync } from 'fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

export function serverRoutes() {
  const server = read('src/server.js');
  // identifier -> { file, exported: 'default' | name }
  const imports = new Map();
  for (const [, name, file] of server.matchAll(/import (\w+) from '\.\/routes\/([\w-]+)\.js'/g)) {
    imports.set(name, { file, exported: 'default' });
  }
  for (const [, names, file] of server.matchAll(/import \{([^}]+)\} from '\.\/routes\/([\w-]+)\.js'/g)) {
    for (const n of names.split(',').map((s) => s.trim()).filter(Boolean)) imports.set(n, { file, exported: n });
  }
  const routes = new Set();
  for (const [, prefix, name] of server.matchAll(/app\.use\('([^']+)', (\w+)\)/g)) {
    const imp = imports.get(name);
    if (!imp) continue;
    const src = read(`src/routes/${imp.file}.js`);
    const variable = imp.exported === 'default' ? src.match(/export default (\w+)/)?.[1] : imp.exported;
    const re = new RegExp(`\\b${variable}\\.(get|post|put|patch|delete)\\(\\s*'([^']+)'`, 'g');
    for (const [, method, path] of src.matchAll(re)) {
      routes.add(`${method.toUpperCase()} ${prefix}${path === '/' ? '' : path}`);
    }
  }
  return routes;
}
