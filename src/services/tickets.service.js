// Spec 025: flujo de compra. Reserva → pago en Mercado Pago → aviso firmado
// + consulta del pago → entradas. Todo idempotente: un pago nunca emite dos veces.
const Event = require('../models/event.model');
const Order = require('../models/order.model');
const Ticket = require('../models/ticket.model');
const MpAccount = require('../models/mpAccount.model');
const mp = require('./mercadoPago');
const { seal, open } = require('../utils/secretBox');
const { quote } = require('../rules/ticketPricing');
const { hasRoom } = require('../rules/capacity');

const HOLD_MS = 10 * 60_000; // CA-07: reserva de 10 min
const GRACE_MS = 2 * 60_000; // margen antes de soltar la reserva

const log = (msg, extra = {}) => console.log(`[entradas] ${msg}`, JSON.stringify(extra));

// ── Cuenta del artista ────────────────────────────────────────────────────────
const saveAccount = async (uid, t) => MpAccount.findOneAndUpdate(
  { uid },
  {
    uid, mpUserId: String(t.user_id), accessToken: seal(t.access_token), refreshToken: seal(t.refresh_token),
    expiresAt: new Date(Date.now() + (Number(t.expires_in) || 15_552_000) * 1000), liveMode: !!t.live_mode,
    connectedAt: new Date(),
  },
  { upsert: true, returnDocument: 'after' }
);

/** Token del vendedor; se renueva si vence en menos de 7 días. */
const sellerToken = async (uid) => {
  const acc = await MpAccount.findOne({ uid }).select('+accessToken +refreshToken');
  if (!acc) return null;
  if (acc.expiresAt.getTime() - Date.now() < 7 * 86_400_000) {
    try {
      const t = await mp.refresh(open(acc.refreshToken));
      await saveAccount(uid, t);
      return t.access_token;
    } catch (e) {
      log('no se pudo renovar el token', { uid, status: e.status });
    }
  }
  return open(acc.accessToken);
};

// ── Reserva y preferencia ────────────────────────────────────────────────────
/** Suelta la reserva de una orden una sola vez. */
const releaseHold = async (orderId, set = {}, filter = {}) => {
  const o = await Order.findOneAndUpdate({ _id: orderId, holdActive: true, ...filter }, { $set: { holdActive: false, ...set } });
  if (o) await Event.updateOne({ _id: o.eventId }, { $inc: { ticketsHeld: -o.qty } });
  return !!o;
};

const createCheckout = async ({ event, buyerUid, qty }) => {
  const token = await sellerToken(event.artistId);
  if (!token) return { error: 'MP_NOT_CONNECTED' };

  const held = await Event.findOneAndUpdate(
    { _id: event._id, status: 'active', 'ticketing.enabled': true, 'ticketing.paused': { $ne: true }, ...hasRoom(qty) },
    { $inc: { ticketsHeld: qty } }
  );
  if (!held) return { error: 'SOLD_OUT' };

  const q = quote(event.price, qty);
  const expiresAt = new Date(Date.now() + HOLD_MS);
  const order = await Order.create({
    eventId: event._id, artistId: event.artistId, buyerUid, qty,
    unitPrice: q.unitPrice, unitTotal: q.unitTotal, total: q.total, marketplaceFee: q.marketplaceFee, expiresAt,
  });

  const { publicUrl } = mp.env();
  const back = `${publicUrl}/pago/${order._id}`;
  try {
    const pref = await mp.createPreference(token, {
      items: [{
        id: String(event._id), title: `${event.name} · ${qty === 1 ? '1 entrada' : `${qty} entradas`}`.slice(0, 250),
        quantity: qty, unit_price: q.unitTotal, currency_id: 'CLP', category_id: 'tickets',
      }],
      marketplace_fee: q.marketplaceFee,
      external_reference: String(order._id),
      notification_url: `${publicUrl}/api/payments/webhook?order=${order._id}`,
      back_urls: { success: back, failure: back, pending: back },
      auto_return: 'approved',
      binary_mode: true,                 // solo aprobado o rechazado: sin pagos pendientes
      expires: true,
      expiration_date_to: expiresAt.toISOString(),
      statement_descriptor: 'BANDADA',
    });
    await Order.updateOne({ _id: order._id }, { preferenceId: pref.id });
    const url = mp.env().sandbox ? (pref.sandbox_init_point || pref.init_point) : pref.init_point;
    return { order, checkoutUrl: url };
  } catch (e) {
    log('no se pudo crear la preferencia', { order: String(order._id), status: e.status, code: e.mpCode });
    await releaseHold(order._id, { status: 'failed' });
    return { error: 'MP_ERROR' };
  }
};

// ── Confirmación ─────────────────────────────────────────────────────────────
const issueTickets = async (order) => {
  const docs = Array.from({ length: order.qty }, (_, i) => ({
    orderId: order._id, eventId: order.eventId, ownerUid: order.buyerUid, n: i + 1, of: order.qty,
  }));
  try {
    await Ticket.insertMany(docs, { ordered: false });
  } catch (e) {
    if (e.code !== 11000 && !(e.writeErrors || []).every((w) => w.code === 11000 || w.err?.code === 11000)) throw e;
  }
};

const refundOrder = async (order, token, reason) => {
  await Order.updateOne({ _id: order._id }, { status: 'refund_pending', refundReason: reason });
  try {
    await mp.refundPayment(token, order.paymentId, `refund-${order._id}`);
    await Order.updateOne({ _id: order._id }, { status: 'refunded', refundedAt: new Date() });
    await Ticket.updateMany({ orderId: order._id }, { status: 'refunded' });
    return 'refunded';
  } catch (e) {
    log('devolución pendiente', { order: String(order._id), status: e.status });
    return 'refund_pending';
  }
};

/**
 * CA-05/06/07: emite las entradas de un pago aprobado. Verifica referencia,
 * monto y moneda; si la reserva ya venció y no hay cupo, devuelve el pago.
 */
const confirmPayment = async (order, payment, token) => {
  if (payment.status !== 'approved') return 'not_approved';
  if (String(payment.external_reference) !== String(order._id)
    || Number(payment.transaction_amount) !== order.total
    || payment.currency_id !== 'CLP') {
    log('pago no coincide con la orden', { order: String(order._id), payment: String(payment.id) });
    return 'mismatch';
  }
  const paymentId = String(payment.id);
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, paymentId: null, status: { $in: ['pending', 'expired', 'failed'] } },
    { $set: { paymentId } },
    { returnDocument: 'after' }
  );
  if (!claimed) return 'duplicate';

  // La reserva sigue vigente: pasa de reservada a vendida.
  const fromHold = await Order.findOneAndUpdate({ _id: order._id, holdActive: true }, { $set: { holdActive: false } });
  let ok;
  if (fromHold) {
    ok = await Event.findOneAndUpdate(
      { _id: order.eventId, status: 'active' },
      { $inc: { ticketsHeld: -order.qty, ticketsSold: order.qty } }
    );
    if (!ok) await Event.updateOne({ _id: order.eventId }, { $inc: { ticketsHeld: -order.qty } });
  } else {
    // Venció: se intenta tomar cupo de nuevo.
    ok = await Event.findOneAndUpdate(
      { _id: order.eventId, status: 'active', ...hasRoom(order.qty) },
      { $inc: { ticketsSold: order.qty } }
    );
  }
  if (!ok) {
    const ev = await Event.findById(order.eventId).select('status').lean();
    return refundOrder(claimed, token, ev?.status === 'cancelled' ? 'CANCELLED' : 'NO_CAPACITY');
  }
  await Order.updateOne({ _id: order._id }, { status: 'paid', paidAt: new Date() });
  await issueTickets(claimed);
  return 'paid';
};

/** Webhook: el aviso solo dice «mira el pago X»; el estado real se consulta a Mercado Pago. */
const handlePaymentNotice = async (orderId, paymentId) => {
  const order = await Order.findById(orderId);
  if (!order) return 'unknown_order';
  if (order.paymentId && order.paymentId === String(paymentId)) return 'duplicate';
  const token = await sellerToken(order.artistId);
  if (!token) return 'no_token';
  const payment = await mp.getPayment(token, paymentId);
  return confirmPayment(order, payment, token);
};

/** Al volver del pago la app pregunta; si el aviso aún no llega, se busca el pago. */
const syncOrder = async (order) => {
  if (order.status !== 'pending' && order.status !== 'expired') return order.status;
  const token = await sellerToken(order.artistId);
  if (!token) return order.status;
  const found = await mp.searchPayments(token, String(order._id));
  const approved = (found.results || []).find((p) => p.status === 'approved');
  if (approved) return confirmPayment(order, approved, token);
  return order.status;
};

// ── Mantención ───────────────────────────────────────────────────────────────
const refundEventOrders = async (eventId) => {
  await Order.updateMany({ eventId, status: 'paid' }, { status: 'refund_pending', refundReason: 'CANCELLED' });
  return retryRefunds({ eventId });
};

const retryRefunds = async (filter = {}) => {
  const pending = await Order.find({ status: 'refund_pending', paymentId: { $ne: null }, ...filter }).limit(50);
  let done = 0;
  for (const o of pending) {
    const token = await sellerToken(o.artistId);
    if (token && (await refundOrder(o, token, o.refundReason || 'CANCELLED')) === 'refunded') done++;
  }
  return done;
};

/** Suelta reservas vencidas y reintenta devoluciones. Se llama cada minuto. */
const sweep = async () => {
  const stale = await Order.find({ status: 'pending', holdActive: true, expiresAt: { $lt: new Date(Date.now() - GRACE_MS) } })
    .select('_id').limit(200).lean();
  for (const o of stale) await releaseHold(o._id, { status: 'expired' }, { status: 'pending', paymentId: null });
  await retryRefunds();
  return stale.length;
};

module.exports = {
  HOLD_MS, saveAccount, sellerToken, createCheckout, releaseHold, confirmPayment,
  handlePaymentNotice, syncOrder, refundEventOrders, retryRefunds, sweep, issueTickets,
};
