import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sortLocationTree } = require('../src/modules/locations/location-order.ts');

function location(code, sortOrder = 0, children = []) {
  return { id: code, code, name: code, sortOrder, children };
}

test('sorts numbered sibling locations naturally at every tree level', () => {
  const roots = [
    location('MAG-2', 0, [location('REG-10', 0, [location('POL-11'), location('POL-2')]), location('REG-2'), location('REG-1')]),
    location('MAG-10'),
    location('MAG-1'),
  ];

  sortLocationTree(roots);

  assert.deepEqual(roots.map((node) => node.code), ['MAG-1', 'MAG-2', 'MAG-10']);
  assert.deepEqual(roots[1].children.map((node) => node.code), ['REG-1', 'REG-2', 'REG-10']);
  assert.deepEqual(roots[1].children[2].children.map((node) => node.code), ['POL-2', 'POL-11']);
});

test('keeps manually assigned sort order ahead of natural code order', () => {
  const siblings = [location('REG-2', 10), location('REG-10', 0), location('REG-1', 0)];
  sortLocationTree(siblings);
  assert.deepEqual(siblings.map((node) => node.code), ['REG-1', 'REG-10', 'REG-2']);
});
