// src/controllers/user.controller.js
const User = require('../models/user.model');

// Roles que la app puede elegir al registrarse. 'root' solo se asigna a mano en la BD.
const SELF_ASSIGNABLE_ROLES = ['fan', 'artist'];

// Crear o actualizar usuario después del login/registro en Firebase.
// uid y email salen SIEMPRE del token verificado, nunca del body.
// El rol solo se fija al crear el usuario; después no se puede cambiar desde la app.
const syncUser = async (req, res) => {
  try {
    const { uid, email } = req.user;
    const bodyName = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 80) : '';

    let user = await User.findOne({ uid });

    if (user) {
      if (bodyName) user.name = bodyName;
      if (email) user.email = email;
      await user.save();
    } else {
      if (!email) {
        return res.status(400).json({ success: false, message: 'La cuenta no tiene correo' });
      }
      const role = SELF_ASSIGNABLE_ROLES.includes(req.body.role) ? req.body.role : 'fan';
      const name = bodyName || req.user.name || email.split('@')[0];
      user = await User.create({ uid, email, name, role });
    }

    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'Ese correo ya está asociado a otra cuenta' });
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener perfil del usuario
const getProfile = async (req, res) => {
  try {
    const user = await User.findOne({ uid: req.user.uid });
    if (!user) {
      return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Actualizar perfil (solo campos permitidos; el rol y el email no se tocan aquí)
const updateProfile = async (req, res) => {
  try {
    const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
    const fields = {
      name: clean(req.body.name, 80),
      artisticName: clean(req.body.artisticName, 80),
      genre: clean(req.body.genre, 50),
      bio: clean(req.body.bio, 500),
      phone: clean(req.body.phone, 30),
      avatar: clean(req.body.avatar, 500),
    };
    // No sobrescribir con undefined
    Object.keys(fields).forEach((k) => fields[k] === undefined && delete fields[k]);
    if (fields.name === '') delete fields.name;

    const user = await User.findOneAndUpdate(
      { uid: req.user.uid },
      fields,
      { new: true }
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { syncUser, getProfile, updateProfile };
