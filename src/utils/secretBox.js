// Spec 025 CA-14: cifrado de los tokens de Mercado Pago (AES-256-GCM).
// TOKEN_KEY: 32 bytes en base64. Nunca se imprime.
const crypto = require('crypto');

const key = () => {
  const raw = process.env.TOKEN_KEY || '';
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('TOKEN_KEY debe tener 32 bytes en base64');
  return k;
};

const seal = (text) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
};

const open = (box) => {
  const [v, iv, tag, ct] = String(box || '').split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Dato cifrado inválido');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
};

/** Firma corta (HMAC-SHA256, base64url) con una clave derivada para cada uso. */
const sign = (purpose, text, bytes = 16) =>
  crypto.createHmac('sha256', key()).update(`${purpose}:${text}`).digest().subarray(0, bytes).toString('base64url');

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

module.exports = { seal, open, sign, safeEqual };
