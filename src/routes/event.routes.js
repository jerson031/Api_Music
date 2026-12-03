// src/routes/event.routes.js
const express = require('express');
const router = express.Router();
const {
  createEvent, getActiveEvents,
  getArtistEvents, getEventById,
  finishEvent, getNearbyEvents,
  getAttendance, toggleAttendance,
} = require('../controllers/event.controller');
const { verifyToken, requireRole } = require('../middleware/auth.middleware');

router.post('/', verifyToken, requireRole('artist'), createEvent);
router.get('/active', getActiveEvents);
router.get('/nearby', getNearbyEvents);      // ← antes de /:id
router.get('/my-events', verifyToken, requireRole('artist'), getArtistEvents);
router.get('/:id', getEventById);
router.put('/:id/finish', verifyToken, requireRole('artist'), finishEvent);
router.get('/:id/attendance', verifyToken, getAttendance);
router.post('/:id/attend', verifyToken, toggleAttendance);

module.exports = router;
