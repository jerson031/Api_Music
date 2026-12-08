// src/config/db.js
const mongoose = require('mongoose');

// Completa el campo geo (GeoJSON) en eventos creados antes de la búsqueda geoespacial
const backfillEventGeo = async () => {
  try {
    const Event = require('../models/event.model');
    const result = await Event.updateMany(
      {
        geo: { $exists: false },
        'location.lat': { $type: 'number' },
        'location.lng': { $type: 'number' },
      },
      [{ $set: { geo: { type: 'Point', coordinates: ['$location.lng', '$location.lat'] } } }],
      { updatePipeline: true }
    );
    if (result.modifiedCount) {
      console.log(`Eventos actualizados con ubicación geoespacial: ${result.modifiedCount}`);
    }
  } catch (error) {
    console.warn('No se pudo completar geo en eventos:', error.message);
  }
};

// Spec 008 CA-14: migra usuarios del modelo antiguo (role fan/artist) a cuenta única.
// Idempotente: solo toca documentos con role 'fan' o 'artist'.
const migrateUsersToSingleAccount = async () => {
  try {
    const User = require('../models/user.model');
    const col = User.collection; // sin validación estricta: necesita leer campos antiguos
    const artists = await col.updateMany({ role: 'artist' }, [
      {
        $set: {
          role: 'user',
          isArtist: true,
          artistProfile: {
            artisticName: { $ifNull: ['$artisticName', '$name'] },
            artistType: 'grupo',
            genre: { $ifNull: ['$genre', 'Otro'] },
            bio: { $ifNull: ['$bio', ''] },
          },
        },
      },
      { $unset: ['artisticName', 'genre', 'bio'] },
    ]);
    const fans = await col.updateMany({ role: 'fan' }, [
      { $set: { role: 'user', isArtist: false } },
      { $unset: ['artisticName', 'genre', 'bio'] },
    ]);
    if (artists.modifiedCount || fans.modifiedCount) {
      console.log(`Migración cuenta única: ${artists.modifiedCount} artistas, ${fans.modifiedCount} fans`);
    }
  } catch (error) {
    console.warn('No se pudo migrar usuarios:', error.message);
  }
};

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    console.log(`MongoDB conectado: ${conn.connection.host}`);
    await backfillEventGeo();
    await migrateUsersToSingleAccount();
  } catch (error) {
    console.error(`Error MongoDB: ${error.message}`);
    // No cerramos el servidor, seguimos intentando
  }
};

module.exports = connectDB;