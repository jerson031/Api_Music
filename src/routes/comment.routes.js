// src/routes/comment.routes.js
const express = require('express');
const router = express.Router();
const { addComment, getEventComments, deleteComment } = require('../controllers/comment.controller');
const { verifyToken } = require('../middleware/auth.middleware');

router.post('/:id', verifyToken, addComment);
router.get('/:id', getEventComments); // público
router.delete('/:id/:commentId', verifyToken, deleteComment);

module.exports = router;