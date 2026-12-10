// src/utils/chileTime.js
// Hora de Chile sin dependencias (Intl). Chile cambia de horario
// (UTC-3 en verano, UTC-4 en invierno), por eso no se usa un desfase fijo.
const TZ = 'America/Santiago';

/** Desfase de Chile respecto de UTC en minutos para ese instante (ej. -180). */
function tzOffsetMin(date, timeZone = TZ) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** Último instante del día (hora de Chile) en que cae `date`. */
function endOfLocalDay(date, timeZone = TZ) {
  const off = tzOffsetMin(date, timeZone);
  const local = new Date(date.getTime() + off * 60000);         // reloj de Chile expresado como UTC
  const endLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 23, 59, 59, 999);
  return new Date(endLocal - off * 60000);
}

module.exports = { TZ, tzOffsetMin, endOfLocalDay };
