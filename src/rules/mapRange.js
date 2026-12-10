'use strict';
// Spec 020 CA-15: hasta qué fecha muestra eventos el mapa.
// today = en vivo + más tarde hoy · 7d / 30d = hoy y los próximos días (hora de Chile).
const { endOfLocalDay } = require('../utils/chileTime');

const RANGE_DAYS = { today: 1, '7d': 7, '30d': 30 };
const DAY_MS = 24 * 3600 * 1000;

/** Último instante incluido en el rango. Un valor desconocido equivale a «today». */
function rangeUntil(range, now = new Date()) {
  const days = RANGE_DAYS[range] || RANGE_DAYS.today;
  return endOfLocalDay(new Date(now.getTime() + (days - 1) * DAY_MS));
}

module.exports = { RANGE_DAYS, rangeUntil };
