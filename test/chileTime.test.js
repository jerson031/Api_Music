'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tzOffsetMin, endOfLocalDay } = require('../src/utils/chileTime');

test('diciembre: Chile está en UTC-3', () => {
  assert.equal(tzOffsetMin(new Date('2026-12-09T12:00:00Z')), -180);
});

test('julio: Chile está en UTC-4', () => {
  assert.equal(tzOffsetMin(new Date('2026-07-09T12:00:00Z')), -240);
});

test('fin del día de Chile: 22:00 del 9 dic → 23:59:59.999 del 9 dic (02:59:59Z del 10)', () => {
  const end = endOfLocalDay(new Date('2026-12-10T01:00:00Z')); // 22:00 en Chile, 9 dic
  assert.equal(end.toISOString(), '2026-12-10T02:59:59.999Z');
});
