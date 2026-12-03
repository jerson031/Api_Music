// src/controllers/geocoding.controller.js
const { reverseGeocode } = require('../utils/geocode');

const getAddressFromCoords = async (req, res) => {
  const lat = parseFloat(req.query.lat);
  const lng = parseFloat(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ success: false, message: 'Se requieren lat y lng válidos' });
  }
  const address = await reverseGeocode(lat, lng);
  if (!address) {
    return res.status(404).json({ success: false, message: 'No se encontró dirección' });
  }
  res.status(200).json({ success: true, address });
};

module.exports = { getAddressFromCoords };
