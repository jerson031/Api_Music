// src/routes/share.routes.js — spec 015 (públicas)
const express = require('express');
const router = express.Router();
const { eventPage, eventFlyer } = require('../controllers/share.controller');

router.get('/:id', eventPage);
router.get('/:id/flyer', eventFlyer);

module.exports = router;
