// Spec 025: una entrada. El QR se genera al vuelo (rules/ticketQr), no se guarda.
const mongoose = require('mongoose');

const ticketSchema = new mongoose.Schema({
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
  eventId: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
  ownerUid: { type: String, required: true },
  typeId: { type: mongoose.Schema.Types.ObjectId, default: null },
  typeName: { type: String, default: '' },  // «Preventa», «Combo 4 amigos»…
  n: { type: Number, required: true },   // entrada n de `of`
  of: { type: Number, required: true },
  status: { type: String, enum: ['valid', 'used', 'refunded'], default: 'valid' },
  usedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

ticketSchema.index({ orderId: 1, n: 1 }, { unique: true });
ticketSchema.index({ ownerUid: 1, createdAt: -1 });
ticketSchema.index({ eventId: 1, status: 1 });

module.exports = mongoose.model('Ticket', ticketSchema);
