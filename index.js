// index.js
// Arreglo para el DNS de MongoDB Atlas en Windows (querySrv). En la nube no hace falta.
if (process.platform === 'win32') {
  require("node:dns/promises").setServers(["1.1.1.1", "8.8.8.8"]);
}
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const connectDB = require('./src/config/db');
const { rateLimit } = require('./src/middleware/rateLimit.middleware');
const { requestLog } = require('./src/middleware/requestLog.middleware');

const userRoutes = require('./src/routes/user.routes');
const eventRoutes = require('./src/routes/event.routes');
const commentRoutes = require('./src/routes/comment.routes');
const geocodingRoutes = require('./src/routes/geocoding.routes'); // ← nuevo
const shareRoutes = require('./src/routes/share.routes');           // spec 015
const { assetLinks } = require('./src/controllers/share.controller');
const ticketRoutes = require('./src/routes/ticket.routes');         // spec 025
const paymentRoutes = require('./src/routes/payment.routes');       // spec 025
const { returnPage } = require('./src/controllers/payment.controller');
const ticketsService = require('./src/services/tickets.service');

const app = express();
app.disable('x-powered-by');
// Detrás del proxy de Render: usar la IP real del usuario (para el límite de peticiones)
app.set('trust proxy', 1);

// Middleware
app.use(requestLog);
app.use(cors());
app.use(express.json({ limit: '10mb' })); // límite alto por el flyer en base64
app.use('/api', rateLimit({ windowMs: 60_000, max: 120 })); // 120 peticiones/min por IP
app.use('/e', rateLimit({ windowMs: 60_000, max: 60 }));    // spec 015: páginas compartidas

// Conexión a MongoDB
connectDB();

// Rutas
app.use('/api/users', userRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/comments', commentRoutes);
app.use('/api/geocoding', geocodingRoutes); 
app.use('/api/tickets', ticketRoutes);                       // spec 025
app.use('/api/payments', paymentRoutes);                     // spec 025
app.get('/e/pago/:id', returnPage);                          // spec 025: regreso de Mercado Pago
app.use('/e', shareRoutes);                                  // spec 015: /e/:id
app.get('/.well-known/assetlinks.json', assetLinks);         // spec 015: abrir enlaces en la app
// ← nuevo

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'LocalBeats API corriendo 🎵' });
});

// Estado del servidor (para monitoreo)
app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'conectada' : 'desconectada',
    uptimeSeg: Math.round(process.uptime()),
    memoriaMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
  });
});

// Spec 025: suelta reservas vencidas y reintenta devoluciones cada minuto.
setInterval(() => {
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState !== 1) return;
  ticketsService.sweep().catch((e) => console.error('[entradas] sweep', e.message));
}, 60_000).unref();

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en puerto ${PORT}`);
  console.log(`Geocoding: clave de Google ${process.env.GOOGLE_MAPS_API_KEY ? 'configurada' : 'NO configurada'}`);
});