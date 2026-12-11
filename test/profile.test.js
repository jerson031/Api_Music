'use strict';
// Spec 019 CA-20: GET /api/users/profile (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/user.model');
const c = require('../src/controllers/user.controller');

let found, lastFilter;
beforeEach(() => {
  found = { uid: 'u1', email: 'a@b.cl', name: 'Ana', isArtist: false };
  User.findOne = async (f) => { lastFilter = f; return found; };
});
const res = () => ({ code: 0, body: null, status(x) { this.code = x; return this; }, json(j) { this.body = j; return this; } });

test('devuelve el perfil del dueño del token', async () => {
  const r = res(); await c.getProfile({ user: { uid: 'u1' } }, r);
  assert.equal(r.code, 200);
  assert.deepEqual(lastFilter, { uid: 'u1' });
  assert.equal(r.body.user.name, 'Ana');
});

test('cuenta que ya no existe → 404 con código USER_NOT_FOUND', async () => {
  found = null; const r = res(); await c.getProfile({ user: { uid: 'u1' } }, r);
  assert.equal(r.code, 404);
  assert.equal(r.body.code, 'USER_NOT_FOUND');
});

test('error de base de datos → 500 sin ese código (no debe cerrar sesión)', async () => {
  User.findOne = async () => { throw new Error('mongo caído'); };
  const r = res(); await c.getProfile({ user: { uid: 'u1' } }, r);
  assert.equal(r.code, 500);
  assert.notEqual(r.body.code, 'USER_NOT_FOUND');
});
