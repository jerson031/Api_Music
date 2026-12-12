// Spec 025: cuenta de Mercado Pago conectada por el artista. Tokens cifrados (CA-14).
const mongoose = require('mongoose');

const mpAccountSchema = new mongoose.Schema({
  uid: { type: String, required: true, unique: true },
  mpUserId: { type: String, required: true },
  accessToken: { type: String, required: true, select: false },  // cifrado
  refreshToken: { type: String, required: true, select: false }, // cifrado
  expiresAt: { type: Date, required: true },
  liveMode: { type: Boolean, default: false },
  connectedAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('MpAccount', mpAccountSchema);
