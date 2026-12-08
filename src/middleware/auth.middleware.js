// src/middleware/auth.middleware.js
const admin = require('firebase-admin');

// Credenciales de Firebase Admin:
//  - En la nube: variable de entorno FIREBASE_SERVICE_ACCOUNT (JSON o JSON en base64)
//  - En local: archivo src/config/serviceAccount.json
const loadServiceAccount = () => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw && raw.trim()) {
    const text = raw.trim().startsWith('{')
      ? raw
      : Buffer.from(raw.trim(), 'base64').toString('utf8');
    return JSON.parse(text);
  }
  return require('../config/serviceAccount.json');
};
const serviceAccount = loadServiceAccount();
const User = require('../models/user.model');

// Inicializar Firebase Admin
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

// Verifica el token de Firebase. Nunca se imprime el token en los logs.
const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Token no proporcionado' });
    }
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = decoded;
    next();
  } catch (error) {
    console.error('Token inválido:', error.code || error.message);
    return res.status(401).json({ message: 'Token inválido o expirado' });
  }
};

// Exige que el usuario (según MongoDB, no según la app) tenga uno de los roles.
// Usar siempre después de verifyToken. Deja el usuario en req.dbUser.
const requireRole = (...roles) => async (req, res, next) => {
  try {
    const user = await User.findOne({ uid: req.user.uid });
    if (!user) {
      return res.status(403).json({ success: false, message: 'Usuario no registrado' });
    }
    if (!roles.includes(user.role)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para esta acción' });
    }
    req.dbUser = user;
    next();
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Spec 008: exige un perfil de artista activo (según la BD). Deja el usuario en req.dbUser.
const requireArtist = async (req, res, next) => {
  try {
    const user = await User.findOne({ uid: req.user.uid });
    if (!user) {
      return res.status(403).json({ success: false, message: 'Usuario no registrado' });
    }
    if (!user.isArtist) {
      return res.status(403).json({ success: false, message: 'Necesitas un perfil de artista para esta acción' });
    }
    req.dbUser = user;
    next();
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { verifyToken, requireRole, requireArtist };
