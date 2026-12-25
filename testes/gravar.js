// Regrava as respostas da Open-Meteo usadas nos testes: node testes/gravar.js
// Só três praias (norte, leste e sul), com as mesmas URLs que o site usa.
// Depois de regravar, confira e atualize os valores esperados em api.test.js.
const fs = require('fs');
const path = require('path');
const { carregar } = require('./ambiente');

(async () => {
  const { API, BEACHES } = carregar();
  const urls = API.forecastUrls(BEACHES);
  for (const nome of ['marine', 'weather']) {
    const r = await fetch(urls[nome]);
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
    fs.writeFileSync(path.join(__dirname, 'dados', nome + '.json'), JSON.stringify(await r.json()) + '\n');
  }
})();
