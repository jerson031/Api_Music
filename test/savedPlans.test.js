'use strict';
// Spec 019 CA-12–14: Guardados y Mis planes (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Event = require('../src/models/event.model');
const c = require('../src/controllers/event.controller');

const ID = '64b7f0c2a1b2c3d4e5f60718';
let lastFilter, lastUpdate, lastSelect, found;
beforeEach(() => {
  lastFilter = lastUpdate = lastSelect = null; found = { _id: ID };
  Event.updateMany = async () => ({});
  Event.findOneAndUpdate = async (f, u) => { lastFilter = f; lastUpdate = u; return found; };
  Event.exists = async (f) => { lastFilter = f; return found; };
  Event.find = (f) => { lastFilter = f; const q = { select(x) { lastSelect = x; return q; }, sort() { return q; }, limit() { return q; }, lean: async () => [] }; return q; };
});
const res = () => ({ code: 0, body: null, status(x) { this.code = x; return this; }, json(j) { this.body = j; return this; } });
const req = (extra = {}) => ({ params: { id: ID }, user: { uid: 'u1' }, ...extra });

test('guardar solo eventos vigentes y con el uid del usuario', async () => {
  const r = res(); await c.saveEvent(req(), r);
  assert.equal(r.code, 200); assert.equal(r.body.saved, true);
  assert.deepEqual(lastFilter, { _id: ID, status: 'active' });
  assert.deepEqual(lastUpdate, { $addToSet: { savedBy: 'u1' } });
});

test('guardar un evento terminado → 404', async () => {
  found = null; const r = res(); await c.saveEvent(req(), r);
  assert.equal(r.code, 404);
});

test('quitar de guardados se permite aunque el evento haya terminado', async () => {
  const r = res(); await c.unsaveEvent(req(), r);
  assert.equal(r.code, 200); assert.equal(r.body.saved, false);
  assert.deepEqual(lastFilter, { _id: ID });
  assert.deepEqual(lastUpdate, { $pull: { savedBy: 'u1' } });
});

test('Guardados: solo vigentes del usuario y sin datos privados ni flyer', async () => {
  const r = res(); await c.getMySaved(req(), r);
  assert.equal(r.code, 200);
  assert.deepEqual(lastFilter, { savedBy: 'u1', status: 'active' });
  assert.match(lastSelect, /-flyer/); assert.match(lastSelect, /-attendees/); assert.match(lastSelect, /-savedBy/);
});

test('Mis planes: eventos vigentes donde marcó Asistiré', async () => {
  const r = res(); await c.getMyPlans(req(), r);
  assert.deepEqual(lastFilter, { attendees: 'u1', status: 'active' });
});

test('id inválido → 400', async () => {
  const r = res(); await c.saveEvent(req({ params: { id: 'xx' } }), r);
  assert.equal(r.code, 400);
});
