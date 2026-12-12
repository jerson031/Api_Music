// Spec 025: compra, mis entradas, escáner, invitados, control de venta y métricas.
const mongoose = require('mongoose');
const Event = require('../models/event.model');
const Order = require('../models/order.model');
const Ticket = require('../models/ticket.model');
const Guest = require('../models/guest.model');
const User = require('../models/user.model');
const mp = require('../services/mercadoPago');
const svc = require('../services/tickets.service');
const { quoteLines } = require('../rules/ticketPricing');
const { publicTypes, buildLines, MAX_UNITS, MAX_PEOPLE } = require('../rules/ticketTypes');
const { qrFor, readQr } = require('../rules/ticketQr');
const { hasRoom, ticketsLeft } = require('../rules/capacity');
const { artistMetrics, eventSummary } = require('../rules/ticketMetrics');

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || '')) && /^[a-f0-9]{24}$/i.test(String(v));
const bad = (res, message, code = 400, extra = {}) => res.status(code).json({ success: false, message, ...extra });
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error('[entradas]', e.message); res.status(500).json({ success: false, message: 'Algo falló. Inténtalo de nuevo.' }); }
};

/** ¿Se puede comprar ahora? Devuelve el código de bloqueo o null. */
const saleBlock = (e, now = new Date()) => {
  if (!e || e.status !== 'active') return 'NOT_AVAILABLE';
  if (!e.ticketing?.enabled) return 'NOT_SELLING';
  if (e.ticketing.paused) return 'PAUSED';
  const closes = e.ticketing.closesAt ? new Date(e.ticketing.closesAt) : new Date(e.date);
  if (now >= closes) return 'CLOSED';
  if (ticketsLeft(e) === 0) return 'SOLD_OUT';
  if (!publicTypes(e, now).some((t) => t.status === 'on')) return 'SOLD_OUT';
  return null;
};
const LINE_MSG = {
  EMPTY: () => 'Elige al menos una entrada.',
  BAD_QTY: () => `Puedes comprar hasta ${MAX_UNITS} entradas o combos (${MAX_PEOPLE} personas).`,
  BAD_TYPE: () => 'Ese tipo de entrada no existe.',
  TYPE_SOON: (n) => `«${n}» aún no está a la venta.`,
  TYPE_GONE: (n) => `«${n}» se agotó o ya terminó.`,
};
/** items=<typeId>:<unidades>,…  (query) o [{ typeId, units }] (body). Compat: qty → primer tipo a la venta. */
const parseItems = (raw, event) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw) return raw.split(',').map((p) => { const [typeId, units] = p.split(':'); return { typeId, units: Number(units) }; });
  return null;
};
const legacyItems = (qty, event) => {
  const first = publicTypes(event).find((t) => t.status === 'on');
  return first ? [{ typeId: first._id, units: Number(qty) }] : [];
};
const BLOCK_MSG = {
  NOT_AVAILABLE: 'Este evento ya no está disponible.', NOT_SELLING: 'Este evento no vende entradas en Bandada.',
  PAUSED: 'La venta está pausada por ahora.', CLOSED: 'La venta de entradas ya cerró.',
  SOLD_OUT: 'Se agotaron las entradas.', MP_NOT_CONNECTED: 'El artista aún no puede recibir pagos.',
  MP_ERROR: 'Mercado Pago no respondió. Inténtalo de nuevo.',
};

const ownEvent = async (req, res, select) => {
  if (!isId(req.params.id)) { bad(res, 'Evento inválido'); return null; }
  const e = await Event.findOne({ _id: req.params.id, artistId: req.user.uid }).select(select || '-flyer -geo -attendees -savedBy').lean();
  if (!e) { bad(res, 'Evento no encontrado', 404); return null; }
  return e;
};

// ── Fan ──────────────────────────────────────────────────────────────────────
// GET /events/:id/quote?items=<typeId>:2,<typeId>:1  (CA-03/22: tipos y desglose calculados en el servidor)
const getQuote = wrap(async (req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Evento inválido');
  const e = await Event.findById(req.params.id).select('-flyer -geo -attendees -savedBy').lean();
  if (!e) return bad(res, 'Evento no encontrado', 404);
  const block = saleBlock(e);
  const out = { success: true, types: publicTypes(e), ticketsLeft: ticketsLeft(e), block, message: block ? BLOCK_MSG[block] : null };
  const items = parseItems(req.query.items, e);
  if (items) {
    const r = buildLines(e, items);
    if (r.error) { out.lineError = r.error; out.message = LINE_MSG[r.error](r.typeName); } else out.quote = quoteLines(r.lines);
  }
  res.json(out);
});

// POST /events/:id/checkout { items: [{ typeId, units }] }
const checkout = wrap(async (req, res) => {
  if (mp.missingConfig().length) return bad(res, 'Los pagos aún no están activos.', 503, { code: 'PAYMENTS_OFF' });
  if (!isId(req.params.id)) return bad(res, 'Evento inválido');
  await svc.sweep().catch(() => {});
  const event = await Event.findById(req.params.id).select('-flyer -geo -attendees -savedBy').lean();
  const block = saleBlock(event);
  if (block) return bad(res, BLOCK_MSG[block], 409, { code: block });
  if (event.artistId === req.user.uid) return bad(res, 'No puedes comprar entradas de tu propio evento.', 409, { code: 'OWN_EVENT' });
  const items = parseItems(req.body?.items, event) || legacyItems(req.body?.qty, event);
  const r = buildLines(event, items);
  if (r.error) return bad(res, LINE_MSG[r.error](r.typeName), r.error === 'BAD_QTY' || r.error === 'EMPTY' ? 400 : 409, { code: r.error });
  if (ticketsLeft(event) !== null && ticketsLeft(event) < r.seats) {
    return bad(res, `Quedan ${ticketsLeft(event)} cupos.`, 409, { code: 'NOT_ENOUGH', ticketsLeft: ticketsLeft(event) });
  }
  const out = await svc.createCheckout({ event, buyerUid: req.user.uid, lines: r.lines, seats: r.seats });
  if (out.error) return bad(res, BLOCK_MSG[out.error], out.error === 'MP_ERROR' ? 502 : 409, { code: out.error });
  res.status(201).json({ success: true, orderId: out.order._id, checkoutUrl: out.checkoutUrl, expiresAt: out.order.expiresAt });
});

// GET /orders/:id  (CA-04: «Confirmando tu pago…»; si el aviso no llega, se consulta)
const getOrder = wrap(async (req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Compra inválida');
  let order = await Order.findOne({ _id: req.params.id, buyerUid: req.user.uid });
  if (!order) return bad(res, 'Compra no encontrada', 404);
  if (order.status === 'pending' || order.status === 'expired') {
    await svc.syncOrder(order).catch((e) => console.error('[entradas] sync', e.status || e.message));
    order = await Order.findById(order._id);
  }
  res.json({
    success: true,
    order: { id: order._id, eventId: order.eventId, seats: order.seats, items: order.items, total: order.total, status: order.status, refundReason: order.refundReason },
  });
});

// GET /mine  (CA-09)
const myTickets = wrap(async (req, res) => {
  const tickets = await Ticket.find({ ownerUid: req.user.uid, status: { $ne: 'refunded' } }).sort({ createdAt: -1 }).limit(200).lean();
  const ids = [...new Set(tickets.map((t) => String(t.eventId)))];
  const events = await Event.find({ _id: { $in: ids } }).select('name date endDate location status artistName').lean();
  const byId = Object.fromEntries(events.map((e) => [String(e._id), e]));
  res.json({
    success: true,
    tickets: tickets.map((t) => ({ id: t._id, n: t.n, of: t.of, typeName: t.typeName, status: t.status, usedAt: t.usedAt, event: byId[String(t.eventId)] || null })),
  });
});

// GET /:id/qr  (CA-10: código que cambia cada 30 s)
const ticketQr = wrap(async (req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Entrada inválida');
  const t = await Ticket.findOne({ _id: req.params.id, ownerUid: req.user.uid }).lean();
  if (!t) return bad(res, 'Entrada no encontrada', 404);
  if (t.status !== 'valid') return res.json({ success: true, status: t.status, usedAt: t.usedAt });
  res.json({ success: true, status: 'valid', ...qrFor(String(t._id)) });
});

// ── Puerta ───────────────────────────────────────────────────────────────────
const insideCount = async (eventId) => {
  const [used, guests] = await Promise.all([
    Ticket.countDocuments({ eventId, status: 'used' }),
    Guest.find({ eventId, insideAt: { $ne: null } }).select('plusOne').lean(),
  ]);
  return used + guests.reduce((n, g) => n + (g.plusOne ? 2 : 1), 0);
};

// POST /scan { eventId, code }  (CA-11/12: solo el dueño del evento)
const scan = wrap(async (req, res) => {
  req.params.id = req.body?.eventId;
  const e = await ownEvent(req, res, 'capacity status');
  if (!e) return;
  const qr = readQr(req.body?.code);
  if (!qr.ok) return res.json({ success: true, result: 'invalid', reason: qr.reason === 'EXPIRED' ? 'EXPIRED' : 'NOT_BANDADA' });
  const now = new Date();
  const t = await Ticket.findOneAndUpdate(
    { _id: qr.ticketId, eventId: e._id, status: 'valid' },
    { $set: { status: 'used', usedAt: now } },
    { returnDocument: 'after' }
  ).lean();
  let result; let ticket = t;
  if (t) result = 'valid';
  else {
    ticket = await Ticket.findById(qr.ticketId).lean();
    if (!ticket || String(ticket.eventId) !== String(e._id)) result = 'invalid';
    else result = ticket.status === 'used' ? 'used' : 'invalid';
  }
  const owner = ticket && result !== 'invalid' ? await User.findOne({ uid: ticket.ownerUid }).select('name').lean() : null;
  res.json({
    success: true, result,
    reason: result === 'invalid' ? (ticket?.status === 'refunded' ? 'REFUNDED' : 'OTHER_EVENT') : undefined,
    holder: owner?.name || null, n: ticket?.n, of: ticket?.of, typeName: ticket?.typeName,
    usedAt: result === 'used' ? ticket.usedAt : undefined,
    inside: await insideCount(e._id), capacity: e.capacity ?? null,
  });
});

// ── Invitados (CA-16/17) ─────────────────────────────────────────────────────
const listGuests = wrap(async (req, res) => {
  const e = await ownEvent(req, res, 'capacity guestCount');
  if (!e) return;
  const guests = await Guest.find({ eventId: e._id }).sort({ name: 1 }).lean();
  res.json({ success: true, guests, seats: e.guestCount || 0 });
});

const addGuest = wrap(async (req, res) => {
  const e = await ownEvent(req, res, 'status capacity');
  if (!e) return;
  if (e.status !== 'active') return bad(res, 'Este evento ya terminó o fue cancelado.', 409);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
  if (name.length < 2) return bad(res, 'Escribe el nombre del invitado');
  const plusOne = req.body?.plusOne === true;
  const seats = plusOne ? 2 : 1;
  const ok = await Event.findOneAndUpdate({ _id: e._id, status: 'active', ...hasRoom(seats) }, { $inc: { guestCount: seats } });
  if (!ok) return bad(res, 'No quedan cupos en el aforo.', 409, { code: 'SOLD_OUT' });
  const guest = await Guest.create({ eventId: e._id, name, plusOne, note: typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 30) : '' });
  res.status(201).json({ success: true, guest });
});

const removeGuest = wrap(async (req, res) => {
  const e = await ownEvent(req, res, '_id');
  if (!e) return;
  if (!isId(req.params.gid)) return bad(res, 'Invitado inválido');
  const g = await Guest.findOneAndDelete({ _id: req.params.gid, eventId: e._id, insideAt: null });
  if (!g) return bad(res, 'No se puede quitar: ya entró o no existe.', 409);
  await Event.updateOne({ _id: e._id }, { $inc: { guestCount: g.plusOne ? -2 : -1 } });
  res.json({ success: true });
});

const markGuestInside = wrap(async (req, res) => {
  const e = await ownEvent(req, res, '_id');
  if (!e) return;
  if (!isId(req.params.gid)) return bad(res, 'Invitado inválido');
  const g = await Guest.findOneAndUpdate({ _id: req.params.gid, eventId: e._id, insideAt: null }, { insideAt: new Date() }, { returnDocument: 'after' }).lean();
  if (!g) {
    const prev = await Guest.findOne({ _id: req.params.gid, eventId: e._id }).lean();
    if (!prev) return bad(res, 'Invitado no encontrado', 404);
    return res.json({ success: true, result: 'used', guest: prev });
  }
  res.json({ success: true, result: 'valid', guest: g, inside: await insideCount(e._id) });
});

// ── Control de venta (CA-18..20) ─────────────────────────────────────────────
const updateSale = wrap(async (req, res) => {
  const e = await ownEvent(req, res, 'status date endDate ticketing');
  if (!e) return;
  if (e.status !== 'active') return bad(res, 'Este evento ya terminó o fue cancelado.', 409);
  if (!e.ticketing?.enabled) return bad(res, 'Este evento no vende entradas en Bandada.', 409);
  const set = {};
  if (typeof req.body?.paused === 'boolean') set['ticketing.paused'] = req.body.paused;
  if (req.body && 'closesAt' in req.body) {
    if (req.body.closesAt === null) set['ticketing.closesAt'] = null;
    else {
      const d = new Date(req.body.closesAt);
      const end = e.endDate ? new Date(e.endDate) : new Date(new Date(e.date).getTime() + 6 * 3600_000);
      if (isNaN(d) || d > end) return bad(res, 'La venta tiene que cerrar antes de que termine el evento');
      set['ticketing.closesAt'] = d;
    }
  }
  if (!Object.keys(set).length) return bad(res, 'Nada que cambiar');
  const updated = await Event.findOneAndUpdate({ _id: e._id, status: 'active' }, { $set: set }, { returnDocument: 'after' }).select('ticketing').lean();
  res.json({ success: true, ticketing: updated?.ticketing });
});

const doorSale = wrap(async (req, res) => {
  const e = await ownEvent(req, res, 'status');
  if (!e) return;
  const delta = Number(req.body?.delta);
  if (delta !== 1 && delta !== -1) return bad(res, 'delta debe ser 1 o -1');
  const filter = delta === 1 ? hasRoom(1) : { doorSold: { $gte: 1 } };
  const updated = await Event.findOneAndUpdate({ _id: e._id, status: 'active', ...filter }, { $inc: { doorSold: delta } }, { returnDocument: 'after' }).lean();
  if (!updated) return bad(res, delta === 1 ? 'No quedan cupos en el aforo.' : 'No hay ventas en la puerta que descontar.', 409);
  res.json({ success: true, doorSold: updated.doorSold, ticketsLeft: ticketsLeft(updated) });
});

// ── Métricas (M1, M2) ────────────────────────────────────────────────────────
const RANGES = { month: 30, '3m': 90 };
const attendanceByEvent = async (ids) => {
  const [used, guests] = await Promise.all([
    Ticket.find({ eventId: { $in: ids }, status: 'used' }).select('eventId').lean(),
    Guest.find({ eventId: { $in: ids }, insideAt: { $ne: null } }).select('eventId plusOne').lean(),
  ]);
  const out = {};
  for (const t of used) out[String(t.eventId)] = (out[String(t.eventId)] || 0) + 1;
  for (const g of guests) out[String(g.eventId)] = (out[String(g.eventId)] || 0) + (g.plusOne ? 2 : 1);
  return out;
};

const metrics = wrap(async (req, res) => {
  const days = RANGES[req.query.range];
  const since = days ? new Date(Date.now() - days * 86_400_000) : new Date(0);
  const events = await Event.find({ artistId: req.user.uid, 'ticketing.enabled': true, date: { $gte: since } })
    .select('name date status capacity ticketsSold doorSold guestCount').lean();
  const ids = events.map((e) => e._id);
  const orders = await Order.find({ eventId: { $in: ids }, status: { $in: ['paid', 'refunded', 'refund_pending'] } })
    .select('eventId seats subtotal total marketplaceFee status paidAt items').lean();
  res.json({ success: true, metrics: artistMetrics({ orders, events, attendance: await attendanceByEvent(ids) }) });
});

const summary = wrap(async (req, res) => {
  const e = await ownEvent(req, res);
  if (!e) return;
  const orders = await Order.find({ eventId: e._id, status: { $in: ['paid', 'refunded', 'refund_pending'] } }).lean();
  const inside = await insideCount(e._id);
  res.json({ success: true, event: { id: e._id, name: e.name, date: e.date, status: e.status, price: e.price }, summary: eventSummary({ event: e, orders, usedTickets: inside, guestsInside: 0 }) });
});

const csvCell = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : `"${s.replace(/"/g, '""')}"`; };
const exportCsv = wrap(async (req, res) => {
  const e = await ownEvent(req, res, 'name');
  if (!e) return;
  const orders = await Order.find({ eventId: e._id, status: { $in: ['paid', 'refunded', 'refund_pending'] } }).sort({ paidAt: 1 }).lean();
  const users = await User.find({ uid: { $in: [...new Set(orders.map((o) => o.buyerUid))] } }).select('uid name').lean();
  const names = Object.fromEntries(users.map((u) => [u.uid, u.name]));
  const STATUS = { paid: 'Pagada', refunded: 'Devuelta', refund_pending: 'Devolución en curso' };
  const rows = [['Fecha', 'Comprador', 'Entradas', 'Personas', 'Pagó el fan', 'Cargo por servicio', 'Te llega', 'Estado']]
    .concat(orders.map((o) => [
      o.paidAt ? new Date(o.paidAt).toISOString() : '', names[o.buyerUid] || '',
      (o.items || []).map((i) => `${i.units} × ${i.name}`).join(' + '), o.seats, o.total,
      o.total - o.subtotal, o.subtotal, STATUS[o.status] || o.status,
    ]));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="ventas.csv"');
  res.send('﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n'));
});

module.exports = {
  saleBlock, getQuote, checkout, getOrder, myTickets, ticketQr, scan,
  listGuests, addGuest, removeGuest, markGuestInside, updateSale, doorSale, metrics, summary, exportCsv,
};
