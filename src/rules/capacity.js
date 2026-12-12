// Spec 025: aforo ocupado = vendidas en la app + reservadas + puerta + invitados.
const COMMITTED = {
  $add: [
    { $ifNull: ['$ticketsSold', 0] }, { $ifNull: ['$ticketsHeld', 0] },
    { $ifNull: ['$doorSold', 0] }, { $ifNull: ['$guestCount', 0] },
  ],
};

/** Filtro para un update atómico: hay cupo para `seats` más (o el evento no tiene aforo). */
const hasRoom = (seats) => ({
  $or: [
    { capacity: null },
    { $expr: { $lte: [{ $add: [COMMITTED, seats] }, '$capacity'] } },
  ],
});

/** Filtro: el nuevo aforo no queda bajo lo ya ocupado. */
const fitsCapacity = (capacity) =>
  capacity == null ? {} : { $expr: { $gte: [capacity, COMMITTED] } };

const committed = (e) =>
  (e.ticketsSold || 0) + (e.ticketsHeld || 0) + (e.doorSold || 0) + (e.guestCount || 0);

const ticketsLeft = (e) => (e.capacity == null ? null : Math.max(0, e.capacity - committed(e)));

module.exports = { COMMITTED, hasRoom, fitsCapacity, committed, ticketsLeft };
