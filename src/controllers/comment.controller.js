// src/controllers/comment.controller.js
const mongoose = require('mongoose');
const Comment = require('../models/comment.model');
const Event = require('../models/event.model');
const User = require('../models/user.model');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

// Agregar comentario
const addComment = async (req, res) => {
  try {
    const { id: eventId } = req.params;
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';

    if (!isValidId(eventId)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    if (!text || text.length > 500) {
      return res.status(400).json({ success: false, message: 'El comentario debe tener entre 1 y 500 caracteres' });
    }
    const exists = await Event.exists({ _id: eventId });
    if (!exists) {
      return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    }

    const dbUser = await User.findOne({ uid: req.user.uid }).select('name artisticName');
    const comment = await Comment.create({
      eventId,
      userId: req.user.uid,
      userName: dbUser?.artisticName || dbUser?.name || req.user.name || 'Usuario',
      text,
    });

    res.status(201).json({ success: true, comment });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener comentarios de un evento
const getEventComments = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const comments = await Comment.find({ eventId: req.params.id })
      .sort({ createdAt: -1 })
      .limit(50);
    res.status(200).json({ success: true, comments });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Eliminar comentario (solo el autor)
const deleteComment = async (req, res) => {
  try {
    if (!isValidId(req.params.commentId)) {
      return res.status(400).json({ success: false, message: 'Comentario inválido' });
    }
    const comment = await Comment.findOneAndDelete({
      _id: req.params.commentId,
      userId: req.user.uid,
    });
    if (!comment) {
      return res.status(404).json({ success: false, message: 'Comentario no encontrado' });
    }
    res.status(200).json({ success: true, message: 'Comentario eliminado' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { addComment, getEventComments, deleteComment };
