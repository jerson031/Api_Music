// Spec 025: conectar Mercado Pago (OAuth) y recibir avisos de pago.
const mp = require('../services/mercadoPago');
const svc = require('../services/tickets.service');
const MpAccount = require('../models/mpAccount.model');
const { sign, safeEqual } = require('../utils/secretBox');

const STATE_TTL_MS = 15 * 60_000;
const OBJECT_ID = /^[a-f0-9]{24}$/;

const notConfigured = (res) => res.status(503).json({ success: false, code: 'PAYMENTS_OFF', message: 'Los pagos aún no están activos.' });

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, text) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f0f1a;color:#f4f2ff;font:16px system-ui,sans-serif;text-align:center;padding:24px}h1{font-size:22px}p{color:#a19eb8}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`;

const makeState = (uid, now = Date.now()) => `${uid}.${now}.${sign('mp-state', `${uid}.${now}`)}`;
const readState = (state, now = Date.now()) => {
  const [uid, ts, sig] = String(state || '').split('.');
  if (!uid || !/^\d+$/.test(ts || '') || !sig) return null;
  if (!safeEqual(sig, sign('mp-state', `${uid}.${ts}`))) return null;
  if (now - Number(ts) > STATE_TTL_MS || Number(ts) > now + 60_000) return null;
  return uid;
};

// GET /api/payments/mp/connect-url (artista)
const connectUrl = async (req, res) => {
  if (mp.missingConfig().length) return notConfigured(res);
  res.json({ success: true, url: mp.authUrl(makeState(req.user.uid)) });
};

// GET /api/payments/mp/callback?code&state (lo abre el navegador al volver de Mercado Pago)
const callback = async (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  const uid = readState(req.query.state);
  if (!uid || typeof req.query.code !== 'string') {
    return res.status(400).send(page('No pudimos conectar tu cuenta', 'El enlace venció. Vuelve a Bandada e inténtalo de nuevo.'));
  }
  try {
    const t = await mp.exchangeCode(req.query.code);
    await svc.saveAccount(uid, t);
    res.send(page('¡Listo, Mercado Pago conectado!', 'Ya puedes volver a Bandada y vender entradas.'));
  } catch (e) {
    console.error('[entradas] OAuth falló', e.status || e.message, e.mpCode || '', e.mpMessage || '');
    res.status(502).send(page('No pudimos conectar tu cuenta', 'Mercado Pago no respondió. Vuelve a Bandada e inténtalo de nuevo.'));
  }
};

// GET /api/payments/mp/status (artista)
const status = async (req, res) => {
  const acc = await MpAccount.findOne({ uid: req.user.uid }).select('liveMode connectedAt').lean();
  res.json({ success: true, enabled: mp.missingConfig().length === 0, connected: !!acc, liveMode: !!acc?.liveMode });
};

// DELETE /api/payments/mp (artista)
const disconnect = async (req, res) => {
  await MpAccount.deleteOne({ uid: req.user.uid });
  res.json({ success: true });
};

// POST /api/payments/webhook?order=<id>&data.id=<pago>  (Mercado Pago)
const webhook = async (req, res) => {
  const type = req.query.type || req.body?.type;
  const dataId = req.query['data.id'] || req.body?.data?.id;
  // Mercado Pago también manda avisos que no usamos (formato IPN «topic=…», merchant_order).
  // Se responden 200 sin hacer nada, para que no los reintente; solo un aviso de pago se firma y se procesa.
  if (type !== 'payment' || !dataId || !OBJECT_ID.test(String(req.query.order || ''))) return res.sendStatus(200);
  const valid = mp.verifySignature({
    xSignature: req.get('x-signature'), xRequestId: req.get('x-request-id'), dataId,
  });
  if (!valid) return res.status(401).json({ success: false });
  try {
    const result = await svc.handlePaymentNotice(String(req.query.order), String(dataId));
    console.log('[entradas] aviso de pago', JSON.stringify({ order: req.query.order, result }));
    res.sendStatus(200);
  } catch (e) {
    console.error('[entradas] aviso falló', e.status || e.message);
    res.sendStatus(500); // Mercado Pago reintenta
  }
};

// GET /e/pago/:id — Mercado Pago vuelve aquí. Si la app está instalada, Android abre
// la app directo (enlace verificado /e/); si no, esta página.
const returnPage = (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.send(page('Vuelve a Bandada', 'Abre la app para ver tus entradas en «Mis entradas».'));
};

module.exports = { returnPage, connectUrl, callback, status, disconnect, webhook, makeState, readState };
