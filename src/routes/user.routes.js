// src/routes/user.routes.js
const express = require('express');
const router = express.Router();
const { syncUser, getProfile, updateProfile } = require('../controllers/user.controller');
const { verifyToken } = require('../middleware/auth.middleware');

router.post('/sync', verifyToken, syncUser);
router.get('/profile', verifyToken, getProfile);
router.put('/profile', verifyToken, updateProfile);

module.exports = router;