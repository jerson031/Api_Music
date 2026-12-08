// src/routes/user.routes.js
const express = require('express');
const router = express.Router();
const {
  syncUser, getProfile, updateProfile, upsertArtistProfile, deleteMe,
} = require('../controllers/user.controller');
const { verifyToken } = require('../middleware/auth.middleware');

router.post('/sync', verifyToken, syncUser);
router.get('/profile', verifyToken, getProfile);
router.put('/profile', verifyToken, updateProfile);
router.post('/artist-profile', verifyToken, upsertArtistProfile); // spec 008
router.delete('/me', verifyToken, deleteMe);                     // spec 009

module.exports = router;
