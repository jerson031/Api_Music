// Spec 025: llamadas a Mercado Pago (marketplace con split 1:1 y Checkout Pro).
// Los montos y la comisión los calcula siempre el servidor (CA-08).
const crypto = require('crypto');

const API = 'https://api.mercadopago.com';
const AUTH = 'https://auth.mercadopago.cl/authorization';

const env = () => ({
  clientId: process.env.MP_CLIENT_ID,
  clientSecret: process.env.MP_CLIENT_SECRET,
  webhookSecret: process.env.MP_WEBHOOK_SECRET,
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  sandbox: process.env.MP_SANDBOX !== 'false',
});

const REQUIRED = ['MP_CLIENT_ID', 'MP_CLIENT_SECRET', 'MP_WEBHOOK_SECRET', 'PUBLIC_URL', 'TOKEN_KEY'];
const missingConfig = () => REQUIRED.filter((k) => !process.env[k]);

const redirectUri = () => `${env().publicUrl}/api/payments/mp/callback`;

class MpError extends Error {
  constructor(status, body) {
    super(`Mercado Pago respondió ${status}`);
    this.status = status;
    this.mpCode = body?.error || body?.code || null; // sin tokens ni datos del pagador
    this.mpMessage = typeof body?.message === 'string' ? body.message.slice(0, 200) : null;
  }
}

const call = async (method, path, { token, body, idempotencyKey } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  const r = await fetch(`${API}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new MpError(r.status, json);
  return json;
};

const authUrl = (state) => {
  const q = new URLSearchParams({
    client_id: env().clientId, response_type: 'code', platform_id: 'mp', state, redirect_uri: redirectUri(),
  });
  return `${AUTH}?${q}`;
};

const exchangeCode = (code) => call('POST', '/oauth/token', {
  body: {
    client_id: env().clientId, client_secret: env().clientSecret, grant_type: 'authorization_code',
    code, redirect_uri: redirectUri(), ...(env().sandbox ? { test_token: true } : {}),
  },
});

const refresh = (refreshToken) => call('POST', '/oauth/token', {
  body: { client_id: env().clientId, client_secret: env().clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken },
});

const createPreference = (token, body) => call('POST', '/checkout/preferences', { token, body });
const getPayment = (token, id) => call('GET', `/v1/payments/${encodeURIComponent(id)}`, { token });
const searchPayments = (token, externalReference) =>
  call('GET', `/v1/payments/search?external_reference=${encodeURIComponent(externalReference)}&sort=date_created&criteria=desc`, { token });
const refundPayment = (token, id, idempotencyKey) =>
  call('POST', `/v1/payments/${encodeURIComponent(id)}/refunds`, { token, body: {}, idempotencyKey });

/**
 * CA-06: valida la firma del aviso (x-signature: ts=...,v1=...).
 * Plantilla: id:<data.id>;request-id:<x-request-id>;ts:<ts>;  (HMAC-SHA256 en hex)
 */
const verifySignature = ({ xSignature, xRequestId, dataId }, secret = env().webhookSecret) => {
  if (!secret || !xSignature) return false;
  const parts = Object.fromEntries(String(xSignature).split(',').map((p) => p.trim().split('=')).filter((p) => p.length === 2));
  if (!parts.ts || !parts.v1) return false;
  const id = /^[a-z0-9]+$/i.test(String(dataId || '')) ? String(dataId).toLowerCase() : dataId;
  let manifest = '';
  if (id) manifest += `id:${id};`;
  if (xRequestId) manifest += `request-id:${xRequestId};`;
  manifest += `ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(String(parts.v1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

module.exports = {
  env, missingConfig, redirectUri, MpError, authUrl, exchangeCode, refresh,
  createPreference, getPayment, searchPayments, refundPayment, verifySignature,
};
