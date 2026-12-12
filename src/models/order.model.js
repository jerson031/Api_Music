// Spec 025: una compra (1 a 6 entradas). Los montos se fijan al crearla.
const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  eventId: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
  artistId: { type: String, required: true },
  buyerUid: { type: String, required: true },
  qty: { type: Number, required: true, min: 1, max: 6 },
  unitPrice: { type: Number, required: true },  // lo que recibe el artista por entrada
  unitTotal: { type: Number, required: true },  // lo que paga el fan por entrada
  total: { type: Number, required: true },
  marketplaceFee: { type: Number, required: true }, // comisión de Bandada
  status: {
    type: String,
    enum: ['pending', 'paid', 'expired', 'refund_pending', 'refunded', 'failed'],
    default: 'pending',
  },
  holdActive: { type: Boolean, default: true }, // si sus entradas cuentan como reservadas
  expiresAt: { type: Date, required: true },
  preferenceId: String,
  paymentId: { type: String, default: null },
  paidAt: Date,
  refundReason: { type: String, enum: ['NO_CAPACITY', 'CANCELLED', null], default: null },
  refundedAt: Date,
  createdAt: { type: Date, default: Date.now },
});

orderSchema.index({ paymentId: 1 }, { unique: true, partialFilterExpression: { paymentId: { $type: 'string' } } });
orderSchema.index({ status: 1, expiresAt: 1 });
orderSchema.index({ artistId: 1, createdAt: -1 });
orderSchema.index({ eventId: 1, status: 1 });
orderSchema.index({ buyerUid: 1, createdAt: -1 });

module.exports = mongoose.model('Order', orderSchema);
