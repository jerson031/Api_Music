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

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    console.log(`MongoDB conectado: ${conn.connection.host}`);
    await backfillEventGeo();
  } catch (error) {
    console.error(`Error MongoDB: ${error.message}`);
    // No cerramos el servidor, seguimos intentando
  }
};

module.exports = connectDB;