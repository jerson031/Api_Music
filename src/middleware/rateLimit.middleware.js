// src/middleware/rateLimit.middleware.js
// Limitador simple en memoria (sin dependencias): N peticiones por IP por ventana.
const rateLimit = ({ windowMs = 60_000, max = 120, message = 'Demasiadas peticiones. Intenta en un momento.' } = {}) => {
  const hits = new Map();

  // Limpieza periódica para no acumular IPs viejas
  setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) {
      if (now > entry.reset) hits.delete(ip);
    }
  }, windowMs).unref();

  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || now > entry.reset) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count++;
    if (entry.count > max) {
      res.set('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return res.status(429).json({ success: false, message });
    }
    next();
  };
};

module.exports = { rateLimit };
