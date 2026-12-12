// src/controllers/share.controller.js
// Spec 015: página web de un evento compartido (vista previa en WhatsApp y abrir la app)
// y assetlinks.json para que Android abra los enlaces /e/:id directo en Bandada.
// Solo lectura y solo datos públicos del evento: nunca asistentes, guardados ni datos del artista.
const mongoose = require('mongoose');
const Event = require('../models/event.model');
const { TZ } = require('../utils/chileTime');

const PACKAGE = process.env.ANDROID_PACKAGE || 'com.localbeats.app';
const PLAY_URL = `https://play.google.com/store/apps/details?id=${PACKAGE}`;
const DEFAULT_DURATION_MS = 6 * 3600 * 1000;
const PUBLIC_FIELDS = 'name artistName eventType musicType date endDate location.address isFree price status';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const baseUrl = (req) => `${req.protocol}://${req.get('host')}`;

/** Android: abre la app si está instalada (path dentro de /e/, que la app reconoce); si no, Google Play. */
const appIntent = (req, path) =>
  `intent://${req.get('host')}${path}#Intent;scheme=https;package=${PACKAGE};S.browser_fallback_url=${encodeURIComponent(PLAY_URL)};end`;

/** «sábado 13 de diciembre · 21:30» en hora de Chile */
const formatWhen = (date) => {
  const d = new Date(date);
  const day = new Intl.DateTimeFormat('es-CL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  const time = new Intl.DateTimeFormat('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${day} · ${time}`;
};

const formatPrice = (e) => (e.isFree || !e.price ? 'Gratis' : `$${Number(e.price).toLocaleString('es-CL')}`);

/** ¿Sigue vigente? (activo y sin haber terminado; igual criterio que el mapa) */
const isAvailable = (e, now = Date.now()) => {
  if (!e || e.status !== 'active') return false;
  const end = e.endDate ? new Date(e.endDate).getTime() : new Date(e.date).getTime() + DEFAULT_DURATION_MS;
  return end > now;
};

const SECURITY_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const page = ({ title, description, url, image, body }) => `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:site_name" content="Bandada">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
${url ? `<meta property="og:url" content="${esc(url)}">` : ''}
${image ? `<meta property="og:image" content="${esc(image)}"><meta name="twitter:card" content="summary_large_image">` : ''}
<meta name="theme-color" content="#0F0F1A">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#0F0F1A;color:#F4F2FF;font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;justify-content:center}
main{width:100%;max-width:480px;padding:28px 20px 40px}
.brand{font-weight:700;letter-spacing:-.02em;font-size:20px;color:#A78BFA;margin-bottom:22px}
.flyer{width:100%;border-radius:20px;display:block;margin-bottom:20px;aspect-ratio:4/5;object-fit:cover;background:#1B1830}
h1{font-size:30px;line-height:1.1;margin:0 0 6px}.by{color:#C9C3E6;margin:0 0 18px}
.facts{background:#1B1830;border-radius:18px;padding:6px 16px;margin-bottom:22px}
.fact{display:flex;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid #2A2645}.fact:last-child{border:0}
.fact span:first-child{color:#9C96BC}.fact span:last-child{text-align:right;font-weight:600}
.btn{display:block;text-align:center;text-decoration:none;font-weight:700;border-radius:16px;padding:15px;margin-bottom:10px}
.primary{background:#7C3AED;color:#fff}.ghost{border:1px solid #3A3560;color:#F4F2FF}
.muted{color:#9C96BC;text-align:center;font-size:14px;margin-top:18px}
</style></head><body><main><div class="brand">bandada</div>${body}</main></body></html>`;

// GET /e/:id — página del evento
const eventPage = async (req, res) => {
  res.set(SECURITY_HEADERS);
  const gone = () => res.status(404).send(page({
    title: 'Este evento ya no está disponible · Bandada',
    description: 'Mira qué música en vivo está pasando cerca de ti en Bandada.',
    body: `<h1>Este evento ya no está disponible</h1>
<p class="by">Puede que haya terminado o que lo hayan cancelado.</p>
<a class="btn primary" href="${esc(appIntent(req, '/e/'))}">Ver qué más hay en Bandada</a>`,
  }));
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return gone();
    const e = await Event.findById(id).select(`${PUBLIC_FIELDS} flyer`).lean();
    if (!isAvailable(e)) return gone();

    const url = `${baseUrl(req)}/e/${id}`;
    const when = formatWhen(e.date);
    const place = e.location?.address ? e.location.address.split(' · ')[0] : '';
    const description = [when, place, formatPrice(e)].filter(Boolean).join(' · ');
    const image = e.flyer ? `${url}/flyer` : null;
    const intent = appIntent(req, `/e/${id}`);

    res.status(200).send(page({
      title: `${e.name} · Bandada`,
      description: `${e.artistName} — ${description}`,
      url,
      image,
      body: `${image ? `<img class="flyer" src="${esc(image)}" alt="Flyer de ${esc(e.name)}">` : ''}
<h1>${esc(e.name)}</h1>
<p class="by">${esc(e.artistName)} · ${esc(e.eventType)} · ${esc(e.musicType)}</p>
<div class="facts">
<div class="fact"><span>Cuándo</span><span>${esc(when)}</span></div>
${place ? `<div class="fact"><span>Dónde</span><span>${esc(place)}</span></div>` : ''}
<div class="fact"><span>Entrada</span><span>${esc(formatPrice(e))}</span></div>
</div>
<a class="btn primary" href="${esc(intent)}">Abrir en Bandada</a>
<a class="btn ghost" href="${esc(PLAY_URL)}">Descargar Bandada</a>
<p class="muted">Música en vivo cerca de ti.</p>`,
    }));
  } catch (error) {
    gone();
  }
};

// GET /e/:id/flyer — imagen para la vista previa (solo si el evento sigue vigente)
const MIME = [['/9j/', 'image/jpeg'], ['iVBORw0KGgo', 'image/png'], ['UklGR', 'image/webp']];
const eventFlyer = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.sendStatus(404);
    const e = await Event.findById(id).select('flyer status date endDate').lean();
    if (!isAvailable(e) || !e.flyer) return res.sendStatus(404);
    const mime = MIME.find(([sig]) => e.flyer.startsWith(sig));
    if (!mime) return res.sendStatus(404);
    res.set({ 'Content-Type': mime[1], 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(e.flyer, 'base64'));
  } catch (error) {
    res.sendStatus(404);
  }
};

// GET /.well-known/assetlinks.json — huellas SHA-256 de las claves que firman la app
// (ANDROID_CERT_SHA256 en Render, separadas por coma: la de depuración y, en 017, la de Play).
const assetLinks = (req, res) => {
  const prints = (process.env.ANDROID_CERT_SHA256 || '')
    .split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  res.json(prints.length ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: PACKAGE, sha256_cert_fingerprints: prints },
  }] : []);
};

module.exports = { eventPage, eventFlyer, assetLinks, isAvailable, esc };
