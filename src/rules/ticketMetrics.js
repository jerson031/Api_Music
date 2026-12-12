// Spec 025 CA-13 (mockups M1 y M2): números del artista a partir de las órdenes.
// «Te llegaron» = precio × entradas pagadas − devueltas. El cargo lo pagó el fan.
const WEEK_MS = 7 * 86_400_000;

const sumOrders = (orders) => {
  const s = { sold: 0, soldAmount: 0, refunded: 0, refundedAmount: 0, fansPaid: 0, bandadaFee: 0 };
  for (const o of orders) {
    const amount = o.subtotal;
    if (o.status === 'paid' || o.status === 'refunded' || o.status === 'refund_pending') {
      s.sold += o.seats; s.soldAmount += amount;
    }
    if (o.status === 'paid') { s.fansPaid += o.total; s.bandadaFee += o.marketplaceFee; }
    if (o.status === 'refunded' || o.status === 'refund_pending') { s.refunded += o.seats; s.refundedAmount += amount; }
  }
  return s;
};

/** M1: totales, por semana (últimas 8) y por evento. */
const artistMetrics = ({ orders, events, attendance = {}, now = Date.now() }) => {
  const t = sumOrders(orders);
  const weeks = Array(8).fill(0);
  for (const o of orders) {
    if (o.status !== 'paid' || !o.paidAt) continue;
    const ago = Math.floor((now - new Date(o.paidAt).getTime()) / WEEK_MS);
    if (ago >= 0 && ago < 8) weeks[7 - ago] += o.seats;
  }
  const past = events.filter((e) => e.status === 'finished' || (e.status === 'active' && new Date(e.date) < now));
  const pastSold = past.reduce((n, e) => n + (e.ticketsSold || 0) + (e.doorSold || 0) + (e.guestCount || 0), 0);
  const attended = past.reduce((n, e) => n + (attendance[String(e._id)] || 0), 0);

  const byEvent = events.map((e) => {
    const s = sumOrders(orders.filter((o) => String(o.eventId) === String(e._id)));
    return {
      eventId: e._id, name: e.name, date: e.date, status: e.status, capacity: e.capacity ?? null,
      sold: s.sold - s.refunded, doorSold: e.doorSold || 0, refunded: s.refunded,
      artistGets: s.soldAmount - s.refundedAmount, attended: attendance[String(e._id)] || 0,
    };
  }).sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    artistGets: t.soldAmount - t.refundedAmount,
    soldAmount: t.soldAmount, refundedAmount: t.refundedAmount,
    sold: t.sold - t.refunded, refunded: t.refunded,
    attended, attendanceRate: pastSold ? Math.round((attended / pastSold) * 100) : null,
    weekly: weeks, events: byEvent,
  };
};

/** M2: cierre de un evento, con el desglose del cargo. */
const eventSummary = ({ event, orders, usedTickets = 0, guestsInside = 0 }) => {
  const s = sumOrders(orders);
  const paidOrders = orders.filter((o) => o.status === 'paid');
  const artistGets = paidOrders.reduce((n, o) => n + o.subtotal, 0);
  const charge = s.fansPaid - artistGets;
  // Por tipo de entrada: unidades, personas y lo que dejó
  const byType = {};
  for (const o of paidOrders) {
    for (const it of o.items || []) {
      const k = String(it.typeId);
      byType[k] = byType[k] || { typeId: it.typeId, name: it.name, units: 0, people: 0, artistGets: 0 };
      byType[k].units += it.units; byType[k].people += it.units * it.people; byType[k].artistGets += it.subtotal;
    }
  }
  return {
    byType: Object.values(byType),
    capacity: event.capacity ?? null,
    sold: s.sold - s.refunded, doorSold: event.doorSold || 0, guests: event.guestCount || 0,
    inside: usedTickets + guestsInside,
    fansPaid: s.fansPaid, charge, bandadaFee: s.bandadaFee, mpFee: charge - s.bandadaFee,
    artistGets, refunded: s.refunded, refundedAmount: s.refundedAmount,
  };
};

module.exports = { artistMetrics, eventSummary, sumOrders };
