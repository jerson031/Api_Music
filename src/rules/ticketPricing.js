// Spec 025: precio que paga el fan. El cargo por servicio cubre la comisión de
// Mercado Pago (3,19 % + IVA, pago al instante) y la de Bandada (5 % del precio).
const MP_RATE = 0.0319 * 1.19;
const BANDADA_RATE = 0.05;
const MIN_PRICE = 1000;
const MAX_QTY = 6;

const ceil10 = (n) => Math.ceil(Math.round(n * 100) / 1000) * 10;

/** Una entrada: lo que paga el fan, el cargo y la comisión de Bandada. */
const unitQuote = (price) => {
  const total = ceil10((price * (1 + BANDADA_RATE)) / (1 - MP_RATE));
  return { price, total, charge: total - price, marketplaceFee: Math.round(price * BANDADA_RATE) };
};

/** Varias entradas: se multiplica la unitaria para que el desglose siempre cuadre. */
const quote = (price, qty) => {
  const u = unitQuote(price);
  return {
    qty, unitPrice: price, unitTotal: u.total,
    subtotal: price * qty, charge: u.charge * qty,
    total: u.total * qty, marketplaceFee: u.marketplaceFee * qty,
  };
};

/** Varias líneas (tipos de entrada): cada una se calcula sobre su precio unitario. */
const quoteLines = (lines) => {
  const items = lines.map((l) => {
    const u = unitQuote(l.price);
    return {
      typeId: l.typeId, name: l.name, kind: l.kind, people: l.people, units: l.units,
      unitPrice: l.price, unitTotal: u.total, subtotal: l.price * l.units,
      total: u.total * l.units, marketplaceFee: u.marketplaceFee * l.units,
    };
  });
  const sum = (k) => items.reduce((n, i) => n + i[k], 0);
  return {
    items, subtotal: sum('subtotal'), total: sum('total'), charge: sum('total') - sum('subtotal'),
    marketplaceFee: sum('marketplaceFee'), seats: items.reduce((n, i) => n + i.units * i.people, 0),
  };
};

module.exports = { MP_RATE, BANDADA_RATE, MIN_PRICE, MAX_QTY, unitQuote, quote, quoteLines };
