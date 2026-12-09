import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fieldOptionLabel, resourceFields } from '../src/lib/resourceForms.ts';

const templates = {
  clients: ['client/add', 'client/edit'],
  tunnels: ['index/add', 'index/edit'],
  hosts: ['index/hadd', 'index/hedit'],
};
for (const [resource, paths] of Object.entries(templates)) {
  // IDs come from the editor context, while the host route composer sends
  // its final location and rewrite via location and path_rewrite.
  const mapped = new Set(['id', 'client_id', 'hr_kind', 'hr_rw', ...resourceFields[resource].map(field => field.key)]);
  for (const path of paths) {
    const source = readFileSync(new URL('../../views/' + path + '.html', import.meta.url), 'utf8');
    const fields = [...source.matchAll(/\bname="([a-z][a-z0-9_]+)"/g)].map(match => match[1]);
    assert(fields.length > 10, path);
    for (const field of fields) assert(mapped.has(field), path + ': missing ' + field);
  }
}
for (const fields of Object.values(resourceFields)) {
  for (const field of fields) {
    for (const value of field.options ?? []) {
      if (/^\d+$/.test(value)) assert.notEqual(fieldOptionLabel(field, value), value, field.key);
    }
  }
}
console.log('passed: client, tunnel and host add/edit field mapping');
