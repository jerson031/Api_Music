// src/middleware/requestLog.middleware.js
// Registra cada petición con su estado y duración (visible en los logs de Render).
// No registra query strings para no guardar coordenadas de los usuarios.
// Rutas que no se registran: Render consulta /health cada pocos segundos y
// taparía las peticiones reales de la app.
const SKIP = new Set(['/health', '/']);

const requestLog = (req, res, next) => {
  if (SKIP.has(req.path)) return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const path = req.originalUrl.split('?')[0];
    console.log(`${req.method} ${path} ${res.statusCode} ${ms.toFixed(0)}ms`);
  });
  next();
};

module.exports = { requestLog };
