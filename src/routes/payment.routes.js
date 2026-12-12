// src/routes/payment.routes.js — spec 025
const express = require('express');
const router = express.Router();
const c = require('../controllers/payment.controller');
const { verifyToken, requireArtist } = require('../middleware/auth.middleware');

router.get('/mp/connect-url', verifyToken, requireArtist, c.connectUrl);
router.get('/mp/callback', c.callback);
router.get('/mp/status', verifyToken, requireArtist, c.status);
router.delete('/mp', verifyToken, requireArtist, c.disconnect);
router.post('/webhook', c.webhook);

module.exports = router;
