// src/routes/ticket.routes.js — spec 025
const express = require('express');
const router = express.Router();
const c = require('../controllers/ticket.controller');
const { verifyToken, requireArtist } = require('../middleware/auth.middleware');

// Fan
router.get('/mine', verifyToken, c.myTickets);
router.get('/orders/:id', verifyToken, c.getOrder);
router.get('/events/:id/quote', c.getQuote);
router.post('/events/:id/checkout', verifyToken, c.checkout);
// Artista
router.get('/metrics', verifyToken, requireArtist, c.metrics);
router.post('/scan', verifyToken, requireArtist, c.scan);
router.get('/events/:id/summary', verifyToken, requireArtist, c.summary);
router.get('/events/:id/export.csv', verifyToken, requireArtist, c.exportCsv);
router.put('/events/:id/sale', verifyToken, requireArtist, c.updateSale);
router.post('/events/:id/door', verifyToken, requireArtist, c.doorSale);
router.get('/events/:id/guests', verifyToken, requireArtist, c.listGuests);
router.post('/events/:id/guests', verifyToken, requireArtist, c.addGuest);
router.delete('/events/:id/guests/:gid', verifyToken, requireArtist, c.removeGuest);
router.post('/events/:id/guests/:gid/inside', verifyToken, requireArtist, c.markGuestInside);
// Fan: QR de una entrada (al final: /:id atrapa todo)
router.get('/:id/qr', verifyToken, c.ticketQr);

module.exports = router;
