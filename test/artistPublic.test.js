'use strict';
// Spec 014: perfil público del artista (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Event = require('../src/models/event.model');
const User = require('../src/models/user.model');
const c = require('../src/controllers/event.controller');

let userFilter, userSelect, user, finds;
beforeEach(() => {
  userFilter = userSelect = null; finds = [];
  user = {
    uid: 'art1', email: 'x@y.cl', phone: '+569', role: 'root', avatar: 'https://foto',
    artistProfile: { artisticName: 'Los Gorriones', artistType: 'grupo', genre: 'Cumbia', bio: 'Hola' },
  };
  Event.updateMany = async () => ({});
  User.findOne = (f) => { userFilter = f; const q = { select(x) { userSelect = x; return q; }, lean: async () => user }; return q; };
  Event.find = (f) => {
    const call = { filter: f, select: null, sort: null, limit: null }; finds.push(call);
    const q = { select(x) { call.select = x; return q; }, sort(x) { call.sort = x; return q; }, limit(x) { call.limit = x; return q; }, lean: async () => [{ _id: 'e' }] };
    return q;
  };
});
// 027 G: la consulta de `hasFlyer` (por _id) no es una lista de eventos
const lists = () => finds.filter((f) => !('_id' in f.filter));
const res = () => ({ code: 0, body: null, status(x) { this.code = x; return this; }, json(j) { this.body = j; return this; } });
const req = (uid = 'art1') => ({ params: { uid } });

test('devuelve solo datos públicos del artista (CA-02, CA-06)', async () => {
  const r = res(); await c.getArtistPublic(req(), r);
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.artist, { uid: 'art1', artisticName: 'Los Gorriones', artistType: 'grupo', genre: 'Cumbia', bio: 'Hola' });
  const txt = JSON.stringify(r.body);
  for (const secret of ['x@y.cl', '+569', 'root', 'https://foto']) assert.ok(!txt.includes(secret), secret);
  assert.deepEqual(userFilter, { uid: 'art1', isArtist: true });
  assert.doesNotMatch(userSelect, /email|phone|role|avatar/);
});

test('próximos: vigentes por fecha; anteriores: finalizados, los 6 más recientes (CA-03, CA-04)', async () => {
  const r = res(); await c.getArtistPublic(req(), r);
  const [up, past] = finds;
  assert.deepEqual(up.filter, { artistId: 'art1', status: 'active' });
  assert.deepEqual(up.sort, { date: 1 });
  assert.deepEqual(past.filter, { artistId: 'art1', status: 'finished' });
  assert.deepEqual(past.sort, { date: -1 });
  assert.equal(past.limit, 6);
  const flyers = finds.find((f) => '_id' in f.filter);
  assert.ok(flyers, 'marca hasFlyer');
  assert.equal(flyers.select, '_id'); // nunca trae el flyer
  for (const f of lists()) { assert.match(f.select, /-flyer/); assert.match(f.select, /-attendees/); assert.match(f.select, /-savedBy/); }
});

test('los cancelados nunca se piden (CA-08)', async () => {
  const r = res(); await c.getArtistPublic(req(), r);
  assert.ok(lists().every((f) => f.filter.status !== 'cancelled' && typeof f.filter.status === 'string'));
});

test('no artista o cuenta eliminada → 404 NOT_FOUND (CA-07)', async () => {
  user = null; const r = res(); await c.getArtistPublic(req(), r);
  assert.equal(r.code, 404); assert.equal(r.body.code, 'NOT_FOUND'); assert.equal(finds.length, 0);
});

test('uid con caracteres raros u objeto → 404 sin tocar la base', async () => {
  for (const uid of ['a/b', '', { $ne: 1 }, 'x'.repeat(129)]) {
    userFilter = null; const r = res(); await c.getArtistPublic(req(uid), r);
    assert.equal(r.code, 404); assert.equal(userFilter, null);
  }
});
