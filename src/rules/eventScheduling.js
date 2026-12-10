'use strict';
/**
 * Reglas de publicación de eventos (LocalBeats).
 *
 * Funciones puras: no tocan Mongo ni Express. La ruta POST/PUT de eventos
 * carga los eventos del artista, llama a validateNewEvent() y, si no es ok,
 * responde 409 con el `code` (la app traduce el código a un mensaje).
 *
 * Forma de un evento que esperan estas funciones:
 *   { id, start: Date, end: Date, endedAt?: Date|null }
 *   - endedAt: cuándo el artista tocó «Finalizar» (si lo hizo).
 */

const DEFAULT_LIMITS = Object.freeze({
  maxScheduled: 5,      // eventos futuros (programados) a la vez
  maxPerDay: 2,         // eventos que empiezan el mismo día
  maxDaysAhead: 90,     // cuánto se puede programar hacia adelante (3 meses)
  maxDurationHours: 12, // duración máxima de un evento
  startToleranceMin: 30, // permite «empieza ahora» aunque el formulario tome un rato
});

const MS_MIN = 60 * 1000;
const MS_HOUR = 60 * MS_MIN;
const MS_DAY = 24 * MS_HOUR;

/** Momento real en que termina un evento: si se finalizó antes, ese momento. */
function effectiveEnd(ev) {
  if (ev.endedAt && ev.endedAt < ev.end) return ev.endedAt;
  return ev.end;
}

/** En vivo = ya empezó y todavía no termina (ni se finalizó). */
function isLive(ev, now) {
  return ev.start <= now && now < effectiveEnd(ev);
}

/** Programado = todavía no empieza. */
function isScheduled(ev, now) {
  return ev.start > now;
}

/** Intervalos [start, end) se cruzan. Uno que termina justo cuando el otro empieza NO se cruza. */
function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/** Clave de día local (YYYY-MM-DD) para contar eventos por día. */
function dayKey(date, tzOffsetMin) {
  const d = new Date(date.getTime() + tzOffsetMin * MS_MIN);
  return d.toISOString().slice(0, 10);
}

/** Eventos que todavía ocupan agenda (en vivo o programados). Los terminados no cuentan. */
function blockingEvents(existing, now) {
  return existing.filter((ev) => effectiveEnd(ev) > now);
}

/**
 * Valida un evento nuevo (o editado) contra la agenda del artista.
 * @param {{start: Date, end: Date, id?: string, allowPastStart?: boolean}} candidate
 *   allowPastStart: al editar un evento en vivo (spec 013), su inicio ya pasó y no se revisa.
 * @param {Array} existing eventos del mismo artista
 * @param {Date} now
 * @param {object} [limits]
 * @param {number} [tzOffsetMin] desfase de la zona del artista en minutos (Chile: -180)
 * @returns {{ok: true} | {ok: false, code: string, conflictId?: string, availableFrom?: Date}}
 */
function validateNewEvent(candidate, existing, now, limits = {}, tzOffsetMin = 0) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const { start, end } = candidate;
  const others = existing.filter((ev) => !candidate.id || ev.id !== candidate.id); // al editar, no compararse consigo mismo

  if (!(start instanceof Date) || !(end instanceof Date) || isNaN(start) || isNaN(end)) {
    return { ok: false, code: 'INVALID_DATES' };
  }
  if (end <= start) return { ok: false, code: 'END_BEFORE_START' };
  if (end - start > L.maxDurationHours * MS_HOUR) return { ok: false, code: 'TOO_LONG' };
  if (!candidate.allowPastStart && start < new Date(now.getTime() - L.startToleranceMin * MS_MIN)) {
    return { ok: false, code: 'START_IN_PAST' };
  }
  if (start > new Date(now.getTime() + L.maxDaysAhead * MS_DAY)) return { ok: false, code: 'TOO_FAR_AHEAD' };

  const active = blockingEvents(others, now);

  // CA-01 / CA-02: no cruzarse con ningún evento en vivo o programado del artista.
  for (const ev of active) {
    if (overlaps(start, end, ev.start, effectiveEnd(ev))) {
      return { ok: false, code: 'OVERLAP', conflictId: ev.id, availableFrom: effectiveEnd(ev) };
    }
  }

  // Tope de programados (el en vivo no cuenta).
  const scheduled = active.filter((ev) => isScheduled(ev, now)).length;
  if (start > now && scheduled >= L.maxScheduled) return { ok: false, code: 'MAX_SCHEDULED' };

  // Tope por día (cuenta en vivo + programados que empiezan ese día).
  const key = dayKey(start, tzOffsetMin);
  const sameDay = active.filter((ev) => dayKey(ev.start, tzOffsetMin) === key).length;
  if (sameDay >= L.maxPerDay) return { ok: false, code: 'MAX_PER_DAY' };

  return { ok: true };
}

/**
 * Desde qué hora se puede programar algo hoy (para el texto «Podrás programarlo desde las 23:30»).
 * Si hay un evento en vivo, es su término; si no, `now`.
 */
function earliestStart(existing, now) {
  const live = existing.find((ev) => isLive(ev, now));
  return live ? effectiveEnd(live) : now;
}

module.exports = {
  DEFAULT_LIMITS,
  effectiveEnd,
  isLive,
  isScheduled,
  overlaps,
  validateNewEvent,
  earliestStart,
};
