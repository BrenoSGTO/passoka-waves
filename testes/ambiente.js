// Carrega os scripts do site fora do navegador, com relógio, rede e localStorage controlados.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const raiz = path.join(__dirname, '..');
const PRAIAS = ['brava', 'joaquina', 'naufragados'];
const dado = nome => JSON.parse(fs.readFileSync(path.join(__dirname, 'dados', nome + '.json'), 'utf8'));

function carregar({ agora, fetch, storage = new Map(), online = true, todas = false } = {}) {
  const relogio = { agora: agora == null ? null : Date.parse(agora) };
  class Data extends Date {
    constructor(...a) { if (a.length || relogio.agora == null) super(...a); else super(relogio.agora); }
    static now() { return relogio.agora ?? Date.now(); }
  }
  // Proxy para que Object.keys(localStorage) funcione como no navegador
  const metodos = {
    getItem: k => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: k => { storage.delete(k); },
  };
  const localStorage = new Proxy(metodos, {
    ownKeys: () => [...storage.keys()],
    getOwnPropertyDescriptor: (_, k) => storage.has(k) ? { value: storage.get(k), enumerable: true, configurable: true } : undefined,
  });
  const ctx = vm.createContext({
    Date: Data, fetch, localStorage, navigator: { onLine: online }, URLSearchParams, AbortController, clearTimeout, console,
    setTimeout: (f, t) => setTimeout(f, t >= 10000 ? t : 0), // sem esperar entre as tentativas
  });
  ctx.window = ctx;
  for (const f of ['time', 'beaches', 'api']) vm.runInContext(fs.readFileSync(path.join(raiz, 'js', f + '.js'), 'utf8'), ctx, { filename: f + '.js' });
  if (!todas) ctx.BEACHES = ctx.BEACHES.filter(b => PRAIAS.includes(b.id));
  return { API: ctx.API, Tempo: ctx.Tempo, BEACHES: ctx.BEACHES, storage, relogio };
}

// fetch de mentira com as respostas gravadas
const respostas = () => {
  const chamadas = [];
  const fetch = async url => {
    chamadas.push(url);
    return { ok: true, status: 200, text: async () => JSON.stringify(dado(url.includes('marine-api') ? 'marine' : 'weather')) };
  };
  return { fetch, chamadas };
};

module.exports = { carregar, respostas, dado, PRAIAS };
