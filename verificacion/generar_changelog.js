'use strict';
// verificacion/generar_changelog.js — Escribe CHANGELOG.md con los textos de public/js/changelog.js.
//
//   node verificacion/generar_changelog.js
//
// La ventana "Novedades" y CHANGELOG.md llevan las MISMAS versiones, los mismos textos y el mismo orden:
// los textos se escriben una sola vez, en public/js/changelog.js, y este script hace la copia legible en
// GitHub. El detector F39 se pone rojo si los dos dejan de coincidir.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// changelog.js es un script clasico (sin exports): se ejecuta aislado y se devuelve su unica constante.
function leerNovedades(raiz) {
  const src = fs.readFileSync(path.join(raiz, 'public', 'js', 'changelog.js'), 'utf8');
  return new vm.Script(src + '\n;CHANGELOG', { filename: 'changelog.js' }).runInNewContext({}, { timeout: 5000 });
}

function textoChangelog(cl) {
  const lineas = ['# Novedades de Control TC', '',
    'Los cambios de cada versión, de la más nueva a la primera. Son los mismos textos de la ventana «Novedades» de la app.', ''];
  for (const version of Object.keys(cl)) {
    lineas.push('## ' + version, '');
    for (const [titulo, ...parrafos] of cl[version]) {
      lineas.push('### ' + titulo, '');
      for (const p of parrafos) lineas.push(p, '');
    }
  }
  return lineas.join('\n').trimEnd() + '\n';
}

module.exports = { leerNovedades, textoChangelog };

if (require.main === module) {
  const raiz = path.join(__dirname, '..');
  const cl = leerNovedades(raiz);
  fs.writeFileSync(path.join(raiz, 'CHANGELOG.md'), textoChangelog(cl), 'utf8');
  console.log('CHANGELOG.md: ' + Object.keys(cl).length + ' versiones');
}
