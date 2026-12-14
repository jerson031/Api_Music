'use strict';
// Spec 025: entradas con Mercado Pago (sin Mongo ni red: modelos y MP simulados).
process.env.TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.MP_CLIENT_ID = 'cid'; process.env.MP_CLIENT_SECRET = 'cs';
process.env.MP_WEBHOOK_SECRET = 'whsec'; process.env.PUBLIC_URL = 'https://api.test';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { unitQuote, quote, quoteLines } = require('../src/rules/ticketPricing');
const { validateTypes, typeStatus, buildLines } = require('../src/rules/ticketTypes');
const { seal, open } = require('../src/utils/secretBox');
const { qrFor, readQr, WINDOW_MS } = require('../src/rules/ticketQr');
const mp = require('../src/services/mercadoPago');
const svc = require('../src/services/tickets.service');
const { artistMetrics, eventSummary } = require('../src/rules/ticketMetrics');
const { makeState, readState, webhook } = require('../src/controllers/payment.controller');
const Event = require('../src/models/event.model');
const Order = require('../src/models/order.model');
const Ticket = require('../src/models/ticket.model');
const Guest = require('../src/models/guest.model');
const User = require('../src/models/user.model');
const MpAccount = require('../src/models/mpAccount.model');
const ctl = require('../src/controllers/ticket.controller');

const EV = '64b0000000000000000000e1';
const OR = '64b0000000000000000000a1';
const TK = '64b0000000000000000000c1';
const mongoose = require('mongoose');
const T1 = new mongoose.Types.ObjectId('64b0000000000000000000f1');
const T2 = new mongoose.Types.ObjectId('64b0000000000000000000f2');
const T3 = new mongoose.Types.ObjectId('64b0000000000000000000f3');
const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } });
const q = (v) => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => v, then: (r, j) => Promise.resolve(v).then(r, j) });

// ── Precio ───────────────────────────────────────────────────────────────────
test('precio: $5.000 → el fan paga $5.460 (cargo $460, Bandada $250)', () => {
  assert.deepEqual(unitQuote(5000), { price: 5000, total: 5460, charge: 460, marketplaceFee: 250 });
  assert.equal(unitQuote(10000).total, 10920);
  assert.equal(unitQuote(1000).total, 1100);
});

test('precio: 2 entradas = 2 × la unitaria (el desglose siempre cuadra)', () => {
  const r = quote(5000, 2);
  assert.equal(r.total, 10920); assert.equal(r.charge, 920); assert.equal(r.subtotal, 10000); assert.equal(r.marketplaceFee, 500);
  assert.equal(r.subtotal + r.charge, r.total);
});

test('precio: lo que queda al artista nunca es menor al precio', () => {
  for (const p of [1000, 1990, 3500, 5000, 7777, 15000, 50000]) {
    const u = unitQuote(p);
    const net = u.total - u.total * (0.0319 * 1.19) - u.marketplaceFee;
    assert.ok(net >= p, `precio ${p}: llega ${net}`);
  }
});

// ── Cifrado y QR ─────────────────────────────────────────────────────────────
test('CA-14: los tokens se guardan cifrados y no se pueden alterar', () => {
  const box = seal('APP_USR-secreto');
  assert.ok(!box.includes('secreto'));
  assert.equal(open(box), 'APP_USR-secreto');
  const parts = box.split(':'); parts[3] = Buffer.from('otro').toString('base64');
  assert.throws(() => open(parts.join(':')));
});

test('CA-10: el QR vale en su ventana y la anterior; después vence', () => {
  const t0 = 1_800_000_000_000;
  const { code, expiresIn } = qrFor(TK, t0);
  assert.ok(expiresIn > 0 && expiresIn <= 30);
  assert.deepEqual(readQr(code, t0), { ok: true, ticketId: TK });
  assert.equal(readQr(code, t0 + WINDOW_MS).ok, true);
  assert.equal(readQr(code, t0 + 2 * WINDOW_MS + 1).reason, 'EXPIRED');
});

test('CA-10: un QR inventado o alterado no pasa', () => {
  const { code } = qrFor(TK);
  const p = code.split('.');
  assert.equal(readQr(`B1.${'64b0000000000000000000c2'}.${p[2]}.${p[3]}`).reason, 'SIGNATURE');
  assert.equal(readQr('hola').reason, 'FORMAT');
  assert.equal(readQr(`${code}x`).reason, 'SIGNATURE');
});

// ── Webhook ──────────────────────────────────────────────────────────────────
const signed = (dataId, requestId, ts = '1742505638683', secret = 'whsec') =>
  `ts=${ts},v1=${crypto.createHmac('sha256', secret).update(`id:${dataId};request-id:${requestId};ts:${ts};`).digest('hex')}`;

test('CA-06: la firma del aviso se valida con la clave secreta', () => {
  assert.equal(mp.verifySignature({ xSignature: signed('123', 'req-1'), xRequestId: 'req-1', dataId: '123' }), true);
  assert.equal(mp.verifySignature({ xSignature: signed('123', 'req-1', undefined, 'otra'), xRequestId: 'req-1', dataId: '123' }), false);
  assert.equal(mp.verifySignature({ xSignature: signed('123', 'req-1'), xRequestId: 'req-1', dataId: '124' }), false);
  assert.equal(mp.verifySignature({ xSignature: undefined, xRequestId: 'req-1', dataId: '123' }), false);
});

test('OAuth: el state firmado vence a los 15 min y no se puede falsificar', () => {
  const now = Date.now();
  assert.equal(readState(makeState('uid1', now), now + 60_000), 'uid1');
  assert.equal(readState(makeState('uid1', now), now + 16 * 60_000), null);
  assert.equal(readState(makeState('uid1', now).replace('uid1', 'uid2'), now), null);
});

// ── Confirmación del pago ────────────────────────────────────────────────────
let order; let ev; let inserted; let refunds; let incs;
const typeOf = (id) => ev.ticketTypes.find((t) => String(t._id) === String(id));
/** Aplica un $inc (con arrayFilters) sobre una copia; si el filtro pide cupo, lo valida antes de guardar. */
const applyInc = (f, u, opts = {}) => {
  if (f.status && ev.status !== f.status) return null;
  const next = structuredClone({ ...ev, ticketTypes: ev.ticketTypes.map((t) => ({ ...t, _id: String(t._id) })) });
  for (const [k, v] of Object.entries(u.$inc || {})) {
    const m = k.match(/^ticketTypes\.\$\[(t\d+)\]\.(\w+)$/);
    if (m) {
      const af = (opts.arrayFilters || []).find((a) => `${m[1]}._id` in a);
      const t = next.ticketTypes.find((x) => String(x._id) === String(af[`${m[1]}._id`]));
      t[m[2]] += v;
    } else next[k] += v;
  }
  if (f.$or || f.$and) {
    const used = next.ticketsSold + next.ticketsHeld + next.doorSold + next.guestCount;
    if (next.capacity != null && used > next.capacity) return null;
    if (next.ticketTypes.some((t) => t.limit != null && t.sold + t.held > t.limit)) return null;
  }
  incs.push(u.$inc);
  for (const k of Object.keys(next)) if (k !== 'ticketTypes') ev[k] = next[k];
  next.ticketTypes.forEach((t, i) => { ev.ticketTypes[i].sold = t.sold; ev.ticketTypes[i].held = t.held; });
  return { ...ev };
};
const general = () => ({ _id: T1, name: 'General', kind: 'single', price: 5000, people: 1, limit: null, salesEnd: null, startsAfter: null, sold: 0, held: 0 });
const item = (t, units) => ({ typeId: t._id, name: t.name, kind: t.kind, people: t.people, units, unitPrice: t.price, unitTotal: unitQuote(t.price).total, subtotal: t.price * units, total: unitQuote(t.price).total * units, marketplaceFee: unitQuote(t.price).marketplaceFee * units });
beforeEach(() => {
  ev = { _id: EV, status: 'active', artistId: 'art', name: 'Tocata', price: 5000, capacity: 120, ticketsSold: 0, ticketsHeld: 0, doorSold: 0, guestCount: 0, date: new Date(Date.now() + 86_400_000), ticketing: { enabled: true, paused: false, closesAt: null }, ticketTypes: [general()] };
  order = { _id: OR, eventId: EV, artistId: 'art', buyerUid: 'fan', items: [item(general(), 2)], seats: 2, subtotal: 10000, total: 10920, status: 'pending', holdActive: true, paymentId: null };
  inserted = []; refunds = []; incs = [];
  Order.findOneAndUpdate = async (f, u) => {
    if ('paymentId' in f && f.paymentId === null) {
      if (order.paymentId !== null || !f.status.$in.includes(order.status)) return null;
      order.paymentId = u.$set.paymentId; return { ...order };
    }
    if (f.holdActive === true) { if (!order.holdActive) return null; order.holdActive = false; return { ...order }; }
    return null;
  };
  Order.updateOne = async (f, u) => { Object.assign(order, u.$set || u); return {}; };
  Event.findOneAndUpdate = async (f, u, o) => applyInc(f, u, o);
  Event.updateOne = async (f, u, o) => { applyInc({}, u, o); return {}; };
  Event.findById = () => q(ev);
  Ticket.insertMany = async (docs) => { inserted.push(...docs); return docs; };
  Ticket.updateMany = async () => ({});
  mp.refundPayment = async (token, id) => { refunds.push(id); return { id: 1 }; };
});

const approved = (over = {}) => ({ id: 999, status: 'approved', external_reference: OR, transaction_amount: 10920, currency_id: 'CLP', ...over });

test('CA-05: pago aprobado con reserva vigente → 2 entradas y reserva pasa a vendida', async () => {
  ev.ticketsHeld = 2; ev.ticketTypes[0].held = 2;
  assert.equal(await svc.confirmPayment(order, approved(), 'tok'), 'paid');
  assert.equal(order.status, 'paid');
  assert.equal(ev.ticketTypes[0].sold, 2); assert.equal(ev.ticketTypes[0].held, 0);
  assert.equal(inserted.length, 2);
  assert.deepEqual(inserted.map((t) => `${t.n}/${t.of}`), ['1/2', '2/2']);
  assert.equal(ev.ticketsSold, 2); assert.equal(ev.ticketsHeld, 0);
});

test('CA-06: el mismo pago avisado dos veces emite una sola vez', async () => {
  ev.ticketsHeld = 2; ev.ticketTypes[0].held = 2;
  await svc.confirmPayment(order, approved(), 'tok');
  assert.equal(await svc.confirmPayment({ ...order, paymentId: null }, approved(), 'tok'), 'duplicate');
  assert.equal(inserted.length, 2);
});

test('CA-08: un pago con otro monto, moneda o referencia no emite entradas', async () => {
  assert.equal(await svc.confirmPayment(order, approved({ transaction_amount: 100 }), 'tok'), 'mismatch');
  assert.equal(await svc.confirmPayment(order, approved({ currency_id: 'USD' }), 'tok'), 'mismatch');
  assert.equal(await svc.confirmPayment(order, approved({ external_reference: 'otra' }), 'tok'), 'mismatch');
  assert.equal(await svc.confirmPayment(order, approved({ status: 'rejected' }), 'tok'), 'not_approved');
  assert.equal(inserted.length, 0);
});

test('CA-07: reserva vencida y sin cupo → se devuelve el pago solo', async () => {
  order.holdActive = false; order.status = 'expired';
  ev.ticketsSold = 119;
  assert.equal(await svc.confirmPayment(order, approved(), 'tok'), 'refunded');
  assert.deepEqual(refunds, ['999']);
  assert.equal(order.refundReason, 'NO_CAPACITY');
  assert.equal(inserted.length, 0);
});

test('CA-07: reserva vencida pero con cupo → igual se emiten', async () => {
  order.holdActive = false; order.status = 'expired';
  assert.equal(await svc.confirmPayment(order, approved(), 'tok'), 'paid');
  assert.equal(ev.ticketsSold, 2);
});

test('CA-12: si el evento se canceló mientras pagaba, se devuelve', async () => {
  ev.status = 'cancelled'; ev.ticketsHeld = 2; ev.ticketTypes[0].held = 2;
  assert.equal(await svc.confirmPayment(order, approved(), 'tok'), 'refunded');
  assert.equal(order.refundReason, 'CANCELLED');
  assert.equal(ev.ticketsHeld, 0);
});

// ── Compra (controlador) ─────────────────────────────────────────────────────
const buy = async (body, uid = 'fan') => { const r = res(); await ctl.checkout({ params: { id: EV }, body, user: { uid } }, r); return r; };

test('CA-03/08: la compra usa el precio del servidor y la comisión de Bandada', async () => {
  let pref;
  Order.find = () => q([]);
  Order.create = async (d) => ({ ...d, _id: OR });
  MpAccount.findOne = () => ({ select: async () => ({ expiresAt: new Date(Date.now() + 100 * 86_400_000), accessToken: seal('tok'), refreshToken: seal('r') }) });
  mp.createPreference = async (token, body) => { pref = { token, body }; return { id: 'pref1', init_point: 'https://mp/real', sandbox_init_point: 'https://mp/sandbox' }; };
  ev.ticketTypes.push({ _id: T2, name: 'Combo 4 amigos', kind: 'combo', price: 16000, people: 4, limit: 10, salesEnd: null, startsAfter: null, sold: 0, held: 0 });
  const r = await buy({ items: [{ typeId: String(T1), units: 2 }, { typeId: String(T2), units: 1 }], price: 1, total: 1 });
  assert.equal(r.code, 201);
  assert.equal(pref.token, 'tok');
  assert.deepEqual(pref.body.items.map((i) => [i.quantity, i.unit_price]), [[2, 5460], [1, 17470]]);
  assert.equal(pref.body.marketplace_fee, 500 + 800);
  assert.equal(ev.ticketsHeld, 6, '2 generales + combo de 4 personas');
  assert.equal(ev.ticketTypes[1].held, 1);
  assert.equal(pref.body.external_reference, OR);
  assert.equal(pref.body.binary_mode, true);
  assert.equal(r.body.checkoutUrl, 'https://mp/sandbox');
});

test('compra: la app vieja que manda qty compra del primer tipo a la venta', async () => {
  Order.find = () => q([]);
  Order.create = async (d) => ({ ...d, _id: OR });
  MpAccount.findOne = () => ({ select: async () => ({ expiresAt: new Date(Date.now() + 100 * 86_400_000), accessToken: seal('tok'), refreshToken: seal('r') }) });
  mp.createPreference = async () => ({ id: 'p', init_point: 'u' });
  assert.equal((await buy({ qty: 3 })).code, 201);
  assert.equal(ev.ticketTypes[0].held, 3);
});

test('compra: más de 6, sin cupo, pausada o propia → rechazada', async () => {
  Order.find = () => q([]);
  assert.equal((await buy({ qty: 7 })).code, 400);
  ev.ticketsSold = 119;
  assert.equal((await buy({ qty: 2 })).body.code, 'NOT_ENOUGH');
  assert.equal((await buy({ items: [{ typeId: String(T3), units: 1 }] })).body.code, 'BAD_TYPE');
  ev.ticketsSold = 0; ev.ticketing.paused = true;
  assert.equal((await buy({ qty: 1 })).body.code, 'PAUSED');
  ev.ticketing.paused = false;
  assert.equal((await buy({ qty: 1 }, 'art')).body.code, 'OWN_EVENT');
  ev.date = new Date(Date.now() - 1000);
  assert.equal((await buy({ qty: 1 })).body.code, 'CLOSED');
});

// ── Escáner ──────────────────────────────────────────────────────────────────
test('CA-11: válida la primera vez, «ya se usó» la segunda; otro artista no puede', async () => {
  const ticket = { _id: TK, eventId: EV, ownerUid: 'fan', n: 1, of: 2, status: 'valid', usedAt: null };
  Event.findOne = (f) => q(f.artistId === 'art' ? ev : null);
  Ticket.findOneAndUpdate = (f, u) => q((!f.status || ticket.status === f.status) && String(f.eventId) === EV ? Object.assign(ticket, u.$set) : null);
  Ticket.findById = () => q(ticket);
  Ticket.countDocuments = async () => (ticket.status === 'used' ? 1 : 0);
  Guest.find = () => q([]);
  User.findOne = () => q({ name: 'Ana Pérez' });
  const scan = async (code, uid = 'art') => { const r = res(); await ctl.scan({ params: {}, body: { eventId: EV, code }, user: { uid } }, r); return r; };
  const { code } = qrFor(TK);
  const a = await scan(code);
  assert.equal(a.body.result, 'valid'); assert.equal(a.body.holder, 'Ana Pérez'); assert.equal(a.body.inside, 1);
  assert.equal((await scan(code)).body.result, 'used');
  assert.equal((await scan('B1.x')).body.result, 'invalid');
  assert.equal((await scan(code, 'otro')).code, 404);
});

// ── Métricas ─────────────────────────────────────────────────────────────────
test('M1: te llegaron = vendido − devuelto; asistencia de eventos pasados', () => {
  const now = Date.now();
  const o = (eventId, qty, status) => ({ eventId, seats: qty, subtotal: 5000 * qty, total: 5460 * qty, marketplaceFee: 250 * qty, status, paidAt: new Date(now - 86_400_000) });
  const m = artistMetrics({
    now,
    orders: [o('a', 120, 'paid'), o('b', 86, 'paid'), o('c', 50, 'paid'), o('d', 12, 'refunded')],
    events: [
      { _id: 'a', name: 'Rock', status: 'finished', date: new Date(now - 10 * 86_400_000), ticketsSold: 120, capacity: 120 },
      { _id: 'b', name: 'Cumbia', status: 'active', date: new Date(now + 86_400_000), ticketsSold: 86, capacity: 120 },
      { _id: 'c', name: 'Lumen', status: 'finished', date: new Date(now - 20 * 86_400_000), ticketsSold: 50, capacity: 60 },
      { _id: 'd', name: 'Parque', status: 'cancelled', date: new Date(now - 30 * 86_400_000), ticketsSold: 0, capacity: 80 },
    ],
    attendance: { a: 112, c: 41 },
  });
  assert.equal(m.soldAmount, 1_340_000); assert.equal(m.refundedAmount, 60_000); assert.equal(m.artistGets, 1_280_000);
  assert.equal(m.sold, 256); assert.equal(m.refunded, 12); assert.equal(m.attended, 153); assert.equal(m.attendanceRate, 90);
  assert.equal(m.weekly[7], 256);
  assert.equal(m.events.find((e) => e.eventId === 'd').artistGets, 0);
});

test('M2: desglose del cargo — Mercado Pago y Bandada', () => {
  const s = eventSummary({
    event: { capacity: 120, doorSold: 0, guestCount: 0 },
    orders: [{ seats: 120, subtotal: 600_000, total: 655_200, marketplaceFee: 30_000, status: 'paid', items: [{ typeId: T1, name: 'General', units: 120, people: 1, subtotal: 600_000 }] }],
    usedTickets: 112,
  });
  assert.equal(s.fansPaid, 655_200); assert.equal(s.artistGets, 600_000);
  assert.equal(s.charge, 55_200); assert.equal(s.bandadaFee, 30_000); assert.equal(s.mpFee, 25_200);
  assert.equal(s.inside, 112);
  assert.deepEqual(s.byType.map((t) => [t.name, t.people, t.artistGets]), [['General', 120, 600_000]]);
});

// ── Aforo en el evento (CA-02) ───────────────────────────────────────────────
const evCtl = require('../src/controllers/event.controller');
const editBody = (over = {}) => ({
  name: 'Tocata', eventType: 'Tocata', musicType: 'Cumbia', date: ev.date.toISOString(),
  location: { lat: -38.7, lng: -72.6, address: 'La Cueva' }, isFree: false, price: 5000, ...over,
});
const edit = async (body) => {
  Event.findOne = () => q({ ...ev, location: { lat: -38.7, lng: -72.6, address: 'La Cueva' } });
  Event.find = () => q([]);
  Event.updateMany = async () => ({});
  let set = null;
  Event.findOneAndUpdate = (f, u) => { set = { f, u }; return { select: async () => ({ ...ev, ...u.$set }) }; };
  const r = res(); await evCtl.updateEvent({ params: { id: EV }, body, user: { uid: 'art' } }, r);
  return { r, set };
};

test('CA-02: vender entradas exige precio ≥ $1.000 y aforo', async () => {
  ev.ticketing.enabled = false;
  assert.match((await edit(editBody({ sellTickets: true, capacity: null }))).r.body.message, /aforo/);
  assert.match((await edit(editBody({ sellTickets: true, capacity: 50, price: 500 }))).r.body.message, /1\.000/);
  assert.match((await edit(editBody({ sellTickets: true, capacity: 50, isFree: true }))).r.body.message, /gratis/);
});

test('CA-02: en eventos gratis el aforo es opcional', async () => {
  ev.ticketing.enabled = false;
  const { r, set } = await edit(editBody({ isFree: true, capacity: null }));
  assert.equal(r.code, 200);
  assert.equal(set.u.$set.capacity, null);
});

test('CA-02: no se baja el aforo bajo lo ocupado ni se quita la venta con ventas', async () => {
  ev.ticketsSold = 86; ev.guestCount = 6;
  assert.equal((await edit(editBody({ sellTickets: true, capacity: 90 }))).r.body.code, 'CAPACITY_BELOW_SOLD');
  assert.equal((await edit(editBody({ sellTickets: false, capacity: 120 }))).r.body.code, 'HAS_SALES');
  const ok = await edit(editBody({ sellTickets: true, capacity: 92 }));
  assert.equal(ok.r.code, 200);
  assert.ok(ok.set.f.$expr, 'el update revisa el aforo de forma atómica');
});

test('CA-02: si la app no manda aforo ni venta, se conservan', async () => {
  const { set } = await edit(editBody());
  assert.equal(set.u.$set.capacity, 120);
  assert.equal(set.u.$set['ticketing.enabled'], true);
});

test('CA-16: invitar con +1 ocupa 2 cupos; sin cupo se rechaza', async () => {
  Event.findOne = () => q(ev);
  Guest.create = async (d) => ({ ...d, _id: 'g1' });
  const add = async (body) => { const r = res(); await ctl.addGuest({ params: { id: EV }, body, user: { uid: 'art' } }, r); return r; };
  assert.equal((await add({ name: 'Camila Rojas', plusOne: true })).code, 201);
  assert.equal(ev.guestCount, 2);
  ev.ticketsSold = 119;
  assert.equal((await add({ name: 'Diego', plusOne: true })).body.code, 'SOLD_OUT');
  assert.equal((await add({ name: 'D' })).code, 400);
});

test('CA-20: venta en la puerta suma y resta sin pasar el aforo', async () => {
  Event.findOne = () => q(ev);
  const door = async (delta) => { const r = res(); await ctl.doorSale({ params: { id: EV }, body: { delta }, user: { uid: 'art' } }, r); return r; };
  Event.findOneAndUpdate = (f, u) => {
    const used = ev.ticketsSold + ev.ticketsHeld + ev.doorSold + ev.guestCount;
    if (f.$or && used + 1 > ev.capacity) return q(null);
    if (f.doorSold && ev.doorSold < 1) return q(null);
    ev.doorSold += u.$inc.doorSold; return q({ ...ev });
  };
  assert.equal((await door(-1)).code, 409);
  assert.equal((await door(1)).body.doorSold, 1);
  ev.ticketsSold = 119;
  assert.equal((await door(1)).code, 409);
  assert.equal((await door(2)).code, 400);
});

// ── Tipos de entrada y combos (CA-21..23) ────────────────────────────────────
const H = 3600 * 1000;
test('CA-21: hasta 4 tipos, combos de 2 a 6, precio mínimo y que quepan en el aforo', () => {
  const t = (o) => ({ name: 'General', price: 5000, ...o });
  assert.match(validateTypes([t(), t(), t(), t(), t()]).errors[0], /hasta 4/);
  assert.match(validateTypes([t({ kind: 'combo', people: 7 })]).errors[0], /2 a 6/);
  assert.match(validateTypes([t({ price: 900 })]).errors[0], /1\.000/);
  assert.match(validateTypes([t({ kind: 'combo', people: 4, limit: 40 })], { capacity: 120 }).errors[0], /aforo/);
  assert.equal(validateTypes([t({ kind: 'combo', people: 4, limit: 30 })], { capacity: 120 }).errors.length, 0);
});

test('CA-21: «empieza cuando termina» se guarda como id y no admite ciclos', () => {
  const v = validateTypes([{ name: 'Preventa', price: 4000, limit: 40 }, { name: 'General', price: 5000, startsAfter: 0 }]);
  assert.equal(v.errors.length, 0);
  assert.equal(String(v.types[1].startsAfter), String(v.types[0]._id));
  const c = validateTypes([{ name: 'Uno', price: 4000, startsAfter: 1 }, { name: 'Dos', price: 5000, startsAfter: 0 }]);
  assert.match(c.errors.join(), /esperan entre sí/);
  assert.match(validateTypes([{ name: 'Uno', price: 4000, startsAfter: 0 }]).errors[0], /sí mismo/);
});

test('CA-21: un tipo con ventas no se borra, no cambia personas ni baja su cupo', () => {
  const existing = [{ _id: T2, name: 'Combo', kind: 'combo', price: 16000, people: 4, limit: 10, sold: 3, held: 1 }];
  assert.match(validateTypes([{ name: 'Otra', price: 5000 }], { existing }).errors.join(), /no se puede quitar/);
  assert.match(validateTypes([{ _id: String(T2), name: 'Combo', kind: 'combo', price: 16000, people: 3 }], { existing }).errors.join(), /personas/);
  assert.match(validateTypes([{ _id: String(T2), name: 'Combo', kind: 'combo', price: 16000, people: 4, limit: 3 }], { existing }).errors.join(), /no puede ser menor/);
  const ok = validateTypes([{ _id: String(T2), name: 'Combo grande', kind: 'combo', price: 18000, people: 4, limit: 12 }], { existing });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.types[0].sold, 3, 'se conservan los contadores');
});

test('CA-22: la general aparece cuando la preventa se agota o termina su fecha', () => {
  const now = new Date();
  const pre = { _id: T1, name: 'Preventa', price: 4000, limit: 40, sold: 28, held: 0, salesEnd: new Date(now.getTime() + 48 * H) };
  const gen = { _id: T2, name: 'General', price: 5000, limit: null, sold: 0, held: 0, startsAfter: T1 };
  const types = [pre, gen];
  assert.equal(typeStatus(pre, types, now), 'on');
  assert.equal(typeStatus(gen, types, now), 'soon');
  pre.sold = 40;
  assert.equal(typeStatus(pre, types, now), 'sold_out');
  assert.equal(typeStatus(gen, types, now), 'on');
  pre.sold = 10; pre.salesEnd = new Date(now.getTime() - 1000);
  assert.equal(typeStatus(pre, types, now), 'ended');
  assert.equal(typeStatus(gen, types, now), 'on');
});

test('CA-22: no se compra un tipo «Pronto»; máximo 6 unidades y 12 personas', () => {
  const event = { ticketTypes: [
    { _id: T1, name: 'Preventa', price: 4000, people: 1, limit: 40, sold: 0, held: 0 },
    { _id: T2, name: 'General', price: 5000, people: 1, limit: null, sold: 0, held: 0, startsAfter: T1 },
    { _id: T3, name: 'Combo 6', kind: 'combo', price: 24000, people: 6, limit: null, sold: 0, held: 0 },
  ] };
  assert.equal(buildLines(event, [{ typeId: String(T2), units: 1 }]).error, 'TYPE_SOON');
  assert.equal(buildLines(event, [{ typeId: String(T3), units: 3 }]).error, 'BAD_QTY');
  const r = buildLines(event, [{ typeId: String(T1), units: 1 }, { typeId: String(T1), units: 1 }, { typeId: String(T3), units: 1 }]);
  assert.equal(r.seats, 8);
  assert.equal(r.lines.find((l) => String(l.typeId) === String(T1)).units, 2, 'se juntan líneas del mismo tipo');
});

test('combo: el cargo se calcula sobre el precio del combo ($16.000 → $17.470)', () => {
  const q2 = quoteLines([{ typeId: T2, name: 'Combo', kind: 'combo', people: 4, price: 16000, units: 1 }]);
  assert.equal(q2.total, 17470); assert.equal(q2.seats, 4); assert.equal(q2.marketplaceFee, 800);
});

test('CA-22: un combo de 4 pagado emite 4 QR con el nombre del tipo', async () => {
  const combo = { _id: T2, name: 'Combo 4 amigos', kind: 'combo', price: 16000, people: 4, limit: 10, sold: 0, held: 1 };
  ev.ticketTypes.push(combo); ev.ticketsHeld = 4;
  order.items = [item(combo, 1)]; order.seats = 4; order.total = 17470;
  assert.equal(await svc.confirmPayment(order, approved({ transaction_amount: 17470 }), 'tok'), 'paid');
  assert.equal(inserted.length, 4);
  assert.ok(inserted.every((t) => t.typeName === 'Combo 4 amigos' && t.of === 4));
  assert.equal(ev.ticketTypes[1].sold, 1); assert.equal(ev.ticketsSold, 4);
});

test('CA-23: reserva vencida y el cupo del tipo ya se llenó → se devuelve', async () => {
  const pre = { _id: T3, name: 'Preventa', kind: 'single', price: 4000, people: 1, limit: 40, sold: 39, held: 0 };
  ev.ticketTypes.push(pre);
  order.items = [item(pre, 2)]; order.seats = 2; order.total = 8740; order.holdActive = false; order.status = 'expired';
  assert.equal(await svc.confirmPayment(order, approved({ transaction_amount: 8740 }), 'tok'), 'refunded');
  assert.equal(order.refundReason, 'NO_CAPACITY');
  assert.equal(pre.sold, 39);
});

test('CA-23: si al tipo no le alcanza el cupo, se avisa cuál; y la reserva atómica también lo frena', async () => {
  Order.find = () => q([]);
  Order.create = async (d) => ({ ...d, _id: OR });
  MpAccount.findOne = () => ({ select: async () => ({ expiresAt: new Date(Date.now() + 100 * 86_400_000), accessToken: seal('tok'), refreshToken: seal('r') }) });
  mp.createPreference = async () => ({ id: 'p', init_point: 'u' });
  ev.ticketTypes[0].limit = 40; ev.ticketTypes[0].sold = 39;
  const r = await buy({ items: [{ typeId: String(T1), units: 2 }] });
  assert.equal(r.body.code, 'TYPE_GONE'); assert.match(r.body.message, /General/);
  // Carrera: entre leer y reservar, otro compró la última
  const realFind = Event.findById;
  Event.findById = () => q({ ...ev, ticketTypes: [{ ...ev.ticketTypes[0], sold: 30 }] });
  const r2 = await buy({ items: [{ typeId: String(T1), units: 2 }] });
  Event.findById = realFind;
  assert.equal(r2.body.code, 'SOLD_OUT');
  assert.equal(ev.ticketTypes[0].held, 0);
});

// ── Webhook ──────────────────────────────────────────────────────────────────
test('webhook: avisos que no son de pago → 200 sin procesar; pago sin firma → 401', async () => {
  const call = async (query, body = {}) => {
    const r = { code: 200, status(c) { this.code = c; return this; }, json() { return this; }, sendStatus(c) { this.code = c; return this; } };
    await webhook({ query, body, get: () => undefined }, r);
    return r.code;
  };
  assert.equal(await call({ topic: 'merchant_order', id: '123' }), 200);
  assert.equal(await call({ order: OR, topic: 'payment', id: '123' }), 200);
  assert.equal(await call({ order: OR, type: 'payment', 'data.id': '123' }), 401);
});
