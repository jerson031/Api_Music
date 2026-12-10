'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rangeUntil } = require('../src/rules/mapRange');

// Miércoles 9 dic 2026, 22:00 en Chile (01:00Z del 10)
const NOW = new Date('2026-12-10T01:00:00Z');

test('today → fin del 9 dic (hora de Chile)', () => {
  assert.equal(rangeUntil('today', NOW).toISOString(), '2026-12-10T02:59:59.999Z');
});
test('7d → fin del 15 dic (hoy + 6 días)', () => {
  assert.equal(rangeUntil('7d', NOW).toISOString(), '2026-12-16T02:59:59.999Z');
});
test('30d → fin del 7 ene', () => {
  assert.equal(rangeUntil('30d', NOW).toISOString(), '2027-01-08T02:59:59.999Z');
});
test('valor desconocido o ausente → hoy (versiones antiguas de la app)', () => {
  assert.equal(rangeUntil(undefined, NOW).getTime(), rangeUntil('today', NOW).getTime());
  assert.equal(rangeUntil('99y', NOW).getTime(), rangeUntil('today', NOW).getTime());
});
