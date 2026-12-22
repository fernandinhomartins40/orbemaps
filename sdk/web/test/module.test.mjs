import { test } from 'node:test';
import assert from 'node:assert/strict';

test('o módulo compilado pode ser carregado', async () => {
  const sdk = await import('../dist/index.js');
  assert.equal(typeof sdk, 'object');
});
