// Spec 025 CA-21..23: tipos de entrada creados por el artista (entrada o combo).
const mongoose = require('mongoose');
const { MIN_PRICE, unitQuote } = require('./ticketPricing');
const { hasRoom } = require('./capacity');

const MAX_TYPES = 4;
const MAX_UNITS = 6;    // entradas o combos por compra
const MAX_PEOPLE = 12;  // personas por compra

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sameId = (a, b) => String(a) === String(b);

/**
 * Valida los tipos que manda la app. `existing` son los guardados (para editar):
 * un tipo con ventas conserva sus personas y no baja su cupo bajo lo vendido.
 * `startsAfter` puede venir como id o como posición (número) en la lista.
 */
const validateTypes = (input, { existing = [], capacity = null, end = null } = {}) => {
  const errors = [];
  if (!Array.isArray(input) || input.length < 1) return { errors: ['Agrega al menos un tipo de entrada'], types: [] };
  if (input.length > MAX_TYPES) return { errors: [`Puedes tener hasta ${MAX_TYPES} tipos de entrada`], types: [] };

  const types = input.map((raw, i) => {
    const prev = raw?._id ? existing.find((t) => sameId(t._id, raw._id)) : null;
    if (raw?._id && !prev) errors.push('Uno de los tipos de entrada no existe');
    const kind = raw?.kind === 'combo' ? 'combo' : 'single';
    const name = clean(raw?.name, 30);
    const price = Number(raw?.price);
    let people = kind === 'combo' ? Number(raw?.people) : 1;
    const limit = raw?.limit == null || raw.limit === '' ? null : Number(raw.limit);
    const salesEnd = raw?.salesEnd ? new Date(raw.salesEnd) : null;
    const label = name || `El tipo ${i + 1}`;

    if (name.length < 2) errors.push(`Ponle nombre al tipo ${i + 1}`);
    if (!Number.isInteger(price) || price < MIN_PRICE || price > 10_000_000) errors.push(`${label}: el precio mínimo es $1.000`);
    if (kind === 'combo' && (!Number.isInteger(people) || people < 2 || people > 6)) errors.push(`${label}: un combo es de 2 a 6 personas`);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100_000)) errors.push(`${label}: la cantidad no es válida`);
    if (salesEnd && (isNaN(salesEnd) || (end && salesEnd > end))) errors.push(`${label}: la venta tiene que terminar antes que el evento`);
    if (prev && (prev.sold || 0) + (prev.held || 0) > 0) {
      if (people !== prev.people) { errors.push(`${label}: ya tiene ventas, no puedes cambiar las personas`); people = prev.people; }
      if (limit !== null && limit < (prev.sold || 0) + (prev.held || 0)) errors.push(`${label}: ya vendiste ${prev.sold}, la cantidad no puede ser menor`);
    }
    if (capacity && limit && limit * people > capacity) errors.push(`${label}: no cabe en el aforo de ${capacity}`);
    return {
      _id: prev ? prev._id : new mongoose.Types.ObjectId(), name, kind, price, people, limit, salesEnd,
      startsAfter: raw?.startsAfter ?? null, sold: prev?.sold || 0, held: prev?.held || 0,
    };
  });

  // Un tipo con ventas no se puede borrar
  for (const t of existing) {
    if ((t.sold || 0) + (t.held || 0) > 0 && !types.some((n) => sameId(n._id, t._id))) {
      errors.push(`«${t.name}» ya tiene ventas: no se puede quitar`);
    }
  }
  // startsAfter: posición → id; sin ciclos ni a sí mismo
  for (const [i, t] of types.entries()) {
    if (t.startsAfter == null || t.startsAfter === '') { t.startsAfter = null; continue; }
    const ref = Number.isInteger(t.startsAfter) ? types[t.startsAfter] : types.find((o) => sameId(o._id, t.startsAfter));
    if (!ref || ref === t) { errors.push(`${t.name || `El tipo ${i + 1}`}: no puede empezar después de sí mismo`); t.startsAfter = null; continue; }
    t.startsAfter = ref._id;
  }
  for (const t of types) {
    let cur = t; const seen = new Set();
    while (cur?.startsAfter) {
      if (seen.has(String(cur._id))) { errors.push('Hay tipos que se esperan entre sí'); break; }
      seen.add(String(cur._id));
      cur = types.find((o) => sameId(o._id, cur.startsAfter));
    }
  }
  return { errors: [...new Set(errors)], types };
};

/** Estado de un tipo para el fan: on | soon | ended | sold_out */
const typeStatus = (t, types, now = new Date()) => {
  if (t.salesEnd && now >= new Date(t.salesEnd)) return 'ended';
  if (t.limit != null && (t.sold || 0) + (t.held || 0) >= t.limit) return 'sold_out';
  if (t.startsAfter) {
    const ref = types.find((o) => sameId(o._id, t.startsAfter));
    if (ref) {
      const refDone = (ref.salesEnd && now >= new Date(ref.salesEnd)) || (ref.limit != null && (ref.sold || 0) >= ref.limit);
      if (!refDone) return 'soon';
    }
  }
  return 'on';
};

/** Lo que ve el fan de cada tipo. */
const publicTypes = (event, now = new Date()) => (event.ticketTypes || []).map((t) => ({
  _id: t._id, name: t.name, kind: t.kind, people: t.people, price: t.price, unitTotal: unitQuote(t.price).total,
  salesEnd: t.salesEnd, limit: t.limit ?? null, sold: t.sold || 0, startsAfter: t.startsAfter || null,
  left: t.limit == null ? null : Math.max(0, t.limit - (t.sold || 0) - (t.held || 0)),
  status: typeStatus(t, event.ticketTypes, now),
}));

/** Normaliza lo que pide el fan: [{ typeId, units }] → líneas con precio, o un error. */
const buildLines = (event, items, now = new Date()) => {
  if (!Array.isArray(items) || !items.length) return { error: 'EMPTY' };
  const merged = new Map();
  for (const it of items) {
    const units = Number(it?.units);
    if (!Number.isInteger(units) || units < 0 || units > MAX_UNITS) return { error: 'BAD_QTY' };
    if (units) merged.set(String(it.typeId), (merged.get(String(it.typeId)) || 0) + units);
  }
  if (!merged.size) return { error: 'EMPTY' };
  const lines = [];
  for (const [typeId, units] of merged) {
    const t = (event.ticketTypes || []).find((o) => String(o._id) === typeId);
    if (!t) return { error: 'BAD_TYPE' };
    const st = typeStatus(t, event.ticketTypes, now);
    if (st !== 'on') return { error: st === 'soon' ? 'TYPE_SOON' : 'TYPE_GONE', typeName: t.name };
    if (t.limit != null && (t.sold || 0) + (t.held || 0) + units > t.limit) return { error: 'TYPE_GONE', typeName: t.name };
    lines.push({ typeId: t._id, name: t.name, kind: t.kind, people: t.people, price: t.price, units });
  }
  const totalUnits = lines.reduce((n, l) => n + l.units, 0);
  const seats = lines.reduce((n, l) => n + l.units * l.people, 0);
  if (totalUnits > MAX_UNITS || seats > MAX_PEOPLE) return { error: 'BAD_QTY' };
  return { lines, seats };
};

/**
 * CA-23: filtro y $inc para tomar (o soltar) cupo en una sola operación atómica:
 * aforo del evento + cupo de cada tipo.
 */
const typeRoom = (lines) => ({
  $expr: {
    $and: lines.map((l) => ({
      $anyElementTrue: [{
        $map: {
          input: { $ifNull: ['$ticketTypes', []] }, as: 't',
          in: {
            $and: [
              { $eq: ['$$t._id', l.typeId] },
              { $or: [{ $eq: [{ $ifNull: ['$$t.limit', null] }, null] }, { $lte: [{ $add: [{ $ifNull: ['$$t.sold', 0] }, { $ifNull: ['$$t.held', 0] }, l.units] }, '$$t.limit'] }] },
            ],
          },
        },
      }],
    })),
  },
});
const holdFilter = (lines, seats) => ({ $and: [hasRoom(seats), typeRoom(lines)] });

/** $inc y arrayFilters para mover unidades entre held/sold de cada tipo. */
const typeIncs = (lines, { held = 0, sold = 0 }) => {
  const $inc = {}; const arrayFilters = [];
  lines.forEach((l, i) => {
    if (held) $inc[`ticketTypes.$[t${i}].held`] = held * l.units;
    if (sold) $inc[`ticketTypes.$[t${i}].sold`] = sold * l.units;
    arrayFilters.push({ [`t${i}._id`]: l.typeId });
  });
  return { $inc, arrayFilters };
};

module.exports = { MAX_TYPES, MAX_UNITS, MAX_PEOPLE, validateTypes, typeStatus, publicTypes, buildLines, holdFilter, typeIncs };
