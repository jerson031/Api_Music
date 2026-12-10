// src/routes/event.routes.js
const express = require('express');
const router = express.Router();
const {
  createEvent, updateEvent, cancelEvent, getActiveEvents,
  getArtistEvents, getEventById,
  finishEvent, getNearbyEvents,
  getAttendance, toggleAttendance,
  getSaved, saveEvent, unsaveEvent, getMySaved, getMyPlans,
} = require('../controllers/event.controller');
const { verifyToken, requireArtist } = require('../middleware/auth.middleware');

router.post('/', verifyToken, requireArtist, createEvent);
router.get('/active', getActiveEvents);
router.get('/nearby', getNearbyEvents);      // ← antes de /:id
router.get('/my-events', verifyToken, requireArtist, getArtistEvents);
router.get('/me/saved', verifyToken, getMySaved);   // spec 019: Guardados
router.get('/me/plans', verifyToken, getMyPlans);   // spec 019: Mis planes
router.get('/:id', getEventById);
router.put('/:id', verifyToken, requireArtist, updateEvent);          // spec 013
router.put('/:id/cancel', verifyToken, requireArtist, cancelEvent);   // spec 013
router.put('/:id/finish', verifyToken, requireArtist, finishEvent);
router.get('/:id/attendance', verifyToken, getAttendance);
router.post('/:id/attend', verifyToken, toggleAttendance);
router.get('/:id/save', verifyToken, getSaved);
router.post('/:id/save', verifyToken, saveEvent);
router.delete('/:id/save', verifyToken, unsaveEvent);

module.exports = router;
