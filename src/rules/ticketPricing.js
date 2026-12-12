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

module.exports = { MP_RATE, BANDADA_RATE, MIN_PRICE, MAX_QTY, unitQuote, quote };
