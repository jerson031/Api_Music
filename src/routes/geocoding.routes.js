// src/routes/geocoding.routes.js
const express = require('express');
const router = express.Router();
const { getAddressFromCoords } = require('../controllers/geocoding.controller');
const { verifyToken } = require('../middleware/auth.middleware');

// Requiere sesión para no exponer la cuota de Google Maps.
// La app ya no lo usa al crear eventos (el backend obtiene la dirección).
router.get('/address', verifyToken, getAddressFromCoords); // GET /api/geocoding/address?lat=...&lng=...

module.exports = router;
