// src/controllers/event.controller.js
const Event = require('../models/event.model');
const User = require('../models/user.model');

const mongoose = require('mongoose');
const { reverseGeocode } = require('../utils/geocode');
const { validateNewEvent } = require('../rules/eventScheduling');
const { TZ, tzOffsetMin } = require('../utils/chileTime');
const { rangeUntil } = require('../rules/mapRange');
const MpAccount = require('../models/mpAccount.model');
const ticketsService = require('../services/tickets.service');
const { validateTypes, publicTypes } = require('../rules/ticketTypes');
const { fitsCapacity, committed, ticketsLeft } = require('../rules/capacity');

// Si el evento no tiene hora de término, se considera terminado estas horas después de empezar
// (antes se finalizaba justo a la hora de inicio y desaparecía del mapa mientras ocurría).
const DEFAULT_DURATION_HOURS = 6;

// ── Helper: marcar como finished los eventos cuya fecha ya pasó ──────────────
// Se ejecuta como máximo una vez por minuto (antes corría en cada GET).
let lastExpireRun = 0;
const EXPIRE_INTERVAL_MS = 60_000;

const expireOldEvents = async (force = false) => {
  if (!force && Date.now() - lastExpireRun < EXPIRE_INTERVAL_MS) return;
  lastExpireRun = Date.now();
  const now = new Date();
  const defaultCutoff = new Date(now.getTime() - DEFAULT_DURATION_HOURS * 3600 * 1000);
  await Event.updateMany(
    {
      status: 'active',
      $or: [
        { endDate: { $lt: now, $ne: null } },          // tiene endDate y ya pasó
        { endDate: null, date: { $lt: defaultCutoff } }, // sin endDate: inicio + duración por defecto
      ],
    },
    { status: 'finished' }
  );
};

// ── Validación de datos del evento ───────────────────────────────────────────
const MAX_FLYER_CHARS = 4_000_000; // ~3 MB en base64

const cleanStr = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const validateEventInput = (body, existingTypes = []) => {
  const errors = [];
  const name = cleanStr(body.name, 100);
  const eventType = cleanStr(body.eventType, 50);
  const musicType = cleanStr(body.musicType, 50);
  if (!name) errors.push('El nombre es obligatorio');
  if (!eventType) errors.push('El tipo de evento es obligatorio');
  if (!musicType) errors.push('El tipo de música es obligatorio');

  const date = new Date(body.date);
  // Pasado y tope hacia adelante (3 meses) los valida la regla de la spec 020.
  if (isNaN(date)) errors.push('Fecha de inicio inválida');

  let endDate = null;
  if (body.endDate) {
    endDate = new Date(body.endDate);
    if (isNaN(endDate)) errors.push('Fecha de término inválida');
    else if (!isNaN(date) && endDate <= date) errors.push('La hora de término tiene que ser después del inicio');
  }

  const lat = Number(body.location?.lat);
  const lng = Number(body.location?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    errors.push('Ubicación inválida');
  }

  const isFree = body.isFree !== false;
  let price = isFree ? 0 : Number(body.price);
  const typesGiven = body.sellTickets === true && Array.isArray(body.ticketTypes);
  if (!isFree && !typesGiven && (!Number.isFinite(price) || price < 0 || price > 10_000_000)) {
    errors.push('Precio inválido');
  }

  // Spec 025: aforo (opcional) y venta de entradas en Bandada
  let capacity = null;
  if (body.capacity != null && body.capacity !== '') {
    capacity = Number(body.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) {
      errors.push('El aforo tiene que ser un número entre 1 y 100.000');
    }
  }
  const sellTickets = body.sellTickets === true;
  let ticketTypes = [];
  if (sellTickets) {
    if (isFree) errors.push('Para vender entradas el evento no puede ser gratis');
    if (capacity == null) errors.push('Para vender entradas indica el aforo');
    // CA-21: tipos de entrada. Sin lista: se conservan los guardados o se crea «General» con el precio.
    let raw = body.ticketTypes;
    if (raw == null) {
      raw = existingTypes.length
        ? existingTypes.map((t) => ({ ...t }))
        : [{ name: 'General', kind: 'single', price }];
      // La app sin tipos solo conoce un precio: si hay un solo tipo, ese precio es el suyo.
      if (existingTypes.length === 1 && Number.isFinite(price) && price > 0) raw[0].price = price;
    }
    const end = endDate || (isNaN(date) ? null : new Date(date.getTime() + 6 * 3600 * 1000));
    const v = validateTypes(raw, { existing: existingTypes, capacity, end });
    if (!isFree) errors.push(...v.errors);
    ticketTypes = v.types;
    if (ticketTypes.length && !isFree) price = Math.min(...ticketTypes.map((t) => t.price)); // «desde»
  }

  let flyer = null;
  if (body.flyer) {
    if (typeof body.flyer !== 'string' || body.flyer.length > MAX_FLYER_CHARS) {
      errors.push('El flyer es demasiado grande');
    } else {
      flyer = body.flyer;
    }
  }

  return {
    errors,
    data: {
      name, eventType, musicType, date, endDate,
      location: { address: cleanStr(body.location?.address, 200), lat, lng },
      isFree, price: isFree ? 0 : price,
      capacity, ticketing: { enabled: sellTickets }, ticketTypes,
      ageRestriction: cleanStr(body.ageRestriction, 50),
      dressCode: cleanStr(body.dressCode, 50),
      description: cleanStr(body.description, 1000),
      flyer,
    },
  };
};

// ── Spec 020: reglas de publicación ──────────────────────────────────────────
// Término efectivo: endDate o, si no tiene, inicio + DEFAULT_DURATION_HOURS.
const effectiveEnd = (start, endDate) =>
  endDate ? new Date(endDate) : new Date(new Date(start).getTime() + DEFAULT_DURATION_HOURS * 3600 * 1000);

const hhmm = (d) => new Intl.DateTimeFormat('es-CL', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
}).format(d);

const RULE_MESSAGES = {
  OVERLAP: (r) => r.availableFrom
    ? `Ya tienes un evento en ese horario. Puedes programarlo desde las ${hhmm(r.availableFrom)}.`
    : 'Ya tienes un evento en ese horario.',
  MAX_SCHEDULED: () => 'Ya tienes 5 eventos programados. Espera a que pase alguno o cancela uno.',
  MAX_PER_DAY: () => 'Ya tienes 2 eventos ese día.',
  TOO_FAR_AHEAD: () => 'Puedes programar eventos hasta con 3 meses de anticipación.',
  TOO_LONG: () => 'Un evento puede durar como máximo 12 horas.',
  START_IN_PAST: () => 'La hora de inicio ya pasó.',
  END_BEFORE_START: () => 'La hora de término tiene que ser después del inicio.',
  INVALID_DATES: () => 'Fecha u hora inválida.',
};

/** Valida el evento contra la agenda del artista. Devuelve null si está ok, o la respuesta 409. */
const checkSchedule = async (artistId, data, excludeId = null, { allowPastStart = false } = {}) => {
  const mine = await Event.find({ artistId, status: 'active' }).select('_id date endDate').lean();
  const existing = mine.map((e) => ({ id: String(e._id), start: new Date(e.date), end: effectiveEnd(e.date, e.endDate) }));
  const candidate = { id: excludeId, allowPastStart, start: data.date, end: effectiveEnd(data.date, data.endDate) };
  const r = validateNewEvent(candidate, existing, new Date(), {}, tzOffsetMin(data.date));
  if (r.ok) return null;
  return {
    success: false,
    code: r.code,
    message: (RULE_MESSAGES[r.code] || (() => 'No se puede publicar en ese horario.'))(r),
    ...(r.availableFrom ? { availableFrom: r.availableFrom } : {}),
  };
};

// Crear evento (solo artistas: requireArtist deja el usuario en req.dbUser)
const createEvent = async (req, res) => {
  try {
    await expireOldEvents(true);

    const { errors, data } = validateEventInput(req.body);
    if (errors.length) {
      return res.status(400).json({ success: false, message: errors.join('. ') });
    }

    // Spec 020: varios eventos sin choques, uno en vivo a la vez, límites (409 + code)
    const conflict = await checkSchedule(req.user.uid, data);
    if (conflict) return res.status(409).json(conflict);

    // Spec 025 CA-02: para vender entradas hay que conectar Mercado Pago
    if (data.ticketing.enabled && !(await MpAccount.exists({ uid: req.user.uid }))) {
      return res.status(409).json(MP_NOT_CONNECTED);
    }
    data.ticketing = { enabled: data.ticketing.enabled, paused: false, closesAt: null };

    // Dirección: una sola consulta a Google, aquí en el servidor, al crear el evento.
    if (!data.location.address) {
      data.location.address = await reverseGeocode(data.location.lat, data.location.lng);
    }

    const event = await Event.create({
      ...data,
      artistId: req.user.uid,
      artistName: req.dbUser?.artistProfile?.artisticName || req.dbUser?.name || req.user.name || 'Artista',
    });

    res.status(201).json({ success: true, event });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ── Spec 013: editar y cancelar ──────────────────────────────────────────────
const MP_NOT_CONNECTED = { success: false, code: 'MP_NOT_CONNECTED', message: 'Conecta tu Mercado Pago para vender entradas.' };
const NOT_EDITABLE = { success: false, code: 'NOT_EDITABLE', message: 'Este evento ya terminó o fue cancelado.' };

// Editar evento propio y activo. En vivo solo cambian término, entrada,
// descripción, flyer y detalles (CA-03): lo demás se conserva aunque venga distinto.
const updateEvent = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    await expireOldEvents(true);
    const uid = req.user.uid;
    const event = await Event.findOne({ _id: req.params.id, artistId: uid }).lean();
    if (!event) return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    if (event.status !== 'active') return res.status(409).json(NOT_EDITABLE);

    const live = new Date(event.date) <= new Date();
    const body = { ...req.body };
    // Spec 025: si la app no los manda, se conservan aforo y venta.
    if (!Object.prototype.hasOwnProperty.call(body, 'capacity')) body.capacity = event.capacity ?? null;
    if (!Object.prototype.hasOwnProperty.call(body, 'sellTickets')) body.sellTickets = !!event.ticketing?.enabled;
    if (live) {
      body.name = event.name;
      body.eventType = event.eventType;
      body.musicType = event.musicType;
      body.date = new Date(event.date).toISOString();
      body.location = { ...(event.location || {}) };
    }

    const { errors, data } = validateEventInput(body, event.ticketTypes || []);
    if (errors.length) {
      return res.status(400).json({ success: false, message: errors.join('. ') });
    }

    // Spec 025: con ventas no se quita la venta ni se baja el aforo bajo lo ocupado
    const selling = !!event.ticketing?.enabled;
    if (selling && !data.ticketing.enabled && (event.ticketsSold || 0) + (event.ticketsHeld || 0) > 0) {
      return res.status(409).json({ success: false, code: 'HAS_SALES', message: 'Ya vendiste entradas: puedes pausar la venta, pero no quitarla.' });
    }
    if (data.capacity != null && data.capacity < committed(event)) {
      return res.status(409).json({ success: false, code: 'CAPACITY_BELOW_SOLD', message: `Ya tienes ${committed(event)} cupos ocupados: el aforo no puede ser menor.` });
    }
    if (data.ticketing.enabled && !selling && !(await MpAccount.exists({ uid }))) {
      return res.status(409).json(MP_NOT_CONNECTED);
    }
    data['ticketing.enabled'] = data.ticketing.enabled;
    delete data.ticketing;

    // CA-04: reglas de 020 sin compararse consigo mismo
    const conflict = await checkSchedule(uid, data, String(event._id), { allowPastStart: live });
    if (conflict) return res.status(409).json(conflict);

    // Dirección: si se movió el pin y no viene, se busca de nuevo; si no, se conserva.
    const prev = event.location || {};
    const moved = data.location.lat !== prev.lat || data.location.lng !== prev.lng;
    if (!data.location.address) {
      data.location.address = moved
        ? await reverseGeocode(data.location.lat, data.location.lng)
        : (prev.address || '');
    }
    // El GeoJSON se arma al guardar (pre-validate), pero un update no lo corre.
    data.geo = { type: 'Point', coordinates: [data.location.lng, data.location.lat] };
    // Flyer: si no viene la clave se conserva; null o '' lo quita.
    if (!Object.prototype.hasOwnProperty.call(req.body, 'flyer')) delete data.flyer;

    const updated = await Event.findOneAndUpdate(
      {
        _id: event._id, artistId: uid, status: 'active', ...fitsCapacity(data.capacity),
        ...((event.ticketTypes || []).length ? {
          $and: event.ticketTypes.map((t) => ({ ticketTypes: { $elemMatch: { _id: t._id, sold: t.sold || 0, held: t.held || 0 } } })),
        } : {}),
      },
      { $set: data },
      { returnDocument: 'after' }
    ).select('-flyer -geo');
    if (!updated) {
      const still = await Event.findOne({ _id: event._id, artistId: uid, status: 'active' }).select('_id').lean();
      return res.status(409).json(still
        ? { success: false, code: 'CHANGED', message: 'Entró una venta mientras editabas. Revisa y guarda de nuevo.' }
        : NOT_EDITABLE);
    }
    res.status(200).json({ success: true, event: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Cancelar un evento programado propio (CA-06). El en vivo se finaliza.
const cancelEvent = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const uid = req.user.uid;
    const event = await Event.findOne({ _id: req.params.id, artistId: uid }).select('date status ticketing ticketsSold').lean();
    if (!event) return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    if (event.status !== 'active') return res.status(409).json(NOT_EDITABLE);
    const now = new Date();
    if (new Date(event.date) <= now) {
      return res.status(400).json({ success: false, code: 'IS_LIVE', message: 'Un evento en vivo se finaliza, no se cancela.' });
    }
    const cancelled = await Event.findOneAndUpdate(
      { _id: event._id, artistId: uid, status: 'active', date: { $gt: now } },
      { status: 'cancelled' },
      { returnDocument: 'after' }
    ).select('-flyer -geo');
    if (!cancelled) return res.status(409).json(NOT_EDITABLE);
    // Spec 025 CA-12: evento cancelado → se devuelve todo, incluido el cargo
    const refunds = !!event.ticketing?.enabled && (event.ticketsSold || 0) > 0;
    if (refunds) {
      ticketsService.refundEventOrders(event._id).catch((e) => console.error('[entradas] devoluciones', e.message));
    }
    res.status(200).json({ success: true, event: cancelled, refunds });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener todos los eventos activos
const getActiveEvents = async (req, res) => {
  try {
    await expireOldEvents();

    // Sin flyer: es pesado y el mapa no lo necesita (el detalle lo pide por id)
    const events = await Event.find({ status: 'active' })
      .select('-flyer -geo')
      .sort({ date: 1 })
      .lean();

    res.status(200).json({ success: true, events });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener eventos por artista
const getArtistEvents = async (req, res) => {
  try {
    await expireOldEvents();

    const events = await Event.find({ artistId: req.user.uid })
      .select('-flyer -geo')
      .sort({ createdAt: -1 })
      .lean();
    await markFlyers(events);

    res.status(200).json({ success: true, events });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener evento por id
const getEventById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const event = await Event.findById(req.params.id);
    if (!event) {
      return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    }

    // Spec 002 CA-05: si el evento quedó sin dirección (Google falló al crearlo),
    // se intenta de nuevo al abrir el detalle y se guarda para la próxima vez.
    const { lat, lng, address } = event.location || {};
    if (!address && Number.isFinite(lat) && Number.isFinite(lng)) {
      const found = await reverseGeocode(lat, lng);
      if (found) {
        event.location.address = found;
        await Event.updateOne({ _id: event._id }, { 'location.address': found });
      }
    }

    // Spec 025: cupos que quedan (null = sin aforo)
    const obj = event.toObject();
    res.status(200).json({ success: true, event: { ...obj, ticketsLeft: ticketsLeft(obj), ticketTypes: publicTypes(obj) } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Finalizar evento manualmente (artista)
const finishEvent = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const event = await Event.findOneAndUpdate(
      { _id: req.params.id, artistId: req.user.uid },
      { status: 'finished' },
      { returnDocument: 'after' }
    );
    if (!event) {
      return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    }
    res.status(200).json({ success: true, event });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Obtener eventos cercanos por ubicación
const getNearbyEvents = async (req, res) => {
  try {
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    const radiusInKm = Math.min(Math.max(parseFloat(req.query.radius) || 5, 0.1), 100);
    // Spec 020 CA-15: range=today|7d|30d (por defecto hoy, para versiones antiguas de la app)
    const until = rangeUntil(req.query.range);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({
        success: false,
        message: 'Se requieren lat y lng'
      });
    }

    await expireOldEvents();


    // Búsqueda geoespacial en MongoDB (índice 2dsphere), ordenada por distancia.
    // Si el índice aún no existe, se usa el cálculo anterior en JavaScript.
    let nearbyEvents;
    try {
      nearbyEvents = await Event.aggregate([
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [lng, lat] },
            distanceField: 'distanceMeters',
            maxDistance: radiusInKm * 1000,
            spherical: true,
            // Spec 020 CA-08: en vivo y de hoy; lo programado para otros días no sale
            query: { status: 'active', date: { $lte: until } },
          },
        },
        { $project: { flyer: 0, geo: 0, attendees: 0, savedBy: 0 } },
        { $limit: 200 },
      ]);
    } catch (geoError) {
      console.warn('geoNear no disponible, usando cálculo manual:', geoError.message);
      const events = await Event.find({
        status: 'active',
        date: { $lte: until },
        'location.lat': { $exists: true },
        'location.lng': { $exists: true },
      }).select('-flyer -geo').lean();

      nearbyEvents = events
        .map((event) => ({
          ...event,
          distanceMeters: getDistanceKm(lat, lng, event.location.lat, event.location.lng) * 1000,
        }))
        .filter((event) => event.distanceMeters <= radiusInKm * 1000)
        .sort((x, y) => x.distanceMeters - y.distanceMeters);
    }

    await markFlyers(nearbyEvents);
    res.status(200).json({ success: true, events: nearbyEvents });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Spec 027 G: las listas no traen el flyer (base64, pesa mucho), pero sí
// `hasFlyer`, para que la app lo pida solo cuando existe.
const markFlyers = async (events) => {
  if (!events.length) return events;
  const withFlyer = await Event.find({
    _id: { $in: events.map((e) => e._id) },
    flyer: { $nin: [null, ''] },
  }).select('_id').lean();
  const ids = new Set(withFlyer.map((e) => String(e._id)));
  for (const e of events) e.hasFlyer = ids.has(String(e._id));
  return events;
};

// Fórmula Haversine para calcular distancia entre 2 coordenadas
const getDistanceKm = (lat1, lng1, lat2, lng2) => {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

// ── Asistiré ──────────────────────────────────────────────────────────────────
// Estado de asistencia del usuario actual
const getAttendance = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const event = await Event.findById(req.params.id).select('+attendees attendeesCount artistId');
    if (!event) {
      return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    }
    res.status(200).json({
      success: true,
      going: event.attendees.includes(req.user.uid),
      count: event.attendeesCount,
      isOwner: event.artistId === req.user.uid,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Marca / desmarca "Asistiré" (operaciones atómicas, sin duplicados)
const toggleAttendance = async (req, res) => {
  try {
    const { id } = req.params;
    const uid = req.user.uid;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }

    // Spec 005 CA-11: el artista no puede marcar asistencia a su propio evento
    const target = await Event.findById(id).select('artistId');
    if (!target) {
      return res.status(404).json({ success: false, message: 'Evento no encontrado' });
    }
    if (target.artistId === uid) {
      return res.status(400).json({ success: false, message: 'No puedes marcar asistencia a tu propio evento' });
    }

    // Intentar marcar (solo eventos activos)
    let event = await Event.findOneAndUpdate(
      { _id: id, status: 'active', attendees: { $ne: uid } },
      { $addToSet: { attendees: uid }, $inc: { attendeesCount: 1 } },
      { returnDocument: 'after' }
    );
    let going = true;

    // Si ya estaba marcado, desmarcar
    if (!event) {
      event = await Event.findOneAndUpdate(
        { _id: id, attendees: uid },
        { $pull: { attendees: uid }, $inc: { attendeesCount: -1 } },
        { returnDocument: 'after' }
      );
      going = false;
    }

    if (!event) {
      return res.status(404).json({ success: false, message: 'El evento no existe o ya finalizó' });
    }
    res.status(200).json({ success: true, going, count: event.attendeesCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ── Spec 019 CA-12–14: Guardados (♥) y Mis planes ────────────────────────────
// Solo eventos vigentes (status active); lo terminado sale solo, sin borrar nada.
const LIST_FIELDS = '-flyer -geo -attendees -savedBy';

const getSaved = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const exists = await Event.exists({ _id: id, savedBy: req.user.uid });
    res.status(200).json({ success: true, saved: !!exists });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const setSaved = (saved) => async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Evento inválido' });
    }
    const update = saved
      ? { $addToSet: { savedBy: req.user.uid } }
      : { $pull: { savedBy: req.user.uid } };
    // Guardar solo eventos vigentes; quitar siempre se permite
    const filter = saved ? { _id: id, status: 'active' } : { _id: id };
    const event = await Event.findOneAndUpdate(filter, update, { returnDocument: 'after' });
    if (!event) {
      return res.status(404).json({ success: false, message: 'El evento no existe o ya finalizó' });
    }
    res.status(200).json({ success: true, saved });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const listMine = (field) => async (req, res) => {
  try {
    await expireOldEvents();
    const events = await Event.find({ [field]: req.user.uid, status: 'active' })
      .select(LIST_FIELDS)
      .sort({ date: 1 })
      .limit(100)
      .lean();
    await markFlyers(events); // 027 G
    res.status(200).json({ success: true, events });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const saveEvent = setSaved(true);
const unsaveEvent = setSaved(false);
const getMySaved = listMine('savedBy');
const getMyPlans = listMine('attendees');

// ── Spec 014: perfil público del artista (sin login) ─────────────────────────
// Solo lo que el artista publicó (008): nunca correo, teléfono, rol ni avatar de su cuenta.
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PAST_LIMIT = 6;
const getArtistPublic = async (req, res) => {
  const notFound = () => res.status(404).json({
    success: false, code: 'NOT_FOUND', message: 'Este perfil ya no está disponible',
  });
  try {
    const { uid } = req.params;
    if (typeof uid !== 'string' || !UID_RE.test(uid)) return notFound();

    const user = await User.findOne({ uid, isArtist: true }).select('uid artistProfile').lean();
    if (!user || !user.artistProfile) return notFound();

    await expireOldEvents();
    const [upcoming, past] = await Promise.all([
      // En vivo primero (empezó antes), luego programados por fecha
      Event.find({ artistId: uid, status: 'active' }).select(LIST_FIELDS).sort({ date: 1 }).lean(),
      Event.find({ artistId: uid, status: 'finished' }).select(LIST_FIELDS).sort({ date: -1 }).limit(PAST_LIMIT).lean(),
    ]);
    await markFlyers([...upcoming, ...past]); // 027 G

    const { artisticName, artistType, genre, bio } = user.artistProfile;
    res.status(200).json({
      success: true,
      artist: { uid, artisticName, artistType, genre, bio: bio || '' },
      upcoming,
      past,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getSaved, saveEvent, unsaveEvent, getMySaved, getMyPlans,
  createEvent, updateEvent, cancelEvent, getActiveEvents,
  getArtistEvents, getEventById,
  finishEvent, getNearbyEvents,
  getAttendance, toggleAttendance,
  getArtistPublic,
};