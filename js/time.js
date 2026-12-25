// Horários da previsão. A API devolve texto sem fuso ("2026-12-25T06:00"), sempre no horário de Brasília.
// new Date(texto) leria esse horário no fuso do aparelho; por isso toda conversão passa por aqui.
(function () {
  const OFFSET = -3 * 3600000; // UTC-3 fixo: o Brasil não tem horário de verão desde 2019
  const HOUR = 3600000;

  const ms = t => Date.parse((t.length === 10 ? t + 'T00:00' : t) + 'Z') - OFFSET;
  const text = epoch => new Date(epoch + OFFSET).toISOString().slice(0, 16);
  const hm = epoch => text(epoch).slice(11);
  const day = epoch => text(epoch).slice(0, 10);
  const today = (now = Date.now()) => day(now);
  const addDays = (d, n) => day(ms(d) + n * 24 * HOUR);
  const hour = t => +t.slice(11, 13);

  // Data por extenso a partir de "AAAA-MM-DD" (ou data e hora), sem depender do fuso do aparelho.
  const fmtDate = (t, opts) => new Date(t.slice(0, 10) + 'T12:00Z').toLocaleDateString('pt-BR', { ...opts, timeZone: 'UTC' });

  function dayLabel(d, short) {
    if (d === today()) return 'Hoje';
    if (d === addDays(today(), 1)) return 'Amanhã';
    return fmtDate(d, short ? { weekday: 'short', day: '2-digit' } : { weekday: 'long', day: '2-digit', month: '2-digit' });
  }

  // Índice da hora em curso em uma lista de horários (0 se a lista ainda não começou).
  function nowIndex(times, now = Date.now()) {
    let idx = 0;
    times.forEach((t, i) => { if (ms(t) <= now) idx = i; });
    return idx;
  }

  // "hoje às 14:05", "ontem às 18:10" ou "em 23/12 às 07:00"
  function when(epoch, now = Date.now()) {
    const d = day(epoch);
    if (d === today(now)) return `hoje às ${hm(epoch)}`;
    if (d === addDays(today(now), -1)) return `ontem às ${hm(epoch)}`;
    return `em ${fmtDate(d, { day: '2-digit', month: '2-digit' })} às ${hm(epoch)}`;
  }

  window.Tempo = { HOUR, ms, text, hm, day, today, addDays, hour, fmtDate, dayLabel, nowIndex, when };
})();
