// src/models/user.model.js
// Spec 008: cuenta única. Todo usuario es fan; el perfil de artista es opcional.
const mongoose = require('mongoose');

const ARTIST_TYPES = ['solista', 'grupo', 'dj', 'colectivo'];

const artistProfileSchema = new mongoose.Schema({
  artisticName: { type: String, required: true, minlength: 2, maxlength: 60 },
  artistType: { type: String, enum: ARTIST_TYPES, required: true },
  genre: { type: String, required: true, maxlength: 50 },
  bio: { type: String, maxlength: 300, default: '' },
}, { _id: false });

const userSchema = new mongoose.Schema({
  uid: {
    type: String,
    required: true,
    unique: true, // Firebase UID
  },
  email: {
    type: String,
    required: true,
    unique: true,
  },
  name: {
    type: String,
    required: true,
  },
  // Permiso de administración. 'user' = cuenta normal; 'root' solo se asigna a mano.
  role: {
    type: String,
    enum: ['user', 'root'],
    default: 'user',
  },
  isArtist: {
    type: Boolean,
    default: false,
  },
  artistProfile: {
    type: artistProfileSchema,
    default: undefined,
  },
  phone: String,
  avatar: String,
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

module.exports = mongoose.model('User', userSchema);
module.exports.ARTIST_TYPES = ARTIST_TYPES;
