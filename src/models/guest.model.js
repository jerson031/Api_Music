// Spec 025 CA-16/17: lista de invitados (sin QR). Cuentan para el aforo.
const mongoose = require('mongoose');

const guestSchema = new mongoose.Schema({
  eventId: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
  name: { type: String, required: true, maxlength: 60 },
  note: { type: String, maxlength: 30, default: '' }, // «Prensa», «Banda»…
  plusOne: { type: Boolean, default: false },
  insideAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

guestSchema.index({ eventId: 1, name: 1 });

module.exports = mongoose.model('Guest', guestSchema);
