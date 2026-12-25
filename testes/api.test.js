// node --test    (Node 20 ou mais novo, sem dependências)
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { carregar, respostas, dado } = require('./ambiente');

const AGORA = '2026-12-25T13:30:00-03:00'; // dia em que as respostas foram gravadas
const H = 3600000;
const perto = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} deveria ser ${b}`);
const limpo = x => JSON.parse(JSON.stringify(x)); // objetos criados no vm têm outro protótipo

async function previsao(opts = {}) {
  const amb = carregar({ agora: AGORA, fetch: respostas().fetch, ...opts });
  const data = await amb.API.fetchForecast();
  return { ...amb, data, view: amb.API.view(data) };
}

describe('orientação das praias', () => {
  const { API, BEACHES } = carregar({ todas: true });

  test('cadastro completo, sem repetição e dentro da ilha', () => {
    assert.equal(BEACHES.length, 16);
    assert.equal(new Set(BEACHES.map(b => b.id)).size, 16);
    for (const b of BEACHES) {
      assert.ok(b.facing >= 0 && b.facing < 360, b.id);
      assert.ok(b.lat > -27.9 && b.lat < -27.35 && b.lon > -48.6 && b.lon < -48.35, b.id);
    }
  });

  test('ponto do modelo fica 7 a 8,5 km mar adentro, na direção da praia', () => {
    for (const b of BEACHES) {
      const dy = (b.mlat - b.lat) * 111.2, dx = (b.mlon - b.lon) * 111.2 * Math.cos(b.lat * Math.PI / 180);
      const km = Math.hypot(dx, dy), dir = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
      assert.ok(km > 7 && km < 8.5, `${b.id}: ${km} km`);
      assert.ok(API.angDiff(dir, b.facing) < 1, `${b.id}: ${dir}°`);
    }
  });

  test('diferença angular atravessa o norte', () => {
    assert.equal(API.angDiff(350, 10), 20);
    assert.equal(API.angDiff(10, 350), 20);
    assert.equal(API.angDiff(0, 180), 180);
  });

  test('swell de frente entra inteiro, de lado perde altura e de trás quase some', () => {
    const joaca = BEACHES.find(b => b.id === 'joaquina'); // 135°
    assert.equal(API.exposure(joaca, 135, 12), 1);
    perto(API.exposure(joaca, 135 + 60, 8), API.exposure(joaca, 135 - 60, 8));
    assert.ok(API.exposure(joaca, 195, 12) > API.exposure(joaca, 195, 8), 'período longo refrata mais');
    assert.equal(API.exposure(joaca, 315, 12), 0.05);
    assert.equal(API.exposure(joaca, null, 12), 0);
  });

  test('vento é classificado pela orientação da praia', () => {
    const joaca = BEACHES.find(b => b.id === 'joaquina');
    const tipo = (v, dir) => API.windQuality(joaca, v, dir).kind;
    assert.equal(tipo(20, 315), 'off');
    assert.equal(tipo(20, 315 + 65), 'cross-off');
    assert.equal(tipo(20, 315 - 95), 'cross');
    assert.equal(tipo(20, 135 + 50), 'cross-on');
    assert.equal(tipo(20, 135), 'on');
    assert.equal(tipo(5, 135), 'calm');
    assert.equal(tipo(null, 135), 'na');
  });
});

describe('nota de surf', () => {
  const { API } = carregar();
  const praia = { facing: 90 };
  const hora = (o = {}) => ({
    wave_height: 1.2, wave_direction: 90, wave_period: 10,
    swell_wave_height: 1, swell_wave_direction: 90, swell_wave_period: 10,
    wind_speed_10m: 15, wind_direction_10m: 270, ...o,
  });
  const nota = o => API.assess(praia, hora(o)).rating;

  test('valor de referência', () => {
    const r = API.assess(praia, hora());
    perto(r.surf, 1.25);              // 1 m × (0,55 + 10 × 0,07)
    perto(r.rating, 4.2 * 1.05);      // tamanho 4,2 × terral
    assert.deepEqual([r.per, r.pc, r.windKind], [10, 2, 'off']);
    perto(r.energy, 1025 * 9.81 / 16 * 1.44);
  });

  test('fica entre 0 e 5', () => {
    for (const h of [0, 0.1, 0.5, 1, 2, 4, 8]) for (const dir of [90, 270]) for (const p of [4, 10, 18]) {
      const n = nota({ swell_wave_height: h, wave_height: h, swell_wave_period: p, wind_direction_10m: dir, wind_speed_10m: 40 });
      assert.ok(n >= 0 && n <= 5, String(n));
    }
  });

  test('terral supera maral, e período longo supera curto', () => {
    assert.ok(nota() > nota({ wind_direction_10m: 90 }));
    assert.ok(nota({ swell_wave_height: 0.6 }) > nota({ swell_wave_height: 0.6, swell_wave_period: 6 }));
  });

  test('mar flat ou sem dados tem nota zero', () => {
    assert.equal(nota({ swell_wave_height: 0.1, wave_height: 0.1 }), 0);
    const vazia = API.assess(praia, { wave_height: null, wind_speed_10m: null });
    assert.deepEqual([vazia.rating, vazia.per, vazia.energy], [0, null, null]);
  });

  test('classes de período', () => {
    assert.deepEqual([null, 6.9, 7, 9, 11, 13, 15].map(API.periodClass), [0, 0, 1, 2, 3, 4, 5]);
  });

  test('dados gravados mantêm os resultados conhecidos', async () => {
    const { data } = await previsao();
    const casos = [
      ['brava', '2026-12-25T06:00', 0.4023268, 1.0983522, 'calm'],
      ['brava', '2026-12-28T04:00', 0.4713603, 0.9412123, 'cross'],
      ['joaquina', '2026-12-25T06:00', 0.4489489, 1.2256305, 'calm'],
      ['joaquina', '2026-12-28T04:00', 0.6866280, 1.2068173, 'on'],
      ['naufragados', '2026-12-28T04:00', 0.2117973, 0, 'on'],
    ];
    for (const [id, t, surf, rating, vento] of casos) {
      const h = data.beaches[id].hours.find(x => x.time === t);
      perto(h.surf, surf); perto(h.rating, rating); assert.equal(h.windKind, vento);
    }
  });
});

describe('preamar e baixa-mar', () => {
  const { API, Tempo } = carregar();
  const serie = (niveis, inicio = '2026-12-25T00:00') =>
    niveis.map((v, i) => ({ time: Tempo.text(Tempo.ms(inicio) + i * H), sea_level_height_msl: v }));
  const ext = (...a) => limpo(API.tideExtremes(serie(...a)).map(e => [e.type, Tempo.text(e.time), +e.level.toFixed(3)]));

  test('acha o pico entre as horas cheias', () => {
    const t0 = Tempo.ms('2026-12-25T00:00'), pico = 6.4; // senoide de 12,42 h
    const s = serie(Array.from({ length: 24 }, (_, i) => 0.5 * Math.cos((i - pico) * 2 * Math.PI / 12.42)));
    const [alta, baixa, alta2] = API.tideExtremes(s);
    assert.deepEqual([alta.type, baixa.type, alta2.type], ['high', 'low', 'high']);
    perto(alta.time, t0 + pico * H, 60000);
    perto(alta.level, 0.5, 0.002);
    perto(alta2.time - alta.time, 12.42 * H, 120000);
  });

  test('horas repetidas no meio da subida ou da descida não viram extremo', () => {
    assert.deepEqual(ext([0, 0.1, 0.2, 0.2, 0.3]), []);
    assert.deepEqual(ext([0.3, 0.2, 0.2, 0.2, 0.1]), []);
  });

  test('topo plano conta uma vez só, no meio', () => {
    assert.deepEqual(ext([0, 0.2, 0.2, 0]), [['high', '2026-12-25T01:30', 0.225]]);
    assert.deepEqual(ext([0.3, 0.1, 0.1, 0.1, 0.2]), [['low', '2026-12-25T02:00', 0.1]]);
  });

  test('sem dado vizinho não há extremo', () => {
    assert.deepEqual(ext([0, 0.2, null, 0.1, 0]), []);
    assert.deepEqual(ext([0.2, 0.1]), []);
    assert.deepEqual(ext([]), []);
  });

  test('preamar na virada do dia', () => {
    assert.deepEqual(ext([0.1, 0.3, 0.2], '2026-12-25T22:00'), [['high', '2026-12-25T23:10', 0.304]]);
    assert.equal(ext([0.2, 0.3, 0.1], '2026-12-25T23:00')[0][1].slice(0, 10), '2026-12-25');
  });

  test('dados gravados: preamar e baixa-mar sempre se alternam', async () => {
    const { data, view } = await previsao();
    for (const d of Object.values(data.beaches)) {
      const t = API.tideExtremes(d.hours);
      assert.ok(t.length > 30);
      for (let i = 1; i < t.length; i++) {
        assert.notEqual(t[i].type, t[i - 1].type, Tempo.text(t[i].time));
        assert.ok(t[i].type === 'high' ? t[i].level > t[i - 1].level : t[i].level < t[i - 1].level);
      }
    }
    const hoje = view.beaches.joaquina.tides.filter(e => Tempo.day(e.time) === '2026-12-25');
    assert.deepEqual(limpo(hoje.map(e => [e.type, Tempo.hm(e.time), +e.level.toFixed(2)])),
      [['high', '03:30', 0.42], ['low', '09:45', -0.07], ['high', '13:40', 0.18], ['low', '21:22', -0.5]]);
  });
});

describe('fuso horário e virada do dia', () => {
  test('a API responde em UTC-3, o mesmo deslocamento usado no site', () => {
    for (const r of [...dado('marine'), ...dado('weather')]) assert.equal(r.utc_offset_seconds, -3 * 3600);
  });

  test('o resultado não depende do fuso do aparelho', async () => {
    const original = process.env.TZ, saidas = [];
    try {
      for (const [tz, desloc] of [['America/Sao_Paulo', 180], ['Asia/Tokyo', -540], ['America/Los_Angeles', 480], ['UTC', 0]]) {
        process.env.TZ = tz;
        assert.equal(new Date(AGORA).getTimezoneOffset(), desloc, 'o Node não trocou de fuso');
        const { API, Tempo, view } = await previsao();
        const j = view.beaches.joaquina;
        saidas.push(JSON.stringify([
          j.hours[Tempo.nowIndex(j.hours.map(h => h.time))].time, j.tides, j.daily[0],
          Tempo.dayLabel('2026-12-25'), Tempo.dayLabel('2026-12-26'), Tempo.dayLabel('2026-12-27'),
          API.bestWindow(j.hours.slice(0, 24), j.daily[0]),
        ]));
      }
    } finally {
      if (original == null) delete process.env.TZ; else process.env.TZ = original;
    }
    assert.match(saidas[0], /^\["2026-12-25T13:00"/);
    assert.match(saidas[0], /"Hoje","Amanhã","domingo, 27\/12"/);
    assert.equal(new Set(saidas).size, 1);
  });

  test('à meia-noite o primeiro dia exibido passa a ser o novo "hoje"', async () => {
    const { API, data } = await previsao();
    const dias = iso => API.view(data, Date.parse(iso)).beaches.joaquina.daily.map(d => d.date);
    assert.equal(dias('2026-12-25T23:59:59-03:00')[0], '2026-12-25');
    assert.equal(dias('2026-12-25T23:59:59-03:00').length, 7);
    assert.equal(dias('2026-12-26T00:00:00-03:00')[0], '2026-12-26');
    const v = API.view(data, Date.parse('2026-12-26T00:00:00-03:00')).beaches.joaquina;
    assert.equal(v.hours[0].time, '2026-12-26T00:00');
    assert.ok(v.tides[0].time < Date.parse('2026-12-25T00:00:00-03:00'), 'a maré conserva os vizinhos de antes da meia-noite');
  });

  test('datas atravessam o ano', () => {
    const { Tempo } = carregar({ agora: '2027-01-01T00:30:00-03:00' });
    assert.equal(Tempo.today(), '2027-01-01');
    assert.equal(Tempo.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(Tempo.when(Date.parse('2026-12-31T23:50:00-03:00')), 'ontem às 23:50');
    assert.equal(Tempo.when(Date.parse('2026-12-30T08:00:00-03:00')), 'em 30/12 às 08:00');
    assert.equal(Tempo.when(Date.parse('2027-01-01T00:10:00-03:00')), 'hoje às 00:10');
  });
});

describe('melhor janela do dia', () => {
  const { API, Tempo } = carregar();
  const sun = { sunrise: '2026-12-25T05:17', sunset: '2026-12-25T19:10' };
  const dia = (nota, extra = {}) => Array.from({ length: 24 }, (_, i) => ({
    time: Tempo.text(Tempo.ms('2026-12-25') + i * H), rating: nota(i), surf: 1, wave_height: 1, wind_speed_10m: 10, ...(extra[i] || {}),
  }));
  const janela = (hs, agora = 0) => {
    const w = API.bestWindow(hs, sun, agora && Date.parse(`2026-12-25T${agora}:00-03:00`));
    return w && [w.from.slice(11), w.to.slice(11)];
  };

  test('escolhe as três horas mais favoráveis', () => {
    assert.deepEqual(janela(dia(i => i >= 9 && i <= 11 ? 4 : 1)), ['09:00', '12:00']);
  });
  test('ignora a madrugada e a noite', () => {
    assert.deepEqual(janela(dia(i => i < 5 || i >= 19 ? 5 : 1)), ['06:00', '09:00']);
  });
  test('não oferece horas que já passaram', () => {
    assert.deepEqual(janela(dia(i => 20 - i), '13:30'), ['13:00', '16:00']);
  });
  test('encolhe no fim da tarde e acaba com a luz', () => {
    assert.deepEqual(janela(dia(() => 2), '17:20'), ['17:00', '19:00']);
    assert.deepEqual(janela(dia(() => 2), '18:59'), ['18:00', '19:00']);
    assert.equal(janela(dia(() => 2), '19:00'), null);
  });
  test('mar flat não tem janela', () => assert.equal(janela(dia(() => 0)), null));
  test('hora sem vento previsto não entra, nem a janela passa por cima dela', () => {
    const hs = dia(i => i >= 9 && i <= 11 ? 4 : 1, { 10: { wind_speed_10m: null } });
    const w = API.bestWindow(hs, sun, 0);
    assert.ok(!w.hours, 'não expõe a lista interna');
    assert.deepEqual([w.from.slice(11), w.to.slice(11)], ['07:00', '10:00']);
  });
});

describe('falhas da API e cache', () => {
  const erro = async (fetch, opts) => {
    const { API } = carregar({ agora: AGORA, fetch, ...opts });
    try { await API.fetchForecast(); } catch (e) { return { e, texto: API.errorText(e) }; }
    assert.fail('deveria falhar');
  };

  test('pede um dia antes e um depois do período exibido, no fuso de Brasília', async () => {
    const r = respostas();
    await previsao({ fetch: r.fetch });
    assert.equal(r.chamadas.length, 2);
    for (const u of r.chamadas) {
      const p = new URL(u).searchParams;
      assert.deepEqual([p.get('timezone'), p.get('past_days'), p.get('forecast_days')], ['America/Sao_Paulo', '1', '8']);
      assert.equal(p.has('apikey'), false);
    }
  });

  test('a previsão guardada é igual à obtida e envelhece', async () => {
    const { API, data, relogio } = await previsao();
    assert.deepEqual(limpo(API.cachedForecast()), limpo(data));
    assert.ok(API.isFresh(data.fetchedAt));
    relogio.agora += 31 * 60000;
    assert.ok(!API.isFresh(data.fetchedAt));
    assert.ok(API.cachedForecast(), 'velha, mas ainda serve');
    relogio.agora = Date.parse('2027-01-01T23:59:00-03:00');
    assert.ok(API.cachedForecast());
    relogio.agora = Date.parse('2027-01-02T00:00:00-03:00');
    assert.equal(API.cachedForecast(), null, 'não cobre mais a hora atual');
  });

  test('previsão de antes da meia-noite deixa de ser recente', () => {
    const { API } = carregar();
    assert.ok(!API.isFresh(Date.parse('2026-12-25T23:50:00-03:00'), Date.parse('2026-12-26T00:05:00-03:00')));
  });

  test('cache corrompido ou de outra versão é ignorado', () => {
    for (const v of ['{', 'null', '{"t":1}', '{"t":1,"v":{"marine":[],"weather":[]}}']) {
      assert.equal(carregar({ agora: AGORA, storage: new Map([['pw:v5:forecast', v]]) }).API.cachedForecast(), null);
    }
  });

  test('gravar limpa versões antigas e preserva as favoritas', async () => {
    const storage = new Map([['pw:v4:all', 'x'], ['pw:v3:grid', 'x'], ['passoka-favs', '["mole"]']]);
    await previsao({ storage });
    assert.deepEqual([...storage.keys()].sort(), ['passoka-favs', 'pw:v5:forecast']);
  });

  test('uma falha passageira é repetida', async () => {
    const r = respostas(); let n = 0;
    await previsao({ fetch: async u => { if (n++ < 2) throw new TypeError('Failed to fetch'); return r.fetch(u); } });
  });

  test('cada falha tem mensagem própria, sem repetir pedidos inúteis', async () => {
    let n = 0;
    const http = status => async () => { n++; return { ok: false, status, text: async () => '' }; };
    assert.match((await erro(http(503))).texto, /com problemas/);
    n = 0;
    assert.match((await erro(http(429))).texto, /consultas demais/);
    assert.equal(n, 2, 'uma chamada por endereço');
    assert.match((await erro(async () => { throw new TypeError('x'); })).texto, /conectar/);
    assert.match((await erro(http(503), { online: false })).texto, /sem internet/);
    assert.match((await erro(async () => ({ ok: true, status: 200, text: async () => '[]' }))).texto, /esperada/);
    assert.match((await erro(async () => ({ ok: true, status: 200, text: async () => '<html>' }))).texto, /com problemas/);
  });

  test('uma resposta que não chega é interrompida', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pendura = (_, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason)));
    const p = erro(pendura);
    t.mock.timers.tick(20000);
    assert.match((await p).texto, /demorou demais/);
  });

  test('uma falha não apaga a previsão guardada', async () => {
    const storage = new Map();
    await previsao({ storage });
    const { API } = carregar({ agora: AGORA, storage, fetch: async () => { throw new TypeError('x'); } });
    await assert.rejects(API.fetchForecast());
    assert.ok(API.cachedForecast());
  });
});
