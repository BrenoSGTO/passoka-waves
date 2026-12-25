// Busca de dados (Open-Meteo Marine + Forecast) e cálculo de condições.
(function () {
  const TZ = 'America/Sao_Paulo';
  const DAYS = 7;
  const CACHE_MIN = 30;

  const MARINE_VARS = [
    'wave_height', 'wave_direction', 'wave_period',
    'swell_wave_height', 'swell_wave_direction', 'swell_wave_period',
    'secondary_swell_wave_height', 'secondary_swell_wave_direction', 'secondary_swell_wave_period',
    'wind_wave_height', 'wind_wave_direction', 'wind_wave_period',
    'sea_surface_temperature', 'sea_level_height_msl',
  ];
  const WEATHER_VARS = [
    'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
    'temperature_2m', 'weather_code', 'cloud_cover', 'precipitation_probability',
  ];

  // ---------- cache local ----------
  // Guarda a resposta com o horário da busca. Quem lê decide se ainda serve: até CACHE_MIN é recente,
  // depois disso é a "última previsão disponível", usada enquanto a nova não chega.
  const KEY = { forecast: 'pw:v5:forecast', grid: 'pw:v5:grid' };
  function cacheGet(key) {
    try {
      const obj = JSON.parse(localStorage.getItem(key));
      return obj && obj.t && obj.v ? obj : null;
    } catch (e) { return null; }
  }
  function cacheSet(key, t, v) {
    try {
      Object.keys(localStorage).filter(k => /^pw:v[34]:/.test(k)).forEach(k => localStorage.removeItem(k)); // versões antigas
      localStorage.setItem(key, JSON.stringify({ t, v }));
    } catch (e) { /* cheio/bloqueado */ }
  }
  const isFresh = (t, now = Date.now()) => now >= t && now - t < CACHE_MIN * 60000 && Tempo.day(t) === Tempo.day(now);
  // Só serve se a previsão ainda cobre a hora atual.
  const covers = (times, now = Date.now()) => now >= Tempo.ms(times[0]) && now < Tempo.ms(times[times.length - 1]) + Tempo.HOUR;

  // ---------- rede ----------
  const TIMEOUT = 20000;
  const fail = (kind, msg) => Object.assign(new Error(msg), { kind });

  async function getOnce(url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (r.status === 429) throw fail('limit', 'HTTP 429');
      if (!r.ok) throw fail(r.status >= 500 ? 'server' : 'request', 'HTTP ' + r.status);
      const txt = await r.text();
      try { return JSON.parse(txt); } catch (e) { throw fail('server', 'resposta inválida'); }
    } catch (e) {
      if (e.kind) throw e;
      throw ctl.signal.aborted ? fail('timeout', 'tempo esgotado') : fail('network', e.message);
    } finally { clearTimeout(timer); }
  }
  // Repete só o que pode se resolver sozinho (rede e servidor); limite de uso e pedido inválido não.
  async function getJSON(url, tries = 3) {
    for (let i = 1; ; i++) {
      try { return await getOnce(url); } catch (e) {
        if (i >= tries || !['network', 'server'].includes(e.kind)) throw e;
        await new Promise(res => setTimeout(res, 600 * i));
      }
    }
  }
  function errorText(e) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'Você está sem internet.';
    return {
      network: 'Não foi possível conectar à Open-Meteo. Confira sua internet.',
      timeout: 'A Open-Meteo demorou demais para responder.',
      limit: 'A Open-Meteo recebeu consultas demais desta rede. Tente de novo mais tarde.',
      server: 'A Open-Meteo está com problemas no momento.',
    }[e && e.kind] || 'A Open-Meteo não devolveu a previsão esperada.';
  }

  // ---------- previsão das praias ----------
  // Pede também o dia anterior e um dia além dos exibidos: sem eles, uma preamar perto da meia-noite
  // do primeiro ou do último dia não tem vizinhos para ser reconhecida.
  function forecastUrls(B) {
    const common = { timezone: TZ, past_days: 1, forecast_days: DAYS + 1 };
    return {
      marine: 'https://marine-api.open-meteo.com/v1/marine?' + new URLSearchParams({
        latitude: B.map(b => b.mlat).join(','),
        longitude: B.map(b => b.mlon).join(','),
        hourly: MARINE_VARS.join(','), ...common, cell_selection: 'sea',
      }),
      weather: 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
        latitude: B.map(b => b.lat).join(','),
        longitude: B.map(b => b.lon).join(','),
        hourly: WEATHER_VARS.join(','), daily: 'sunrise,sunset', ...common, wind_speed_unit: 'kmh',
      }),
    };
  }

  const checked = (res, n, key) => {
    const list = [].concat(res);
    if (list.length !== n || !list.every(x => x && x.hourly && x.hourly.time && x.hourly.time.length && x.hourly[key]))
      throw fail('data', 'resposta incompleta');
    return list;
  };

  // O cache guarda a resposta da API, não o resultado: ocupa menos e uma mudança no cálculo vale na hora.
  function build(t, raw) {
    const B = window.BEACHES;
    const M = checked(raw.marine, B.length, 'wave_height'), W = checked(raw.weather, B.length, 'wind_speed_10m');
    const beaches = {};
    B.forEach((b, i) => { beaches[b.id] = merge(b, M[i], W[i]); });
    return { fetchedAt: t, beaches };
  }

  // Última previsão guardada que ainda cobre a hora atual, ou null.
  function cachedForecast() {
    const c = cacheGet(KEY.forecast);
    if (!c) return null;
    try {
      const data = build(c.t, c.v);
      return covers(Object.values(data.beaches)[0].hours.map(h => h.time)) ? data : null;
    } catch (e) { return null; }
  }

  // Busca todas as praias de uma vez (a API aceita listas de coordenadas).
  async function fetchForecast() {
    const urls = forecastUrls(window.BEACHES);
    const [marine, weather] = await Promise.all([getJSON(urls.marine), getJSON(urls.weather)]);
    const t = Date.now(), raw = { marine, weather };
    const data = build(t, raw);
    cacheSet(KEY.forecast, t, raw);
    return data;
  }

  // Recorte exibido: de hoje (no horário de Brasília) em diante. A maré usa a série completa.
  function view(data, now = Date.now()) {
    const from = Tempo.today(now), to = Tempo.addDays(from, DAYS);
    const shown = d => d >= from && d < to;
    const beaches = {};
    Object.entries(data.beaches).forEach(([id, d]) => {
      beaches[id] = {
        ...d,
        hours: d.hours.filter(h => shown(h.time.slice(0, 10))),
        daily: d.daily.filter(x => shown(x.date)),
        tides: tideExtremes(d.hours),
      };
    });
    return { fetchedAt: data.fetchedAt, beaches };
  }

  // Grade regular sobre Florianópolis para o mapa geral (~0,083°, mesma resolução do modelo de ondas).
  const GRID = { lat0: -27.125, lat1: -28.10, lon0: -48.79, lon1: -47.95, step: 0.0833 };
  function gridPoints(g) {
    const pts = [];
    for (let a = g.lat0; a >= g.lat1; a -= g.step)
      for (let o = g.lon0; o <= g.lon1; o += g.step) pts.push([+a.toFixed(4), +o.toFixed(4)]);
    return pts;
  }
  const r1 = v => v == null ? null : Math.round(v * 10) / 10;
  const r0 = v => v == null ? null : Math.round(v);

  // Cada célula tem vento; células no mar também têm ondas.
  function cachedGrid() {
    const c = cacheGet(KEY.grid);
    return c && c.v.times && covers(c.v.times) ? c.v : null;
  }
  async function fetchGrid() {
    const pts = gridPoints(GRID);
    const lat = pts.map(p => p[0]).join(','), lon = pts.map(p => p[1]).join(',');
    const marineUrl = 'https://marine-api.open-meteo.com/v1/marine?' + new URLSearchParams({
      latitude: lat, longitude: lon,
      hourly: 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,wind_wave_height',
      timezone: TZ, forecast_days: DAYS, cell_selection: 'nearest',
    });
    const windUrl = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
      latitude: lat, longitude: lon,
      hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
      timezone: TZ, forecast_days: DAYS, wind_speed_unit: 'kmh',
    });
    const [mr, wr] = await Promise.all([getJSON(marineUrl), getJSON(windUrl)]);
    const M = checked(mr, pts.length, 'wave_height'), W = checked(wr, pts.length, 'wind_speed_10m');
    const seen = new Set();
    const cells = [];
    pts.forEach((p, i) => {
      const m = M[i], w = W[i];
      const wind = { s: w.hourly.wind_speed_10m.map(r0), d: w.hourly.wind_direction_10m.map(r0), g: w.hourly.wind_gusts_10m.map(r0) };
      const h = m.hourly;
      const sea = h.wave_height.some(v => v != null);
      let cLat = p[0], cLon = p[1], wave = null;
      if (sea) {
        cLat = m.latitude; cLon = m.longitude;
        const k = cLat.toFixed(3) + ',' + cLon.toFixed(3);
        if (seen.has(k)) return;
        seen.add(k);
        wave = {
          h: h.wave_height.map(r1), d: h.wave_direction.map(r0), p: h.wave_period.map(r0),
          sh: h.swell_wave_height.map(r1), sd: h.swell_wave_direction.map(r0), sp: h.swell_wave_period.map(r0),
          ww: h.wind_wave_height.map(r1),
        };
      }
      cells.push({ lat: cLat, lon: cLon, wave, wind });
    });
    const data = { fetchedAt: Date.now(), times: M[0].hourly.time, step: GRID.step, cells };
    cacheSet(KEY.grid, data.fetchedAt, data);
    return data;
  }

  function merge(beach, m, w) {
    const times = m.hourly.time;
    const wIdx = {};
    w.hourly.time.forEach((t, i) => { wIdx[t] = i; });
    const hours = times.map((t, i) => {
      const j = wIdx[t];
      const g = (src, k, idx) => (idx == null || !src.hourly[k]) ? null : src.hourly[k][idx];
      const h = { time: t };
      MARINE_VARS.forEach(k => { h[k] = g(m, k, i); });
      WEATHER_VARS.forEach(k => { h[k] = g(w, k, j); });
      return h;
    });
    hours.forEach(h => Object.assign(h, assess(beach, h)));
    const daily = w.daily.time.map((d, i) => ({ date: d, sunrise: w.daily.sunrise[i], sunset: w.daily.sunset[i] }));
    return { hours, daily, model: { lat: m.latitude, lon: m.longitude } };
  }

  // ---------- Avaliação de surf ----------
  const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };

  // Quanto de uma ondulação chega na praia, pelo ângulo entre a direção do swell e a orientação da praia.
  // Ondas que chegam de lado contornam costões e refratam no raso; períodos longos refratam mais.
  // Ex.: 82° fora do eixo -> ~30% da altura (antes ~7%); 0° -> 100%; acima de ~115° -> 5%.
  function exposure(beach, dir, tp) {
    if (dir == null) return 0;
    const d = angDiff(dir, beach.facing);
    const k = tp >= 10 ? 0.75 : 0.82;
    const a = Math.min(90, d * k);
    return Math.max(0.05, Math.cos(a * Math.PI / 180) ** 1.2);
  }

  // Estima altura de arrebentação a partir de cada componente (swell 1, 2 e vaga de vento).
  function surfHeight(beach, h) {
    const comp = [
      [h.swell_wave_height, h.swell_wave_direction, h.swell_wave_period],
      [h.secondary_swell_wave_height, h.secondary_swell_wave_direction, h.secondary_swell_wave_period],
      [h.wind_wave_height, h.wind_wave_direction, h.wind_wave_period],
    ];
    let energy = 0;
    comp.forEach(([hs, dir, tp]) => {
      if (!hs || dir == null) return;
      // Ondas mais longas crescem mais ao chegar no raso (shoaling aproximado).
      const shoal = tp ? Math.min(1.6, Math.max(0.75, 0.55 + tp * 0.07)) : 1;
      const e = hs * exposure(beach, dir, tp) * shoal;
      energy += e * e;
    });
    if (energy === 0 && h.wave_height != null) {
      const e = h.wave_height * exposure(beach, h.wave_direction, h.wave_period);
      energy = e * e;
    }
    return Math.sqrt(energy);
  }

  function windQuality(beach, speed, dir) {
    if (speed == null || dir == null) return { label: '—', factor: 1, kind: 'na' };
    const offshoreFrom = (beach.facing + 180) % 360;
    const d = angDiff(dir, offshoreFrom); // 0 = terral puro, 180 = maral puro
    let kind, label;
    if (speed < 7) { kind = 'calm'; label = 'Sem vento'; }
    else if (d <= 50) { kind = 'off'; label = 'Terral'; }
    else if (d <= 80) { kind = 'cross-off'; label = 'Lateral-terral'; }
    else if (d <= 110) { kind = 'cross'; label = 'Lateral'; }
    else if (d <= 145) { kind = 'cross-on'; label = 'Lateral-maral'; }
    else { kind = 'on'; label = 'Maral'; }
    let factor = 1;
    if (kind === 'off' || kind === 'calm') factor = speed > 35 ? 0.75 : 1.05;
    else if (kind === 'cross-off') factor = speed > 30 ? 0.75 : 0.95;
    else {
      const sev = kind === 'cross' ? 0.5 : kind === 'cross-on' ? 0.75 : 1;
      factor = Math.max(0.15, 1 - sev * Math.min(1, (speed - 7) / 25));
    }
    return { label, factor, kind };
  }

  // Energia da onda por área: E = ρ·g·H²/16 (J/m²)
  const RHO_G_16 = 1025 * 9.81 / 16;
  // Classe de cor pelo período (0 = curto, 5 = muito longo)
  function periodClass(T) {
    if (!T) return 0;
    return T < 7 ? 0 : T < 9 ? 1 : T < 11 ? 2 : T < 13 ? 3 : T < 15 ? 4 : 5;
  }

  function assess(beach, h) {
    const surf = surfHeight(beach, h);
    const wind = windQuality(beach, h.wind_speed_10m, h.wind_direction_10m);
    const tp = h.swell_wave_period || h.wave_period || 0;
    let size;
    if (surf < 0.25) size = 0;
    else if (surf < 0.5) size = 1 + (surf - 0.25) * 4;   // 1–2
    else if (surf < 1.0) size = 2 + (surf - 0.5) * 4;    // 2–4
    else if (surf < 2.2) size = 4 + (surf - 1.0) * 0.8;  // 4–5
    else size = Math.max(3, 5 - (surf - 2.2) * 0.8);     // grande demais p/ maioria
    const periodF = tp >= 12 ? 1.1 : tp >= 9 ? 1 : tp >= 7 ? 0.85 : 0.65;
    const rating = Math.max(0, Math.min(5, size * periodF * wind.factor)); // só para ordenar as praias
    const per = h.swell_wave_period || h.wave_period || null;
    const energy = h.wave_height == null ? null : RHO_G_16 * h.wave_height * h.wave_height;
    return { surf, rating, per, pc: periodClass(per), energy, windKind: wind.kind, windLabel: wind.label };
  }

  // Melhor janela de surf de um dia: as 3 horas seguidas com sol e a maior nota média.
  // Cada previsão horária vale por uma hora (a das 06:00 cobre 06:00–07:00). Horas passadas não contam;
  // no fim do dia a janela encolhe para o que restar de luz. Sem dado de onda ou vento, a hora não entra.
  // Devolve null se não há hora útil ou se o mar está flat.
  function bestWindow(hours, sun, now = Date.now()) {
    if (!sun) return null;
    const rise = Tempo.ms(sun.sunrise), set = Tempo.ms(sun.sunset);
    const ok = hours.filter(h => {
      const t = Tempo.ms(h.time);
      return t >= rise && t + Tempo.HOUR <= set && t + Tempo.HOUR > now && h.wave_height != null && h.wind_speed_10m != null;
    });
    const mean = (list, k) => list.reduce((a, h) => a + h[k], 0) / list.length;
    let best = null;
    for (let size = Math.min(3, ok.length); size > 0 && !best; size--) {
      for (let i = 0; i + size <= ok.length; i++) {
        const w = ok.slice(i, i + size);
        if (Tempo.ms(w[size - 1].time) - Tempo.ms(w[0].time) !== (size - 1) * Tempo.HOUR) continue; // falta hora no meio
        const rating = mean(w, 'rating');
        if (!best || rating > best.rating + 1e-9) best = { hours: w, rating };
      }
    }
    if (!best || best.rating <= 0) return null;
    const w = best.hours, mid = w[w.length >> 1];
    return { from: w[0].time, to: Tempo.text(Tempo.ms(w[w.length - 1].time) + Tempo.HOUR), rating: best.rating, surf: mean(w, 'surf'), mid };
  }

  // Extremos de maré (preamar / baixa-mar) a partir da série horária, com interpolação parabólica.
  // A série tem 2 casas decimais, então horas vizinhas podem repetir o valor: só há extremo se a curva
  // de fato inverte depois do trecho plano.
  function tideExtremes(hours) {
    const out = [], v = hours.map(h => h.sea_level_height_msl);
    for (let i = 1; i < v.length - 1; i++) {
      const a = v[i - 1], b = v[i];
      let j = i; // última hora com o mesmo valor
      while (j + 1 < v.length && v[j + 1] === b) j++;
      const next = v[j + 1];
      if (a == null || b == null || next == null || a === b) continue;
      const isMax = b > a && b > next, isMin = b < a && b < next;
      if (!isMax && !isMin) continue;
      let off = (j - i) / 2, level = b;
      if (j - i < 2) {
        const c = v[i + 1];
        off = 0.5 * (a - c) / (a - 2 * b + c);
        level = b - 0.25 * (a - c) * off;
      }
      out.push({ type: isMax ? 'high' : 'low', time: Tempo.ms(hours[i].time) + off * Tempo.HOUR, level });
    }
    return out;
  }

  window.API = {
    forecastUrls, cachedForecast, fetchForecast, view, cachedGrid, fetchGrid, isFresh, errorText,
    bestWindow, tideExtremes, angDiff, exposure, windQuality, assess, periodClass,
  };
})();
