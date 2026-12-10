'use strict';
// Spec 020: la ruta POST /events aplica las reglas de publicación (sin Mongo real).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Event = require('../src/models/event.model');
const { createEvent } = require('../src/controllers/event.controller');

const H = 3600 * 1000;
let agenda = [];   // eventos activos del artista en la "BD"
let created = null;

beforeEach(() => {
  agenda = []; created = null;
  Event.updateMany = async () => ({});
  Event.find = () => ({ select: () => ({ lean: async () => agenda }) });
  Event.create = async (d) => { created = d; return { _id: 'nuevo', ...d }; };
});

const body = (startMs, endMs) => ({
  name: 'Tocata', eventType: 'Tocata', musicType: 'Cumbia',
  date: new Date(startMs).toISOString(),
  ...(endMs ? { endDate: new Date(endMs).toISOString() } : {}),
  location: { lat: -33.43, lng: -70.63, address: 'Pío Nono 120' },
});
const call = async (b) => {
  const res = { code: 0, json: null, status(c) { this.code = c; return this; }, json(j) { this.json = j; return this; } };
  await createEvent({ body: b, user: { uid: 'a1', name: 'Colectivo' }, dbUser: {} }, res);
  return res;
};

test('con un evento en vivo, programar otro que se cruza → 409 OVERLAP con la hora disponible', async () => {
  const now = Date.now();
  agenda = [{ _id: 'live', date: new Date(now - 0.5 * H), endDate: new Date(now + 1.5 * H) }];
  const r = await call(body(now + 0.5 * H, now + 2 * H));
  assert.equal(r.code, 409);
  assert.equal(r.json.code, 'OVERLAP');
  assert.match(r.json.message, /desde las \d{2}:\d{2}/);
  assert.equal(created, null);
});

test('mientras la banda toca, el mánager programa el siguiente justo al terminar → 201', async () => {
  const now = Date.now();
  const end = now + 1.5 * H;
  agenda = [{ _id: 'live', date: new Date(now - 0.5 * H), endDate: new Date(end) }];
  const r = await call(body(end, end + 2 * H));
  assert.equal(r.code, 201);
  assert.ok(created);
});

test('evento en vivo sin hora de término cuenta 6 horas', async () => {
  const now = Date.now();
  agenda = [{ _id: 'live', date: new Date(now - 1 * H), endDate: null }];
  const r = await call(body(now + 3 * H, now + 4 * H)); // dentro de las 6 h
  assert.equal(r.code, 409);
  assert.equal(r.json.code, 'OVERLAP');
});

test('más de 3 meses adelante → 409 con mensaje claro', async () => {
  const r = await call(body(Date.now() + 100 * 24 * H, Date.now() + 100 * 24 * H + 2 * H));
  assert.equal(r.code, 409);
  assert.equal(r.json.code, 'TOO_FAR_AHEAD');
  assert.match(r.json.message, /3 meses/);
});

test('sin agenda, un evento válido se crea', async () => {
  const r = await call(body(Date.now() + 24 * H, Date.now() + 26 * H));
  assert.equal(r.code, 201);
});
