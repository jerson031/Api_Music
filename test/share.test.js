'use strict';
// Spec 015: página pública del evento compartido y assetlinks (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Event = require('../src/models/event.model');
const c = require('../src/controllers/share.controller');

const ID = '64b7f0c2a1b2c3d4e5f60718';
const HOUR = 3600 * 1000;
let found, lastSelect;
beforeEach(() => {
  lastSelect = null;
  found = {
    _id: ID, name: 'Noche <script>alert(1)</script>', artistName: 'Los "Gorriones"', eventType: 'Tocata', musicType: 'Cumbia',
    date: new Date(Date.now() + 2 * HOUR), endDate: null, status: 'active', isFree: false, price: 5000,
    location: { address: 'Bar Uno · Calle 123' }, flyer: '/9j/AAAA',
    attendees: ['secret-uid'], savedBy: ['secret-uid2'], artistId: 'art-uid',
  };
  Event.findById = () => { const q = { select(x) { lastSelect = x; return q; }, lean: async () => found }; return q; };
});
const res = () => ({
  code: 0, body: null, headers: {},
  set(h) { Object.assign(this.headers, h); return this; },
  status(x) { this.code = x; return this; },
  send(b) { this.body = b; return this; }, json(j) { this.body = j; return this; },
  sendStatus(x) { this.code = x; return this; },
});
const req = (id = ID) => ({ params: { id }, protocol: 'https', get: () => 'api.test' });

test('página con vista previa: título, fecha, precio e imagen (CA-02)', async () => {
  const r = res(); await c.eventPage(req(), r);
  assert.equal(r.code, 200);
  assert.match(r.body, /<meta property="og:title" content="Noche &lt;script&gt;/);
  assert.match(r.body, /og:image" content="https:\/\/api\.test\/e\/64b7f0c2a1b2c3d4e5f60718\/flyer"/);
  assert.match(r.body, /\$5\.000/);
  assert.match(r.body, /Bar Uno/);
  assert.match(r.body, /package=com\.localbeats\.app/);
});

test('escapa el HTML de los datos del evento', async () => {
  const r = res(); await c.eventPage(req(), r);
  assert.ok(!r.body.includes('<script>alert(1)'));
  assert.ok(r.body.includes('Los &quot;Gorriones&quot;'));
  assert.match(r.headers['Content-Security-Policy'], /default-src 'none'/);
});

test('nunca expone datos privados (CA-09)', async () => {
  const r = res(); await c.eventPage(req(), r);
  for (const s of ['secret-uid', 'art-uid', 'Calle 123']) assert.ok(!r.body.includes(s), s);
  assert.doesNotMatch(lastSelect, /attendees|savedBy|artistId/);
});

test('cancelado, terminado o inexistente → «ya no está disponible» sin datos (CA-05)', async () => {
  const cases = [
    { ...found, status: 'cancelled' },
    { ...found, status: 'finished' },
    { ...found, date: new Date(Date.now() - 7 * HOUR) },
    { ...found, endDate: new Date(Date.now() - HOUR), date: new Date(Date.now() - 2 * HOUR) },
    null,
  ];
  for (const e of cases) {
    found = e; const r = res(); await c.eventPage(req(), r);
    assert.equal(r.code, 404); assert.match(r.body, /ya no está disponible/); assert.ok(!r.body.includes('Noche'));
  }
  const r = res(); await c.eventPage(req('xx'), r); assert.equal(r.code, 404);
});

test('en vivo sigue disponible', () => {
  assert.equal(c.isAvailable({ status: 'active', date: new Date(Date.now() - HOUR), endDate: new Date(Date.now() + HOUR) }), true);
});

test('flyer: imagen solo de eventos vigentes y con tipo reconocido', async () => {
  let r = res(); await c.eventFlyer(req(), r);
  assert.equal(r.headers['Content-Type'], 'image/jpeg');
  found = { ...found, flyer: 'PHN2Zz4=' }; r = res(); await c.eventFlyer(req(), r); assert.equal(r.code, 404); // <svg> no
  found = { ...found, flyer: '/9j/AAAA', status: 'cancelled' }; r = res(); await c.eventFlyer(req(), r); assert.equal(r.code, 404);
});

test('assetlinks: solo huellas SHA-256 válidas', () => {
  const ok = Array(32).fill('AB').join(':');
  process.env.ANDROID_CERT_SHA256 = `${ok.toLowerCase()}, basura`;
  const r = res(); c.assetLinks({}, r);
  assert.deepEqual(r.body[0].target.sha256_cert_fingerprints, [ok]);
  assert.equal(r.body[0].target.package_name, 'com.localbeats.app');
  process.env.ANDROID_CERT_SHA256 = ''; const r2 = res(); c.assetLinks({}, r2); assert.deepEqual(r2.body, []);
});
