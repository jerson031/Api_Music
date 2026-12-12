// Spec 025 CA-10: el QR de la entrada cambia cada 30 s. Una captura de pantalla
// deja de servir en menos de un minuto. Formato: B1.<ticketId>.<ventana>.<firma>
const { sign, safeEqual } = require('../utils/secretBox');

const WINDOW_MS = 30_000;
const windowAt = (now = Date.now()) => Math.floor(now / WINDOW_MS);

const qrFor = (ticketId, now = Date.now()) => {
  const w = windowAt(now);
  return {
    code: `B1.${ticketId}.${w}.${sign('qr', `${ticketId}.${w}`)}`,
    expiresIn: Math.ceil(((w + 1) * WINDOW_MS - now) / 1000),
  };
};

/** Devuelve el id de la entrada si el código es auténtico y vigente (ventana actual o anterior). */
const readQr = (code, now = Date.now()) => {
  const parts = String(code || '').trim().split('.');
  if (parts.length !== 4 || parts[0] !== 'B1' || !/^[a-f0-9]{24}$/.test(parts[1]) || !/^\d{1,12}$/.test(parts[2])) {
    return { ok: false, reason: 'FORMAT' };
  }
  const [, id, w, sig] = parts;
  if (!safeEqual(sig, sign('qr', `${id}.${w}`))) return { ok: false, reason: 'SIGNATURE' };
  const age = windowAt(now) - Number(w);
  if (age < 0 || age > 1) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, ticketId: id };
};

module.exports = { WINDOW_MS, qrFor, readQr };
