(function () {
  const $app = document.getElementById('app');
  const B = window.BEACHES;
  const byId = Object.fromEntries(B.map(b => [b.id, b]));
  let DATA = null;
  let leafletMap = null;
  let specInst = null;

  // ---------- utilidades ----------
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'L', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  const compass = d => d == null ? '—' : COMPASS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];
  const f1 = v => v == null ? '—' : v.toFixed(1);
  const f0 = v => v == null ? '—' : Math.round(v);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Seta apontando para onde a onda/vento VAI (dir é de onde vem).
  const arrow = (dir, cls = '') => dir == null ? '' :
    `<svg class="arrow ${cls}" viewBox="0 0 24 24" style="transform:rotate(${(dir + 180) % 360}deg)" aria-hidden="true"><path d="M12 2 L19 20 L12 16 L5 20 Z"/></svg>`;

  // Selo de período (s), colorido pela faixa de período
  const perBadge = h => `<span class="per r${h.pc}" title="Período do swell">${h.per == null ? '—' : Math.round(h.per)}<small>s</small></span>`;
  const surfRange = s => {
    if (s < 0.2) return 'flat';
    const lo = s * 0.8, hi = s * 1.25;
    return `${lo.toFixed(1)}–${hi.toFixed(1)} m`;
  };
  const WX = {
    0: ['Limpo', 'Céu limpo'], 1: ['Sol', 'Poucas nuvens'], 2: ['Parcial', 'Parcialmente nublado'], 3: ['Nublado', 'Nublado'],
    45: ['Névoa', 'Neblina'], 48: ['Névoa', 'Neblina'], 51: ['Garoa', 'Garoa'], 53: ['Garoa', 'Garoa'], 55: ['Garoa', 'Garoa forte'],
    61: ['Chuva', 'Chuva fraca'], 63: ['Chuva', 'Chuva'], 65: ['Chuva+', 'Chuva forte'], 80: ['Pancada', 'Pancadas'], 81: ['Pancada', 'Pancadas'],
    82: ['Pancada+', 'Pancadas fortes'], 95: ['Trovoada', 'Trovoadas'], 96: ['Trovoada', 'Trovoadas'], 99: ['Trovoada', 'Trovoadas'],
  };
  const wx = c => WX[c] || ['—', ''];

  const nowIndex = hours => Tempo.nowIndex(hours.map(h => h.time));
  const dayKey = t => t.slice(0, 10);
  const dayLabel = Tempo.dayLabel;

  // ---------- dados ----------
  let RAW = null;          // última previsão obtida (série completa)
  let GRID = null;
  let gridStale = false;   // "atualizar" também vale para o mapa geral
  let inflight = null;     // busca em andamento, compartilhada
  let lastError = null, failedAt = 0;

  function refresh() {
    if (!inflight) {
      inflight = API.fetchForecast()
        .then(d => { RAW = d; lastError = null; })
        .catch(e => { lastError = e; failedAt = Date.now(); throw e; })
        .finally(() => { inflight = null; updateStatus(); });
      updateStatus();
    }
    return inflight;
  }
  // Atualiza sem tirar da tela o que já está sendo lido.
  function refreshBehind() {
    refresh().then(async () => {
      const y = window.scrollY;
      await route();
      window.scrollTo(0, y);
    }, () => { /* updateStatus já mostrou o erro */ });
  }
  const needsRefresh = () => !API.isFresh(RAW.fetchedAt) && Date.now() - failedAt > 60000;

  function statusHtml() {
    const when = Tempo.when(RAW.fetchedAt);
    if (inflight) return `Atualizando… Mostrando a previsão obtida ${when}.`;
    if (lastError) return `<span class="warn">${esc(API.errorText(lastError))} Mostrando a última previsão disponível, obtida ${when}.</span> <button class="btn-link" data-refresh>tentar de novo</button>`;
    return `Atualizado ${when} · <button class="btn-link" data-refresh>atualizar</button>`;
  }
  const updatedLine = () => `<div class="updated" id="status" role="status">${statusHtml()}</div>`;
  function updateStatus() {
    const el = document.getElementById('status');
    if (el && RAW) el.innerHTML = statusHtml();
  }
  $app.addEventListener('click', e => {
    if (!e.target.closest('[data-refresh]')) return;
    gridStale = true;
    if (RAW) refreshBehind(); else route();
  });

  // Leaflet só é baixado quando a página tem mapa. Se o CDN falhar, o resto da previsão continua de pé.
  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min';
  let leaflet = null;
  function needLeaflet() {
    const add = (tag, attrs) => new Promise((res, rej) => {
      const el = Object.assign(document.createElement(tag), attrs, { crossOrigin: 'anonymous', onload: res });
      el.onerror = () => { el.remove(); rej(new Error('Leaflet indisponível')); };
      document.head.append(el);
    });
    leaflet = leaflet || Promise.all([
      add('link', { rel: 'stylesheet', integrity: 'sha512-h9FcoyWjHcOcmEVkxOfTLnmZFWIH0iZhZT1H2TbOq55xssQGEJHEaIm+PgoUaZbRvQTNTluNOEfb1ZRy6D3BOw==', href: CDN + '.css' }),
      add('script', { integrity: 'sha512-puJW3E/qXDqYp9IfhAI54BJEaWIfloJ7JWs7OeD5i6ruC9JZL1gERT1wjtwXFlh7CjE7ZJ+/vcRZRkIYIb6p4g==', src: CDN + '.js' }),
    ]).catch(e => { leaflet = null; throw e; });
    return leaflet;
  }
  const mapError = '<p class="muted">Não foi possível carregar o mapa. <button class="btn-link" data-refresh>Tentar de novo</button></p>';

  async function mountSpectrum(elId, opts) {
    const el = document.getElementById(elId);
    if (!el) return;
    try {
      await needLeaflet();
    } catch (e) { el.innerHTML = mapError; return; }
    if (!document.body.contains(el)) return; // usuário mudou de página
    if (specInst) specInst.remove();
    specInst = Spectrum.mount(el, DATA.beaches, opts);
  }

  // Monta o mapa geral (grade de ondas + vento) dentro de #elId.
  async function mountFloripaMap(elId, opts) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = '<div class="loading">Carregando mapa de ondas e vento…</div>';
    let note = '';
    try {
      GRID = GRID || API.cachedGrid();
      const grid = GRID && !gridStale && API.isFresh(GRID.fetchedAt) ? GRID
        : API.fetchGrid().then(g => { gridStale = false; return g; }, e => {
          if (!GRID) throw e;
          note = `<p class="updated warn">${esc(API.errorText(e))} Mapa com a previsão obtida ${Tempo.when(GRID.fetchedAt)}.</p>`;
          return GRID;
        });
      [GRID] = await Promise.all([grid, needLeaflet()]);
    } catch (e) {
      el.innerHTML = mapError;
      return;
    }
    if (!document.body.contains(el)) return; // usuário mudou de página
    if (leafletMap) leafletMap.remove();
    leafletMap = FloripaMap.mount(el, GRID, DATA.beaches, opts);
    el.insertAdjacentHTML('afterbegin', note);
  }

  function setNav(name) {
    document.querySelectorAll('[data-nav]').forEach(a => {
      a.classList.toggle('active', a.dataset.nav === name);
      if (a.dataset.nav === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }

  // ---------- FAVORITOS ----------
  const FAV_KEY = 'passoka-favs';
  let FAVS = (() => {
    try { const v = JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); return Array.isArray(v) ? v.filter(id => byId[id]) : []; }
    catch (e) { return []; }
  })();
  const isFav = id => FAVS.includes(id);
  function toggleFav(id) {
    FAVS = isFav(id) ? FAVS.filter(x => x !== id) : [...FAVS, id];
    try { localStorage.setItem(FAV_KEY, JSON.stringify(FAVS)); } catch (e) { /* sem storage: vale só nesta sessão */ }
  }
  const favBtn = (id, label) => `<button class="fav-btn${isFav(id) ? ' on' : ''}" data-fav="${id}" title="${isFav(id) ? 'Remover dos favoritos' : 'Favoritar'}" aria-label="Favoritar ${esc(byId[id].name)}" aria-pressed="${isFav(id)}">${isFav(id) ? '★' : '☆'}${label ? `<span>${isFav(id) ? 'Favorita' : 'Favoritar'}</span>` : ''}</button>`;

  // Um clique na estrela, em qualquer página
  $app.addEventListener('click', e => {
    const btn = e.target.closest('[data-fav]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    const id = btn.dataset.fav, scope = btn.closest('.favs') ? '.favs' : '.grid';
    toggleFav(id);
    if (location.hash.startsWith('#/praia')) btn.outerHTML = favBtn(id, true);
    else renderHome();
    // o botão foi redesenhado: devolve o foco a quem usa teclado
    const again = $app.querySelector(`${scope} [data-fav="${id}"]`) || $app.querySelector(`[data-fav="${id}"]`);
    if (again) again.focus({ preventScroll: true });
  });

  // ---------- HOME ----------
  const dayHoursOf = (d, day) => d.hours.filter(h => dayKey(h.time) === day);
  // Um selo por dia, com o período no miolo da melhor janela (ou às 12h, se não houver janela).
  const dayStrip = d => d.daily.map(sun => {
    const hours = dayHoursOf(d, sun.date);
    const w = API.bestWindow(hours, sun, 0);
    const h = w ? w.mid : hours.find(x => Tempo.hour(x.time) === 12);
    return h ? `<span class="day-chip r${h.pc}" title="${dayLabel(sun.date)} · ${surfRange(h.surf)} · ${f0(h.per)} s">${dayLabel(sun.date, true).replace('.', '').slice(0, 3)}</span>` : '';
  }).join('');

  // ---------- melhor janela do dia ----------
  const hh = t => t.slice(11, 13) + 'h';
  const tideAt = (d, t) => {
    const n = d.tides.find(e => e.time > Tempo.ms(t));
    return n ? (n.type === 'high' ? 'enchendo' : 'secando') : '—';
  };
  // Acabou a última hora inteira antes do pôr do sol?
  const lightIsOver = sun => !sun || Date.now() >= Tempo.ms(sun.sunset.slice(0, 13) + ':00');
  const windowOf = (d, day) => API.bestWindow(dayHoursOf(d, day), d.daily.find(x => x.date === day));

  let cmpDay = null;
  function compareSection() {
    const ref = DATA.beaches[B[0].id];
    const days = ref.daily.map(x => x.date);
    if (!days.includes(cmpDay)) cmpDay = null;
    const day = cmpDay || (lightIsOver(ref.daily[0]) && days[1]) || days[0];
    const list = B.map(b => ({ b, d: DATA.beaches[b.id], w: windowOf(DATA.beaches[b.id], day) }))
      .sort((a, c) => (c.w ? c.w.rating : -1) - (a.w ? a.w.rating : -1));
    const good = list.filter(x => x.w), flat = list.filter(x => !x.w).map(x => esc(x.b.name));
    const over = lightIsOver(ref.daily.find(x => x.date === day));
    return `
      <div class="day-tabs cmp-days">
        ${days.map(dd => `<button data-cday="${dd}" class="${dd === day ? 'active' : ''}" aria-pressed="${dd === day}">${dayLabel(dd, true)}</button>`).join('')}
      </div>
      ${good.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Comparação das praias">
        <table class="fc cmp">
          <thead><tr><th scope="col">Praia</th><th scope="col">Janela</th><th scope="col">Surf</th><th scope="col">Vento</th><th scope="col">Período</th><th scope="col">Maré</th></tr></thead>
          <tbody>${good.map(({ b, d, w }) => `
            <tr>
              <th scope="row"><a href="#/praia/${b.id}/${day}">${esc(b.name)}</a>${isFav(b.id) ? ' <span class="fav-mark" title="Favorita">★</span>' : ''}</th>
              <td class="b">${hh(w.from)}–${hh(w.to)}</td>
              <td>${surfRange(w.surf)}</td>
              <td>${f0(w.mid.wind_speed_10m)} km/h <em class="wk ${w.mid.windKind}">${w.mid.windLabel}</em></td>
              <td><span class="rate r${w.mid.pc}">${f0(w.mid.per)} s</span></td>
              <td>${tideAt(d, w.mid.time)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>` : ''}
      ${over ? '<p class="muted small">Não há mais uma hora inteira de luz hoje.</p>'
        : flat.length ? `<p class="muted small">Sem onda prevista${dayLabel(day) === 'Hoje' ? ' no resto do dia' : ''}: ${flat.join(', ')}.</p>` : ''}
      <p class="muted small">As três horas seguidas mais favoráveis entre o nascer e o pôr do sol, da praia mais promissora para a menos. Considera tamanho, período e vento; não considera fundo, correnteza nem lotação.</p>`;
  }
  function mountCompare() {
    const el = document.getElementById('compare');
    if (!el) return;
    el.innerHTML = compareSection();
    showActive(el.querySelector('.cmp-days'));
    el.querySelectorAll('[data-cday]').forEach(btn => btn.onclick = () => {
      cmpDay = btn.dataset.cday;
      mountCompare();
      el.querySelector('.active').focus();
    });
  }

  function windowLine(d, day) {
    const w = windowOf(d, day);
    if (!w) return lightIsOver(d.daily.find(x => x.date === day)) ? 'Não há mais uma hora inteira de luz hoje.' : 'Sem onda prevista nas horas de luz.';
    const m = w.mid;
    return `<span class="k">Melhor janela</span> <b>${hh(w.from)}–${hh(w.to)}</b> · ${surfRange(w.surf)} · ${f0(m.per)} s · vento ${f0(m.wind_speed_10m)} km/h <em class="wk ${m.windKind}">${m.windLabel}</em> · maré ${tideAt(d, m.time)}`;
  }

  function beachCard(b) {
    const d = DATA.beaches[b.id];
    const h = d.hours[nowIndex(d.hours)];
    return `
      <div class="bc">
        <a class="card beach-card r-border${h.pc}" href="#/praia/${b.id}">
          <div class="card-head">
            <h3>${esc(b.name)}</h3>
            ${perBadge(h)}
          </div>
          <div class="surf-big">${surfRange(h.surf).replace(' m', '<small> m</small>')}</div>
          <div class="metrics">
            <div><span class="k">Swell</span>${f1(h.swell_wave_height)}m · ${f0(h.swell_wave_period)}s ${arrow(h.swell_wave_direction)} ${compass(h.swell_wave_direction)}</div>
            <div><span class="k">Vento</span>${f0(h.wind_speed_10m)} km/h ${arrow(h.wind_direction_10m, 'wind')} ${compass(h.wind_direction_10m)} <em class="wk ${h.windKind}">${h.windLabel}</em></div>
            <div><span class="k">Água</span>${f1(h.sea_surface_temperature)}°C</div>
          </div>
          <div class="strip">${dayStrip(d)}</div>
        </a>
        ${favBtn(b.id)}
      </div>`;
  }

  // Horário usado para comparar as favoritas (o mesmo para todas).
  const FAV_HOURS = ['06', '09', '12', '15', '18'];
  let favWhen = { day: null, hour: 'now' };

  function favHour(d) {
    if (favWhen.hour === 'now' || !favWhen.day) return d.hours[nowIndex(d.hours)];
    const t = `${favWhen.day}T${favWhen.hour}:00`;
    return d.hours.find(x => x.time === t) || d.hours[nowIndex(d.hours)];
  }

  // Card resumo no mesmo desenho do post: nome, tamanho, 4 números, rosa e direções.
  function favCard(b, h, best) {
    const d = DATA.beaches[b.id];
    const sr = surfRange(h.surf);
    const comp = [
      ['Swell 1', 'swell_wave', '#1f4f7a'], ['Swell 2', 'secondary_swell_wave', '#5fa394'], ['Vagas', 'wind_wave', '#9a8f7a'],
    ].map(([lbl, k, col]) => {
      const Hs = h[k + '_height'], D = h[k + '_direction'];
      return `<div class="fd"><i style="background:${col}"></i><b>${lbl}</b><span>${Hs ? `${f1(Hs)} m · ${f0(h[k + '_period'])} s` : '—'}</span><small>${Hs && D != null ? `de ${compass(D)} ${f0(D)}°` : ''}</small></div>`;
    }).join('');
    return `
      <article class="fav-card r-border${h.pc}${best ? ' best' : ''}">
        <div class="fc-top">
          <span class="fc-kick">${b.region} · voltada p/ ${compass(b.facing)}</span>
          ${best ? '<span class="fc-best">Melhor</span>' : ''}
          ${favBtn(b.id)}
        </div>
        <a class="fc-name" href="#/praia/${b.id}/${dayKey(h.time)}">${esc(b.name)}</a>
        <div class="fc-lbl">Na arrebentação</div>
        <div class="fc-surf">${sr === 'flat' ? 'flat' : `${sr.replace(' m', '')}<small>m</small>`}</div>
        <div class="fc-stats">
          <div><span class="k">Ondas</span><b>${f1(h.wave_height)}</b><small>m</small></div>
          <div><span class="k"><i class="r${h.pc}"></i>Período</span><b>${f0(h.per)}</b><small>s</small></div>
          <div><span class="k">Energia</span><b>${f0(h.energy)}</b><small>J/m²</small></div>
          <div><span class="k">Vento</span><b>${f0(h.wind_speed_10m)}</b><small>km/h</small></div>
        </div>
        <div class="fc-body">
          <canvas class="fc-rose" data-rose="${b.id}" width="500" height="500" role="img" aria-label="Rosa de direções"></canvas>
          <div class="fc-dirs">
            ${comp}
            <div class="fd wind"><i></i><b>Vento</b><span>${f0(h.wind_speed_10m)} km/h <em class="wk ${h.windKind}">${h.windLabel}</em></span><small>de ${compass(h.wind_direction_10m)} · raj. ${f0(h.wind_gusts_10m)}</small></div>
          </div>
        </div>
        <div class="strip">${dayStrip(d)}</div>
      </article>`;
  }

  function favsSection() {
    const days = [...new Set(DATA.beaches[B[0].id].hours.map(x => dayKey(x.time)))];
    if (!favWhen.day || !days.includes(favWhen.day)) favWhen = { day: days[0], hour: 'now' };
    const today = favWhen.day === days[0];
    if (!today && favWhen.hour === 'now') favWhen.hour = '09';
    const favs = FAVS.map(id => byId[id]).filter(Boolean);
    const items = favs.map(b => ({ b, h: favHour(DATA.beaches[b.id]) }));
    const bestR = items.length > 1 ? Math.max(...items.map(x => x.h.rating)) : null;
    const whenTxt = items.length ? items[0].h.time : null;
    return `
      <div class="fav-ctl">
        <div class="day-tabs fav-days">
          ${days.map(dd => `<button data-fday="${dd}" class="${dd === favWhen.day ? 'active' : ''}" aria-pressed="${dd === favWhen.day}">${dayLabel(dd, true)}</button>`).join('')}
        </div>
        <div class="seg fav-hours">
          ${today ? `<button data-fhour="now" class="${favWhen.hour === 'now' ? 'active' : ''}" aria-pressed="${favWhen.hour === 'now'}">Agora</button>` : ''}
          ${FAV_HOURS.map(x => `<button data-fhour="${x}" class="${favWhen.hour === x ? 'active' : ''}" aria-pressed="${favWhen.hour === x}">${x}h</button>`).join('')}
        </div>
        ${whenTxt ? `<span class="fav-when">${dayLabel(dayKey(whenTxt))} · ${whenTxt.slice(11, 16)}</span>` : ''}
      </div>
      ${favs.length ? `<div class="fav-grid">${items.map(({ b, h }) => favCard(b, h, bestR != null && h.rating === bestR)).join('')}</div>`
        : `<div class="fav-empty">
            <p>Você ainda não tem praias favoritas.</p>
            <p class="muted small">Toque na estrela ☆ de qualquer praia abaixo (ou na página dela) e ela aparece aqui, lado a lado com as outras, no mesmo horário.</p>
          </div>`}`;
  }

  async function drawFavRoses() {
    const cvs = [...document.querySelectorAll('canvas[data-rose]')];
    if (!cvs.length) return;
    await Post.fontsReady();
    cvs.forEach(c => {
      if (!document.body.contains(c)) return;
      const b = byId[c.dataset.rose];
      const h = favHour(DATA.beaches[b.id]);
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      Post.drawRose(ctx, b, h, 250, 250, 190);
    });
  }

  // Traz o dia ativo para dentro da faixa, sem rolar a página.
  function showActive(strip) {
    const a = strip.querySelector('.active').getBoundingClientRect(), s = strip.getBoundingClientRect();
    if (a.right > s.right) strip.scrollLeft += a.right - s.right;
    else if (a.left < s.left) strip.scrollLeft += a.left - s.left;
  }

  function mountFavs() {
    const el = document.getElementById('favs');
    if (!el) return;
    el.innerHTML = favsSection();
    el.querySelectorAll('[data-fday]').forEach(btn => btn.onclick = () => { favWhen.day = btn.dataset.fday; mountFavs(); el.querySelector('.fav-days .active').focus(); });
    el.querySelectorAll('[data-fhour]').forEach(btn => btn.onclick = () => { favWhen.hour = btn.dataset.fhour; mountFavs(); el.querySelector('.fav-hours .active').focus(); });
    showActive(el.querySelector('.fav-days'));
    drawFavRoses();
  }

  function renderHome() {
    setNav('home');
    const ranked = B.map(b => {
      const d = DATA.beaches[b.id];
      return { b, h: d.hours[nowIndex(d.hours)] };
    }).sort((a, c) => c.h.rating - a.h.rating);
    const top = ranked.slice(0, 3);
    const ref = DATA.beaches.joaquina;
    const ex = ref.tides.filter(e => e.time > Date.now()).slice(0, 2);
    const sea = ref.hours[nowIndex(ref.hours)];

    const regions = ['Norte', 'Leste', 'Sul'];
    $app.innerHTML = `
      <section class="fav-head">
        <div>
          <div class="kicker">Boletim de ondas · ${Tempo.fmtDate(Tempo.today(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
          <h1>Suas <em>praias</em></h1>
          ${updatedLine()}
        </div>
        <div class="hero-side">
          <div class="pill"><span class="k">Ondulação ao largo</span><span>${f1(sea.wave_height)} m · ${f0(sea.wave_period)} s ${arrow(sea.wave_direction)}${compass(sea.wave_direction)}</span></div>
          <div class="pill"><span class="k">Próximas marés</span><span>${ex.map(e => `${e.type === 'high' ? 'cheia' : 'seca'} ${Charts.fmtHM(e.time)}`).join(' · ') || '—'}</span></div>
          <div class="pill"><span class="k">Água</span><span>${f1(sea.sea_surface_temperature)} °C</span></div>
        </div>
      </section>
      <section id="favs" class="favs"></section>

      <section>
        <h2><span class="n">01</span> Melhores agora</h2>
        <div class="top-list">
          ${top.map(({ b, h }, i) => `
            <a class="top-item" href="#/praia/${b.id}">
              <span class="rank">${i + 1}</span>
              <span class="name">${esc(b.name)}</span>
              ${perBadge(h)}
              <span class="sz">${surfRange(h.surf)} · ${f0(h.wind_speed_10m)} km/h ${h.windLabel.toLowerCase()}</span>
            </a>`).join('')}
        </div>
      </section>

      <section>
        <h2><span class="n">02</span> Melhor janela do dia</h2>
        <div id="compare"></div>
      </section>

      ${regions.map((r, i) => `
        <section>
          <h2><span class="n">0${i + 3}</span> ${r} da ilha</h2>
          <div class="grid">${B.filter(b => b.region === r).map(beachCard).join('')}</div>
        </section>`).join('')}
    `;
    mountFavs();
    mountCompare();
  }

  // ---------- PRAIA ----------
  function renderBeach(id, dayParam) {
    setNav('');
    const b = byId[id];
    const d = DATA.beaches[id];
    const ni = nowIndex(d.hours);
    const h = d.hours[ni];
    const days = [...new Set(d.hours.map(x => dayKey(x.time)))];
    const sel = days.includes(dayParam) ? dayParam : days[0];
    const dayHours = d.hours.filter(x => dayKey(x.time) === sel);
    const rows = dayHours.filter(x => +x.time.slice(11, 13) % 3 === 0);
    const extremes = d.tides;
    const sun = d.daily.find(x => x.date === sel);
    const dayEx = extremes.filter(e => Tempo.day(e.time) === sel);
    const hourNow = d.hours[ni].time;

    $app.innerHTML = `
      <a href="#/" class="back">← Todas as praias</a>
      <section class="beach-head">
        <div>
          <div class="kicker">${b.region} da ilha · voltada para ${compass(b.facing)} ${b.facing}°</div>
          <h1>${esc(b.name)}</h1>
          ${favBtn(id, true)}
          ${updatedLine()}
        </div>
        <div class="now-box r-border${h.pc}">
          <div class="now-label">Agora</div>
          <div class="surf-big">${surfRange(h.surf)}</div>
          ${perBadge(h)} <span class="muted">período · ${f0(h.energy)} J/m²</span>
        </div>
      </section>

      <section class="stats">
        <div class="stat"><span class="k">Swell primário</span><b>${f1(h.swell_wave_height)} m</b><span>${f0(h.swell_wave_period)}s ${arrow(h.swell_wave_direction)} ${compass(h.swell_wave_direction)} ${f0(h.swell_wave_direction)}°</span></div>
        <div class="stat"><span class="k">Swell secundário</span><b>${f1(h.secondary_swell_wave_height)} m</b><span>${f0(h.secondary_swell_wave_period)}s ${arrow(h.secondary_swell_wave_direction)} ${compass(h.secondary_swell_wave_direction)}</span></div>
        <div class="stat"><span class="k">Vento</span><b>${f0(h.wind_speed_10m)} km/h</b><span>raj. ${f0(h.wind_gusts_10m)} ${arrow(h.wind_direction_10m, 'wind')} ${compass(h.wind_direction_10m)} · <em class="wk ${h.windKind}">${h.windLabel}</em></span></div>
        <div class="stat"><span class="k">Água</span><b>${f1(h.sea_surface_temperature)} °C</b><span>Ar ${f0(h.temperature_2m)} °C · ${wx(h.weather_code)[1].toLowerCase()}</span></div>
        <div class="stat"><span class="k">Nível do mar</span><b>${f1(h.sea_level_height_msl)} m</b><span>${(() => { const n = extremes.find(e => e.time > Date.now()); return n ? (n.type === 'high' ? 'enchendo até ' : 'secando até ') + Charts.fmtHM(n.time) : ''; })()}</span></div>
      </section>

      <section>
        <h2><span class="n">01</span> Mapas e espectro</h2>
        <div id="spec-beach" class="spec-slot"><div class="loading">Carregando mapa…</div></div>
      </section>

      <section>
        <h2><span class="n">02</span> Próximos 7 dias</h2>
        <p class="muted small">Barras = altura estimada na arrebentação em metros (cor = período). Abaixo: swell (m, seta = para onde vai), período, vento e rajada (km/h) a cada 3 h. Toque num dia do gráfico para abri-lo.</p>
        <div class="ov-card" id="overview"></div>
      </section>

      <section>
        <div class="day-tabs">
          ${days.map(dd => `<a href="#/praia/${id}/${dd}" class="${dd === sel ? 'active' : ''}"${dd === sel ? ' aria-current="date"' : ''}>${dayLabel(dd, true)}</a>`).join('')}
        </div>
        <div class="day-head">
          <h2 class="day-title">${dayLabel(sel)}</h2>
          <button class="btn btn-post" id="mk-post">Gerar post</button>
        </div>
        <p class="best-win">${windowLine(d, sel)}</p>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Previsão de ${dayLabel(sel)} a cada 3 horas">
          <table class="fc">
            <thead><tr>
              <th scope="col">Hora</th><th scope="col">Período</th><th scope="col">Surf</th><th scope="col">Swell 1</th><th scope="col">Swell 2</th><th scope="col">Vaga vento</th><th scope="col">Vento</th><th scope="col">Tempo</th>
            </tr></thead>
            <tbody>
              ${rows.map(x => `
                <tr class="${x.time <= hourNow && Tempo.ms(hourNow) < Tempo.ms(x.time) + 3 * Tempo.HOUR ? 'is-now' : ''}">
                  <td class="t">${x.time.slice(11, 16)}</td>
                  <td><span class="rate r${x.pc}">${x.per == null ? '—' : Math.round(x.per) + ' s'}</span></td>
                  <td class="b">${surfRange(x.surf)}</td>
                  <td>${f1(x.swell_wave_height)}m <span class="muted">${f0(x.swell_wave_period)}s</span> ${arrow(x.swell_wave_direction)}<span class="muted">${compass(x.swell_wave_direction)}</span></td>
                  <td>${x.secondary_swell_wave_height ? `${f1(x.secondary_swell_wave_height)}m <span class="muted">${f0(x.secondary_swell_wave_period)}s</span> ${arrow(x.secondary_swell_wave_direction)}<span class="muted">${compass(x.secondary_swell_wave_direction)}</span>` : '—'}</td>
                  <td>${f1(x.wind_wave_height)}m <span class="muted">${f0(x.wind_wave_period)}s</span></td>
                  <td><span class="wind-cell ${x.windKind}">${f0(x.wind_speed_10m)}<small>/${f0(x.wind_gusts_10m)}</small></span> ${arrow(x.wind_direction_10m, 'wind')}<span class="muted">${compass(x.wind_direction_10m)}</span></td>
                  <td title="${wx(x.weather_code)[1]}">${f0(x.temperature_2m)}° <span class="wx">${wx(x.weather_code)[0]}</span> ${x.precipitation_probability ? `<span class="muted">${x.precipitation_probability}%</span>` : ''}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <section class="two-col">
        <div>
          <h2><span class="n">03</span> Maré · ${dayLabel(sel)}</h2>
          <div id="tide"></div>
          <div class="tide-list">
            ${dayEx.map(e => `<span class="${e.type}">${e.type === 'high' ? '▲ Preamar' : '▼ Baixa-mar'} <b>${Charts.fmtHM(e.time)}</b> ${e.level.toFixed(2)} m</span>`).join('')}
          </div>
          <p class="muted small">Nascer do sol ${sun ? sun.sunrise.slice(11, 16) : '—'} · pôr ${sun ? sun.sunset.slice(11, 16) : '—'}.
          Maré modelada (nível do mar com maré astronômica + efeitos meteorológicos). Para navegação use a tábua oficial da Marinha.</p>
        </div>
        <div>
          <h2><span class="n">04</span> Mapa ao vivo · Windy</h2>
          <div class="windy-tabs" id="wtabs">
            <button data-o="waves" class="active" aria-pressed="true">Ondas</button><button data-o="swell1">Swell</button><button data-o="wind">Vento</button>
          </div>
          <iframe id="windy" class="windy small" loading="lazy" title="Mapa Windy" src="${windyUrl('waves', b.mlat, b.mlon, 10, b)}"></iframe>
        </div>
      </section>
    `;
    Charts.tideChart(document.getElementById('tide'), dayHours, extremes, sun);
    const ov = Charts.overviewChart(document.getElementById('overview'), d.hours, i => {
      location.hash = `#/praia/${id}/${dayKey(d.hours[i].time)}`;
    });
    const firstOfDay = d.hours.findIndex(x => dayKey(x.time) === sel);
    ov.scrollToIndex(sel === days[0] ? ni : firstOfDay);
    bindWindyTabs('wtabs', 'windy', b.mlat, b.mlon, 10, b);
    mountSpectrum('spec-beach', { beachId: id, selector: false });
    document.getElementById('mk-post').onclick = () => {
      const nowI = dayHours.findIndex(x => x.time === hourNow);
      const start = nowI >= 0 ? nowI : Math.max(0, dayHours.findIndex(x => x.time.slice(11, 13) === '09'));
      Post.open(b, dayHours, start, { extremes, sun });
    };
  }

  // ---------- WINDY ----------
  function windyUrl(overlay, lat, lon, zoom, marker) {
    const product = overlay === 'wind' ? 'ecmwf' : 'ecmwfWaves';
    const p = new URLSearchParams({
      type: 'map', location: 'coordinates', metricRain: 'mm', metricTemp: '°C', metricWind: 'km/h',
      zoom, overlay, product, level: 'surface', lat, lon, message: 'true',
    });
    if (marker) { p.set('detailLat', marker.lat); p.set('detailLon', marker.lon); p.set('detail', 'true'); }
    return 'https://embed.windy.com/embed.html?' + p.toString();
  }
  function bindWindyTabs(tabsId, frameId, lat, lon, zoom, marker) {
    const tabs = document.getElementById(tabsId), frame = document.getElementById(frameId);
    tabs.querySelectorAll('button').forEach(btn => btn.onclick = () => {
      tabs.querySelectorAll('button').forEach(x => { x.classList.toggle('active', x === btn); x.setAttribute('aria-pressed', x === btn); });
      frame.src = windyUrl(btn.dataset.o, lat, lon, zoom, marker);
    });
  }

  // ---------- MAPA ----------
  function renderMap() {
    setNav('mapa');
    $app.innerHTML = `
      <section>
        <div class="hero" style="grid-template-columns:1fr;padding-bottom:24px">
          <div>
            <div class="kicker">Mapa geral</div>
            <h1>A ilha <em>inteira</em>, de três em três horas.</h1>
            <p class="lede muted">A cor e as setas brancas mostram a ondulação, com altura e período. As setas coloridas mostram o vento em km/h.
            A cor dos pontos nas praias indica o período do swell no horário escolhido.</p>
            ${updatedLine()}
          </div>
        </div>
        <div id="fmap-page"></div>
      </section>
      <section>
        <h2><span class="n">01</span> Windy · animação de ondas e vento</h2>
        <div class="windy-tabs" id="wtabs2">
          <button data-o="waves" class="active" aria-pressed="true">Ondas</button><button data-o="swell1">Swell</button><button data-o="wind">Vento</button>
        </div>
        <iframe id="windy2" class="windy" loading="lazy" title="Mapa Windy" src="${windyUrl('waves', -27.62, -48.35, 8)}"></iframe>
      </section>`;
    mountFloripaMap('fmap-page', { height: 680 });
    bindWindyTabs('wtabs2', 'windy2', -27.62, -48.35, 8);
  }

  // ---------- SOBRE ----------
  function renderAbout() {
    setNav('sobre');
    $app.innerHTML = `
      <section class="prose card">
        <div class="kicker">Fontes e método</div>
        <h1>De onde vêm <em>os dados</em></h1>
        <h3>Ondas e swell — Open-Meteo Marine API</h3>
        <p><a href="https://open-meteo.com/en/docs/marine-weather-api" target="_blank" rel="noopener">marine-api.open-meteo.com</a> —
        combina os modelos <b>ECMWF WAM</b>, <b>Météo-France MFWAM</b>, <b>DWD EWAM/GWAM</b> e <b>NOAA GFS Wave</b>. Fornece por hora:
        altura significativa, período e direção da onda total, do swell primário, do swell secundário e da vaga de vento, além da
        temperatura da superfície do mar. Gratuita, sem chave e com CORS liberado (por isso roda direto no GitHub Pages).</p>
        <p>Para cada praia o site consulta um ponto ~8 km mar adentro (uma célula da grade do modelo), na direção para onde a praia está voltada.</p>

        <h3>Maré — Open-Meteo Marine (<code>sea_level_height_msl</code>)</h3>
        <p>Nível do mar modelado (maré astronômica + efeitos de vento/pressão) em resolução de ~8 km. Preamar e baixa-mar são
        calculadas a partir da curva. Em Floripa a amplitude é pequena (micro-maré, ~0,5–1,2 m). A referência oficial é a
        <a href="https://www.marinha.mil.br/chm/tabuas-de-mare" target="_blank" rel="noopener">tábua de marés da Marinha (CHM/DHN)</a>
        — estação Porto de Florianópolis — que só é publicada em PDF, sem API.</p>

        <h3>Vento e tempo — Open-Meteo Forecast API</h3>
        <p><a href="https://open-meteo.com/en/docs" target="_blank" rel="noopener">api.open-meteo.com</a> — escolhe automaticamente o melhor
        modelo para a região (ICON, GFS, ECMWF IFS). Vento a 10 m, rajadas, temperatura, nuvens, chuva, nascer e pôr do sol.</p>

        <h3>Mapas — Windy embed + OpenStreetMap</h3>
        <p>Animações de ondas, swell e vento via <a href="https://www.windy.com/" target="_blank" rel="noopener">embed.windy.com</a>
        (modelos ECMWF).</p>
        <p><b>Mapa geral</b>: grade de ~9 km sobre a região (mesma resolução do modelo de ondas), com ondas da Marine API e vento da Forecast API em cada ponto, desenhada com Leaflet sobre o mapa base da Esri (dados OpenStreetMap).</p>

        <h3>Espectro direcional (Mapas e espectro)</h3>
        <p>A Open-Meteo não fornece o espectro 2D bruto. O leque é reconstruído a partir das três partições do modelo
        (vagas de vento, swell primário e swell secundário): cada uma vira uma mancha gaussiana em direção × período, com energia
        <code>E = ρ·g·H²/16</code> (J/m²), mesma unidade da escala de cores. Imagens de satélite: Esri World Imagery.</p>

        <h3>Como o surf é estimado</h3>
        <ul>
          <li><b>Surf estimado</b>: cada componente (swell 1, swell 2, vaga de vento) é ponderado pela exposição da praia
          (ângulo entre a direção do swell e a orientação da praia) e por um fator de período (ondas longas crescem mais no raso).</li>
          <li><b>Vento</b>: comparado com a orientação da praia — <em>terral</em> (do continente para o mar), <em>lateral</em> ou <em>maral</em>.</li>
          <li><b>Período</b>: a cor indica o período do swell — &lt; 7 s, 7–9, 9–11, 11–13, 13–15 e ≥ 15 s.</li>
          <li><b>Melhor janela</b>: as três horas seguidas mais favoráveis entre o nascer e o pôr do sol, somando tamanho, período e vento.
          As praias aparecem da mais promissora para a menos.</li>
          <li><b>Energia</b>: <code>E = ρ·g·H²/16</code> em J/m², com a altura significativa total.</li>
        </ul>
        <p class="muted">É uma estimativa automática — fundo, bancadas e correntes de cada pico não são considerados.</p>

        <h3>Horários e falhas</h3>
        <p>Todos os horários são de Florianópolis, mesmo que o aparelho esteja em outro fuso. A última previsão fica guardada no
        navegador: se a Open-Meteo falhar ou demorar, ela continua na tela com o horário em que foi obtida.</p>

        <h3>Outras fontes avaliadas</h3>
        <ul>
          <li><b>Stormglass.io</b> — ondas/maré de vários modelos; exige chave e tem limite de 10 req/dia no plano grátis (chave ficaria exposta no navegador).</li>
          <li><b>NOAA WaveWatch III (NOMADS/ERDDAP)</b> — dados brutos GRIB/NetCDF, exigiria backend para processar.</li>
          <li><b>Copernicus Marine (CMEMS)</b> — ótima qualidade, mas precisa de conta e não serve JSON direto ao navegador.</li>
          <li><b>SiMCosta / PNBOIA (boias)</b> — medições reais da costa brasileira; sem API pública estável com CORS.</li>
        </ul>
      </section>`;
  }

  // ---------- roteador ----------
  const SITE = 'Passoka Waves';
  async function route() {
    const seq = route.seq = (route.seq || 0) + 1;
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    if (leafletMap) { leafletMap.remove(); leafletMap = null; }
    if (specInst) { specInst.remove(); specInst = null; }
    const beach = parts[0] === 'praia' && byId[parts[1]];
    document.title = (beach ? beach.name + ' · ' : { mapa: 'Mapa · ', sobre: 'Fontes · ' }[parts[0]] || '') + SITE + ' · Previsão de ondas Floripa';
    if (parts[0] === 'sobre') renderAbout();
    else {
      if (!await ready(seq)) return;
      DATA = API.view(RAW);
      if (beach) renderBeach(parts[1], parts[2]);
      else if (parts[0] === 'praia') { setNav(''); $app.innerHTML = '<p>Praia não encontrada. <a href="#/">Voltar</a></p>'; }
      else if (parts[0] === 'mapa') renderMap();
      else renderHome();
      if (!inflight && needsRefresh()) refreshBehind();
    }
    const prevPath = route.last;
    route.last = parts.slice(0, 2).join('/');
    if (prevPath === route.last) return;
    window.scrollTo(0, 0);
    if (prevPath != null) $app.focus({ preventScroll: true }); // leitor de tela começa a página nova do início
  }

  // Garante uma previsão em RAW: a guardada, se ainda cobre a hora atual, ou uma nova.
  // Devolve false se falhou ou se o usuário já foi para outra página.
  async function ready(seq) {
    if (!RAW || !API.view(RAW).beaches[B[0].id].hours.length) RAW = API.cachedForecast();
    if (RAW) return true;
    $app.innerHTML = '<div class="loading" role="status">Carregando previsão…</div>';
    const slow = setTimeout(() => {
      const el = $app.querySelector('.loading');
      if (el && seq === route.seq) el.textContent = 'A conexão está lenta. Ainda buscando a previsão…';
    }, 6000);
    try {
      await refresh();
      return seq === route.seq;
    } catch (e) {
      if (seq === route.seq) $app.innerHTML = `<div class="card error" role="alert"><h2>Não foi possível carregar a previsão</h2><p>${esc(API.errorText(e))} Não há previsão guardada neste aparelho.</p><button class="btn" data-refresh>Tentar de novo</button></div>`;
      return false;
    } finally { clearTimeout(slow); }
  }

  // Aba reaberta horas depois, ou internet de volta: atualiza e acerta o "hoje".
  function wake() {
    if (document.visibilityState !== 'visible' || !RAW || !DATA || inflight || location.hash.startsWith('#/sobre')) return;
    const newDay = DATA.beaches[B[0].id].daily[0].date !== Tempo.today();
    if (newDay) route();
    else if (needsRefresh()) refreshBehind();
  }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', () => { failedAt = 0; wake(); });

  window.addEventListener('hashchange', route);
  route();
})();
