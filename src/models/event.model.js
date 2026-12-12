// src/models/event.model.js
const mongoose = require('mongoose');

// Punto GeoJSON para búsquedas geoespaciales ($geoNear con índice 2dsphere)
const pointSchema = new mongoose.Schema({
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true }, // [lng, lat]
}, { _id: false });

const eventSchema = new mongoose.Schema({
  artistId: {
    type: String,
    required: true, // Firebase UID del artista
  },
  artistName: {
    type: String,
    required: true,
  },
  name: {
    type: String,
    required: true,
  },
  eventType: {
    type: String,
    required: true,
  },
  musicType: {
    type: String,
    required: true,
  },
  date: {
    type: Date,
    required: true,
  },
  location: {
    address: String,
    lat: Number,
    lng: Number,
  },
  // Copia de location en formato GeoJSON (se completa sola al guardar)
  geo: {
    type: pointSchema,
    default: undefined,
  },
  isFree: {
    type: Boolean,
    default: true,
  },
  price: {
    type: Number,
    default: 0,
  },
  endDate: {
    type: Date,
    default: null, // opcional
  },
  ageRestriction: String,
  dressCode: String,
  description: String,
  
  flyer: {
    type: String,  // ← base64
    default: null,
  },

  status: {
    type: String,
    enum: ['active', 'finished', 'cancelled'],
    default: 'active',
  },
  ticketsSold: {
    type: Number,
    default: 0,
  },
  // Spec 025: aforo (null = sin límite; obligatorio si vende entradas en Bandada)
  capacity: {
    type: Number,
    default: null,
  },
  ticketing: {
    enabled: { type: Boolean, default: false }, // vende entradas en Bandada
    paused: { type: Boolean, default: false },  // CA-18
    closesAt: { type: Date, default: null },     // CA-19 (null = al empezar)
  },
  // Spec 025 CA-21: tipos de entrada (entrada o combo). Contadores en unidades.
  ticketTypes: {
    type: [new mongoose.Schema({
      name: { type: String, required: true, maxlength: 30 },
      kind: { type: String, enum: ['single', 'combo'], default: 'single' },
      price: { type: Number, required: true },
      people: { type: Number, default: 1 },     // personas por unidad (combo 2–6)
      limit: { type: Number, default: null },   // unidades a la venta (null = hasta el aforo)
      salesEnd: { type: Date, default: null },
      startsAfter: { type: mongoose.Schema.Types.ObjectId, default: null },
      sold: { type: Number, default: 0 },
      held: { type: Number, default: 0 },
    })],
    default: [],
  },
  ticketsHeld: { type: Number, default: 0 },    // personas    // reservadas mientras se paga (CA-07)
  doorSold: { type: Number, default: 0 },       // vendidas en la puerta (CA-20)
  guestCount: { type: Number, default: 0 },     // cupos de invitados (CA-16)
  // "Asistiré": uids de quienes asistirán (no se envía en las respuestas) y su conteo
  attendees: {
    type: [String],
    default: [],
    select: false,
  },
  // Spec 019 CA-12: uids que guardaron el evento (♥). Privado: no se envía.
  savedBy: {
    type: [String],
    default: [],
    select: false,
  },
  attendeesCount: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

eventSchema.pre('validate', function () {
  const { lat, lng } = this.location || {};
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    this.geo = { type: 'Point', coordinates: [lng, lat] };
  }
});

eventSchema.index({ geo: '2dsphere' });
eventSchema.index({ status: 1, date: 1 });
eventSchema.index({ artistId: 1, createdAt: -1 });

module.exports = mongoose.model('Event', eventSchema);