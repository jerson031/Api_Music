// src/routes/event.routes.js
const express = require('express');
const router = express.Router();
const {
  createEvent, getActiveEvents,
  getArtistEvents, getEventById,
  finishEvent, getNearbyEvents,
  getAttendance, toggleAttendance,
} = require('../controllers/event.controller');
const { verifyToken, requireArtist } = require('../middleware/auth.middleware');

router.post('/', verifyToken, requireArtist, createEvent);
router.get('/active', getActiveEvents);
router.get('/nearby', getNearbyEvents);      // ← antes de /:id
router.get('/my-events', verifyToken, requireArtist, getArtistEvents);
router.get('/:id', getEventById);
router.put('/:id/finish', verifyToken, requireArtist, finishEvent);
router.get('/:id/attendance', verifyToken, getAttendance);
router.post('/:id/attend', verifyToken, toggleAttendance);

module.exports = router;
