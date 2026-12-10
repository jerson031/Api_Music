'use strict';
// Pruebas de las reglas de publicación de eventos.
// Correr:  node --test test/          (Node 18+, sin dependencias)

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateNewEvent, earliestStart, isLive, overlaps, effectiveEnd,
} = require('../src/rules/eventScheduling');

// Reloj fijo: martes 9 dic 2026, 22:00 (hora de Chile = 01:00Z del 10 dic).
const TZ = -180;
const at = (iso) => new Date(iso + '-03:00');
const NOW = at('2026-12-09T22:00:00');
const ev = (id, start, end, extra = {}) => ({ id, start: at(start), end: at(end), ...extra });

// Evento en vivo: empezó 21:30, termina 23:30.
const LIVE = ev('live', '2026-12-09T21:30:00', '2026-12-09T23:30:00');

describe('CA-01 · con un evento en vivo se puede programar otro después de que termine', () => {
  test('evento que empieza justo al término del en vivo → permitido', () => {
    const r = validateNewEvent({ start: at('2026-12-09T23:30:00'), end: at('2026-12-10T01:00:00') }, [LIVE], NOW, {}, TZ);
    assert.deepEqual(r, { ok: true });
  });

  test('evento para otro día mientras hay uno en vivo → permitido', () => {
    const r = validateNewEvent({ start: at('2026-12-12T21:00:00'), end: at('2026-12-12T23:00:00') }, [LIVE], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });

  test('evento que empieza antes de que termine el en vivo → rechazado con la hora disponible', () => {
    const r = validateNewEvent({ start: at('2026-12-09T23:00:00'), end: at('2026-12-10T01:00:00') }, [LIVE], NOW, {}, TZ);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'OVERLAP');
    assert.equal(r.conflictId, 'live');
    assert.equal(r.availableFrom.getTime(), at('2026-12-09T23:30:00').getTime());
  });

  test('nunca dos en vivo: crear uno «ahora» mientras otro está en vivo → rechazado', () => {
    const r = validateNewEvent({ start: NOW, end: at('2026-12-09T23:59:00') }, [LIVE], NOW, {}, TZ);
    assert.equal(r.code, 'OVERLAP');
  });
});

describe('CA-02 · no se cruzan eventos del mismo artista', () => {
  const PROG = ev('prog', '2026-12-12T21:00:00', '2026-12-12T23:00:00');

  test('cruce parcial con un programado → rechazado', () => {
    const r = validateNewEvent({ start: at('2026-12-12T22:00:00'), end: at('2026-12-13T00:00:00') }, [PROG], NOW, {}, TZ);
    assert.equal(r.code, 'OVERLAP');
    assert.equal(r.conflictId, 'prog');
  });

  test('evento nuevo que envuelve a otro → rechazado', () => {
    const r = validateNewEvent({ start: at('2026-12-12T20:00:00'), end: at('2026-12-13T00:00:00') }, [PROG], NOW, {}, TZ);
    assert.equal(r.code, 'OVERLAP');
  });

  test('evento que termina justo cuando empieza otro → permitido (back to back)', () => {
    const r = validateNewEvent({ start: at('2026-12-12T19:00:00'), end: at('2026-12-12T21:00:00') }, [PROG], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });

  test('editar un evento sin moverlo no choca consigo mismo', () => {
    const r = validateNewEvent({ id: 'prog', start: PROG.start, end: PROG.end }, [PROG], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });

  test('eventos ya terminados no bloquean', () => {
    const OLD = ev('old', '2026-12-09T18:00:00', '2026-12-09T20:00:00');
    const r = validateNewEvent({ start: NOW, end: at('2026-12-09T23:00:00') }, [OLD], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });
});

describe('CA-04 · al finalizar antes, el horario se libera', () => {
  const FINISHED_EARLY = { ...LIVE, endedAt: at('2026-12-09T21:50:00') };

  test('effectiveEnd usa la hora de Finalizar', () => {
    assert.equal(effectiveEnd(FINISHED_EARLY).getTime(), at('2026-12-09T21:50:00').getTime());
  });

  test('ya no cuenta como en vivo', () => {
    assert.equal(isLive(FINISHED_EARLY, NOW), false);
  });

  test('se puede crear un evento en el horario que quedó libre', () => {
    const r = validateNewEvent({ start: NOW, end: at('2026-12-09T23:30:00') }, [FINISHED_EARLY], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });
});

describe('Hora disponible para la app («Podrás programarlo desde…»)', () => {
  test('con evento en vivo → su término', () => {
    assert.equal(earliestStart([LIVE], NOW).getTime(), at('2026-12-09T23:30:00').getTime());
  });
  test('sin evento en vivo → ahora', () => {
    assert.equal(earliestStart([], NOW).getTime(), NOW.getTime());
  });
});

describe('Límites configurables', () => {
  const sched = (n) => Array.from({ length: n }, (_, i) =>
    ev('s' + i, `2026-12-${String(11 + i).padStart(2, '0')}T21:00:00`, `2026-12-${String(11 + i).padStart(2, '0')}T23:00:00`));

  test('tope de programados (5 por defecto)', () => {
    const r = validateNewEvent({ start: at('2026-12-25T21:00:00'), end: at('2026-12-25T23:00:00') }, sched(5), NOW, {}, TZ);
    assert.equal(r.code, 'MAX_SCHEDULED');
  });

  test('el evento en vivo no cuenta para el tope de programados', () => {
    const r = validateNewEvent({ start: at('2026-12-25T21:00:00'), end: at('2026-12-25T23:00:00') }, [LIVE, ...sched(4)], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });

  test('el tope se cambia sin tocar código de la regla', () => {
    const r = validateNewEvent({ start: at('2026-12-25T21:00:00'), end: at('2026-12-25T23:00:00') }, sched(5), NOW, { maxScheduled: 10 }, TZ);
    assert.equal(r.ok, true);
  });

  test('máximo 2 eventos que empiezan el mismo día', () => {
    const a = ev('a', '2026-12-12T15:00:00', '2026-12-12T16:00:00');
    const b = ev('b', '2026-12-12T18:00:00', '2026-12-12T19:00:00');
    const r = validateNewEvent({ start: at('2026-12-12T21:00:00'), end: at('2026-12-12T22:00:00') }, [a, b], NOW, {}, TZ);
    assert.equal(r.code, 'MAX_PER_DAY');
  });

  test('el día se cuenta en hora de Chile, no en UTC', () => {
    // 22:30 hora Chile del 12 = 01:30Z del 13: debe contar como día 12.
    const a = ev('a', '2026-12-12T15:00:00', '2026-12-12T16:00:00');
    const b = ev('b', '2026-12-12T18:00:00', '2026-12-12T19:00:00');
    const r = validateNewEvent({ start: at('2026-12-12T22:30:00'), end: at('2026-12-12T23:30:00') }, [a, b], NOW, {}, TZ);
    assert.equal(r.code, 'MAX_PER_DAY');
  });
});

describe('Validaciones básicas', () => {
  test('término antes del inicio', () => {
    const r = validateNewEvent({ start: at('2026-12-12T23:00:00'), end: at('2026-12-12T21:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.code, 'END_BEFORE_START');
  });
  test('fecha inválida', () => {
    const r = validateNewEvent({ start: new Date('x'), end: NOW }, [], NOW, {}, TZ);
    assert.equal(r.code, 'INVALID_DATES');
  });
  test('empieza en el pasado (más allá de la tolerancia de 30 min)', () => {
    const r = validateNewEvent({ start: at('2026-12-09T21:00:00'), end: at('2026-12-09T23:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.code, 'START_IN_PAST');
  });
  test('«empieza ahora» con 3 min de atraso → permitido', () => {
    const r = validateNewEvent({ start: at('2026-12-09T21:57:00'), end: at('2026-12-09T23:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });
  test('más de 3 meses (90 días) adelante → rechazado', () => {
    const r = validateNewEvent({ start: at('2027-03-15T21:00:00'), end: at('2027-03-15T23:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.code, 'TOO_FAR_AHEAD');
  });
  test('a 2 meses → permitido', () => {
    const r = validateNewEvent({ start: at('2027-02-05T21:00:00'), end: at('2027-02-05T23:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.ok, true);
  });
  test('más de 12 horas de duración', () => {
    const r = validateNewEvent({ start: at('2026-12-12T10:00:00'), end: at('2026-12-12T23:00:00') }, [], NOW, {}, TZ);
    assert.equal(r.code, 'TOO_LONG');
  });
  test('overlaps: intervalos que se tocan en el borde no se cruzan', () => {
    assert.equal(overlaps(1, 2, 2, 3), false);
    assert.equal(overlaps(1, 3, 2, 4), true);
  });
});
