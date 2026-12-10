'use strict';
// Spec 013: editar, cancelar y nombre artístico (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Event = require('../src/models/event.model');
const User = require('../src/models/user.model');
const { updateEvent, cancelEvent } = require('../src/controllers/event.controller');
const { upsertArtistProfile } = require('../src/controllers/user.controller');

const H = 3600 * 1000;
const ID = '64b000000000000000000001';
let stored;   // el evento en la "BD"
let agenda;   // eventos activos del artista (para las reglas 020)
let setData;  // lo que se escribió con findOneAndUpdate
let manyCall; // llamada a updateMany

const query = (v) => ({ select() { return this; }, lean: async () => v, then: (r, j) => Promise.resolve(v).then(r, j) });

beforeEach(() => {
  setData = null; manyCall = null;
  const now = Date.now();
  stored = {
    _id: ID, artistId: 'a1', status: 'active', name: 'Tocata', eventType: 'Tocata', musicType: 'Cumbia',
    date: new Date(now + 24 * H), endDate: new Date(now + 26 * H),
    location: { lat: -33.43, lng: -70.63, address: 'Pío Nono 120' },
  };
  agenda = [];
  Event.updateMany = async (q, u) => { manyCall = { q, u }; return {}; };
  Event.find = () => ({ select: () => ({ lean: async () => agenda }) });
  Event.findOne = (q) => query(q.artistId === stored.artistId && String(q._id) === ID ? stored : null);
  Event.findOneAndUpdate = (q, u) => {
    setData = u;
    const ok = stored.status === 'active' && (!q.date || stored.date > q.date.$gt);
    return query(ok ? { ...stored, ...(u.$set || u) } : null);
  };
});

const res = () => ({ code: 0, json: null, status(c) { this.code = c; return this; }, json(j) { this.json = j; return this; } });
const edit = async (body, uid = 'a1') => { const r = res(); await updateEvent({ params: { id: ID }, body, user: { uid } }, r); return r; };
const cancel = async (uid = 'a1') => { const r = res(); await cancelEvent({ params: { id: ID }, user: { uid } }, r); return r; };
const full = (over = {}) => ({
  name: 'Tocata', eventType: 'Tocata', musicType: 'Cumbia',
  date: stored.date.toISOString(), endDate: stored.endDate.toISOString(),
  location: { ...stored.location }, ...over,
});

test('CA-02/04: editar un programado sin cambiar horario no choca consigo mismo', async () => {
  agenda = [{ _id: ID, date: stored.date, endDate: stored.endDate }];
  const r = await edit(full({ name: 'Tocata acústica' }));
  assert.equal(r.code, 200);
  assert.equal(setData.$set.name, 'Tocata acústica');
});

test('CA-04: mover el horario encima de otro evento propio → 409 OVERLAP', async () => {
  const other = new Date(Date.now() + 48 * H);
  agenda = [{ _id: ID, date: stored.date, endDate: stored.endDate }, { _id: 'otro', date: other, endDate: new Date(other.getTime() + 2 * H) }];
  const r = await edit(full({ date: new Date(other.getTime() + H).toISOString(), endDate: new Date(other.getTime() + 3 * H).toISOString() }));
  assert.equal(r.code, 409);
  assert.equal(r.json.code, 'OVERLAP');
});

test('CA-03: en vivo se puede alargar el término, pero inicio, tipo y ubicación se conservan', async () => {
  const now = Date.now();
  stored.date = new Date(now - 1 * H);
  stored.endDate = new Date(now + 1 * H);
  agenda = [{ _id: ID, date: stored.date, endDate: stored.endDate }];
  const r = await edit(full({
    name: 'Otro nombre', eventType: 'DJ Set', date: new Date(now + 5 * H).toISOString(),
    endDate: new Date(now + 3 * H).toISOString(), location: { lat: 0, lng: 0 }, description: 'Se alarga',
  }));
  assert.equal(r.code, 200);
  assert.equal(setData.$set.name, 'Tocata');
  assert.equal(setData.$set.eventType, 'Tocata');
  assert.equal(setData.$set.date.getTime(), stored.date.getTime());
  assert.equal(setData.$set.location.lat, -33.43);
  assert.equal(setData.$set.description, 'Se alarga');
  assert.equal(setData.$set.endDate.getTime(), now + 3 * H);
});

test('CA-05: otro artista no puede editar ni cancelar → 404', async () => {
  assert.equal((await edit(full(), 'intruso')).code, 404);
  assert.equal((await cancel('intruso')).code, 404);
});

test('CA-05: un evento finalizado o cancelado no se edita → 409 NOT_EDITABLE', async () => {
  stored.status = 'finished';
  const r = await edit(full());
  assert.equal(r.code, 409);
  assert.equal(r.json.code, 'NOT_EDITABLE');
});

test('flyer: si no viene, se conserva; null lo quita', async () => {
  await edit(full());
  assert.ok(!('flyer' in setData.$set));
  await edit(full({ flyer: null }));
  assert.equal(setData.$set.flyer, null);
});

test('CA-06: cancelar un programado lo deja cancelled', async () => {
  const r = await cancel();
  assert.equal(r.code, 200);
  assert.equal(setData.status, 'cancelled');
});

test('CA-06: un evento en vivo no se cancela (se finaliza) → 400 IS_LIVE', async () => {
  stored.date = new Date(Date.now() - H);
  const r = await cancel();
  assert.equal(r.code, 400);
  assert.equal(r.json.code, 'IS_LIVE');
  assert.equal(setData, null);
});

test('CA-08: al cambiar el nombre artístico se actualizan sus eventos activos', async () => {
  User.findOneAndUpdate = async () => ({ uid: 'a1' });
  const r = res();
  await upsertArtistProfile({ user: { uid: 'a1' }, body: { artisticName: 'Los Nuevos', artistType: 'grupo', genre: 'Cumbia' } }, r);
  assert.equal(r.code, 200);
  assert.deepEqual(manyCall.q, { artistId: 'a1', status: 'active' });
  assert.equal(manyCall.u.artistName, 'Los Nuevos');
});
