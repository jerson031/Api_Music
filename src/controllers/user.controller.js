// src/controllers/user.controller.js
// Spec 008 (cuenta única con perfil de artista) y 009 (eliminar cuenta).
const admin = require('firebase-admin');
const User = require('../models/user.model');
const Event = require('../models/event.model');
const { ARTIST_TYPES } = require('../models/user.model');
const { deleteUserData } = require('../services/userData.service');

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ¿Existe todavía esta cuenta en Firebase?
const firebaseUserExists = async (uid) => {
  try {
    await admin.auth().getUser(uid);
    return true;
  } catch (error) {
    if (error.code === 'auth/user-not-found') return false;
    throw error;
  }
};

// Crear o actualizar el usuario después del login/registro.
// uid y correo salen SIEMPRE del token. Toda cuenta nueva es 'user' sin perfil de artista;
// el perfil de artista se activa aparte (POST /api/users/artist-profile).
const syncUser = async (req, res) => {
  try {
    const { uid, email } = req.user;
    const bodyName = clean(req.body.name, 80);

    let user = await User.findOne({ uid });

    if (user) {
      if (bodyName) user.name = bodyName;
      if (email) user.email = email;
      await user.save();
    } else {
      if (!email) {
        return res.status(400).json({ success: false, message: 'La cuenta no tiene correo' });
      }

      // 008 CA-11: el correo puede pertenecer a una cuenta huérfana (borrada en Firebase)
      const existing = await User.findOne({ email });
      if (existing) {
        if (await firebaseUserExists(existing.uid)) {
          return res.status(409).json({
            success: false,
            message: 'Este correo ya está asociado a otra cuenta',
          });
        }
        console.log('Cuenta huérfana encontrada; se reemplaza por la nueva');
        await deleteUserData(existing.uid);
      }

      const name = bodyName || req.user.name || email.split('@')[0];
      user = await User.create({ uid, email, name, role: 'user', isArtist: false });
    }

    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'Este correo ya está asociado a otra cuenta' });
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener perfil del usuario
const getProfile = async (req, res) => {
  try {
    const user = await User.findOne({ uid: req.user.uid });
    if (!user) {
      // Spec 019 CA-20: código explícito; la app solo cierra sesión con este código
      // (un 404 genérico, como una ruta mal desplegada, no debe sacar a nadie).
      return res.status(404).json({ success: false, code: 'USER_NOT_FOUND', message: 'Usuario no encontrado' });
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Actualizar datos personales (el perfil de artista se edita en /artist-profile)
const updateProfile = async (req, res) => {
  try {
    const fields = {};
    const name = clean(req.body.name, 80);
    if (name) fields.name = name;
    if (typeof req.body.phone === 'string') fields.phone = clean(req.body.phone, 30);
    if (typeof req.body.avatar === 'string') fields.avatar = clean(req.body.avatar, 500);

    const user = await User.findOneAndUpdate({ uid: req.user.uid }, fields, { returnDocument: 'after' });
    if (!user) {
      return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 008 CA-03/04/16: activar o actualizar el perfil de artista de la cuenta
const upsertArtistProfile = async (req, res) => {
  try {
    const artisticName = clean(req.body.artisticName, 60);
    const artistType = clean(req.body.artistType, 20);
    const genre = clean(req.body.genre, 50);
    const bio = clean(req.body.bio, 300);

    const errors = [];
    if (artisticName.length < 2) errors.push('El nombre artístico debe tener al menos 2 caracteres');
    if (!ARTIST_TYPES.includes(artistType)) errors.push('Tipo de artista inválido');
    if (!genre) errors.push('El género es obligatorio');
    if (errors.length) {
      return res.status(400).json({ success: false, message: errors.join('. ') });
    }

    const user = await User.findOneAndUpdate(
      { uid: req.user.uid },
      { isArtist: true, artistProfile: { artisticName, artistType, genre, bio } },
      { returnDocument: 'after', runValidators: true }
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
    }
    // Spec 013 CA-08: sus eventos en vivo y programados muestran el nombre nuevo.
    await Event.updateMany({ artistId: req.user.uid, status: 'active' }, { artistName: artisticName });
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 009: eliminar la cuenta y todos sus datos (Mongo + Firebase). Idempotente.
const deleteMe = async (req, res) => {
  try {
    const { uid } = req.user;
    const user = await User.findOne({ uid }).select('role');
    if (user?.role === 'root') {
      return res.status(403).json({ success: false, message: 'Una cuenta root no se puede eliminar desde la app' });
    }

    const summary = await deleteUserData(uid);

    try {
      await admin.auth().deleteUser(uid);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
    }

    res.status(200).json({ success: true, message: 'Cuenta eliminada', deleted: summary });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { syncUser, getProfile, updateProfile, upsertArtistProfile, deleteMe };
