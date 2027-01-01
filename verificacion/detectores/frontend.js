'use strict';
// verificacion/detectores/frontend.js — F1..F8
//
// El frontend son archivos clasicos sin build, sin JSX y sin modulos ES, que comparten un unico
// ambito global. Se verifica con angulos distintos porque cada uno se queda ciego de una forma:
//   F1 parsea cada pieza por separado  -> no ve colisiones entre piezas.
//   F2 parsea la concatenacion         -> ve las colisiones, no ve el orden de evaluacion.
//   F3 EJECUTA la carga con dobles     -> ve el orden y la TDZ, no ve si falta un simbolo.
//   F4 pregunta por cada identificador -> ve los simbolos, no ve su tamano.
//   F5 mide el tamano de cada simbolo  -> mata el stub vacio que satisface a los otros cuatro.
//   F6 busca simbolos de MAS           -> caza el duplicado que F4/F5 no pueden ver.
//   F7 DIBUJA el panel de IA           -> ejecuta el render, no solo la carga.
//   F8 DIBUJA la vista principal       -> lo mismo para la tabla de Compras/Diferidas y las cards,
//                                         que es donde se colaron los defectos de v6.0.0 y v6.1.0.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { leer, analizarIndexHtml, resultado, conApp, pedir } = require('../lib');
const B = require('../linea_base');
// "Hoy" del backend en la suite: run.js CONGELA hoyLocal() en B.FECHA_CONGELADA antes de cargar nada.
// Lo usan F10 y F28 por el candado de v7.0.1 (un mes sin cortar no se salda). Esa fecha es pasada, asi
// que el frontend (que usa el reloj real) tambien lo ve como un mes ya cortado.
const hoyLocalISO = () => B.FECHA_CONGELADA;
const SEMBRAR_CORTE = "INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?,?,?) ON CONFLICT(tarjeta_id, ciclo) DO UPDATE SET fecha_corte=excluded.fecha_corte";

const INDEX = (raiz) => path.join(raiz, 'public', 'index.html');

// Aplica una sustitucion en la pieza que REALMENTE contiene la aguja (index.html o cualquier
// public/js/*.js). Devuelve false si no la encuentra en ninguna, para que el control negativo
// falle ruidosamente en vez de mutar la nada.
function mutarEnAlgunaPieza(raiz, aguja, reemplazo) {
  const candidatos = [INDEX(raiz)];
  const dirJs = path.join(raiz, 'public', 'js');
  if (fs.existsSync(dirJs)) {
    for (const f of fs.readdirSync(dirJs)) if (f.endsWith('.js')) candidatos.push(path.join(dirJs, f));
  }
  for (const p of candidatos) {
    const src = leer(p);
    if (src.indexOf(aguja) !== -1) { fs.writeFileSync(p, src.replace(aguja, reemplazo), 'utf8'); return true; }
  }
  return false;
}

// Devuelve la ruta de la pieza que contiene la aguja, o null. Las mutaciones lo usan para no
// quedarse ancladas al archivo donde un simbolo vivia AYER.
function piezaQueContiene(raiz, aguja) {
  const candidatos = [INDEX(raiz)];
  const dirJs = path.join(raiz, 'public', 'js');
  if (fs.existsSync(dirJs)) {
    for (const f of fs.readdirSync(dirJs)) if (f.endsWith('.js')) candidatos.push(path.join(dirJs, f));
  }
  for (const p of candidatos) if (leer(p).indexOf(aguja) !== -1) return p;
  return null;
}

// Junta las piezas de JavaScript EN EL ORDEN EN QUE EL NAVEGADOR LAS EJECUTA.
// Es el orden de las etiquetas en el documento: los <script> clasicos son bloqueantes y
// secuenciales, asi que ese orden es el contrato real.
function piezasEnOrden(raiz) {
  const info = analizarIndexHtml(INDEX(raiz));
  const piezas = [];
  const publico = path.join(raiz, 'public');
  for (const t of info.tags) {
    if (t.src && /^https?:\/\//i.test(t.src)) continue;      // CDN: no es codigo nuestro
    if (t.src && /^vendor\//i.test(t.src)) continue;          // terceros incluidos en la app: tampoco (los vigila F17)
    if (t.src) {
      const p = path.join(publico, t.src.replace(/^\//, ''));
      // Un <script src> declarado pero inexistente es un FALLO, jamas un "no habia nada que mirar".
      if (!fs.existsSync(p)) { piezas.push({ nombre: t.src, fuente: null, falta: true }); continue; }
      piezas.push({ nombre: t.src, fuente: leer(p), ruta: p });
    } else if (info.inline) {
      piezas.push({ nombre: '<inline>', fuente: info.inline });
    }
  }
  return { info, piezas };
}

function volumen(piezas) {
  let bytes = 0, lineas = 0;
  for (const p of piezas) {
    if (!p.fuente) continue;
    bytes += Buffer.byteLength(p.fuente, 'utf8');
    lineas += p.fuente.split('\n').length;
  }
  return { bytes, lineas };
}

// ─── F1: sintaxis, descubriendo las entradas ────────────────────────────────
const F1 = {
  id: 'F1',
  nombre: 'Sintaxis del frontend (descubre sus entradas, no las asume)',
  medir(raiz) {
    const notas = [];
    let piezas, info;
    try { ({ piezas, info } = piezasEnOrden(raiz)); }
    catch (e) { return resultado(false, {}, ['FALLO leyendo index.html: ' + e.message]); }

    const faltantes = piezas.filter(p => p.falta);
    for (const f of faltantes) notas.push('FALLO: <script src="' + f.nombre + '"> declarado pero el archivo NO existe');

    let okSintaxis = true;
    for (const p of piezas) {
      if (!p.fuente) continue;
      try { new vm.Script(p.fuente, { filename: p.nombre }); }
      catch (e) { okSintaxis = false; notas.push('FALLO de sintaxis en ' + p.nombre + ': ' + e.message); }
    }

    const v = volumen(piezas);
    // EL PISO ES EL CORAZON DE ESTE DETECTOR. Sin el, cuando el codigo se mude a archivos
    // externos este mismo detector encontraria el par <script></script> con el bootstrap dentro
    // (~60 bytes), imprimiria "1 pieza validada, OK" y saldria con exito habiendo dejado de mirar
    // el 99,99% del codigo. No se dispararia ni siquiera una heuristica de "cero piezas".
    const cumpleBytes = v.bytes >= B.PISO_FRONTEND_BYTES;
    const cumpleLineas = v.lineas >= B.PISO_FRONTEND_LINEAS;
    if (!cumpleBytes) notas.push('FALLO: solo se validaron ' + v.bytes + ' bytes, por debajo del piso ' + B.PISO_FRONTEND_BYTES + ' -> el detector se quedo ciego');
    if (!cumpleLineas) notas.push('FALLO: solo se validaron ' + v.lineas + ' lineas, piso ' + B.PISO_FRONTEND_LINEAS);

    return resultado(okSintaxis && !faltantes.length && cumpleBytes && cumpleLineas,
      { piezas: piezas.length, locales: info.locales.length, cdn: info.cdn.length, bytes: v.bytes, lineas: v.lineas }, notas);
  },
  defecto: 'se borran las etiquetas <script src> y el inline queda solo con el bootstrap (el detector deja de ver el codigo)',
  mutar(raiz) {
    const p = INDEX(raiz);
    let html = leer(p);
    // Se quitan PRIMERO las etiquetas de los modulos externos. Sin este paso, la mutacion original
    // -reducir el inline al bootstrap- se convierte en un NO-OP en cuanto el refactor deja el
    // inline con solo el bootstrap: el arbol "defectuoso" sale identico al bueno y F1 se declara
    // invalido sin que nada este mal. La ceguera que este detector persigue es "dejo de mirar el
    // codigo", y desde la Etapa 2 el codigo vive en los archivos externos.
    const antes = html;
    html = html.replace(/[ \t]*<script src="js\/[^"]+"><\/script>\r?\n?/g, '');
    if (html === antes && /<script src="js\//.test(antes)) {
      throw new Error('la mutacion no pudo quitar las etiquetas <script src>');
    }
    const desde = html.indexOf('<script>');
    const hasta = html.indexOf('</script>', desde);
    html = html.slice(0, desde) + '<script>\nReactDOM.createRoot(document.getElementById("root")).render(e(App));\n' + html.slice(hasta);
    fs.writeFileSync(p, html, 'utf8');
  },
};

// ─── F2: validacion CONCATENADA ─────────────────────────────────────────────
const F2 = {
  id: 'F2',
  nombre: 'Concatenacion en orden de tags (colision de const entre archivos)',
  medir(raiz) {
    const notas = [];
    let piezas;
    try { ({ piezas } = piezasEnOrden(raiz)); }
    catch (e) { return resultado(false, {}, ['FALLO: ' + e.message]); }
    const fuentes = piezas.filter(p => p.fuente);
    if (!fuentes.length) return resultado(false, { piezas: 0 }, ['FALLO: no hay ninguna pieza que concatenar']);

    const texto = fuentes.map(p => p.fuente).join('\n;\n');
    // Varios <script> CLASICOS comparten el mismo ambito lexico global. Si dos archivos declaran
    // `const e`, el segundo lanza SyntaxError y NO EJECUTA NI UNA LINEA: se pierden de golpe todos
    // los componentes de ese archivo, con la app en blanco. Validar archivo por archivo da N/N
    // correcto porque cada uno es impecable en aislamiento; solo la concatenacion lo ve, igual que
    // lo veria el navegador. `e` (React.createElement) tiene ~2.168 usos: es el candidato numero
    // uno a que alguien lo copie en la cabecera de cada archivo nuevo.
    try { new vm.Script(texto, { filename: '<concatenado>' }); }
    catch (e) {
      notas.push('FALLO al concatenar: ' + e.message);
      return resultado(false, { piezas: fuentes.length, bytes: Buffer.byteLength(texto, 'utf8') }, notas);
    }
    return resultado(true, { piezas: fuentes.length, bytes: Buffer.byteLength(texto, 'utf8') }, notas);
  },
  defecto: 'se anade un segundo `const e` al final del script (la redeclaracion que produciria copiar la cabecera en dos archivos)',
  mutar(raiz) {
    const p = INDEX(raiz);
    const html = leer(p);
    const i = html.lastIndexOf('</script>');
    fs.writeFileSync(p, html.slice(0, i) + '\nconst e = 1;\n' + html.slice(i), 'utf8');
  },
};

// ─── Carga real con dobles (compartida por F3 y F4) ─────────────────────────
function cargarFrontend(raiz, opts) {
  const { piezas } = piezasEnOrden(raiz);
  const fuentes = piezas.filter(p => p.fuente);
  if (!fuentes.length) throw new Error('no hay codigo que cargar');
  const texto = fuentes.map(p => p.fuente).join('\n;\n');

  const marcas = { render: 0, createRoot: 0 };
  const hook = () => [undefined, () => {}];
  // `opts.React` deja que F7 monte el MISMO sandbox con hooks que si guardan estado. Sin este
  // parametro habria que copiar aqui abajo la lista entera de globales, y dos sandboxes que se
  // separan sin que nadie lo note es justo lo que este archivo evita en otros sitios.
  const React = (opts && opts.React) || {
    createElement: (t) => ({ __el: t }),
    useState: hook, useEffect: () => {}, useCallback: (f) => f, useRef: () => ({ current: null }),
    useMemo: (f) => (typeof f === 'function' ? f() : undefined), Fragment: 'Fragment',
  };
  const ReactDOM = { createRoot: () => { marcas.createRoot++; return { render: () => { marcas.render++; } }; } };
  // `opts.fetch` deja que F9 ejercite la capa api() con un doble instrumentado. Mismo motivo que
  // opts.React: un sandbox aparte acabaria teniendo su propia lista de globales, y dos listas que
  // se separan sin que nadie lo note es justo lo que este archivo evita.
  const fetchDoble = (opts && opts.fetch) || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
  const almacen = {};
  const localStorage = {
    getItem: (k) => (k in almacen ? almacen[k] : null),
    setItem: (k, v) => { almacen[k] = String(v); },
    removeItem: (k) => { delete almacen[k]; },
  };
  const documento = {
    getElementById: () => ({}), activeElement: null,
    documentElement: { setAttribute: () => {}, getAttribute: () => null },
    addEventListener: () => {}, createElement: () => ({ style: {}, appendChild: () => {} }),
  };
  const ventana = { localStorage, addEventListener: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
  const ctx = vm.createContext({
    React, ReactDOM, document: documento, window: ventana, localStorage,
    fetch: fetchDoble,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    crypto: { randomUUID: () => 'x'.repeat(36) },
    FileReader: function () {}, URL, Intl, JSON, Math, Date, Promise, Object, Array, String, Number,
    parseFloat, parseInt, isNaN, encodeURIComponent, Boolean, RegExp, Error, Map, Set,
  });
  ctx.globalThis = ctx;
  new vm.Script(texto, { filename: '<carga>' }).runInContext(ctx, { timeout: 20000 });
  return { ctx, marcas, texto };
}

// ─── F3: ejecucion de la carga ──────────────────────────────────────────────
const F3 = {
  id: 'F3',
  nombre: 'Ejecucion de la carga con dobles (orden entre archivos y TDZ)',
  medir(raiz) {
    const notas = [];
    let r;
    // Esto ejercita lo UNICO que corre en tiempo de carga: el alias `e`, la destructuracion de
    // hooks, los dos Object.freeze y -sobre todo- BANCOS_PRESETS, que LEE DEFAULT_BANCO_URLS y
    // DEFAULT_BANCO_COLORS al construirse. Es la unica dependencia const->const de todo el
    // monolito: si el reparto deja BANCOS_PRESETS en un archivo que carga antes, salta un
    // ReferenceError por TDZ y la app no monta. Ni vm.Script (que solo parsea) ni node --check
    // pueden verlo, y un smoke HTTP tampoco.
    try { r = cargarFrontend(raiz); }
    catch (e) { return resultado(false, {}, ['FALLO ejecutando la carga: ' + e.message]); }
    if (r.marcas.createRoot !== 1) notas.push('FALLO: createRoot se llamo ' + r.marcas.createRoot + ' veces (esperado 1)');
    if (r.marcas.render !== 1) notas.push('FALLO: render se llamo ' + r.marcas.render + ' veces (esperado 1) -> el bootstrap no llego a montar');
    return resultado(r.marcas.render === 1 && r.marcas.createRoot === 1,
      { createRoot: r.marcas.createRoot, render: r.marcas.render }, notas);
  },
  defecto: 'BANCOS_PRESETS se mueve ANTES de los dos Object.freeze que lee (rompe el unico orden de carga obligatorio)',
  mutar(raiz) {
    // Se localiza la pieza que contiene BANCOS_PRESETS en vez de asumir index.html: es el simbolo
    // que sostiene la UNICA dependencia de tiempo de carga del frontend, y el refactor lo mueve.
    // Si no se encuentra, se LANZA: mutar la nada daria un falso "no detectado" que parece culpa
    // del detector cuando en realidad el control negativo no llego a ejecutarse.
    const p = piezaQueContiene(raiz, 'const BANCOS_PRESETS');
    if (!p) throw new Error('no se encontro BANCOS_PRESETS en ninguna pieza');
    let src = leer(p);
    const iPres = src.indexOf('const BANCOS_PRESETS');
    const fin = src.indexOf('\n];', iPres) + 3;
    const bloque = src.slice(iPres, fin);
    src = src.slice(0, iPres) + src.slice(fin);
    const iUrls = src.indexOf('const DEFAULT_BANCO_URLS');
    if (iUrls === -1) {
      throw new Error('DEFAULT_BANCO_URLS no vive en la misma pieza que BANCOS_PRESETS: el orden de carga ENTRE archivos ya no lo cubre este control');
    }
    fs.writeFileSync(p, src.slice(0, iUrls) + bloque + '\n' + src.slice(iUrls), 'utf8');
  },
};

// ─── F4: manifiesto de simbolos ─────────────────────────────────────────────
const RUTA_SIMBOLOS = path.join(__dirname, '..', 'simbolos_base.json');

const F4 = {
  id: 'F4',
  // El rotulo decia "(68 exactos)" mientras la unica comparacion numerica era contra 67, y esa
  // yuxtaposicion con "vistos=67 esperados=67" hacia parecer inconsistente una salida correcta.
  nombre: 'Manifiesto de simbolos por identificador (68 + el bootstrap, que cubre F3)',
  medir(raiz) {
    const notas = [];
    // Un archivo de la suite AUSENTE es un FALLO, jamas un exito por omision.
    if (!fs.existsSync(RUTA_SIMBOLOS)) {
      return resultado(false, {}, ['FALLO: falta ' + path.basename(RUTA_SIMBOLOS) + ' (sin manifiesto no hay nada que comprobar)']);
    }
    const base = JSON.parse(leer(RUTA_SIMBOLOS));
    let r;
    try { r = cargarFrontend(raiz); }
    catch (e) { return resultado(false, {}, ['FALLO cargando: ' + e.message]); }

    // CLAVE: se evalua el IDENTIFICADOR, no se enumera el global. Los 12 const y el let de nivel
    // superior viven en el global lexical environment y NO aparecen como propiedades del objeto
    // global; un detector basado en Object.keys(contexto) no veria ninguno de los 13, y en cuanto
    // el refactor envolviera algo en una IIFE perderia tambien los 54 declarados con function,
    // sin un solo error. Evaluar `typeof <nombre>` si los ve.
    // La destructuracion `const { useState, ... } = React` no es un identificador evaluable: se
    // comprueban los seis hooks que introduce, que es lo que de verdad tiene que existir.
    const HOOKS = ['useState', 'useEffect', 'useCallback', 'useRef', 'useMemo', 'Fragment'];
    const faltan = [];
    for (const s of base.simbolos) {
      if (s.tipo === 'bootstrap') continue;
      const nombres = (s.tipo === 'destructuring') ? HOOKS : [s.nombre];
      for (const n of nombres) {
        let t;
        try { t = vm.runInContext('typeof ' + n, r.ctx); } catch (e) { t = 'error'; }
        if (t === 'undefined' || t === 'error') faltan.push(n);
      }
    }
    const vistos = base.simbolos.filter(s => s.tipo !== 'bootstrap').length - faltan.length;
    const esperados = B.EXACTO_SIMBOLOS - 1; // el bootstrap es una sentencia, no un identificador
    if (faltan.length) notas.push('FALLO: no se encontraron ' + faltan.length + ' simbolos: ' + faltan.slice(0, 8).join(', ') + (faltan.length > 8 ? '...' : ''));
    if (vistos !== esperados) notas.push('FALLO: ESPERADO ' + esperados + ' simbolos, vistos ' + vistos);
    return resultado(faltan.length === 0 && vistos === esperados, { vistos, esperados, faltan: faltan.length }, notas);
  },
  defecto: 'se renombra la declaracion de fmtUsd alli donde viva (un simbolo desaparece sin error de sintaxis)',
  mutar(raiz) {
    // La mutacion busca su objetivo en TODAS las piezas, no solo en index.html. Anclarla al archivo
    // donde el simbolo vivia ayer es la forma de que deje de aplicarse en silencio en cuanto el
    // refactor lo mueva: paso con este mismo detector al sacar fmtUsd a public/js/formato.js — la
    // sustitucion no encontraba nada, el arbol "defectuoso" era identico al bueno y F4 se declaraba
    // invalido sin que nada estuviera mal en el codigo.
    if (!mutarEnAlgunaPieza(raiz, 'function fmtUsd(', 'function fmtUsd_RENOMBRADA_POR_LA_MUTACION(')) {
      throw new Error('no se encontro fmtUsd en ninguna pieza: la mutacion no se pudo aplicar');
    }
  },
};

// ─── F5: piso de VOLUMEN por simbolo ────────────────────────────────────────
// Escanea las declaraciones de nivel superior y mide cuanto ocupa cada una.
function medirSimbolos(fuente) {
  const lineas = fuente.split('\n');
  const re = /^(const|let|var|class|function|async function)\s+([A-Za-z_$][\w$]*)/;
  const reDestr = /^const\s*\{/;
  const marcas = [];
  for (let i = 0; i < lineas.length; i++) {
    const m = lineas[i].match(re);
    if (m) { marcas.push({ nombre: m[2], tipo: m[1], desde: i }); continue; }
    if (reDestr.test(lineas[i])) marcas.push({ nombre: '{hooks}', tipo: 'destructuring', desde: i });
  }
  const out = [];
  for (let k = 0; k < marcas.length; k++) {
    let hasta = (k + 1 < marcas.length ? marcas[k + 1].desde : lineas.length) - 1;
    // ENDURECIMIENTO PREVENTIVO (auditoria previa a la Etapa 1 del refactor).
    // La medida ingenua "desde la declaracion hasta la siguiente menos uno" incluye las lineas en
    // blanco y los comentarios que preceden al simbolo SIGUIENTE, asi que el tamano de un simbolo
    // depende de lo que venga detras. En cuanto el refactor mueve un simbolo a otro archivo, el
    // que quedaba justo antes ABSORBE su hueco y F5 da un rojo que no corresponde a ningun cambio
    // de codigo — un falso positivo que empuja a relajar la tolerancia, que es justo como se
    // pierde el detector. Recortando hacia atras las lineas en blanco y de comentario, la medida
    // pasa a depender solo del propio simbolo y sobrevive a que se le mueva de archivo.
    // Ejemplo medido: bandaToleranciaCop daba 7 lineas porque se llevaba el comentario de
    // CHANGELOG; con el recorte da 5, y sigue dando 5 despues de sacar CHANGELOG del archivo.
    while (hasta > marcas[k].desde) {
      const t = (lineas[hasta] || '').trim();
      if (t === '' || t.indexOf('//') === 0) hasta--;
      else break;
    }
    // SEGUNDO ENDURECIMIENTO: buscar el CIERRE REAL del simbolo, no fiarse de lo que venga detras.
    // El recorte de arriba solo quita blancos y comentarios, asi que cualquier codigo de nivel
    // superior que NO sea una declaracion queda absorbido por el simbolo anterior. En este frontend
    // hay exactamente uno: el bootstrap ReactDOM.createRoot(...).render(e(App)), que se contabilizaba
    // dentro de App (410 lineas en vez de 407). Al mover App a su archivo el bootstrap se queda en
    // index.html y F5 canta un cambio de tamano que no corresponde a ninguna modificacion de codigo.
    // Con el cierre real -la primera llave o corchete en columna 0 despues de la declaracion- la
    // medida deja de depender del entorno del simbolo.
    const decl = (lineas[marcas[k].desde] || '').trim();
    if (/[};]$/.test(decl)) {
      hasta = marcas[k].desde;                       // declaracion de una sola linea
    } else {
      for (let j = marcas[k].desde + 1; j <= hasta; j++) {
        if (/^[}\]]/.test(lineas[j] || '')) { hasta = j; break; }
      }
    }
    out.push({ nombre: marcas[k].nombre, tipo: marcas[k].tipo, lineas: hasta - marcas[k].desde + 1 });
  }
  return out;
}

const F5 = {
  id: 'F5',
  nombre: 'Piso de VOLUMEN por simbolo (mata el stub vacio)',
  medir(raiz) {
    const notas = [];
    if (!fs.existsSync(RUTA_SIMBOLOS)) return resultado(false, {}, ['FALLO: falta simbolos_base.json']);
    const base = JSON.parse(leer(RUTA_SIMBOLOS));
    const { piezas } = piezasEnOrden(raiz);
    // Se miden todas las piezas juntas: tras el refactor cada simbolo vivira en su archivo, y lo
    // que importa es que su TAMANO no haya cambiado, no donde este.
    const actuales = {};
    for (const p of piezas) {
      if (!p.fuente) continue;
      for (const s of medirSimbolos(p.fuente)) actuales[s.nombre] = s.lineas;
    }
    // Un piso por UNIDADES (">= N simbolos") se satisface con N stubs de 8 bytes. Este exige que
    // cada simbolo siga pesando lo mismo: un refactor que solo MUEVE lo cumple por definicion;
    // un borrado, un stub o una "mejora" colada de contrabando, no.
    const desviados = [];
    let ausentes = 0;
    for (const s of base.simbolos) {
      if (s.tipo === 'bootstrap' || s.tipo === 'destructuring') continue;
      const act = actuales[s.nombre];
      if (act === undefined) { ausentes++; desviados.push(s.nombre + ': AUSENTE'); continue; }
      const d = Math.abs(act - s.lineas);
      if (d > B.TOLERANCIA_LINEAS_SIMBOLO) desviados.push(s.nombre + ': ' + s.lineas + ' -> ' + act + ' (delta ' + d + ')');
    }
    if (desviados.length) notas.push('FALLO: ' + desviados.length + ' simbolos cambiaron de tamano: ' + desviados.slice(0, 6).join(' | '));
    return resultado(desviados.length === 0,
      { medidos: Object.keys(actuales).length, base: base.simbolos.length, desviados: desviados.length, ausentes }, notas);
  },
  defecto: 'el cuerpo de CardResumen (el simbolo mas grande, ~1.792 lineas) se sustituye por un stub de una linea',
  mutar(raiz) {
    // Se localiza la pieza que contiene el simbolo. Anclarla a index.html tenia un fallo peor que
    // no encontrarlo: con indexOf devolviendo -1, el slice(0,-1)+slice(-1) inyectaba el stub al
    // final del HTML, FUERA de cualquier <script>. El arbol quedaba "mutado" sin que el codigo
    // cambiara, F5 medira lo mismo y el control negativo daba un falso "no detectado".
    const p = piezaQueContiene(raiz, 'function CardResumen(');
    if (!p) throw new Error('no se encontro CardResumen en ninguna pieza');
    const src = leer(p);
    const i = src.indexOf('function CardResumen(');
    const j = src.indexOf('\nfunction ', i + 10);
    const cola = (j === -1) ? '' : src.slice(j);   // es el ultimo simbolo de su archivo
    fs.writeFileSync(p, src.slice(0, i) + 'function CardResumen() { return null; }\n' + cola, 'utf8');
  },
};

// ─── F6: el arbol no tiene simbolos de MAS (sobrantes ni duplicados) ────────
// LA MITAD QUE FALTABA DEL CONTRATO. linea_base.js declara que el conteo de simbolos es EXACTO
// porque "mover codigo no crea ni destruye simbolos de nivel superior", pero F4 y F5 solo
// recorren base -> arbol: comprueban que nada se DESTRUYO. Nadie recorria arbol -> base, asi que
// un simbolo AÑADIDO o DUPLICADO pasaba invisible.
//
// El caso peligroso es el duplicado, porque ningun otro detector puede verlo: en scripts clasicos
// una `function` se puede redeclarar sin error (F2 solo caza la colision de `const`), F1 tiene
// cotas inferiores de volumen, y el mapa de F5 es ultima-escritura-gana, asi que una copia
// colocada en una pieza ANTERIOR a la original queda tapada por el valor de la original. Un
// refactor que copia en vez de mover es exactamente lo que produce ese estado.
const F6 = {
  id: 'F6',
  nombre: 'El arbol no tiene simbolos de MAS (sobrantes ni duplicados)',
  medir(raiz) {
    const notas = [];
    if (!fs.existsSync(RUTA_SIMBOLOS)) return resultado(false, {}, ['FALLO: falta simbolos_base.json']);
    const base = JSON.parse(leer(RUTA_SIMBOLOS));
    const enBase = new Set(base.simbolos.map(s => s.nombre));
    const { piezas } = piezasEnOrden(raiz);

    const primeraVez = {};
    const duplicados = [], sobrantes = [];
    let halladas = 0;
    for (const p of piezas) {
      if (!p.fuente) continue;
      for (const s of medirSimbolos(p.fuente)) {
        halladas++;
        if (primeraVez[s.nombre] !== undefined) {
          duplicados.push(s.nombre + ' (en ' + primeraVez[s.nombre] + ' y en ' + p.nombre + ')');
        } else {
          primeraVez[s.nombre] = p.nombre;
        }
        if (!enBase.has(s.nombre)) sobrantes.push(s.nombre + ' (en ' + p.nombre + ')');
      }
    }

    if (duplicados.length) notas.push('FALLO: ' + duplicados.length + ' simbolos DUPLICADOS entre piezas: ' + duplicados.slice(0, 5).join(' | '));
    if (sobrantes.length) notas.push('FALLO: ' + sobrantes.length + ' simbolos en el arbol que NO estan en el manifiesto: ' + sobrantes.slice(0, 5).join(' | '));
    // EXACTO, no un piso: si aparece una declaracion de nivel superior que la base no conoce, o el
    // refactor la creo (y entonces ya no es "solo movimiento") o el manifiesto se quedo viejo. Las
    // dos cosas tienen que resolverse a mano, nunca en silencio.
    if (halladas !== B.EXACTO_DECLARACIONES) {
      notas.push('FALLO: ESPERADAS ' + B.EXACTO_DECLARACIONES + ' declaraciones de nivel superior, halladas ' + halladas);
    }
    return resultado(duplicados.length === 0 && sobrantes.length === 0 && halladas === B.EXACTO_DECLARACIONES,
      { halladas: halladas, esperadas: B.EXACTO_DECLARACIONES, duplicados: duplicados.length, sobrantes: sobrantes.length }, notas);
  },
  defecto: 'se copia una funcion existente en una pieza ANTERIOR a la original (un refactor que copia en vez de mover): ningun otro detector puede verlo',
  mutar(raiz) {
    // La copia va en la PRIMERA pieza a proposito. Como el mapa de F5 es ultima-escritura-gana, el
    // tamano que acaba comparando es el de la declaracion original -que sigue intacta-, asi que F5
    // no ve nada; F4 tampoco (el identificador existe), ni F2 (redeclarar una function es legal),
    // ni F1 (sus pisos son cotas inferiores). Si la copia se pusiera en una pieza POSTERIOR, F5 la
    // cazaria por el cambio de tamano y este control negativo dejaria de ser especifico de F6.
    const { piezas } = piezasEnOrden(raiz);
    const conRuta = piezas.filter(p => p.fuente && p.ruta);
    if (conRuta.length < 2) throw new Error('hacen falta al menos dos piezas con archivo propio para inyectar el duplicado');
    const primera = conRuta[0];
    // Se duplica un simbolo declarado en una pieza POSTERIOR a la primera, para que la original
    // gane en el mapa de F5 y el defecto quede invisible para todos menos para F6.
    let objetivo = null;
    for (let i = 1; i < conRuta.length && !objetivo; i++) {
      for (const s of medirSimbolos(conRuta[i].fuente)) {
        if (s.tipo === 'function') { objetivo = s.nombre; break; }
      }
    }
    if (!objetivo) throw new Error('no se encontro ninguna funcion en las piezas posteriores para duplicar');
    fs.writeFileSync(primera.ruta,
      leer(primera.ruta) + '\nfunction ' + objetivo + '() { return null; }\n', 'utf8');
  },
};

// ─── Andamiaje de F7: montar el frontend con hooks que SI guardan estado ────
// Reusa el sandbox de cargarFrontend (una sola lista de globales) y solo cambia el objeto React.
// `semilla` permite fijar el valor inicial de un useState por su posicion; `ctx.__hooks` devuelve los
// valores iniciales EN ORDEN DE LLAMADA, que es lo que permite localizar una ranura sin escribir su
// indice a mano y sin quedarse callado si alguien reordena los hooks.
function montarConEstado(raiz, semilla, opts) {
  const store = (semilla || []).slice();
  const orden = [];
  const llamadas = [];
  const efectos = [];
  const refs = [];
  let idx = 0;
  const React = {
    createElement: (t, props, ...hijos) => ({ type: t, props: props || {}, hijos }),
    useState: (init) => {
      const i = idx++;
      // React INVOCA el inicializador lazy (useState(() => ...)) y guarda su RESULTADO. El doble
      // guardaba la funcion tal cual, asi que un estado lazy -como los `splits` de CompraForm-
      // llegaba al render como funcion y reventaba en el primer .map. Es la trampa que ya mordio
      // en v6.1.0: aqui el doble se alinea con React en vez de obligar a esquivarla.
      const valor = typeof init === 'function' ? init() : init;
      orden[i] = valor;
      if (!(i in store) || store[i] === undefined) store[i] = valor;
      // Los setters siguen SIN re-renderizar, pero ahora dejan constancia de con que se les llamo.
      // Eso permite auditar la aritmetica de un onClick que actualiza estado (el "repartir en partes
      // iguales") aplicando su updater al valor actual, sin tener que montar un React de verdad.
      return [store[i], (v) => { llamadas.push({ ranura: i, valor: v }); }];
    },
    // Los efectos NO se ejecutan al montar (igual que antes): se RECOGEN, para que el detector
    // decida cuales corre y cuando. Ejecutarlos aqui dispararia peticiones y setState en todos los
    // detectores que ya usan este sandbox, que es justo lo que no debe cambiar.
    useEffect: (fn, deps) => { efectos.push({ fn: fn, deps: deps }); },
    useCallback: (f) => f,
    // useRef respeta su valor inicial (React lo hace) y ademas queda accesible: el seguro anti-bucle
    // de la cadena USD vive en un ref, y sin poder leerlo no hay forma de comprobar que se armo.
    useRef: (init) => { const r = { current: init === undefined ? null : init }; refs.push(r); return r; },
    // useLayoutEffect NO esta desestructurado en core.js: se usa via React.* (el FLIP del
    // reordenamiento de v6.0.0). Sin el, CardResumen revienta antes de dibujar una sola fila.
    useLayoutEffect: () => {},
    useMemo: (f) => (typeof f === 'function' ? f() : undefined), Fragment: 'Fragment',
  };
  const { ctx } = cargarFrontend(raiz, { React, fetch: opts && opts.fetch });
  ctx.__hooks = orden;
  ctx.__setState = llamadas;
  ctx.__efectos = efectos;
  ctx.__refs = refs;
  return ctx;
}

// Recorrido del arbol de elementos que devuelve el createElement de arriba.
function recorrerArbol(nodo, fn) {
  if (nodo == null || typeof nodo === 'boolean') return;
  if (Array.isArray(nodo)) { for (const n of nodo) recorrerArbol(n, fn); return; }
  if (typeof nodo !== 'object') return;
  fn(nodo);
  if (nodo.hijos) for (const h of nodo.hijos) recorrerArbol(h, fn);
}
function textoDe(nodo) {
  let t = '';
  recorrerArbol(nodo, n => { if (n.hijos) for (const h of n.hijos) if (typeof h === 'string') t += h + ' '; });
  return t;
}
function buscarNodo(arbol, pred) {
  let hallado = null;
  recorrerArbol(arbol, n => { if (!hallado && pred(n)) hallado = n; });
  return hallado;
}
function botonesDe(arbol) {
  const out = [];
  recorrerArbol(arbol, n => {
    if (n.type === 'button') out.push({ texto: textoDe(n).trim(), disabled: !!n.props.disabled, onClick: typeof n.props.onClick === 'function', clase: String(n.props.className || '') });
  });
  return out;
}

// ─── F7: RENDER real del panel de conciliacion IA ───────────────────────────
//
// POR QUE EXISTE: F3 ejercita el TIEMPO DE CARGA (el alias `e`, los Object.freeze, el orden entre
// archivos) y ahi se queda. Nadie DIBUJA un componente. `IaResultado` es la superficie mas compleja
// del frontend -es la que decide que botones se pueden pulsar sobre el dinero del usuario- y un
// identificador mal escrito dentro de su render no revienta hasta que alguien abre el modal en la
// app real: F1 lo ve sintacticamente correcto, F5 no nota el cambio de tamano y F4/F6 solo miran
// declaraciones de nivel superior. Probado con mutacion cruzada: el defecto de aqui abajo deja los
// otros 17 detectores en VERDE.
//
// Los dobles de F3 no sirven para esto: su `useState` devuelve [undefined, noop], asi que el primer
// `aplicadas[i]` del render lanza TypeError sobre undefined. Aqui los hooks tienen ESTADO real,
// indexados por orden de llamada (que es estable por las reglas de React) y con el contenido de cada
// posicion COMPROBADO antes de usarlo: si alguien reordena los useState, el detector lo dice en vez
// de sembrar en la ranura equivocada y medir otra cosa.
//
// v7.0.0 (rediseno aprobado): cada fila lleva UNA accion con el nombre de la operacion (clase
// `ia-accion`), la lista va de mayor a menor impacto ABSOLUTO en el pago minimo y la cifra oficial
// sale de la lista: es el CIERRE de abajo (clase `ia-fijar`). Las garantias son las mismas -el
// mover_ciclo de una compra dividida no se bloquea, el cierre esta bloqueado y SIN onClick mientras
// haya estructurales pendientes, cada estructural tiene su "Descartar"- y se agregan dos: el orden
// por impacto y que resolver la lista DESBLOQUEA el cierre (si no, el candado seria una trampa).
const F7 = {
  id: 'F7',
  nombre: 'Render real del panel de conciliacion IA (ningun otro detector lo dibuja)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let ctx;
    try { ctx = montarConEstado(raiz, []); }
    catch (e) { return resultado(false, {}, ['FALLO cargando el frontend: ' + e.message]); }
    if (typeof ctx.IaResultado !== 'function') {
      return resultado(false, {}, ['FALLO: IaResultado no es alcanzable en el ambito global']);
    }

    // Fixture con las tres formas que conviven en la lista: una accion normal, una sobre compra
    // DIVIDIDA (dos partes del mismo grupo) y la cifra oficial, que es la que la jerarquia bloquea.
    const GRUPO = 'g-test';
    const compras = [
      { id: 501, descripcion: 'COMERCIO A', ciclo: '2026-07', valor_cop: 400000, grupo_id: GRUPO, persona_id: 1, tarjeta_id: 4, fecha: '2026-07-30' },
      { id: 502, descripcion: 'COMERCIO A', ciclo: '2026-07', valor_cop: 265400, grupo_id: GRUPO, persona_id: 2, tarjeta_id: 4, fecha: '2026-07-30' },
      { id: 503, descripcion: 'COMERCIO B', ciclo: '2026-07', valor_cop: 37600, grupo_id: null, persona_id: null, tarjeta_id: 4, fecha: '2026-07-26' },
    ];
    const resultadoIa = {
      conciliacion_pago_minimo: { pago_minimo_extracto: 3412650, pago_minimo_app: 4096900, diferencia: 684250, explicacion: ['linea de prueba'] },
      pagos_detectados: [],
      discrepancias: [
        { tipo: 'otro', severidad: 'media', descripcion: 'parte de compra dividida', valor_extracto: 0, valor_app: 400000, impacto_pago_minimo: -400000,
          accion_sugerida: { operacion: 'mover_ciclo', parametros: { compra_id: 501, ciclo: '2026-08' } } },
        { tipo: 'monto_erroneo', severidad: 'alta', descripcion: 'valor distinto', valor_extracto: 37650, valor_app: 37600, impacto_pago_minimo: 500000,
          accion_sugerida: { operacion: 'editar_valor', parametros: { compra_id: 503, valor_cop: 37650 } } },
        { tipo: 'pago_minimo_oficial', severidad: 'media', descripcion: 'cifra del extracto', valor_extracto: 3412650, valor_app: 4096900,
          accion_sugerida: { operacion: 'fijar_pago_minimo_oficial', parametros: { pago_minimo: 3412650, ciclo: '2026-07' } } },
      ],
    };
    const props = { resultado: resultadoIa, isMock: false, tarjetaId: 4, ciclo: '2026-07',
      onAplicada: () => {}, onReanalizar: () => {}, reanalizando: false };

    // ── a) lista de discrepancias, con la tabla de compras ya cargada ────────
    let arbol;
    const semilla = [];
    try {
      const sonda = montarConEstado(raiz, []);
      const orden = sonda.__hooks;                       // valores iniciales, en orden de llamada
      sonda.IaResultado(props);
      const iCompras = orden.findIndex(v => Array.isArray(v));
      if (iCompras < 0) {
        return resultado(false, {}, ['FALLO: ningun useState de IaResultado arranca con un array -> ' +
          'la lista de compras ya no se guarda asi y este detector estaria sembrando en la ranura equivocada']);
      }
      semilla[iCompras] = compras;
      cifras.ranuraCompras = iCompras;
    } catch (e) {
      return resultado(false, {}, ['FALLO sondeando el orden de los hooks: ' + e.message]);
    }
    try {
      const c2 = montarConEstado(raiz, semilla);
      arbol = c2.IaResultado(props);
    } catch (e) {
      return resultado(false, cifras, ['FALLO renderizando IaResultado: ' + e.message]);
    }
    if (!arbol || arbol.type !== 'div') notas.push('FALLO: el render no devolvio un elemento');

    const bts = botonesDe(arbol);
    const acciones = bts.filter(b => /\bia-accion\b/.test(b.clase));
    const fijar = bts.filter(b => /\bia-fijar\b/.test(b.clase));
    cifras.botones = bts.length;
    cifras.acciones = acciones.length;
    if (acciones.length !== 2) notas.push('FALLO: se esperaban 2 acciones en la lista (una por discrepancia que no es la cifra oficial), hay ' + acciones.length);
    if (acciones.length === 2) {
      // Impacto ABSOLUTO: el editar_valor (+500.000) va antes que el mover_ciclo (-400.000).
      cifras.orden = acciones.map(a => a.texto).join(' > ');
      if (acciones[0].texto !== 'Editar valor' || acciones[1].texto !== 'Mover de ciclo') notas.push('FALLO: la lista no va de mayor a menor impacto absoluto en el pago minimo: ' + cifras.orden);
      const mover = acciones.find(a => a.texto === 'Mover de ciclo');
      if (mover && mover.disabled) notas.push('FALLO: el mover_ciclo de una compra dividida quedo deshabilitado');
    }
    // La cifra oficial es el CIERRE y tiene que estar BLOQUEADA mientras haya estructurales sin
    // resolver: es el candado que evita sellar el mes sobre una lista de compras incompleta.
    if (fijar.length !== 1) notas.push('FALLO: se esperaba 1 boton de cierre para fijar la cifra del extracto, hay ' + fijar.length);
    else {
      if (!fijar[0].disabled) notas.push('FALLO: "fijar cifra oficial" NO esta bloqueado habiendo cambios estructurales pendientes');
      if (fijar[0].onClick) notas.push('FALLO: el boton bloqueado conserva onClick -> se puede disparar igual');
    }
    const desc = bts.filter(b => b.texto === 'Descartar').length;
    cifras.descartar = desc;
    // Invariante del candado: todo lo que bloquea tiene que poder resolverse, o es una trampa.
    if (desc !== 2) notas.push('FALLO: se esperaban 2 botones "Descartar" (uno por estructural pendiente), hay ' + desc);
    // ...y resolverlo DESBLOQUEA: con las dos estructurales descartadas, el cierre se puede pulsar y
    // cada una ofrece "Deshacer" (aplicadas y descartadas son las ranuras 2 y 3, las dos arrancan en {}).
    try {
      const sonda2 = montarConEstado(raiz, []);
      sonda2.IaResultado(props);
      const hk = sonda2.__hooks;
      const objeto = v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
      if (!objeto(hk[2]) || !objeto(hk[3])) {
        notas.push('FALLO de sanidad: las ranuras 2 y 3 de IaResultado ya no son aplicadas/descartadas');
      } else {
        const sR = semilla.slice();
        sR[3] = { 0: true, 1: true };
        const btsR = botonesDe(montarConEstado(raiz, sR).IaResultado(props));
        const fijarR = btsR.filter(b => /\bia-fijar\b/.test(b.clase));
        cifras.trasResolver = fijarR.length ? (fijarR[0].disabled ? 'bloqueado' : 'habilitado') : 'sin cierre';
        if (fijarR.length !== 1 || fijarR[0].disabled || !fijarR[0].onClick) notas.push('FALLO: con la lista resuelta el cierre sigue bloqueado -> el candado es una trampa sin salida');
        if (btsR.filter(b => b.texto === 'Deshacer').length !== 2) notas.push('FALLO: cada descartada debe poder deshacerse desde "Resueltas"');
      }
    } catch (e) {
      notas.push('FALLO renderizando la lista resuelta: ' + e.message);
    }

    // ── b) modal de confirmacion: es donde corre resumenAccion ──────────────
    try {
      const iAccion = 0;   // accionSel es el primer useState del componente
      const s2 = semilla.slice();
      s2[iAccion] = { d: resultadoIa.discrepancias[0], idx: 0 };
      const c3 = montarConEstado(raiz, s2);
      const arbol2 = c3.IaResultado(props);
      const modal = buscarNodo(arbol2, n => n.props && n.props.className === 'ia-confirmar');
      if (!modal) {
        notas.push('FALLO: con accionSel puesto no se renderizo el modal de confirmacion -> resumenAccion no se ejercita');
      } else {
        const t = textoDe(modal);
        cifras.modal = t.length;
        if (t.indexOf('#501') === -1 || t.indexOf('#502') === -1) {
          notas.push('FALLO: el modal de una compra DIVIDIDA no lista sus dos partes (#501 y #502): ' + t.slice(0, 160));
        }
      }
    } catch (e) {
      notas.push('FALLO renderizando el modal de confirmacion: ' + e.message);
    }

    // ── c) el PAYLOAD de la reprogramacion: a QUE endpoint va y con que cuerpo ─────
    // Es el fallo que el PO vio en pantalla el 1-sep-2026. Un plan que YA facturo cuotas no se puede
    // reprogramar regenerandolo desde el origen (/diferidas/:id/reprogramar): eso reescribe las
    // cuotas que el banco ya cobro, y el backend lo rechaza en cuanto una cayo en un mes pagado
    // ("la diferida ya tiene cuotas facturadas en ciclos pagados"). Ese caso es Sellar y Renacer.
    // Y tiene que declarar el ciclo EFECTIVO -el del extracto que se concilia-, porque un extracto
    // llega SIEMPRE despues de su corte: sin declararlo el endpoint sella un mes de mas y corre la
    // compresion al mes siguiente (medido con NETFLIX). Se mide el cuerpo que sale por fetch, no el
    // endpoint invocado a mano: la leccion de F9/F12 es que el camino real es el que falla.
    for (const caso of [
      { etiqueta: 'plan con cuotas ya facturadas', cortes: ['2026-05-30', '2026-06-30', '2026-07-30'], destino: '/compras/601/reprogramar-saldo' },
      { etiqueta: 'plan sin nada facturado', cortes: ['2026-07-30', '2026-08-30'], destino: '/diferidas/71/reprogramar' },
    ]) {
      const enviados = [];
      const espia = (url, opts) => {
        const u = String(url);
        const metodo = (opts && opts.method) || 'GET';
        let cuerpo = null;
        try { cuerpo = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e2) { cuerpo = opts && opts.body; }
        enviados.push({ url: u, metodo: metodo, cuerpo: cuerpo });
        let datos = { ok: true };
        if (metodo === 'GET' && u.indexOf('/compras?') !== -1) {
          datos = [{ id: 601, descripcion: 'NETFLIX', diferida_id: 71, ciclo: '2026-07', tarjeta_id: 4 }];
        } else if (metodo === 'GET' && u.indexOf('/diferidas/71') !== -1) {
          datos = { id: 71, num_cuotas: caso.cortes.length, monto: 46100, compra_id: 601,
            amortizacion: caso.cortes.map((fc, i) => ({ numCuota: i + 1, fechaCorte: fc, cuotaCapital: 46100 / caso.cortes.length })) };
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(datos) });
      };
      const dRepro = { tipo: 'cuota_reprogramada', severidad: 'media', descripcion: 'el banco comprimio la cuota',
        valor_extracto: 23050, valor_app: 15367, compra_id: 601,
        accion_sugerida: { operacion: 'reprogramar_cuotas', parametros: { compra_id: 601, num_cuotas: 3 } } };
      const sC = semilla.slice();
      sC[0] = { d: dRepro, idx: 0 };
      const cC = montarConEstado(raiz, sC, { fetch: espia });
      if (cC.window) cC.window.__addToast = () => {};
      let btnC = null;
      try {
        const arbolC = cC.IaResultado(props);
        btnC = buscarNodo(arbolC, n => n.type === 'button' && /\bia-confirmar-btn\b/.test(n.props.className || ''));
      } catch (e3) {
        notas.push('FALLO [REPRO/' + caso.etiqueta + '] renderizando el modal: ' + e3.message);
        continue;
      }
      if (!btnC || typeof btnC.props.onClick !== 'function') {
        notas.push('FALLO de sanidad [REPRO/' + caso.etiqueta + ']: no se encontro el boton de confirmar del modal (clase ia-confirmar-btn)');
        continue;
      }
      await btnC.props.onClick();
      const post = enviados.filter(x => x.metodo === 'POST')[0];
      if (!post) {
        const dicho = cC.__setState.map(x => x.valor).filter(v => typeof v === 'string' && v.length > 3);
        notas.push('FALLO [REPRO/' + caso.etiqueta + ']: confirmar la reprogramacion no envio ningun POST' +
          (dicho.length ? ' (la vista reporto: ' + dicho[0] + ')' : ''));
        continue;
      }
      if (post.url.indexOf(caso.destino) === -1) {
        notas.push('FALLO [REPRO/' + caso.etiqueta + ']: la reprogramacion fue a ' + post.url + ' y tenia que ir a ' + caso.destino +
          (caso.destino.indexOf('reprogramar-saldo') !== -1
            ? ' -> regenerar el plan desde el origen reescribe cuotas ya facturadas: el backend lo rechaza si alguna cayo en un mes pagado'
            : ' -> sin nada facturado no hay nada que sellar'));
        continue;
      }
      cifras['repro_' + (caso.destino.indexOf('saldo') !== -1 ? 'sellado' : 'plan')] = post.metodo + ' ' + post.url.replace(/^.*\/api/, '/api');
      if (caso.destino.indexOf('reprogramar-saldo') === -1) continue;
      const cu = post.cuerpo || {};
      if (cu.ciclo_efectivo !== props.ciclo) {
        notas.push('FALLO [REPRO/ciclo efectivo]: viaja ciclo_efectivo=' + JSON.stringify(cu.ciclo_efectivo) + ' en vez de ' + props.ciclo +
          ' -> el backend sella un mes de mas y corre la compresion al mes siguiente');
      }
      if (Number(cu.capital_cuota_extracto) !== 23050) {
        notas.push('FALLO [REPRO/capital del extracto]: viaja capital_cuota_extracto=' + JSON.stringify(cu.capital_cuota_extracto) +
          ' en vez de 23050 -> sin esa cifra el backend no puede deducir el plan original del banco y reparte uniforme');
      }
      if (Number(cu.num_cuotas_nuevas) !== 3) {
        notas.push('FALLO [REPRO/total]: viaja num_cuotas_nuevas=' + JSON.stringify(cu.num_cuotas_nuevas) + ' en vez de 3');
      }
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'se rompe un identificador DENTRO del render de IaResultado (un typo que ningun otro detector puede ver)',
  mutar(raiz) {
    // Se busca por CONTENIDO y se LANZA si no aparece: una mutacion que no se aplica daria un falso
    // "no detectado" que parece culpa del detector. Se elige una llamada que ocurre en el camino de
    // render de la lista, no en un manejador de eventos (esos no se ejecutan al dibujar).
    const { piezas } = piezasEnOrden(raiz);
    const pieza = piezas.find(p => p.ruta && p.fuente && p.fuente.indexOf('function IaResultado') !== -1);
    if (!pieza) throw new Error('no se encontro la pieza que declara IaResultado');
    const src = leer(pieza.ruta);
    const aguja = 'fmtOperacion(op)';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro "' + aguja + '" dentro del render de IaResultado');
    fs.writeFileSync(pieza.ruta, src.replace(aguja, 'fmtOperacionQueNoExiste(op)'), 'utf8');
  },
};

// ─── Andamiaje de F8: escenario SEMBRADO para la vista principal ────────────
// Los 33 campos escalares que el render de CardResumen llega a leer de `data`. Se descubrieron
// instrumentando el render con un Proxy, no a ojo. Van a 0 y el caso de prueba sobrescribe solo lo
// que mide: asi el fixture es corto y cada cifra que aparece en un aserto esta puesta a proposito.
const CAMPOS_DATA_F8 = ['comprasCiclo', 'comprasTotalPendientes', 'comprasTotalPendientesUsd', 'cuotasCorte',
  'deudaAvances', 'deudaDiferidas', 'deudaDiferidasUsd', 'deudaPersonal', 'deudaPersonalAvances',
  'deudaPersonalCompras', 'deudaPersonalDiferidas', 'deudaPersonalIntIntl', 'deudaPersonalUsd', 'deudaTotal',
  'deudaTotalEnCop', 'deudaUsd', 'dualExtracto', 'interesesComprasIntl', 'interesesComprasUsd', 'interesesMes',
  'interesesMesAvances', 'interesesMesDiferidas', 'interesesMesDiferidasUsd', 'interesesMesUsd', 'minimoUsd',
  'montoPagadoExtracto', 'pagoMinimo', 'saldoBolsillo', 'saldoBolsilloAbonado', 'saldoBolsilloBruto',
  'saldoBolsilloUsd', 'saldoBolsilloUsdAbonado', 'saldoBolsilloUsdBruto'];

// El escenario NO sale de la BD real, a proposito: asi este detector no caduca cada vez que el
// usuario registra una compra. Mide REGRESIONES DE UI, no el estado de los datos (de eso ya se
// ocupan R4 y R5).
function fixtureDataF8(over) {
  const d = {};
  CAMPOS_DATA_F8.forEach(k => { d[k] = 0; });
  d.extractoCiclo = { estado: 'pendiente', pago_minimo: 3000000, monto_pagado: 0, fecha_pagado: null };
  d.meDeben = { total: 0, totalUsd: 0, detalle: [] };
  d.meDebenCorte = { total: 0, totalUsd: 0, detalle: [] };
  d.proximoCorte = { fecha: '2026-08-30', diasFaltan: 16 };
  d.fechaPago = { fecha: '2026-09-15', diasFaltan: 32, esManual: false };
  d.proximosPagos = [];
  d.extractosVencidos = [];
  // Cifras redondas para que los asertos de las cards sean legibles: 10M sobre un cupo de 40M
  // son 25.0% usado y 30M disponibles.
  d.deudaTotal = 10000000; d.deudaTotalEnCop = 10000000;
  d.pagoMinimo = 3000000;
  // Caso REAL que motivo el rediseno de la card (julio de la Visa): se aparto dinero y ya se abono
  // mas que eso al extracto, asi que el NETO esta saturado en 0. Con el neto como valor principal,
  // la card se quedaba clavada en $0 mientras el usuario seguia apartando.
  d.saldoBolsilloBruto = 412300; d.saldoBolsilloAbonado = 1250000; d.saldoBolsillo = 0;
  return Object.assign(d, over || {});
}
const TARJETA_F8 = { id: 4, nombre: 'Tarjeta F8', dia_corte: 30, banco: 'Bancolombia', franquicia: 'Visa',
  cupo_total: 40000000, ciclo_vigente: '2026-08', ciclo_sugerido: '2026-08', cortes_custom: {} };
// Las cuatro formas que conviven en la tabla de Compras y que se tratan DISTINTO al dibujar.
// Nombres distinguibles entre tablas: la misma cuota se ve en Compras y en Diferidas, y con el
// mismo texto un aserto no podria decir en cual de las dos esta mirando.
const COMPRAS_F8 = [
  { id: 901, fecha: '2026-08-05', descripcion: 'COMPRA NORMAL F8', valor_cop: 120000, estado: 'pendiente', ciclo: '2026-08', notas: null, monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 902, fecha: '2026-08-04', descripcion: 'CUOTA SELLADA COMPRA F8', valor_cop: 11525, estado: 'pendiente', ciclo: '2026-08', notas: 'Cuota 1/3 sellada por reprogramacion de saldo (4->3)', monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 903, fecha: '2026-08-03', descripcion: 'SALDO RENACIDO F8', valor_cop: 34575, estado: 'diferida', ciclo: '2026-08', notas: 'Saldo reprogramado', sin_gracia_cuota1: 1, diferida_id: 801, cuota_num: 1, cuotas_total: 2, monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 904, fecha: '2026-08-02', descripcion: 'COMPRA TERCERO F8', valor_cop: 50000, estado: 'pendiente', ciclo: '2026-08', notas: null, monto_abonado: 0, monto_bolsillo: 0, persona_id: 7, persona_nombre: 'Tercero F8', persona_color: '#ff0000' },
  // ANULADA por el banco: la neutralizacion la deja en 'pagado' con monto_abonado = valor (asi su
  // deuda es CERO en toda consulta sin tocar ninguna), que es exactamente la forma que la tabla
  // interpretaba como "Pagado". El cargo NUNCA entro a la facturacion: no es algo que se pagara.
  { id: 905, fecha: '2026-08-01', descripcion: 'COMPRA ANULADA F8', valor_cop: 790000, estado: 'pagado', ciclo: '2026-08', notas: 'Anulada por el banco (no entro al extracto)', monto_abonado: 790000, monto_bolsillo: 0, persona_id: null, anulada: 1 },
];
const DIFERIDAS_F8 = [
  { id: 801, etiqueta: 'PLAN LIBRE F8', monto: 300000, tasa_mv: 0.02, num_cuotas: 3, fecha_compra: '2026-08-01',
    saldoActual: 200000, cuotaCorte: 100000, cuotasRestantes: 2, ciclos: ['2026-08'], compra_id: 903, grupo_id: null,
    es_de_tercero: false, persona_id: null, monto_bolsillo: 0, bolsillo_por_cuota: {}, bloqueo_banco: null,
    es_usd_pura: false, tiene_abono_parcial: false, tercero_con_reembolso: false, reprog_total: null },
  { id: 802, etiqueta: 'PLAN BLOQUEADO F8', monto: 400000, tasa_mv: 0.018, num_cuotas: 24, fecha_compra: '2025-11-01',
    saldoActual: 250000, cuotaCorte: 16000, cuotasRestantes: 15, ciclos: ['2026-08'], compra_id: null, grupo_id: null,
    es_de_tercero: false, persona_id: null, monto_bolsillo: 0, bolsillo_por_cuota: {},
    bloqueo_banco: 'RappiCard no permite cambiar las cuotas de un extracto ya cerrado (2025-11).',
    es_usd_pura: false, tiene_abono_parcial: false, tercero_con_reembolso: false, reprog_total: null },
  { id: 'sellada-902', _sellada: true, etiqueta: 'CUOTA SELLADA DIF F8', fecha_compra: '2026-08-04', cuotaCorte: 11525,
    saldoActual: 11525, cuotasRestantes: 0, ciclos: ['2026-08'], cuota_num_sellada: 1, reprog_total_sellada: 3,
    estado_sellada: 'pendiente', es_de_tercero: false, persona_id: null, compra_id: 902, valor_cop: 11525,
    interes_sellado: 0, monto_bolsillo: 0, bolsillo_por_cuota: {} },
];

// Dibuja CardResumen con el escenario sembrado. Devuelve { arbol, texto, ranuras } o lanza.
function dibujarCardResumen(raiz, over) {
  const sonda = montarConEstado(raiz, []);
  if (typeof sonda.CardResumen !== 'function') throw new Error('CardResumen no es alcanzable en el ambito global');
  const semilla = [];
  semilla[0] = fixtureDataF8(over && over.data);
  semilla[1] = (over && over.compras) || COMPRAS_F8;
  semilla[6] = (over && over.diferidas) || DIFERIDAS_F8;
  if (over && over.ciclo) semilla[4] = over.ciclo;
  if (over && over.avances) semilla[5] = over.avances;
  if (over && over.selDiferida != null) { semilla[9] = over.selDiferida; semilla[10] = over.detalleDiferida; }
  const c = montarConEstado(raiz, semilla, over && over.fetch ? { fetch: over.fetch } : undefined);
  const arbol = c.CardResumen({ tarjeta: Object.assign({}, TARJETA_F8, over && over.tarjeta), onDataChange: () => {} });
  // Las ranuras se siembran por posicion, asi que hay que COMPROBAR que se sembro donde se cree:
  // los tipos iniciales de las tres (null, [], []) y, sobre todo, que el contenido llego al dibujo.
  const orden = c.__hooks || [];
  const ranuras = { data: orden[0] === null, compras: Array.isArray(orden[1]), diferidas: Array.isArray(orden[6]) };
  return { arbol, ranuras, ctx: c };
}

// ─── F8: RENDER real de la vista principal (tabla de Compras/Diferidas + cards) ──
//
// POR QUE EXISTE: F7 dibuja el panel de IA y ahi se acaba la cobertura de render. La VISTA
// PRINCIPAL -la tabla de Compras, la de Diferidas y las cards de arriba- no la dibujaba nadie, y es
// donde se han colado los defectos de verdad: los tres del reordenamiento manual de v6.0.0 pasaron
// un 18/18 en VERDE, y los dos de v6.1.0 (el saldo $0 quemado en la fila sellada y el boton de
// bolsillo ausente) los encontro el usuario mirando la pantalla. Ninguno era invisible por sutil:
// eran invisibles porque ningun detector ejecutaba ese codigo.
//
// El escenario se SIEMBRA (no sale de la BD) para que este detector no caduque cuando el usuario
// registra una compra: mide regresiones de UI, no el estado de los datos.
const F8 = {
  id: 'F8',
  nombre: 'Render real de la vista principal (tabla de Compras/Diferidas y cards)',
  medir(raiz) {
    const notas = [];
    const cifras = {};

    // ── a) ciclo IMPAGO: es el estado en que la tabla muestra mas cosas ──────
    let r1;
    try { r1 = dibujarCardResumen(raiz, {}); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando CardResumen: ' + e.message]); }
    if (!r1.ranuras.data) notas.push('FALLO: la ranura 0 ya no es `data` (useState(null)) -> el fixture se estaria sembrando en otra variable');
    if (!r1.ranuras.compras) notas.push('FALLO: la ranura 1 ya no es `compras` (useState([]))');
    if (!r1.ranuras.diferidas) notas.push('FALLO: la ranura 6 ya no es `diferidas` (useState([]))');

    const t1 = textoDe(r1.arbol);
    cifras.textoImpago = t1.length;
    // Aserto de sanidad del montaje: si lo sembrado no llega al dibujo, todo lo de abajo mediria
    // la nada y saldria verde por omision.
    if (t1.indexOf('COMPRA NORMAL F8') === -1) {
      return resultado(false, cifras, ['FALLO: la compra sembrada no aparece en el render -> el escenario no llego a la tabla y ningun aserto valdria']);
    }

    // Tabla de Compras: que se ve y que NO.
    if (t1.indexOf('CUOTA SELLADA COMPRA F8') === -1) notas.push('FALLO: con el ciclo IMPAGO la cuota sellada NO aparece en Compras (es deuda viva: hay que poder apartarle bolsillo)');
    if (t1.indexOf('SALDO RENACIDO F8') !== -1) notas.push('FALLO: la compra RENACIDA aparece en Compras (no es una compra, es el saldo vivo del plan)');
    if (t1.indexOf('COMPRA TERCERO F8') === -1) notas.push('FALLO: la compra de tercero no aparece en la tabla');

    // Cards de arriba: deuda, cupo y bolsillo con cifras puestas a proposito.
    const figuraF8 = nodosConClase(r1.arbol, 'dash-hero-figure')[0];
    if (!figuraF8 || (figuraF8.hijos || []).indexOf('10.000.000') === -1) notas.push('FALLO: el panel de deuda no muestra la deuda total sembrada ($10.000.000)');
    if (t1.indexOf('25,0 % del cupo') === -1) notas.push('FALLO: el cupo usado no sale al 25,0 % (10M sobre un cupo de 40M)');
    if (t1.indexOf('$30.000.000') === -1) notas.push('FALLO: no aparece el cupo disponible ($30.000.000 = 40M - 10M)');
    // La card muestra el BRUTO apartado en grande; el neto saturado baja al detalle, junto a los
    // abonos que lo explican. Si se vuelve a poner el neto arriba, con este escenario la card
    // marcaria $0 -que es el defecto que el usuario reporto- y estos tres asertos lo dicen.
    if (t1.indexOf('$412.300') === -1) notas.push('FALLO: la card "Saldo en Bolsillo" no muestra el BRUTO apartado ($412.300) como valor principal');
    if (t1.indexOf('Queda apartado') === -1) notas.push('FALLO: el panel no desglosa "Queda apartado" (el neto saturado) -> se pierde la lectura de cuanto queda tras los abonos');
    if (t1.indexOf('Abonado al extracto') === -1) notas.push('FALLO: el panel no muestra los abonos, que son los que explican por que el neto es menor que lo apartado');

    // Badges de bolsillo: los personales se pueden pulsar, el de un tercero NO (se gestiona en Terceros).
    const badges = [];
    recorrerArbol(r1.arbol, n => {
      if (n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf('tb-est') !== -1 && n.props.onClick) {
        badges.push({ txt: textoDe(n).trim(), clickable: n.type === 'button', title: n.props.title || '' });
      }
    });
    cifras.badgesBolsillo = badges.length;
    if (!badges.length) notas.push('FALLO: ningun badge de bolsillo quedo pulsable en toda la vista');
    const deTercero = badges.filter(b => /Terceros/i.test(b.title));
    if (!deTercero.length) notas.push('FALLO: el badge de la compra de TERCERO no lleva el aviso de gestionarlo desde Terceros');
    if (deTercero.some(b => b.clickable)) notas.push('FALLO: el estado de un TERCERO quedo como boton de bolsillo -> deja editar un reembolso que no es plata propia');

    // ── Una compra ANULADA no se lee "Pagado" ────────────────────────────────
    // El endpoint de anular neutraliza la fila (estado 'pagado' + monto_abonado = valor) para que su
    // deuda sea cero sin tocar ninguna consulta, y por esa puerta la tabla la anunciaba como pagada:
    // el usuario leia que habia pagado 790.000 que el banco nunca le cobro. Anulacion y reverso son
    // caminos distintos (misma autorizacion y fecha vs otra), asi que el badge tambien es propio.
    let filaAnulada = null;
    recorrerArbol(r1.arbol, n => { if (!filaAnulada && n.type === 'tr' && textoDe(n).indexOf('COMPRA ANULADA F8') !== -1) filaAnulada = n; });
    if (!filaAnulada) {
      notas.push('FALLO de sanidad [ANULADA]: la compra anulada sembrada no llego a la tabla -> los asertos de abajo medirian la nada');
    } else {
      const tA = textoDe(filaAnulada);
      cifras.anulada = tA.trim().slice(0, 60);
      if (tA.indexOf('Anulada') === -1) {
        notas.push('FALLO [ANULADA]: la fila de una compra que el banco ANULO no dice "Anulada" (dice: "' + tA.trim().slice(0, 120) + '")');
      }
      if (tA.indexOf('Pagado') !== -1) {
        notas.push('FALLO [ANULADA]: la fila anulada sigue mostrando el badge "Pagado" -> el cargo nunca entro a la facturacion, no es algo que el usuario haya pagado');
      }
      let btnRev = null;
      recorrerArbol(filaAnulada, n => { if (!btnRev && n.type === 'button' && /Reversar/i.test(String((n.props && n.props.title) || ''))) btnRev = n; });
      if (btnRev) {
        notas.push('FALLO [ANULADA]: la fila anulada ofrece el boton "Reversar" -> una anulacion y un reverso no se acumulan y el backend lo rechaza con 409');
      }
    }

    // Tabla de Diferidas: el boton de reprogramar y el motivo del banco.
    const botones = botonesDe(r1.arbol);
    cifras.botones = botones.length;
    const bloqueados = [];
    recorrerArbol(r1.arbol, n => {
      if (n.type === 'button' && n.props && typeof n.props.title === 'string' && /no permite cambiar las cuotas/.test(n.props.title)) {
        bloqueados.push(!!n.props.disabled);
      }
    });
    cifras.reprogBloqueados = bloqueados.length;
    if (!bloqueados.length) notas.push('FALLO: la diferida con bloqueo_banco no muestra el motivo del banco en su boton');
    if (bloqueados.some(d => !d)) notas.push('FALLO: el boton con el motivo del banco quedo HABILITADO -> ofrece algo que el backend rechaza con 403');
    // La fila SELLADA inyectada tiene que mostrar su saldo real, no un 0 fijo.
    if (t1.indexOf('$11.525') === -1) notas.push('FALLO: la cuota sellada impaga no muestra su saldo real ($11.525) en Diferidas');

    // ── b) ciclo PAGADO: la sellada pasa a ser historial y se retira de Compras ──
    try {
      const r2 = dibujarCardResumen(raiz, { data: { extractoCiclo: { estado: 'pagado', pago_minimo: 3000000, monto_pagado: 3000000, fecha_pagado: '2026-09-15' } } });
      const t2 = textoDe(r2.arbol);
      if (t2.indexOf('COMPRA NORMAL F8') === -1) notas.push('FALLO: con el ciclo PAGADO desaparecio hasta la compra normal (el filtro se paso de largo)');
      if (t2.indexOf('CUOTA SELLADA COMPRA F8') !== -1) notas.push('FALLO: con el ciclo PAGADO la cuota sellada sigue en Compras (ahi ya es historial cerrado)');
    } catch (e) {
      notas.push('FALLO renderizando el caso de ciclo pagado: ' + e.message);
    }

    // ── b2) mes ya PAGADO: el bolsillo llega en 0 y la card no debe desglosar nada ──
    // Con el bruto en cero (el bolsillo cumplio su fin al pagarse el extracto) un desglose de abonos
    // bajo un principal de $0 no explica nada. El calculo de ese cero lo vigila R8, contra la BD;
    // aqui solo se comprueba que la card no pinte un desglose incongruente cuando llega asi.
    try {
      const r2b = dibujarCardResumen(raiz, { data: { saldoBolsilloBruto: 0, saldoBolsillo: 0, saldoBolsilloAbonado: 1250000 } });
      const t2b = textoDe(r2b.arbol);
      if (t2b.indexOf('Queda apartado') !== -1 || t2b.indexOf('Abonado al extracto') !== -1) {
        notas.push('FALLO: con el bolsillo en 0 la card sigue desglosando abonos/neto -> desglose vacio sobre un principal de $0');
      }
    } catch (e) {
      notas.push('FALLO renderizando el caso de bolsillo en cero: ' + e.message);
    }

    // ── c) SOBRECUPO: la deuda supera el cupo ────────────────────────────────
    try {
      const r3 = dibujarCardResumen(raiz, { data: { deudaTotal: 45000000, deudaTotalEnCop: 45000000 } });
      const t3 = textoDe(r3.arbol);
      if (!/Sobrecupo/i.test(t3)) notas.push('FALLO: con la deuda por encima del cupo no aparece "Sobrecupo"');
    } catch (e) {
      notas.push('FALLO renderizando el caso de sobrecupo: ' + e.message);
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'se rompe un identificador DENTRO del render de la tabla de Diferidas (invisible para los otros detectores)',
  mutar(raiz) {
    // Por CONTENIDO y lanzando si no aparece: una mutacion que no se aplica daria un falso "no
    // detectado". Se elige una llamada del camino de DIBUJO (no de un manejador de eventos, que no
    // se ejecuta al renderizar) y que ademas vive DENTRO de CardResumen, asi que F4/F5/F6 -que solo
    // miran declaraciones de nivel superior y tamanos- no pueden verla.
    const { piezas } = piezasEnOrden(raiz);
    const pieza = piezas.find(p => p.ruta && p.fuente && p.fuente.indexOf('function CardResumen') !== -1);
    if (!pieza) throw new Error('no se encontro la pieza que declara CardResumen');
    const src = leer(pieza.ruta);
    const aguja = 'const motivo = motivoNoReprogramable(d);';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro "' + aguja + '" en el render de la fila de Diferidas');
    fs.writeFileSync(pieza.ruta, src.replace(aguja, 'const motivo = motivoNoReprogramableQueNoExiste(d);'), 'utf8');
  },
};

// ─── F9: la capa api(), ejecutada de verdad ─────────────────────────────────
//
// POR QUE EXISTE: `api()` es el unico camino por el que el frontend habla con el backend -122
// llamadas, 70 de ellas de ESCRITURA- y ningun detector la ejecutaba. Los smokes que se escriben a
// mano suelen invocar el handler directamente, asi que prueban el backend y NO el camino real: por
// ahi paso el doble `JSON.stringify` de v6.0.0, que ademas fallaba EN SILENCIO (body-parser
// respondia 400, la respuesta no era JSON, `res.json()` lanzaba y la promesa se rechazaba sin
// `.catch`: ni toast, ni consola, ni pista).
//
// Los tres contratos que fija, y que son faciles de romper sin que nada mas se entere:
//   1. api() SERIALIZA ELLA MISMA. Un llamador que pase `body: JSON.stringify(x)` serializa dos
//      veces y el backend recibe una cadena escapada.
//   2. api() NO LANZA en 4xx/5xx: resuelve con el cuerpo de error. Por eso los llamadores tienen
//      que mirar `resp.error` -lo aprendio v5.7.1, cuando un pago fallido mostraba toast de exito-.
//   3. api() SI RECHAZA cuando el cuerpo no es JSON (un 404 en HTML, por ejemplo). Ese rechazo es
//      el que exige `.catch` en el llamador.
const F9 = {
  id: 'F9',
  nombre: 'Capa api() ejecutada: serializacion, promesas y fallos que no se ven',
  async medir(raiz) {
    const notas = [];
    const cifras = {};

    // Doble de fetch: anota lo que se le pasa y responde lo que pida el caso de prueba.
    let ultima = null;
    let guion = () => ({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
    const fetchEspia = (url, init) => { ultima = { url, init }; return Promise.resolve(guion()); };

    let ctx;
    try { ({ ctx } = cargarFrontend(raiz, { fetch: fetchEspia })); }
    catch (e) { return resultado(false, {}, ['FALLO cargando el frontend: ' + e.message]); }
    if (typeof ctx.api !== 'function') return resultado(false, {}, ['FALLO: api() no es alcanzable en el ambito global']);

    // ── 1) lo que api() ENVIA ────────────────────────────────────────────────
    try {
      const cuerpo = { num_cuotas: 3, nota: 'con "comillas" y acentos: ñ' };
      await ctx.api('/compras/1/reprogramar', { method: 'POST', body: cuerpo });
      const enviado = ultima && ultima.init ? ultima.init.body : undefined;
      cifras.tipoBody = typeof enviado;
      if (typeof enviado !== 'string') {
        notas.push('FALLO: api() no serializo el body (llego ' + typeof enviado + ') -> el backend recibiria [object Object]');
      } else {
        let una;
        try { una = JSON.parse(enviado); } catch (e) { una = null; }
        if (!una || typeof una !== 'object') {
          notas.push('FALLO: el body enviado no es JSON valido: ' + String(enviado).slice(0, 60));
        } else if (typeof una === 'string' || typeof JSON.parse(enviado) === 'string') {
          notas.push('FALLO: DOBLE serializacion -> el backend recibe una cadena escapada, no un objeto');
        } else if (una.num_cuotas !== 3) {
          notas.push('FALLO: el body llego alterado: ' + enviado.slice(0, 80));
        }
        // La firma exacta del bug de v6.0.0: si alguien vuelve a stringificar en el llamador, el
        // valor que ve fetch es la cadena YA escapada, y parsearla una vez devuelve un string.
        if (typeof una === 'string') notas.push('FALLO: parsear el body una vez devuelve un string -> venia stringificado dos veces');
      }
      const ct = ultima && ultima.init && ultima.init.headers ? ultima.init.headers['Content-Type'] : null;
      if (ct !== 'application/json') notas.push('FALLO: falta el Content-Type application/json (llego ' + ct + ')');
      if (!ultima || String(ultima.url).indexOf('/api/compras/1/reprogramar') === -1) {
        notas.push('FALLO: la URL no se compuso sobre la base /api: ' + (ultima && ultima.url));
      }
      if (ultima.init.method !== 'POST') notas.push('FALLO: el method no se propago (llego ' + ultima.init.method + ')');
    } catch (e) {
      notas.push('FALLO ejecutando api() con body: ' + e.message);
    }

    // ── 2) sin body no se inventa uno ────────────────────────────────────────
    try {
      ultima = null;
      await ctx.api('/compras?tarjeta_id=4');
      const b = ultima && ultima.init ? ultima.init.body : 'SIN-INIT';
      if (b !== undefined) notas.push('FALLO: una peticion sin body mando body=' + JSON.stringify(b) + ' (un GET con cuerpo puede ser rechazado)');
    } catch (e) {
      notas.push('FALLO ejecutando api() sin body: ' + e.message);
    }

    // ── 3) 4xx: RESUELVE con el error, no lanza ──────────────────────────────
    // Es el contrato que obliga a los llamadores a mirar `resp.error`. Si algun dia api() pasara a
    // lanzar, decenas de `.then(r => ...)` dejarian de ejecutarse en silencio.
    try {
      guion = () => ({ ok: false, status: 403, json: () => Promise.resolve({ error: 'ciclo pagado' }) });
      const r = await ctx.api('/compras/1', { method: 'PUT', body: { x: 1 } });
      if (!r || r.error !== 'ciclo pagado') notas.push('FALLO: con 403 api() no devolvio el cuerpo de error: ' + JSON.stringify(r));
      cifras.err4xx = 'resuelve';
    } catch (e) {
      notas.push('FALLO: api() LANZO ante un 403 -> los llamadores que hacen .then(r => r.error) dejarian de ejecutarse: ' + e.message);
      cifras.err4xx = 'lanza';
    }

    // ── 4) cuerpo no-JSON: RECHAZA (y por eso hace falta .catch) ─────────────
    // El toast global vive en api(), asi que hay que capturarlo donde el frontend lo emite:
    // toast() lee window.__addToast EN CADA LLAMADA, de modo que basta con ponerlo ahora.
    const avisos = [];
    if (ctx.window) ctx.window.__addToast = (msg, tipo) => avisos.push({ msg: String(msg), tipo });

    let rechazo = false;
    try {
      guion = () => ({ ok: false, status: 404, json: () => Promise.reject(new SyntaxError('Unexpected token <')) });
      await ctx.api('/ruta/que/no/existe');
    } catch (e) { rechazo = true; }
    cifras.noJson = rechazo ? 'rechaza' : 'silencioso';
    if (!rechazo) {
      notas.push('FALLO: con un cuerpo que no es JSON api() NO rechaza -> el fallo se vuelve invisible ' +
        'para el usuario y para la consola (es exactamente como se comporto el bug del doble stringify)');
    }
    // Una LECTURA que falla no debe molestar: varias son opcionales a proposito (autocompletado,
    // TRM, el fallback offline del asistente) y su .catch las silencia deliberadamente.
    if (avisos.length) notas.push('FALLO: una LECTURA fallida saco un toast (' + avisos[0].msg + ') -> ruido sobre algo que el codigo ya decide ignorar');

    // ── 5) una ESCRITURA fallida SI avisa, y ademas RELANZA ──────────────────
    // Las dos mitades importan: sin el aviso, 56 escrituras fallan mudas; sin el relanzamiento,
    // los .catch que ya existen dejarian de recibir su error y de ejecutar su logica.
    avisos.length = 0;
    let relanzo = false, errRecibido = null;
    try {
      guion = () => ({ ok: false, status: 500, json: () => Promise.reject(new SyntaxError('Unexpected token <')) });
      await ctx.api('/compras/1/mover', { method: 'POST', body: { direccion: 'arriba' } });
    } catch (e) { relanzo = true; errRecibido = e; }
    cifras.avisoEscritura = avisos.length;
    if (!avisos.length) {
      notas.push('FALLO: una ESCRITURA fallida NO avisa al usuario -> vuelve el boton mudo que costo la depuracion de v6.0.0');
    } else if (!/error/i.test(avisos[0].msg) || avisos[0].tipo !== 'error') {
      notas.push('FALLO: el aviso de escritura no se emite como error legible: ' + JSON.stringify(avisos[0]));
    }
    if (!relanzo) {
      notas.push('FALLO: api() se TRAGO el rechazo tras avisar -> los .catch existentes dejan de ejecutar su logica ' +
        '(rollbacks, estados de carga, mensajes mas concretos)');
    }
    // La marca es la que evita el mensaje duplicado en los llamadores que ya tienen el suyo.
    if (relanzo && !(errRecibido && errRecibido.__avisado)) {
      notas.push('FALLO: el error relanzado no viene marcado como avisado -> los catch propios repetiran el toast');
    }

    // ── 6) ningun llamador vuelve a serializar por su cuenta ─────────────────
    // El aserto es de CERO, no un umbral: hoy no queda ninguno y cualquier reaparicion es el bug.
    const { piezas } = piezasEnOrden(raiz);
    const dobles = [];
    for (const p of piezas) {
      if (!p.fuente) continue;
      const re = /body:\s*JSON\.stringify/g;
      let m;
      while ((m = re.exec(p.fuente)) !== null) {
        const linea = p.fuente.slice(0, m.index).split('\n').length;
        dobles.push(p.nombre + ':' + linea);
      }
    }
    cifras.dobleStringify = dobles.length;
    if (dobles.length) {
      notas.push('FALLO: ' + dobles.length + ' llamada(s) serializan el body ANTES de api(), que ya serializa -> ' +
        'el backend recibe una cadena escapada y responde 400 sin JSON: ' + dobles.slice(0, 4).join(', '));
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'api() deja de serializar el body (lo pasa crudo a fetch): rompe las 70 escrituras del frontend y ningun otro detector lo ve',
  mutar(raiz) {
    // Por CONTENIDO y lanzando si no aparece. Se elige el corazon de la capa: sin el stringify,
    // fetch recibe un objeto y el backend un "[object Object]". F1 lo ve sintacticamente correcto,
    // F5 no nota el cambio (mismas lineas) y F4/F6 siguen viendo el simbolo `api` en su sitio.
    const aguja = 'JSON.stringify(opts.body)';
    if (!mutarEnAlgunaPieza(raiz, aguja, 'opts.body')) {
      throw new Error('no se encontro "' + aguja + '" en la capa api()');
    }
  },
};

// ─── F10: la pestaña Pagos anuncia lo que el backend va a hacer ─────────────
//
// POR QUE EXISTE: es la unica pantalla donde un error de display cuesta MORA. Y ya paso dos veces:
// v5.7.1 (submitPago no cortaba ante resp.error y celebraba un pago fallido) y v5.7.2 (el aviso
// prometia $2.000 de margen cuando la banda real era $1, porque habia cifra oficial cargada: quien
// le creyera pagaria de menos y el extracto NO sellaria). Las dos son el mismo patron -la UI
// prometiendo algo que el backend no hace- y ninguna prueba lo vigilaba.
//
// Por eso este detector no comprueba el boton contra si mismo: usa el BACKEND REAL como oraculo.
// Para cada monto renderiza la pestaña, lee lo que anuncia el boton, y ejecuta ese mismo pago
// contra una copia limpia de la BD. Si el boton dice "Completar pago", el extracto tiene que quedar
// sellado; si dice "Registrar abono", no. (Las mayusculas no importan: los titulos se normalizaron en v7.) Cualquier separacion entre las dos capas sale roja.
const F10 = {
  id: 'F10',
  nombre: 'Pestaña Pagos: el boton anuncia lo que el backend hara (paridad real)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};

    // Los dos regimenes de la banda de tolerancia son distintos y hay que probar los dos:
    //   sin cifra oficial -> min($2.000, 2% del minimo): el estimado no puede ser exacto por diseño.
    //   con cifra oficial -> $1: ahi un faltante no es imprecision del modelo, es plata que falta.
    let escenarios;
    try {
      escenarios = await conApp(raiz, 'F10base', async (port, db) => {
        const out = [];
        const tjs = db.prepare('SELECT id FROM tarjetas').all();
        for (const t of tjs) {
          const r = await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + t.id);
          if (!r.j || !Array.isArray(r.j)) continue;
          for (const ext of r.j) {
            if (ext.estado === 'pagado') continue;
            // Al peso POR ARRIBA, no redondeado: la cifra oficial puede traer centavos ($123.456,10) y el
            // usuario teclea pesos enteros. Redondeado, el "borde de la banda" quedaba $1,10 por debajo
            // del minimo y el aserto esperaba un sellado que ni el boton ni el backend prometen (los dos
            // coinciden en que es abono). Con un minimo entero es el mismo numero de siempre.
            const restante = Math.ceil(Math.round(((ext.pago_minimo || 0) - (ext.monto_pagado || 0)) * 100) / 100);
            if (!(restante > 5000)) continue;   // margen suficiente para separar los tres montos
            // v7.0.1: un mes sin cortar no se salda. Si este no ha cortado, cada copia del pago le siembra
            // el corte HOY (y el boton lo ve igual), para seguir midiendo la banda sobre un mes saldable.
            const cortarHoy = !!(ext.fecha_corte && ext.fecha_corte > hoyLocalISO());
            out.push({ id: ext.id, tarjeta_id: t.id, ciclo: ext.ciclo, tiene_oficial: !!ext.tiene_oficial, restante, ext, cortarHoy });
          }
        }
        return out;
      });
    } catch (e) { return resultado(false, {}, ['FALLO leyendo los extractos: ' + e.message]); }

    const conOficial = escenarios.find(x => x.tiene_oficial);
    const sinOficial = escenarios.find(x => !x.tiene_oficial);
    cifras.candidatos = escenarios.length;
    if (!sinOficial) {
      return resultado(false, cifras, ['FALLO: no hay ningun extracto pendiente SIN cifra oficial -> no se puede probar la banda del 2%']);
    }
    // El caso "con cifra oficial" se SIEMBRA si no existe: dejarlo sin probar es el hueco silencioso
    // que la regla madre prohibe, y es justo el regimen donde el margen cae a $1.
    const casos = [];
    casos.push({ nombre: 'sin cifra oficial', base: sinOficial, sembrarOficial: false });
    if (conOficial) casos.push({ nombre: 'con cifra oficial', base: conOficial, sembrarOficial: false });
    else casos.push({ nombre: 'con cifra oficial (sembrada)', base: sinOficial, sembrarOficial: true });
    cifras.casos = casos.length;

    const { ctx } = (() => { try { return cargarFrontend(raiz, {}); } catch (e) { return { ctx: null }; } })();
    if (!ctx || typeof ctx.bandaToleranciaCop !== 'function') {
      return resultado(false, cifras, ['FALLO: bandaToleranciaCop no es alcanzable -> el frontend ya no comparte la banda con el backend']);
    }

    let comparaciones = 0, discrepancias = 0;
    for (const caso of casos) {
      // La banda que el FRONTEND anuncia, calculada con su propia funcion (no con una copia).
      const extFront = Object.assign({}, caso.base.ext, caso.sembrarOficial ? { tiene_oficial: true } : {}, caso.base.cortarHoy ? { fecha_corte: hoyLocalISO() } : {});
      const minimoCompleto = Math.round(extFront.pago_minimo || 0);
      const banda = ctx.bandaToleranciaCop(extFront, minimoCompleto);
      const R = caso.base.restante;
      // Tres montos alrededor del borde: dentro, justo en el borde, y un peso fuera.
      const montos = [
        { monto: R, espera: true, que: 'el restante exacto' },
        { monto: Math.max(1, R - banda), espera: true, que: 'el borde de la banda (' + banda + ')' },
        { monto: Math.max(1, R - banda - 1), espera: false, que: 'un peso MAS ABAJO del borde' },
      ];
      for (const m of montos) {
        // ── lo que ANUNCIA el boton, leido del render real ──
        let etiqueta = null;
        try {
          const semilla = [];
          semilla[3] = extFront;                 // pagoExtracto
          semilla[4] = String(m.monto);          // pagoMonto
          const c = montarConEstado(raiz, semilla);
          const arbol = c.Pagos({ tarjeta: { id: caso.base.tarjeta_id, nombre: 'T', dia_corte: 30, banco: 'Bancolombia', franquicia: 'Visa' }, onDataChange: () => {} });
          // Las ranuras se comprueban DESPUES de renderizar: los useState solo se ejecutan al
          // invocar el componente, asi que antes de esa llamada `__hooks` esta vacio y el aserto
          // mediria la nada. Si alguien reordena los hooks, esto grita en vez de sembrar en otra
          // variable y dar por bueno un render que no es el que se cree.
          const orden = c.__hooks || [];
          if (orden[3] !== null || orden[4] !== '') {
            notas.push('FALLO: las ranuras de Pagos cambiaron de orden (se esperaba 3=pagoExtracto null, 4=pagoMonto "") -> el fixture sembraria otra variable');
            break;
          }
          recorrerArbol(arbol, n => {
            if (etiqueta) return;
            if (n.type === 'button') {
              const t = textoDe(n);
              if (/Completar pago/i.test(t)) etiqueta = 'completa';
              else if (/Registrar abono/i.test(t)) etiqueta = 'abona';
            }
          });
        } catch (e) {
          notas.push('FALLO renderizando la pestaña Pagos (' + caso.nombre + '): ' + e.message);
          break;
        }
        if (!etiqueta) { notas.push('FALLO: no se encontro el boton de pago en el render (' + caso.nombre + ')'); break; }

        // ── lo que HACE el backend con ese mismo monto, sobre una copia limpia ──
        let sello = null;
        try {
          sello = await conApp(raiz, 'F10_' + comparaciones, async (port, db) => {
            if (caso.base.cortarHoy) db.prepare(SEMBRAR_CORTE).run(caso.base.tarjeta_id, caso.base.ciclo, hoyLocalISO());
            if (caso.sembrarOficial) {
              const r0 = await pedir(port, 'PUT', '/api/extractos/pago-oficial', null);   // sonda: existe la ruta?
              db.prepare("INSERT OR REPLACE INTO extractos_oficiales (tarjeta_id, ciclo, pago_minimo, pago_total, fuente) VALUES (?,?,?,?,'conciliacion')")
                .run(caso.base.tarjeta_id, caso.base.ciclo, minimoCompleto, Math.max(minimoCompleto, Math.round(extFront.pago_total || minimoCompleto)));
              void r0;
            }
            // Los nombres del body son los del contrato REAL de pagarExtracto: monto_pagado y
            // fecha_pagado. Con `monto` a secas el campo llega undefined, el endpoint cae a su
            // valor por defecto y el detector acabaria midiendo siempre el pago del minimo completo.
            const r = await pedir(port, 'PUT', '/api/extractos/' + caso.base.id + '/pagar', { monto_pagado: m.monto, fecha_pagado: '2026-08-14', moneda: 'COP' });
            if (!r.j) return null;
            return !!r.j.pagadoCompleto;
          });
        } catch (e) {
          notas.push('FALLO ejecutando el pago real (' + caso.nombre + '): ' + e.message);
          break;
        }
        if (sello === null) { notas.push('FALLO: el backend no devolvio pagadoCompleto (' + caso.nombre + ')'); break; }

        comparaciones++;
        const anuncia = etiqueta === 'completa';
        if (anuncia !== sello) {
          discrepancias++;
          notas.push('FALLO [' + caso.nombre + ' / ' + m.que + ']: el boton dice "' +
            (anuncia ? 'Completar pago' : 'Registrar abono') + '" y el backend ' +
            (sello ? 'SI' : 'NO') + ' sella el mes -> el usuario paga creyendo otra cosa (monto ' + m.monto + ', banda ' + banda + ')');
        }
        // Ademas de la paridad, el sentido: el borde tiene que caer del lado que dice el contrato.
        if (sello !== m.espera) {
          notas.push('FALLO [' + caso.nombre + ' / ' + m.que + ']: el backend ' + (sello ? 'sella' : 'no sella') +
            ' cuando se esperaba lo contrario (monto ' + m.monto + ', restante ' + R + ', banda ' + banda + ')');
        }
      }
    }
    cifras.comparaciones = comparaciones;
    cifras.discrepancias = discrepancias;
    if (comparaciones < 6) notas.push('FALLO: solo se pudieron comparar ' + comparaciones + ' escenarios de 6 -> el detector se quedo corto sin decirlo');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'el boton usa el tope fijo de tolerancia en vez de la banda real (el defecto EXACTO de v5.7.2: promete margen donde no lo hay)',
  mutar(raiz) {
    // Se reproduce el bug historico: anunciar TOLERANCIA_PAGO_COP en lugar de la banda que calcula
    // bandaToleranciaCop. Con una cifra oficial cargada la banda real es $1, asi que el boton diria
    // "Completar pago" sobre un pago que NO sella. F1/F5 no lo ven: es un identificador valido y el
    // simbolo conserva su tamaño.
    const aguja = 'var bandaCop = bandaToleranciaCop(pagoExtracto, pagoMinimoActual);';
    if (!mutarEnAlgunaPieza(raiz, aguja, 'var bandaCop = TOLERANCIA_PAGO_COP;')) {
      throw new Error('no se encontro "' + aguja + '" en la pestaña Pagos');
    }
  },
};

// ─── Andamiaje de F11: escenario de TERCEROS sembrado y servido por el backend REAL ──
//
// ORACULO HIBRIDO, y no por comodidad: los defectos de esta pantalla dependen de campos que CALCULA
// el backend (valor_pendiente, cubierta_bolsillo, monto_bolsillo_cuota y las aplicaciones de saldo a
// favor). Inventar ese `data` a mano es lo que produjo media docena de fallos de andamiaje en
// v6.1.0/v6.1.1: obliga a adivinar campos, y entonces el fixture revienta por lo que falta y no por
// lo que se mide. Aqui el escenario se SIEMBRA en la copia (criterio de R6/R8), se le preguntan los
// DOS GET que la pestaña consume de verdad, y con ESAS respuestas se dibuja.
//
// Se siembran tarjeta y persona PROPIAS: la respuesta trae solo el escenario, asi que las cifras son
// exactas y no dependen de que la BD del usuario tenga hoy una cuota con reembolso parcial ni de que
// no la complete mañana.
//
// tasa_mv = 0 a proposito: con interes cero cada cuota vale monto/num_cuotas EXACTO, asi que ninguna
// afirmacion de F11 depende del motor de amortizacion ni de las reglas por banco.
const F11_CICLO = '2029-06';              // lejano: sin extracto, asi que la visibilidad no oculta nada
const F11_DIA_CORTE = 30;
const F11_FECHA = '2029-05-31';           // 31 dias hasta el corte, contando el de la compra
const F11_PAGO = '2029-07-30';            // y 29 del corte al pago, sin contar ese -> intl = valor x tasa x 2

// Bancolombia + Visa es la unica combinacion donde aplicaIntl es true, que es la condicion de E2.
const TARJETA_F11 = { nombre: 'F11 TARJETA', banco: 'Bancolombia', franquicia: 'Visa',
  dia_corte: F11_DIA_CORTE, tasa_mv_avances: 0.02, cupo_total: 10000000, estado: 'activa' };

function sembrarTerceros(db) {
  const tj = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, cupo_total, tasa_mv_avances, estado) VALUES (?,?,?,?,?,?, 'activa')")
    .run(TARJETA_F11.nombre, TARJETA_F11.banco, TARJETA_F11.franquicia, F11_DIA_CORTE, 10000000, 0.02).lastInsertRowid;
  const per = db.prepare("INSERT INTO personas (nombre, color) VALUES ('F11 DEUDOR', '#888888')").run().lastInsertRowid;
  db.prepare('INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?,?,?)').run(tj, F11_CICLO, F11_PAGO);

  // E1 — diferida de tercero con UNA cuota reembolsada del todo y otra a MEDIAS. Las dos ramas del
  // agregado (cubierta / no cubierta) quedan ejercitadas, y las dos cifras del encabezado salen > 0
  // (la de "Recibido" solo se dibuja si lo es).
  const dif = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado, notas) VALUES (?,?,?,0,2,?,?, 'activo','F11')")
    .run(tj, 'F11 DIFERIDA', 200000, F11_FECHA, F11_CICLO + '-' + F11_DIA_CORTE).lastInsertRowid;
  const cDif = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, persona_id, diferida_id, monto_bolsillo, notas) VALUES (?,?,?,?, 'diferida', ?,?,?,?, 'Diferida a 2 cuotas')")
    .run(tj, F11_FECHA, 'F11 DIFERIDA', 200000, F11_CICLO, per, dif, 140000).lastInsertRowid;
  db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,1,?, 'COP')").run(cDif, 40000);
  db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,2,?, 'COP')").run(cDif, 100000);

  // E2 — compra INTERNACIONAL cuyo cruce cubre EXACTAMENTE el capital y deja el recargo intl fuera.
  // Es el defecto de v4.8.2: derivar "saldado" contra valor_cop en vez de contra el objetivo.
  const cIntl = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, persona_id, es_internacional, tasa_intl, monto_bolsillo) VALUES (?,?,?,?, 'bolsillo', ?,?,1,?,?)")
    .run(tj, F11_FECHA, 'F11 INTL', 100000, F11_CICLO, per, 0.01, 100000).lastInsertRowid;

  // E3 — dos compras NACIONALES con cruce: una PARCIAL (el boton tiene que seguir vivo para completar
  // en efectivo) y otra al 100% (ahi si va atenuado). El PAR es lo que fija "solo al 100%" = v4.8.1;
  // con una sola de las dos, invertir la condicion seguiria pareciendo correcto.
  const cParc = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, persona_id, monto_bolsillo) VALUES (?,?,?,?, 'bolsillo_parcial', ?,?,?)")
    .run(tj, F11_FECHA, 'F11 PARCIAL', 100000, F11_CICLO, per, 60000).lastInsertRowid;
  const cTot = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, persona_id, monto_bolsillo) VALUES (?,?,?,?, 'bolsillo', ?,?,?)")
    .run(tj, F11_FECHA, 'F11 TOTAL', 80000, F11_CICLO, per, 80000).lastInsertRowid;

  // Un credito de reverso y sus TRES cruces: es lo unico que alimenta compraIdsConCruce.
  const sf = db.prepare("INSERT INTO saldos_favor_tercero (persona_id, monto, monto_aplicado, origen_tipo, tarjeta_id, descripcion, fecha, estado) VALUES (?,?,?, 'reverso', ?, 'F11 REVERSO', ?, 'activo')")
    .run(per, 400000, 240000, tj, F11_FECHA).lastInsertRowid;
  const cruce = db.prepare("INSERT INTO aplicaciones_saldo_favor (saldo_favor_id, compra_destino_id, tipo, monto, fecha) VALUES (?,?, 'cruce', ?, ?)");
  cruce.run(sf, cIntl, 100000, F11_FECHA);
  cruce.run(sf, cParc, 60000, F11_FECHA);
  cruce.run(sf, cTot, 80000, F11_FECHA);

  return { tarjeta_id: tj, persona_id: per, compra_dif: cDif, compra_parcial: cParc, credito: sf };
}

// Recolector propio: botonesDe() solo mira `disabled`, y el boton ATENUADO de un cruce al 100% NO
// esta disabled — lleva opacity 0.5 + cursor not-allowed y ADEMAS un onClick que abre el chip.
// Distinguirlos por `disabled` daria los dos como iguales, que es justo el defecto de v4.8.1.
// Desde la limpieza de v7 el atenuado va por clase (`tb-est bloqueado`), no en linea: valen las dos.
function botonesConEstilo(nodo) {
  const out = [];
  recorrerArbol(nodo, n => {
    if (n.type !== 'button') return;
    const st = n.props.style || {};
    out.push({
      texto: textoDe(n).trim(),
      atenuado: st.cursor === 'not-allowed' || Number(st.opacity) === 0.5 || /(^| )bloqueado( |$)/.test(n.props.className || ''),
      onClick: typeof n.props.onClick === 'function',
      title: n.props.title || '',
    });
  });
  return out;
}
function filaConTexto(arbol, texto) {
  let hallada = null;
  recorrerArbol(arbol, n => {
    // Una fila desplegada contiene el libro entero: se busca la fila propia, no el contenedor.
    if (!hallada && n.type === 'tr' && String((n.props && n.props.className) || '').indexOf('tb-det') === -1 && textoDe(n).indexOf(texto) !== -1) hallada = n;
  });
  return hallada;
}
// Las dos ultimas celdas de toda fila son Dinero y la accion, con o sin las columnas intl.
function celdasDe(fila) { return (fila.hijos || []).filter(h => h && h.type === 'td'); }
function celdaDinero(fila) { const c = celdasDe(fila); return c[c.length - 2] || null; }
function celdaAccion(fila) { const c = celdasDe(fila); return c[c.length - 1] || null; }

function numeroDe(s) { const d = String(s).replace(/[^\d]/g, ''); return d ? parseInt(d, 10) : null; }
function montosDe(texto) {
  const out = [];
  const re = /\$\s*([\d.,]+)/g;
  let m;
  while ((m = re.exec(texto)) !== null) out.push(numeroDe(m[1]));
  return out;
}
function montoTras(texto, etiqueta) {
  const m = new RegExp(etiqueta.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\$\\s*([\\d.,]+)').exec(texto);
  return m ? numeroDe(m[1]) : null;
}

// ─── F11: RENDER real de la pestaña Terceros (la plata del deudor no se oculta ni se bloquea) ──
//
// POR QUE EXISTE: es la unica pantalla que lleva DOS libros a la vez -lo que debo al banco y lo que
// me deben a mi- y calcula el segundo POR SU CUENTA en el frontend: objetivoTerceroCop duplica a
// proposito la formula de "Me Deben" del backend. Cada vez que esa duplicacion derivo aparecio un
// defecto, y ninguna prueba dibujaba esta vista. Los tres escenarios son defectos REALES:
//   E1  reembolso PARCIAL de una cuota de diferida (la mina del todo-o-nada).
//   E2  v4.8.2: un cruce que cubre solo el capital marcaba la compra "Pagado" y atenuaba el boton,
//       dejando el recargo intl imposible de completar.
//   E3  v4.8.1: el candado del cruce era ciego y atenuaba el boton con CUALQUIER cruce, asi que un
//       cruce parcial no se podia terminar de pagar por ninguna via de la UI.
//
// MINA DESARMADA el 24-ago-2026 (decision del PO). Hasta entonces el agregado era TODO-O-NADA: con
// un reembolso parcial contaba la cuota ENTERA como pendiente e ignoraba lo ya recibido, mientras la
// fila de esa misma cuota si declaraba el abono — la app se contradecia consigo misma en la misma
// pantalla. Ahora es PROPORCIONAL en los seis sitios, migrando LOS DOS LADOS a la vez: se reparten el
// mismo coste, asi que tocar solo uno habria producido doble conteo o plata perdida.
// El cable trampa que vigilaba aquella deuda cumplio su funcion: al hacer la cirugia se puso rojo y
// obligo a actualizar los dos asertos a la vez. Los de abajo fijan ya la conducta CORRECTA, y el
// invariante de particion sigue siendo el que impide volver a migrar un solo lado.
const F11 = {
  id: 'F11',
  nombre: 'Render de Terceros: el dinero del deudor no se oculta ni se bloquea',
  async medir(raiz) {
    const notas = [];
    const cifras = {};

    // ── ETAPA 1: sembrar y preguntarle al backend REAL ──
    let esc;
    try {
      esc = await conApp(raiz, 'F11', async (port, db) => {
        const ids = sembrarTerceros(db);
        const t = await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + ids.tarjeta_id);
        const s = await pedir(port, 'GET', '/api/saldos-favor');
        return { ids: ids, compras: t.j, saldos: s.j };
      });
    } catch (e) { return resultado(false, cifras, ['FALLO montando el escenario sembrado: ' + e.message]); }

    if (!Array.isArray(esc.compras)) return resultado(false, cifras, ['FALLO: /api/terceros no devolvio una lista']);
    cifras.comprasEnRespuesta = esc.compras.length;

    // ── Sanidad del escenario: corta ANTES de medir nada. Si lo sembrado no llego tal como se
    //    espera, el detector lo dice en vez de seguir y salir verde midiendo la nada.
    const porNombre = (n) => esc.compras.filter(c => c.descripcion === n)[0];
    const dif = porNombre('F11 DIFERIDA'), intl = porNombre('F11 INTL');
    const parc = porNombre('F11 PARCIAL'), tot = porNombre('F11 TOTAL');
    if (!dif || !intl || !parc || !tot) {
      return resultado(false, cifras, ['FALLO de sanidad: la respuesta no trae las 4 compras sembradas (llegaron: ' +
        esc.compras.map(c => c.descripcion).join(', ') + ')']);
    }
    const qs = dif.cuotas || [];
    if (qs.length !== 2 || qs[0].total !== 100000 || qs[1].total !== 100000) {
      return resultado(false, cifras, ['FALLO de sanidad: se esperaban 2 cuotas de 100000 y llegaron ' +
        JSON.stringify(qs.map(q => q.total)) + ' -> con tasa_mv=0 la cuota debe ser monto/num_cuotas exacto']);
    }
    if (qs[0].monto_bolsillo_cuota !== 40000 || qs[0].cubierta_bolsillo || qs[1].monto_bolsillo_cuota !== 100000 || !qs[1].cubierta_bolsillo) {
      return resultado(false, cifras, ['FALLO de sanidad: el reembolso per-cuota no llego como se sembro (cuota1=' +
        qs[0].monto_bolsillo_cuota + '/cubierta=' + qs[0].cubierta_bolsillo + ', cuota2=' + qs[1].monto_bolsillo_cuota + '/cubierta=' + qs[1].cubierta_bolsillo + ')']);
    }
    const cruzadas = [];
    ((esc.saldos && esc.saldos.creditos) || []).forEach(cr => (cr.aplicaciones || []).forEach(ap => {
      if (ap.tipo === 'cruce' && ap.compra_destino_id != null) cruzadas.push(ap.compra_destino_id);
    }));
    for (const c of [intl, parc, tot]) {
      if (cruzadas.indexOf(c.id) === -1) {
        return resultado(false, cifras, ['FALLO de sanidad: el cruce de "' + c.descripcion + '" no llego en /api/saldos-favor -> compraIdsConCruce saldria vacio y E2/E3 medirian otra cosa']);
      }
    }
    cifras.cuotaParcial = qs[0].monto_bolsillo_cuota;
    cifras.valorPendienteBackend = dif.valor_pendiente;

    // ── ETAPA 2: dibujar con esas respuestas ──
    const tarjeta = Object.assign({ id: esc.ids.tarjeta_id }, TARJETA_F11);
    // Las ranuras se localizan por el TIPO del valor inicial, no por un indice escrito a mano: si
    // alguien reordena los useState, esto grita en vez de sembrar en otra variable y dar por bueno
    // un render que no es el que se cree. Hace falta un render de descubrimiento porque los useState
    // solo se ejecutan al invocar el componente.
    let iCompras = -1, iSaldos = -1, iAbiertas = -1;
    try {
      const disc = montarConEstado(raiz, []);
      disc.Terceros({ tarjeta: tarjeta });
      const orden = disc.__hooks || [];
      iCompras = orden.findIndex(v => Array.isArray(v));
      iSaldos = orden.findIndex(v => v && typeof v === 'object' && !Array.isArray(v) && 'creditos' in v);
      // El acordeon arranca con todas cerradas ({} al entrar, v7.1.1): para ver las filas hay que abrir
      // a las personas sembradas, como haria el usuario.
      iAbiertas = orden.findIndex(v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
    } catch (e) { return resultado(false, cifras, ['FALLO en el render de descubrimiento de ranuras: ' + e.message]); }
    if (iCompras < 0 || iSaldos < 0 || iAbiertas < 0) {
      return resultado(false, cifras, ['FALLO: no se localizaron las ranuras de Terceros por el tipo de su valor inicial (compras=' +
        iCompras + ', saldosFavor=' + iSaldos + ', acordeon=' + iAbiertas + ') -> los useState cambiaron de forma']);
    }
    cifras.ranuras = iCompras + '/' + iSaldos;
    const abrirTodas = (items) => (items || []).reduce((m, c) => { if (c && c.persona_id != null) m[c.persona_id] = true; return m; }, {});

    const dibujar = (items) => {
      const semilla = [];
      semilla[iCompras] = items;
      semilla[iAbiertas] = abrirTodas(items);
      semilla[iSaldos] = esc.saldos;
      const c = montarConEstado(raiz, semilla);
      return c.Terceros({ tarjeta: tarjeta });
    };

    // ══ E1: la diferida, SOLA, para que el agregado de la persona sea exactamente el suyo ══
    try {
      const arbol = dibujar([dif]);
      const f1 = filaConTexto(arbol, 'Cuota 1 de 2');
      const f2 = filaConTexto(arbol, 'Cuota 2 de 2');
      if (!f1 || !f2) {
        notas.push('FALLO de sanidad: lo sembrado no aparece en el dibujo (no se hallaron las filas "Cuota 1 de 2"/"Cuota 2 de 2")');
      } else {
        // La cuota a medias NO puede leerse como saldada, y tiene que declarar las DOS cifras: lo
        // que ya entro y lo que falta. Es lo que F11 no negocia.
        const dinero1 = textoDe(celdaDinero(f1));
        if (/Recibido/.test(dinero1)) notas.push('FALLO [E1]: la cuota con reembolso PARCIAL se lee "Recibido" -> se da por saldada plata que el deudor no ha puesto');
        const falta = montoTras(dinero1, 'Falta');
        if (falta !== 60000) notas.push('FALLO [E1]: la cuota parcial deberia declarar "Falta: $60.000" y declara ' + (falta === null ? 'NADA -> el dinero que falta queda oculto' : '$' + falta));
        if (montosDe(dinero1).indexOf(40000) === -1) notas.push('FALLO [E1]: la fila no muestra los $40.000 ya reembolsados (' + dinero1.trim() + ') -> el abono del deudor queda invisible');
        // Y el boton tiene que seguir vivo: si no, no hay forma de completar el resto.
        const b1 = botonesConEstilo(celdaDinero(f1));
        if (b1.length !== 1 || b1[0].texto !== 'Parcial' || !b1[0].onClick || b1[0].atenuado) {
          notas.push('FALLO [E1]: el estado de la cuota parcial no abre el bolsillo (' + JSON.stringify(b1) + ')');
        }
        // La cuota cubierta si va como saldada.
        if (!/Recibido/.test(textoDe(celdaDinero(f2)))) notas.push('FALLO [E1]: la cuota REEMBOLSADA del todo no se lee "Recibido"');
      }
      // Agregado de la persona.
      const cab = nodosConClase(arbol, 'tc-persona')[0];
      if (!cab) notas.push('FALLO de sanidad: no se dibujo la fila de la persona');
      else {
        const pend = numeroDe(textoDe(nodosConClase(cab, 'tc-debe')[0])), reci = numeroDe(textoDe(nodosConClase(cab, 'x-rec')[0]));
        // El escenario: cuota 1 cuesta 100.000 y el tercero puso 40.000; la cuota 2 esta reembolsada
        // del todo. Lo que debe es 60.000 y lo que ha puesto son 140.000. Con el viejo todo-o-nada
        // salian 100.000 y 100.000: la cuota a medias contaba entera y sus 40.000 no aparecian.
        if (pend !== 60000) notas.push('FALLO [E1/DEUDA]: el "Pendiente" de la persona deberia ser 60000 (100000 de la cuota a medias menos los 40000 que ya puso) y es ' + pend +
          (pend === 100000 ? ' -> volvio el todo-o-nada: la cuota parcial cuenta ENTERA y se le cobra de mas al tercero' : ''));
        if (reci !== 140000) notas.push('FALLO [E1/DEUDA]: el "Recibido" de la persona deberia ser 140000 (los 40000 parciales mas la cuota cubierta) y es ' + reci +
          (reci === 100000 ? ' -> el reembolso parcial no se esta contando como recibido' : ''));
        // INVARIANTE DE PARTICION: pendiente y recibido parten el coste del plan sin solaparse. Es
        // lo que se rompe si alguien vuelve proporcional un solo lado.
        const costePlan = qs.reduce((s, q) => s + q.total, 0);
        if (pend !== null && reci !== null && pend + reci !== costePlan) {
          notas.push('FALLO [E1/PARTICION]: Pendiente(' + pend + ') + Recibido(' + reci + ') = ' + (pend + reci) +
            ' y el coste del plan es ' + costePlan + ' -> hay doble conteo o plata perdida entre los dos lados');
        }
        cifras.pendientePersona = pend;
        cifras.recibidoPersona = reci;
      }
    } catch (e) { notas.push('FALLO dibujando el escenario E1: ' + e.message); }

    // ══ E2 y E3: las tres compras simples con cruce ══
    try {
      const arbol = dibujar([intl, parc, tot]);
      const fIntl = filaConTexto(arbol, 'F11 INTL');
      const fParc = filaConTexto(arbol, 'F11 PARCIAL');
      const fTot = filaConTexto(arbol, 'F11 TOTAL');
      if (!fIntl || !fParc || !fTot) {
        notas.push('FALLO de sanidad: no se dibujaron las tres filas simples sembradas');
      } else {
        // E2 — el cruce cubre el capital pero NO el recargo intl (100.000 de 102.000).
        const dIntl = textoDe(celdaDinero(fIntl));
        if (/Recibido/.test(dIntl)) notas.push('FALLO [E2]: la compra internacional se lee "Recibido" con el cruce cubriendo solo el capital -> el recargo intl desaparece de la deuda (defecto de v4.8.2)');
        const faltaIntl = montoTras(dIntl, 'Falta');
        if (faltaIntl !== 2000) notas.push('FALLO [E2]: deberia faltar el recargo intl ($2.000) y declara ' + (faltaIntl === null ? 'NADA' : '$' + faltaIntl) +
          ' -> el objetivo del tercero no esta sumando el interes');
        const bIntl = botonesConEstilo(celdaDinero(fIntl));
        if (bIntl.length !== 1 || bIntl[0].atenuado) notas.push('FALLO [E2]: el boton queda atenuado con el cruce incompleto -> no hay forma de poner el resto en efectivo (' + JSON.stringify(bIntl) + ')');

        // E3 — el par: parcial vivo, total atenuado.
        const bParc = botonesConEstilo(celdaDinero(fParc));
        if (bParc.length !== 1 || bParc[0].texto !== 'Parcial' || bParc[0].atenuado || !bParc[0].onClick) {
          notas.push('FALLO [E3]: con un cruce PARCIAL el estado tiene que seguir abriendo el bolsillo y esta ' + JSON.stringify(bParc) + ' (defecto de v4.8.1)');
        }
        const bTot = botonesConEstilo(celdaDinero(fTot));
        if (bTot.length !== 1 || !bTot[0].atenuado) {
          notas.push('FALLO [E3]: con el cruce al 100% el boton tiene que ir atenuado y protegido, y esta ' + JSON.stringify(bTot) +
            ' -> se podria bajar el bolsillo por la via directa y descuadrar el credito');
        } else if (!/Dinero a favor/.test(bTot[0].title)) {
          notas.push('FALLO [E3]: el boton atenuado no dice donde gestionarlo (title="' + bTot[0].title + '")');
        }
        cifras.escenarios = 3;
      }
    } catch (e) { notas.push('FALLO dibujando los escenarios E2/E3: ' + e.message); }

    // ══ E4 y E5 (Fase 2) — necesitan filas en `extractos`, asi que van sobre su PROPIA siembra ══
    //
    // Se monta aparte para no alterar el escenario de E1/E2/E3: sellar un extracto cambia la regla de
    // visibilidad de las compras de ese ciclo, y con la siembra compartida las afirmaciones anteriores
    // pasarian a medir otra cosa.
    //
    // ⚠️ CORRECCION de lo que se anoto al cerrar la Fase 1: se dijo que sin fila en `extractos` el
    // predicado de `gestionables` quedaba en NULL y el cruce no contaba. Es FALSO — la consulta usa
    // COALESCE(e.estado, '') <> 'pagado', asi que sin extracto el cruce SI sostiene el chip. Lo que
    // hay que sembrar para cerrar el libro es un extracto PAGADO.
    try {
      await conApp(raiz, 'F11b', async (port, db) => {
        const ids = sembrarTerceros(db);
        const tj = ids.tarjeta_id;
        const tarjetaB = Object.assign({ id: tj }, TARJETA_F11);
        const traerCompras = async () => (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + tj)).j || [];
        const traerSaldos = async () => (await pedir(port, 'GET', '/api/saldos-favor')).j || {};
        const dib = (items, saldos) => {
          const semilla = [];
          semilla[iCompras] = items;
          semilla[iAbiertas] = abrirTodas(items);
          semilla[iSaldos] = saldos;
          const c = montarConEstado(raiz, semilla);
          return c.Terceros({ tarjeta: tarjetaB });
        };
        const chipDe = (arbol) => nodosConClase(arbol, 'tc-favor')[0] || null;

        // ── E4: la cuota 2 cae en 2029-07. Sellado ese extracto y ya reembolsada, el dinero
        //    apartado se consumio al pagar: no hay bolsillo que tocar, solo historia.
        db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado) VALUES (?,?,?,?,?,?, 'pagado', ?)")
          .run(tj, '2029-07', '2029-07-30', '2029-08-15', 100000, 200000, 100000);
        const compras = await traerCompras();
        const dif = compras.filter(c => c.descripcion === 'F11 DIFERIDA')[0];
        if (!dif || !dif.cuotas || !dif.cuotas[1] || !dif.cuotas[1].ciclo_pagado || dif.cuotas[0].ciclo_pagado) {
          notas.push('FALLO de sanidad [E4]: se esperaba la cuota 2 con ciclo_pagado y la 1 sin el, y llegaron ' +
            JSON.stringify((dif && dif.cuotas || []).map(q => q.ciclo_pagado)) + ' -> el escenario no quedo montado');
        } else {
          const arbol = dib([dif], await traerSaldos());
          const f1 = filaConTexto(arbol, 'Cuota 1 de 2');
          const f2 = filaConTexto(arbol, 'Cuota 2 de 2');
          if (!f1 || !f2) notas.push('FALLO de sanidad [E4]: no se dibujaron las dos cuotas');
          else {
            const accion2 = textoDe(celdaDinero(f2));
            if (!/Saldada/.test(accion2)) {
              notas.push('FALLO [E4]: la cuota de un mes YA PAGADO y ya reembolsada deberia quedar como "Saldada" y dice "' + accion2.trim() + '"');
            }
            if (botonesConEstilo(celdaDinero(f2)).concat(botonesConEstilo(celdaAccion(f2))).length !== 0) {
              notas.push('FALLO [E4]: esa cuota sigue ofreciendo un boton -> invita a mover un bolsillo que ya se consumio al pagar el extracto');
            }
            // El PAR: la cuota del mes NO pagado conserva su boton. Sin esto, ocultar el boton
            // SIEMPRE tambien pasaria la comprobacion de arriba.
            const b1 = botonesConEstilo(celdaDinero(f1));
            if (b1.length !== 1 || b1[0].texto !== 'Parcial' || b1[0].atenuado) {
              notas.push('FALLO [E4]: el estado de la cuota del mes aun ABIERTO dejo de abrir el bolsillo (' + JSON.stringify(b1) + ')');
            }
          }
        }

        // ── E5: el chip "Dinero a favor" solo aparece si hay algo que hacer (regla de v5.6.1) ──
        // (a) queda dinero sin repartir -> chip VERDE con el monto.
        {
          const arbol = dib(await traerCompras(), await traerSaldos());
          const chip = chipDe(arbol);
          if (!chip) notas.push('FALLO [E5a]: con dinero a favor sin repartir el chip no aparece');
          else {
            const t = textoDe(chip);
            if (montosDe(t).indexOf(160000) === -1) notas.push('FALLO [E5a]: el chip no muestra el disponible ($160.000): "' + t.trim() + '"');
            if (/Ver historial/.test(t)) notas.push('FALLO [E5a]: con dinero disponible el chip se dibuja como historial');
          }
        }
        // (b) sin disponible, pero con cruces sobre un ciclo ABIERTO -> chip GRIS, "Ver historial".
        db.prepare('UPDATE saldos_favor_tercero SET monto_aplicado = monto WHERE persona_id=?').run(ids.persona_id);
        {
          const saldos = await traerSaldos();
          const arbol = dib(await traerCompras(), saldos);
          const chip = chipDe(arbol);
          if (!chip) {
            notas.push('FALLO [E5b]: sin saldo disponible pero con cruces sobre un mes ABIERTO el chip desaparecio -> no hay forma de deshacer un cruce mal aplicado');
          } else if (!/Ver historial/.test(textoDe(chip))) {
            notas.push('FALLO [E5b]: el chip deberia ofrecer "Ver historial" y dice "' + textoDe(chip).trim() + '"');
          }
        }
        // (c) sin disponible y con TODOS los cruces en meses ya PAGADOS -> el libro esta cerrado y el
        //     chip DESAPARECE. Es la mitad de la regla que de verdad cuesta: es la que borra ruido.
        db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado) VALUES (?,?,?,?,?,?, 'pagado', ?)")
          .run(tj, F11_CICLO, F11_CICLO + '-30', '2029-07-15', 100000, 200000, 100000);
        {
          const saldos = await traerSaldos();
          const comprasC = await traerCompras();
          const arbol = dib(comprasC, saldos);
          // Sanidad: la persona tiene que seguir en pantalla (si no, el chip faltaria por otra razon).
          if (!nodosConClase(arbol, 'tc-persona').length) {
            notas.push('FALLO de sanidad [E5c]: la persona ya no se dibuja, asi que la ausencia del chip no prueba nada');
          } else if (chipDe(arbol)) {
            notas.push('FALLO [E5c]: con el saldo agotado y todos los cruces en meses ya pagados el chip sigue ahi -> ofrece entrar a deshacer pagos de meses cerrados');
          }
          cifras.comprasVisiblesE5c = comprasC.length;
        }
      });
    } catch (e) { notas.push('FALLO ejecutando los escenarios E4/E5: ' + e.message); }

    // ══ E6 — el modal "Dinero a favor" ofrece CUOTAS, y su tope es el que el backend acepta ══
    //
    // Va sobre su PROPIA siembra porque APLICA un cruce: mover dinero dentro del escenario de E1-E5
    // haria que las afirmaciones anteriores midieran otra cosa (mismo criterio que la Fase 2).
    //
    // El tope del modal es un ESPEJO del cap del servidor, y v5.6.0 dejo escrito lo que pasa cuando se
    // tocan por separado: el modal ofrece un maximo que el backend rechaza con 400 y el usuario ve un
    // "no" sin motivo. Asi que aqui el modal no se compara consigo mismo — se lee lo que OFRECE y se
    // manda ESE monto al endpoint REAL, que es el oraculo de F10.
    try {
      await conApp(raiz, 'F11c', async (port, db) => {
        const ids = sembrarTerceros(db);
        const tarjetaC = Object.assign({ id: ids.tarjeta_id }, TARJETA_F11);
        const compras = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + ids.tarjeta_id)).j || [];
        const saldos = (await pedir(port, 'GET', '/api/saldos-favor')).j || {};
        const cred = (saldos.creditos || []).filter(c => c.persona_id === ids.persona_id)[0];
        if (!cred) { notas.push('FALLO de sanidad [E6]: no llego el credito sembrado'); return; }

        const dibujarModal = (aplicarSel) => {
          const semilla = [];
          semilla[iCompras] = compras;
          semilla[iAbiertas] = abrirTodas(compras);
          semilla[iSaldos] = saldos;
          semilla[3] = { persona_id: ids.persona_id, nombre: 'F11 DEUDOR', color: '#888888' };
          semilla[4] = aplicarSel;
          const c = montarConEstado(raiz, semilla);
          return c.Terceros({ tarjeta: tarjetaC });
        };

        const arbol = dibujarModal({ creditoId: cred.id, compra_destino_id: '', cuota_num: null, monto: '' });
        const sel = buscarNodo(arbol, n => n.type === 'select');
        if (!sel) {
          notas.push('FALLO de sanidad [E6]: no se dibujo el selector de deudas -> las ranuras de favorModal/aplicarSel se movieron y el fixture mide otra cosa');
          return;
        }
        const opciones = (sel.hijos[0] || []).map(o => ({ valor: String(o.props.value), texto: textoDe(o).trim() }));
        // La diferida entra por CUOTAS: la 1 aun debe 60.000 (100.000 menos los 40.000 reembolsados) y
        // la 2 esta cubierta del todo, asi que no se ofrece.
        const deCuota = opciones.filter(o => o.valor.indexOf(':') !== -1);
        if (deCuota.length !== 1) {
          notas.push('FALLO [E6]: se esperaba UNA cuota ofrecida (la que aun debe) y se ofrecen ' + deCuota.length + ' -> ' + JSON.stringify(opciones));
          return;
        }
        if (montosDe(deCuota[0].texto).indexOf(60000) === -1) {
          notas.push('FALLO [E6]: la cuota se ofrece con una deuda distinta de $60.000: "' + deCuota[0].texto + '"');
        }
        if (!/cuota/i.test(deCuota[0].texto)) notas.push('FALLO [E6]: la opcion no dice que es una cuota: "' + deCuota[0].texto + '"');
        if (opciones.some(o => o.valor === ids.compra_dif + ':2')) notas.push('FALLO [E6]: se ofrece una cuota ya reembolsada del todo');
        // Y la compra a cuotas NO puede ofrecerse entera: cruzar contra ella sin decir la cuota es lo
        // que el backend rechaza.
        if (opciones.some(o => o.valor === String(ids.compra_dif))) {
          notas.push('FALLO [E6]: la diferida se ofrece como compra entera, sin cuota -> el backend rechazaria ese cruce');
        }

        // ── PARIDAD: el maximo que anuncia el modal es exactamente el que el backend acepta ──
        const partes = deCuota[0].valor.split(':');
        const dest = { compra_destino_id: parseInt(partes[0], 10), cuota_num: parseInt(partes[1], 10) };
        const arbol2 = dibujarModal({ creditoId: cred.id, compra_destino_id: partes[0], cuota_num: dest.cuota_num, monto: '' });
        const m = /M.ximo aqu.:\s*\$\s*([\d.,]+)/.exec(textoDe(arbol2));
        const maxOfrecido = m ? numeroDe(m[1]) : null;
        if (maxOfrecido == null) {
          notas.push('FALLO de sanidad [E6]: el modal no anuncia un "Maximo aqui" con la cuota elegida');
          return;
        }
        if (maxOfrecido !== 60000) notas.push('FALLO [E6]: el maximo ofrecido para esa cuota es ' + maxOfrecido + ' y deberia ser 60000');
        const rMas = await pedir(port, 'POST', '/api/saldos-favor/' + cred.id + '/aplicar', Object.assign({ monto: maxOfrecido + 1 }, dest));
        if (!(rMas.j && rMas.j.error)) {
          notas.push('FALLO [E6/PARIDAD]: el backend acepto ' + (maxOfrecido + 1) + ', un peso POR ENCIMA del maximo que anuncia el modal -> el modal se queda corto y el usuario no puede cruzar todo lo que podria');
        }
        const rExacto = await pedir(port, 'POST', '/api/saldos-favor/' + cred.id + '/aplicar', Object.assign({ monto: maxOfrecido }, dest));
        if (!(rExacto.j && rExacto.j.ok)) {
          notas.push('FALLO [E6/PARIDAD]: el modal ofrece hasta ' + maxOfrecido + ' y el backend lo rechaza (' + JSON.stringify(rExacto.j) + ') -> el usuario ve un "no" sin motivo, que es la leccion de v5.6.0');
        } else {
          const tras = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + ids.tarjeta_id)).j || [];
          const difTras = tras.filter(x => x.descripcion === 'F11 DIFERIDA')[0];
          const q1 = difTras && difTras.cuotas[0];
          if (!q1 || q1.monto_bolsillo_cuota !== 100000) {
            notas.push('FALLO [E6]: tras cruzar el maximo, la cuota 1 deberia quedar reembolsada del todo (100000) y quedo en ' + (q1 && q1.monto_bolsillo_cuota));
          }
          if (difTras && difTras.valor_pendiente !== 0) {
            notas.push('FALLO [E6]: con las dos cuotas reembolsadas la deuda deberia ser 0 y es ' + difTras.valor_pendiente);
          }
        }

        // ── Y el POST que construye el MODAL, no el que arma el detector: el `cuota_num` viaja en
        //    `aplicarSaldo`, asi que comprobar solo el endpoint prueba el backend y no el camino real
        //    (la leccion de F12/F9). Se pulsa el boton con un espia de fetch y se lee el cuerpo.
        {
          const enviados = [];
          const espia = (url, opts) => {
            let cuerpo = null;
            try { cuerpo = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e) { cuerpo = opts && opts.body; }
            enviados.push({ url: String(url), cuerpo: cuerpo });
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
          };
          const semilla = [];
          semilla[iCompras] = compras;
          semilla[iAbiertas] = abrirTodas(compras);
          semilla[iSaldos] = saldos;
          semilla[3] = { persona_id: ids.persona_id, nombre: 'F11 DEUDOR', color: '#888888' };
          semilla[4] = { creditoId: cred.id, compra_destino_id: partes[0], cuota_num: dest.cuota_num, monto: '25000' };
          const cE = montarConEstado(raiz, semilla, { fetch: espia });
          const arbolE = cE.Terceros({ tarjeta: tarjetaC });
          const btn = buscarNodo(arbolE, n => n.type === 'button' && /Aplicar cruce/.test(textoDe(n)));
          if (!btn) notas.push('FALLO de sanidad [E6]: no se encontro el boton "Aplicar cruce" en el modal');
          else {
            await btn.props.onClick();
            const post = enviados.filter(x => x.url.indexOf('/aplicar') !== -1)[0];
            if (!post) notas.push('FALLO [E6/PAYLOAD]: pulsar "Aplicar cruce" no envio nada');
            else {
              if (post.cuerpo.cuota_num !== dest.cuota_num) {
                notas.push('FALLO [E6/PAYLOAD]: el modal manda cuota_num=' + JSON.stringify(post.cuerpo.cuota_num) + ' en vez de ' + dest.cuota_num +
                  ' -> el backend rechaza el cruce a una diferida porque no sabe a que cuota va');
              }
              if (post.cuerpo.compra_destino_id !== dest.compra_destino_id) {
                notas.push('FALLO [E6/PAYLOAD]: el modal manda la compra ' + post.cuerpo.compra_destino_id + ' en vez de ' + dest.compra_destino_id);
              }
              if (Math.round(post.cuerpo.monto) !== 25000) notas.push('FALLO [E6/PAYLOAD]: el monto no viaja como se escribio (' + post.cuerpo.monto + ')');
            }
          }
        }
        cifras.maxOfrecido = maxOfrecido;

        // ── E7: una escritura RECHAZADA no puede anunciarse como exito ──
        // Lo encontro el PO en el QA de v6.3.0: 'Quitar de bolsillo' sobre una cuota con un cruce
        // devolvia el 409 del piso y la UI mostraba el aviso VERDE de siempre; el dinero no se movia
        // y el usuario creia que si. Es la clase exacta de defecto de v5.7.1 en Pagos: api() NO lanza
        // en un 4xx con cuerpo JSON -lo devuelve como {error}, contrato de v6.1.1-, asi que un
        // .then(() => toast('...')) canta victoria pase lo que pase. Cinco escrituras de esta pantalla
        // lo tenian, mientras las tres de saldo a favor ya lo comprobaban: la asimetria era el olor.
        //
        // ORACULO HIBRIDO: el rechazo NO se inventa. Se le pide al backend REAL y ESA respuesta es la
        // que sirve el espia de red, para que el detector siga al contrato y no a una copia suya.
        {
          const rechazo = (await pedir(port, 'PUT', '/api/compras/' + dest.compra_destino_id + '/bolsillo',
            { monto_bolsillo: 0, cuota_num: dest.cuota_num, desde_terceros: true })).j;
          if (!(rechazo && rechazo.error)) {
            notas.push('FALLO de sanidad [E7]: el backend deberia rechazar quitar el bolsillo de una cuota con cruce y respondio ' + JSON.stringify(rechazo));
          } else {
            const avisos = [];
            const espia = () => Promise.resolve({ ok: true, json: () => Promise.resolve(rechazo) });
            const semilla = [];
            semilla[iCompras] = compras;
            semilla[iAbiertas] = abrirTodas(compras);
            semilla[iSaldos] = saldos;
            semilla[1] = { compra: { id: dest.compra_destino_id, descripcion: 'F11 DIFERIDA', es_diferida: true, monto_bolsillo: 100000, _cuota_num: dest.cuota_num }, target: 100000, monto: '' };
            const cQ = montarConEstado(raiz, semilla, { fetch: espia });
            cQ.window.__addToast = (msg, tipo) => avisos.push({ msg: String(msg), tipo: tipo });
            const arbolQ = cQ.Terceros({ tarjeta: tarjetaC });
            const btnQ = buscarNodo(arbolQ, n => n.type === 'button' && /Quitar del? bolsillo/.test(textoDe(n)));
            if (!btnQ) {
              notas.push('FALLO de sanidad [E7]: no se dibujo el boton "Quitar de bolsillo" -> la ranura de bolsilloModal se movio');
            } else {
              await btnQ.props.onClick();
              await new Promise(r => setTimeout(r, 0));
              const exito = avisos.filter(a => /Bolsillo quitado/.test(a.msg));
              const error = avisos.filter(a => a.tipo === 'error');
              if (exito.length) {
                notas.push('FALLO [E7]: el backend rechazo la escritura y la UI anuncio "Bolsillo quitado" -> el usuario cree que movio dinero que sigue donde estaba');
              }
              if (!error.length) {
                notas.push('FALLO [E7]: la escritura fue rechazada y no se le dijo nada al usuario (avisos: ' + JSON.stringify(avisos) + ')');
              }
            }
            cifras.rechazoAvisado = 'si';
          }
        }
      });
    } catch (e) { notas.push('FALLO ejecutando el escenario E6: ' + e.message); }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'objetivoTerceroCop vuelve a derivar la deuda del tercero contra valor_cop pelado (el defecto EXACTO de v4.8.2)',
  mutar(raiz) {
    // Con el objetivo en capital pelado, la compra internacional cuyo cruce cubre valor_cop pasa a
    // "Pagado" y su boton se atenua: la plata del recargo intl desaparece de la vista y no hay forma
    // de completarla. F1/F5 no lo ven -es una expresion valida y el simbolo casi no cambia de tamaño-
    // y F8 tampoco, porque siembra su propio `data` y no dibuja esta pestaña.
    // v7.1.0: objetivoTerceroCop resta lo que el banco devolvio; el defecto sigue siendo el capital pelado.
    const aguja = 'return (c.valor_cop || 0) - rev + Math.round(c.interes_sellado || 0) + interesIntlTercero(c);';
    if (!mutarEnAlgunaPieza(raiz, aguja, 'return (c.valor_cop || 0);')) {
      throw new Error('no se encontro objetivoTerceroCop en la pestaña Terceros');
    }
  },
};

// ─── Andamiaje de F12: CompraForm medido por el PAYLOAD que construye ───────
//
// POR QUE ES DISTINTO DE F8/F11: aquellas vigilan pantallas que MUESTRAN dinero. CompraForm
// CONSTRUYE el objeto que lo crea. Todo su trabajo termina en una linea -onSave(payload)- y onSave
// es un PROP, asi que se le puede inyectar un espia y quedarse con exactamente lo que el formulario
// decidio. Ese es el oraculo: no "se dibujo bien" sino "que va a guardar". Cuando hace falta cerrar
// el circulo, ese mismo payload se manda a los endpoints REALES y se audita la BD.
//
// El otro espia es el de los avisos: toast() lee window.__addToast en el momento de llamarse, asi
// que basta publicarlo en el sandbox para saber no solo QUE se bloqueo, sino que se le dijo al
// usuario. Un bloqueo mudo y uno que explica no son lo mismo.
const F12_CICLO = '2029-06';
const TARJETA_F12 = { id: null, nombre: 'F12 TARJETA', banco: 'Bancolombia', franquicia: 'Visa',
  dia_corte: 30, tasa_mv_avances: 0.02, cupo_total: 10000000, ciclo_vigente: F12_CICLO, cortes_custom: {} };

// Huella de las ranuras de useState. Con 20 estados y tipos repetidos, localizar "por el tipo" es
// ambiguo, asi que se fija la huella COMPLETA y se comprueba tras el render de descubrimiento: si
// alguien reordena, añade o quita un hook, esto dice EXACTAMENTE que ranura se movio en vez de
// sembrar en otra variable y dar por bueno un render que no es el que se cree.
// OJO con la ranura 0: su valor inicial es todayISO(), o sea la fecha REAL. Se comprueba su FORMA,
// nunca su valor — fijar el valor haria que F12 caducara cada dia, que es el defecto que se acaba
// de sellar en R4.
const RANURAS_F12 = [
  { n: 'fecha', t: 'string', re: /^\d{4}-\d{2}-\d{2}$/ },
  { n: 'descripcion', t: 'string', v: '' },
  { n: 'notaPersonal', t: 'string', v: '' },
  { n: 'tasaIntl', t: 'string', v: '' },
  { n: 'valorCop', t: 'string', v: '' },
  { n: 'valorUsd', t: 'string', v: '' },
  { n: 'tasaUsd', t: 'string', v: '' },
  { n: 'personaId', t: 'string', v: '' },
  { n: 'notas', t: 'string', v: '' },
  { n: 'cicloManualVal', t: 'string', v: '' },
  { n: 'facturaSiguienteCorte', t: 'boolean', v: false },
  { n: 'esInternacional', t: 'boolean', v: false },
  { n: 'numCuotas', t: 'number', v: 1 },
  { n: 'cobrarIntereses', t: 'boolean', v: true },
  { n: 'dividir', t: 'boolean', v: false },
  { n: 'splits', t: 'splits' },
  { n: 'intlDescripciones', t: 'array' },
  { n: 'nombresUnicos', t: 'array' },
  { n: 'descSugAbierto', t: 'boolean', v: false },
  { n: 'trmInfo', t: 'null' },
];
const IDX = {};
RANURAS_F12.forEach((r, i) => { IDX[r.n] = i; });

function huellaRanuraOk(esp, val) {
  if (esp.t === 'null') return val === null;
  if (esp.t === 'array') return Array.isArray(val);
  if (esp.t === 'splits') return Array.isArray(val) && val.length === 1 && val[0] && 'persona_id' in val[0] && 'monto' in val[0];
  if (esp.t === 'string') return typeof val === 'string' && (esp.re ? esp.re.test(val) : val === esp.v);
  if (esp.t === 'boolean') return val === esp.v;
  if (esp.t === 'number') return val === esp.v;
  return false;
}

function semillaF12(campos) {
  const s = [];
  Object.keys(campos || {}).forEach(k => {
    if (!(k in IDX)) throw new Error('ranura desconocida en el fixture: ' + k);
    s[IDX[k]] = campos[k];
  });
  return s;
}

// Envia el formulario invocando el onSubmit REAL del <form>. submit(ev) tolera ev undefined (lo
// re-disparaba el modal de confirmacion de v4.7.5), asi que no hace falta fabricar un evento.
async function enviarForm(arbol) {
  const form = buscarNodo(arbol, n => n.type === 'form' && typeof n.props.onSubmit === 'function');
  if (!form) throw new Error('no se encontro el <form> con onSubmit');
  await form.props.onSubmit(undefined);
}
// El campo Cuotas se localiza por su contrato de rango (min 1, max 60), no por su posicion.
function inputCuotas(arbol) {
  return buscarNodo(arbol, n => n.type === 'input' && n.props.type === 'number' && n.props.max === 60);
}
function opcionesAutocompletado(arbol) {
  const out = [];
  recorrerArbol(arbol, n => { if (n.props && n.props.className === 'autocomplete-option') out.push(textoDe(n).trim() || n.props.title); });
  return out;
}
function botonPorTexto(arbol, aguja) {
  return buscarNodo(arbol, n => n.type === 'button' && textoDe(n).indexOf(aguja) !== -1);
}

// ─── F12: el formulario de compras, medido por lo que va a guardar ──────────
//
// Cubre los cinco frentes donde un fallo aqui crea o pierde dinero:
//   C1  DIVISION: la suma de las partes es EXACTAMENTE el Valor COP, y sin fila "Mi parte" el
//       titular NO asume el faltante en silencio (regla de v4.5.1).
//   C2  SPILLOVER: cicloConCorteFront es una copia declarada de helpers/cortes; aqui se enfrenta al
//       ORIGINAL del backend. Y el ciclo destino viaja con ciclo_manual=1: sin el, syncData paso 5
//       recalcula el ciclo y el desvio se revierte solo en el siguiente arranque, sin avisar.
//   C3  GATE DE CUOTAS (v6.1.0), con su modo de fallo silencioso: cuotasFacturadas sale de un
//       parseInt sobre un campo del backend; si ese campo deja de llegar da 0 y el candado se abre.
//   C4  El aviso contextual ANUNCIA una de tres transiciones y el payload lleva su marca. Si se
//       separan, el usuario lee una cosa y ocurre otra (el patron que cazo v5.7.2 en Pagos).
//   C5  Asistente INTL y filtro del autocompletado.
const F12 = {
  id: 'F12',
  nombre: 'CompraForm: el payload que construye (division, spillover, cuotas)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const cortes = require(path.join(raiz, 'backend', 'helpers', 'cortes'));
    const { syncData } = require(path.join(raiz, 'backend', 'config', 'db', 'syncData'));

    try {
      await conApp(raiz, 'F12', async (port, db) => {
        // ── Siembra: tarjeta y personas propias, para que los ids del payload existan de verdad
        //    cuando se cierre el circulo contra la BD.
        const tjId = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, cupo_total, tasa_mv_avances, estado) VALUES (?,?,?,?,?,?, 'activa')")
          .run(TARJETA_F12.nombre, TARJETA_F12.banco, TARJETA_F12.franquicia, 30, 10000000, 0.02).lastInsertRowid;
        const pA = db.prepare("INSERT INTO personas (nombre, color) VALUES ('F12 UNO', '#111111')").run().lastInsertRowid;
        const pB = db.prepare("INSERT INTO personas (nombre, color) VALUES ('F12 DOS', '#222222')").run().lastInsertRowid;
        const tarjeta = Object.assign({}, TARJETA_F12, { id: tjId });
        const personas = [{ id: pA, nombre: 'F12 UNO' }, { id: pB, nombre: 'F12 DOS' }];

        const montar = (campos, props) => {
          const c = montarConEstado(raiz, semillaF12(campos));
          const avisos = [];
          const guardado = [];
          c.window.__addToast = (msg, tipo) => avisos.push({ msg: String(msg), tipo: tipo });
          const arbol = c.CompraForm(Object.assign({
            item: null, personas: personas, ciclo: F12_CICLO, tarjeta: tarjeta,
            onSave: (p) => guardado.push(p), onCancel: () => {},
          }, props || {}));
          return { c: c, arbol: arbol, avisos: avisos, guardado: guardado };
        };

        // ── Huella de ranuras: corta antes que todo lo demas ──
        const disc = montar({});
        const orden = disc.c.__hooks || [];
        if (orden.length !== RANURAS_F12.length) {
          notas.push('FALLO de sanidad: CompraForm declara ' + orden.length + ' useState y la huella fija ' +
            RANURAS_F12.length + ' -> se añadio o quito un hook; revisar RANURAS_F12 antes de fiarse de nada');
          return;
        }
        const desalineadas = [];
        RANURAS_F12.forEach((esp, i) => { if (!huellaRanuraOk(esp, orden[i])) desalineadas.push(i + ':' + esp.n + ' (llego ' + JSON.stringify(orden[i]) + ')'); });
        if (desalineadas.length) {
          notas.push('FALLO de sanidad: las ranuras de useState no coinciden con la huella -> el fixture sembraria otra variable. Desalineadas: ' + desalineadas.join(', '));
          return;
        }
        cifras.ranuras = orden.length;

        // ══ C1 — DIVISION: conservacion del dinero ══
        const dividido = (splits, valor) => montar({ valorCop: valor || '100000', dividir: true, splits: splits });

        // C1a: cuadre exacto -> el payload reparte el total sin perder ni inventar un peso.
        {
          const r = dividido([{ persona_id: String(pA), monto: '60000' }, { persona_id: 'personal', monto: '40000' }]);
          await enviarForm(r.arbol);
          if (r.guardado.length !== 1 || !Array.isArray(r.guardado[0])) {
            notas.push('FALLO [C1a]: con el cuadre exacto no se guardo un array de compras (' + JSON.stringify(r.avisos) + ')');
          } else {
            const partes = r.guardado[0];
            const suma = partes.reduce((s, p) => s + p.valor_cop, 0);
            if (suma !== 100000) notas.push('FALLO [C1a/CONSERVACION]: las partes suman ' + suma + ' y el Valor COP es 100000 -> el reparto crea o pierde dinero');
            const dePersona = partes.filter(p => p.persona_id === pA)[0];
            const personal = partes.filter(p => p.persona_id === null)[0];
            if (!dePersona || dePersona.valor_cop !== 60000) notas.push('FALLO [C1a]: la parte del tercero no llego como 60000 (' + JSON.stringify(dePersona) + ')');
            if (!personal || personal.valor_cop !== 40000) notas.push('FALLO [C1a]: la fila "Mi parte" no viaja como parte personal de 40000 (' + JSON.stringify(personal) + ')');
            // Cierre contra la BD: lo que el formulario construyo tiene que sobrevivir al backend.
            for (const p of partes) await pedir(port, 'POST', '/api/compras', Object.assign({}, p, { tarjeta_id: tjId }));
            const enBd = db.prepare('SELECT COALESCE(SUM(valor_cop),0) t, COUNT(*) n FROM compras WHERE grupo_id=?').get(partes[0].grupo_id);
            if (enBd.n !== 2 || Math.round(enBd.t) !== 100000) {
              notas.push('FALLO [C1a/BD]: tras guardar, el grupo tiene ' + enBd.n + ' partes que suman ' + enBd.t + ' (se esperaban 2 y 100000)');
            }
            cifras.grupoEnBd = enBd.t;
          }
        }

        // C1b: SIN fila "Mi parte" y con faltante -> el titular NO lo asume. Bloquea y lo explica.
        {
          const r = dividido([{ persona_id: String(pA), monto: '60000' }]);
          await enviarForm(r.arbol);
          if (r.guardado.length !== 0) {
            const p = r.guardado[0];
            notas.push('FALLO [C1b/CONSERVACION]: faltaban 40000 y sin fila "Mi parte" el formulario guardo igual -> el titular asume el faltante en silencio (' +
              (Array.isArray(p) ? JSON.stringify(p.map(x => [x.persona_id, x.valor_cop])) : JSON.stringify(p)) + ')');
          } else if (!r.avisos.some(a => /Falta asignar/.test(a.msg))) {
            notas.push('FALLO [C1b]: bloqueo sin decir que falta asignar (' + JSON.stringify(r.avisos) + ')');
          } else if (!r.avisos.some(a => /Mi parte/.test(a.msg))) {
            notas.push('FALLO [C1b]: el aviso no sugiere agregar la fila "Mi parte", que es la unica salida correcta');
          }
        }

        // C1c: exceso -> tambien bloquea (la simetria importa: sobrar es tan corrupto como faltar).
        {
          const r = dividido([{ persona_id: String(pA), monto: '60000' }, { persona_id: String(pB), monto: '60000' }]);
          await enviarForm(r.arbol);
          if (r.guardado.length !== 0 || !r.avisos.some(a => /exceden/.test(a.msg))) {
            notas.push('FALLO [C1c]: las partes exceden el total y no se bloqueo con ese motivo (guardo=' + r.guardado.length + ', avisos=' + JSON.stringify(r.avisos) + ')');
          }
        }

        // C1d/C1e: filas sin responsable y responsables repetidos.
        {
          const r = dividido([{ persona_id: '', monto: '100000' }]);
          await enviarForm(r.arbol);
          if (r.guardado.length !== 0 || !r.avisos.some(a => /responsable/.test(a.msg))) {
            notas.push('FALLO [C1d]: una fila sin responsable deberia bloquear (guardo=' + r.guardado.length + ')');
          }
          const r2 = dividido([{ persona_id: String(pA), monto: '50000' }, { persona_id: String(pA), monto: '50000' }]);
          await enviarForm(r2.arbol);
          if (r2.guardado.length !== 0 || !r2.avisos.some(a => /mismo responsable/.test(a.msg))) {
            notas.push('FALLO [C1e]: el mismo responsable dos veces deberia bloquear (guardo=' + r2.guardado.length + ')');
          }
        }

        // C1f: "repartir en partes iguales" cuadra POR CONSTRUCCION, incluso con totales que no
        // dividen exacto. El boton actualiza estado, asi que se captura su updater y se aplica al
        // valor actual: se audita su aritmetica sin montar un React de verdad.
        {
          let repartos = 0;
          for (const total of ['100000', '100001', '99999']) {
            for (let n = 2; n <= 7; n++) {
              const filas = [];
              for (let i = 0; i < n; i++) filas.push({ persona_id: i === 0 ? 'personal' : String(i === 1 ? pA : pB) + '_' + i, monto: '' });
              const r = dividido(filas, total);
              const boton = botonPorTexto(r.arbol, 'Repartir en partes iguales');
              if (!boton) { notas.push('FALLO [C1f]: no se encontro el boton de repartir'); break; }
              boton.props.onClick();
              const ult = r.c.__setState[r.c.__setState.length - 1];
              if (!ult || ult.ranura !== IDX.splits) { notas.push('FALLO [C1f]: el boton no actualizo la ranura de splits'); break; }
              const nuevos = typeof ult.valor === 'function' ? ult.valor(filas) : ult.valor;
              const suma = nuevos.reduce((s, x) => s + Math.round(parseFloat(x.monto) || 0), 0);
              if (suma !== Math.round(parseFloat(total))) {
                notas.push('FALLO [C1f/CONSERVACION]: repartir ' + total + ' entre ' + n + ' da ' + suma +
                  ' -> el residuo del redondeo se pierde y el cuadre estricto bloqueara al usuario');
              }
              repartos++;
            }
          }
          cifras.repartos = repartos;
        }

        // ══ C2 — SPILLOVER: el espejo del ciclo contra el ORIGINAL del backend ══
        {
          db.prepare("INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?,?,?)").run(tjId, '2029-06', '2029-06-18');
          const mapa = cortes.getCortesCustomMap(db, tjId);
          const casos = [
            { fecha: '2029-06-15', cortes: {} },
            { fecha: '2029-06-30', cortes: {} },          // el dia del corte pertenece al ciclo que cierra
            { fecha: '2029-05-31', cortes: {} },          // ultimo dia de mes
            { fecha: '2029-12-31', cortes: {} },          // cruce de año
            { fecha: '2029-06-20', cortes: mapa },        // ya paso el corte REAL adelantado (18)
            { fecha: '2029-06-30', cortes: {}, desde: '2026-12-30' },   // Visa Bancolombia: el dia del corte ya es del siguiente
          ];
          let comprobados = 0;
          for (const caso of casos) {
            const tj = Object.assign({}, tarjeta, { cortes_custom: caso.cortes, corte_al_siguiente_desde: caso.desde });
            const r = montar({ fecha: caso.fecha, valorCop: '50000', facturaSiguienteCorte: true }, { tarjeta: tj });
            await enviarForm(r.arbol);
            if (r.guardado.length !== 1) { notas.push('FALLO [C2]: no se guardo nada para ' + caso.fecha + ' (' + JSON.stringify(r.avisos) + ')'); continue; }
            const p = r.guardado[0];
            // ORACULO: el original del backend, no una copia de la formula en el detector.
            const natural = cortes.cicloConCorte(caso.fecha, 30, caso.cortes, caso.desde);
            const esperado = cortes.siguienteCiclo(natural);
            if (p.ciclo !== esperado) {
              notas.push('FALLO [C2/ESPEJO]: para ' + caso.fecha + ' el formulario manda la compra a ' + p.ciclo +
                ' y el backend la facturaria en ' + natural + ', o sea el destino es ' + esperado + ' -> cicloConCorteFront se separo de helpers/cortes');
            }
            if (p.ciclo_manual !== 1) {
              notas.push('FALLO [C2/CICLO_MANUAL]: el spillover de ' + caso.fecha + ' viaja con ciclo_manual=' + p.ciclo_manual +
                ' -> syncData recalculara el ciclo por la fecha y el desvio se revertira solo en el proximo arranque');
            }
            if (p.fecha !== caso.fecha) notas.push('FALLO [C2]: el spillover movio la FECHA real de la compra (' + p.fecha + ' en vez de ' + caso.fecha + ')');
            comprobados++;
          }
          cifras.spillover = comprobados;

          // Y la prueba de fuego: guardarlo y dejar que syncData opine.
          const r = montar({ fecha: '2029-06-15', valorCop: '50000', facturaSiguienteCorte: true });
          await enviarForm(r.arbol);
          if (r.guardado.length === 1) {
            const p = r.guardado[0];
            const resp = await pedir(port, 'POST', '/api/compras', Object.assign({}, p, { tarjeta_id: tjId, descripcion: 'F12 SPILLOVER' }));
            const id = resp.j && resp.j.id;
            const antes = id ? db.prepare('SELECT ciclo FROM compras WHERE id=?').get(id) : null;
            syncData(db);
            const despues = id ? db.prepare('SELECT ciclo FROM compras WHERE id=?').get(id) : null;
            if (!antes || !despues) notas.push('FALLO [C2]: no se pudo releer la compra del spillover tras guardarla');
            else if (antes.ciclo !== despues.ciclo) {
              notas.push('FALLO [C2/SYNCDATA]: syncData movio la compra de ' + antes.ciclo + ' a ' + despues.ciclo +
                ' -> el "canje retrasado" no sobrevive a un reinicio');
            }
            cifras.cicloTrasSync = despues ? despues.ciclo : null;
          }
        }

        // ══ C3 — GATE DE CUOTAS, con su modo de fallo silencioso ══
        {
          const itemBase = { id: 999001, fecha: '2029-06-10', descripcion: 'F12 DIF', valor_cop: 300000,
            estado: 'diferida', diferida_id: 555, cuotas_total: 3, ciclo: F12_CICLO, monto_abonado: 0 };
          const libre = montar({}, { item: Object.assign({}, itemBase, { cuotas_facturadas: 0 }) });
          const inpLibre = inputCuotas(libre.arbol);
          if (!inpLibre) notas.push('FALLO [C3]: no se encontro el campo Cuotas (min 1 / max 60)');
          else if (inpLibre.props.disabled) notas.push('FALLO [C3]: con 0 cuotas facturadas el campo Cuotas esta bloqueado -> se impide una operacion legitima');

          const bloq = montar({}, { item: Object.assign({}, itemBase, { cuotas_facturadas: 2 }) });
          const inpBloq = inputCuotas(bloq.arbol);
          if (!inpBloq || !inpBloq.props.disabled) {
            notas.push('FALLO [C3]: con 2 cuotas ya facturadas el campo Cuotas sigue editable -> rehacer el plan desde el origen borraria lo que el banco ya cobro');
          }
          if (!/Reprogramar saldo restante/.test(textoDe(bloq.arbol))) {
            notas.push('FALLO [C3]: el bloqueo no desvia a "Reprogramar saldo restante" -> es un no sin salida');
          }
          // El campo del que depende el candado tiene que LLEGAR de verdad: si el backend deja de
          // enviarlo, parseInt(undefined)||0 da 0 y el candado se abre sin que nada falle.
          const difs = db.prepare("SELECT c.id FROM compras c JOIN diferidas d ON c.diferida_id=d.id LIMIT 1").get();
          if (difs) {
            const lista = (await pedir(port, 'GET', '/api/compras?tarjeta_id=' + (db.prepare('SELECT tarjeta_id FROM compras WHERE id=?').get(difs.id) || {}).tarjeta_id)).j || [];
            const fila = lista.filter(x => x.id === difs.id)[0];
            if (!fila || !('cuotas_facturadas' in fila)) {
              notas.push('FALLO [C3/CONTRATO]: GET /api/compras ya no envia cuotas_facturadas -> el candado del formulario se abre en silencio');
            }
            cifras.contratoCuotas = fila && ('cuotas_facturadas' in fila) ? 'ok' : 'ausente';
          }
        }

        // ══ C4 — el aviso ANUNCIA la transicion que el payload dispara ══
        {
          const base = { id: 999002, fecha: '2029-06-10', descripcion: 'F12 TRANS', valor_cop: 300000,
            ciclo: F12_CICLO, monto_abonado: 0, cuotas_facturadas: 0 };
          const casos = [
            { nombre: 'convertir 1->3', item: Object.assign({}, base, { estado: 'pendiente' }), cuotas: 3,
              anuncia: /se convertir. en diferida/i, marca: '_convertirCuotas' },
            { nombre: 'reprogramar 3->5', item: Object.assign({}, base, { estado: 'diferida', diferida_id: 556, cuotas_total: 3 }), cuotas: 5,
              anuncia: /Cambiar plan completo/i, marca: '_reprogramarCuotas' },
            { nombre: 'revertir 3->1', item: Object.assign({}, base, { estado: 'diferida', diferida_id: 557, cuotas_total: 3 }), cuotas: 1,
              anuncia: /volver. a ser de 1 cuota/i, marca: '_revertirCuotas' },
          ];
          for (const caso of casos) {
            const r = montar({ numCuotas: caso.cuotas, valorCop: '300000' }, { item: caso.item });
            const texto = textoDe(r.arbol);
            const anuncia = caso.anuncia.test(texto);
            await enviarForm(r.arbol);
            const p = r.guardado[0];
            const lleva = !!(p && p[caso.marca]);
            if (!anuncia) notas.push('FALLO [C4]: en "' + caso.nombre + '" el formulario no anuncia la transicion que va a ocurrir');
            if (!lleva) notas.push('FALLO [C4]: en "' + caso.nombre + '" el payload no lleva ' + caso.marca + ' (' + JSON.stringify(p && Object.keys(p).filter(k => k[0] === '_')) + ')');
            if (anuncia !== lleva) {
              notas.push('FALLO [C4/PARIDAD]: en "' + caso.nombre + '" lo que se anuncia y lo que se ejecuta no coinciden -> el usuario lee una cosa y ocurre otra');
            }
          }
        }

        // ══ C5 — asistente INTL y filtro del autocompletado ══
        {
          const conPista = montar({ descripcion: 'AMAZ', intlDescripciones: ['amazon com mktp'] });
          if (!/inter.s internacional/i.test(textoDe(conPista.arbol))) {
            notas.push('FALLO [C5]: el asistente INTL no avisa con un nombre que historicamente cobro interes internacional');
          }
          const yaMarcada = montar({ descripcion: 'AMAZ', intlDescripciones: ['amazon com mktp'], esInternacional: true });
          if (/inter.s internacional. Considera/i.test(textoDe(yaMarcada.arbol))) {
            notas.push('FALLO [C5]: el asistente INTL sigue avisando con el check ya marcado (aviso redundante)');
          }
          const corta = montar({ descripcion: 'AM', intlDescripciones: ['amazon com mktp'] });
          if (/Considera marcar/i.test(textoDe(corta.arbol))) {
            notas.push('FALLO [C5]: el asistente INTL dispara con menos de 3 caracteres -> falsos positivos');
          }
          // Autocompletado: substring, sin la coincidencia exacta, tope 8.
          // DOCE candidatos que casan, no ocho: con exactamente 8 el tope nunca se ejercita y el
          // aserto pasa aunque alguien lo suba. Lo destapo su propio control negativo.
          const nombres = ['NETFLIX'];
          for (let i = 2; i <= 13; i++) nombres.push('NETFLIX ' + i);
          nombres.push('OTRO');
          const auto = montar({ descripcion: 'netflix', nombresUnicos: nombres, descSugAbierto: true });
          const ops = opcionesAutocompletado(auto.arbol);
          if (ops.length !== 8) notas.push('FALLO [C5]: el autocompletado ofrece ' + ops.length + ' sugerencias y el tope es 8');
          if (ops.indexOf('NETFLIX') !== -1) notas.push('FALLO [C5]: el autocompletado sugiere el nombre exacto que ya esta escrito');
          if (ops.indexOf('OTRO') !== -1) notas.push('FALLO [C5]: el autocompletado sugiere un nombre que no contiene lo escrito');
          cifras.sugerencias = ops.length;
        }
      });
    } catch (e) {
      return resultado(false, cifras, ['FALLO ejecutando el escenario: ' + e.message]);
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'sin fila "Mi parte", el titular absorbe el faltante de una compra dividida en silencio',
  mutar(raiz) {
    // Deroga la regla de v4.5.1: el faltante deja de bloquear y se le carga al titular. Es el defecto
    // mas caro de esta pantalla porque no falla ni avisa — solo aparece meses despues, cuando la
    // deuda de alguien no cuadra. F1/F5 no lo ven: es codigo valido y el simbolo casi no cambia.
    const aguja = 'const diff = Math.round(totalCop) - sumTerceros - miParteFinal;';
    if (!mutarEnAlgunaPieza(raiz, aguja, 'if (!hayFilaPersonal) miParteFinal = Math.round(totalCop) - sumTerceros;\n      const diff = Math.round(totalCop) - sumTerceros - miParteFinal;')) {
      throw new Error('no se encontro el cuadre del modo dividido en CompraForm');
    }
  },
};

// ─── Andamiaje de F13: efectos ejecutados y red espiada ─────────────────────
//
// F12 mide lo que CompraForm decide de forma SINCRONA (el payload). Lo que queda vive en el ciclo de
// vida y en la red: la cadena USD, la TRM por fecha, el aislamiento del autocompletado y la rama de
// division CON cuotas, que hace `await api(...)` ANTES del POST. Es otro oraculo y otro andamiaje,
// asi que es otro detector — y de paso gana su propio control negativo en la suite, en vez de
// compartir el de F12.
//
// Los efectos se RECOGEN al montar y se ejecutan aqui a proposito: asi el detector elige cuando
// corren y puede leer que setter se llamo y con que. La red se sirve con un doble que registra cada
// peticion (metodo, url y cuerpo ya deserializado) y responde lo que el escenario necesite.
function espiaRed(responder) {
  const peticiones = [];
  const fetchDoble = (url, opts) => {
    let cuerpo = null;
    try { cuerpo = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e) { cuerpo = opts.body; }
    peticiones.push({ url: String(url), metodo: (opts && opts.method) || 'GET', cuerpo: cuerpo });
    const data = responder ? responder(String(url), cuerpo) : {};
    return Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
  };
  return { fetch: fetchDoble, peticiones: peticiones };
}
function correrEfectos(c) {
  const errores = [];
  (c.__efectos || []).forEach((ef, i) => { try { ef.fn(); } catch (e) { errores.push('efecto ' + i + ': ' + e.message); } });
  return errores;
}
// Deja que se resuelvan las cadenas de promesas que arrancan los efectos (el fallback de la TRM
// encadena un segundo api()). El setTimeout del sandbox es un stub, asi que se usa el de Node.
function vaciarCola() { return new Promise(r => setTimeout(r, 0)); }

// Los tres campos de la cadena USD se localizan por su contrato visible, no por su posicion.
const SEL_USD = (n) => n.type === 'input' && n.props.placeholder === 'Ej: 9.99';
const SEL_TASA = (n) => n.props && n.props.placeholder === 'Ej: 4.150';
function refDe(c, valor) { return (c.__refs || []).filter(r => r.current === valor)[0] || null; }

// ─── F13: CompraForm en su ciclo de vida y en la red ────────────────────────
//
//   C6  cadena USD↔tasa↔COP (v4.5.4), sus cuatro ramas, el seguro anti-bucle que vive en un ref y
//       la excepcion de las tarjetas duales (donde auto-calcular COP pisaria el 0 esperado).
//   C7  la TRM se pide por la FECHA DE LA COMPRA, no por la de hoy (v5.8.0). El desfase medido
//       entonces entre una y otra fue ~6%: pedir la de hoy no falla, solo miente.
//   C8  el autocompletado se pide por tarjeta (v4.9.0): sin el parametro, la Visa sugiere comercios
//       de la RappiCard.
//   C9  division CON cuotas: cada parte crea SU diferida antes del POST. El invariante es que cada
//       una lleve el monto de SU parte y no el total — si no, la proyeccion de intereses se infla
//       por cada persona y nadie lo ve hasta que llega el extracto.
const F13 = {
  id: 'F13',
  nombre: 'CompraForm: efectos y red (cadena USD, TRM por fecha, division con cuotas)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const cortes = require(path.join(raiz, 'backend', 'helpers', 'cortes'));
    const tarjeta = Object.assign({}, TARJETA_F12, { id: 4242, tasa_mv_diferidas: 0.02 });

    const montar = (campos, props, responder) => {
      const red = espiaRed(responder);
      const c = montarConEstado(raiz, semillaF12(campos), { fetch: red.fetch });
      const avisos = [];
      const guardado = [];
      c.window.__addToast = (msg, tipo) => avisos.push({ msg: String(msg), tipo: tipo });
      const arbol = c.CompraForm(Object.assign({
        item: null, personas: [{ id: 7, nombre: 'F13 UNO' }, { id: 8, nombre: 'F13 DOS' }],
        ciclo: F12_CICLO, tarjeta: tarjeta, onSave: (p) => guardado.push(p), onCancel: () => {},
      }, props || {}));
      return { c: c, arbol: arbol, red: red, avisos: avisos, guardado: guardado };
    };

    // ══ C6 — cadena USD ↔ tasa ↔ COP ══
    {
      // (a) Edita USD teniendo tasa -> deriva COP.
      const a = montar({ esInternacional: true, valorUsd: '100', tasaUsd: '4000', valorCop: '' });
      const inpUsd = buscarNodo(a.arbol, SEL_USD);
      if (!inpUsd) notas.push('FALLO [C6]: no se encontro el campo Valor USD');
      else {
        inpUsd.props.onChange({ target: { value: '100' } });   // wiring real: esto arma el ref
        if (!refDe(a.c, 'usd')) notas.push('FALLO [C6]: editar Valor USD no deja constancia de cual fue el ultimo campo tocado');
        correrEfectos(a.c);
        const puesto = a.c.__setState.filter(x => x.ranura === IDX.valorCop).pop();
        if (!puesto || puesto.valor !== 400000) {
          notas.push('FALLO [C6/USD->COP]: con 100 USD a 4000 el COP deberia quedar en 400000 y quedo en ' + (puesto ? puesto.valor : 'NADA'));
        }
      }

      // (b) Edita COP teniendo USD -> deriva la tasa.
      const b = montar({ esInternacional: true, valorUsd: '100', tasaUsd: '', valorCop: '400000' });
      const inpCop = buscarNodo(b.arbol, (n) => n.props && n.props.required === true && typeof n.props.onChange === 'function' && n.props.value === '400000');
      if (!inpCop) notas.push('FALLO [C6]: no se encontro el campo Valor COP');
      else {
        inpCop.props.onChange('400000');
        correrEfectos(b.c);
        const puesto = b.c.__setState.filter(x => x.ranura === IDX.tasaUsd).pop();
        if (!puesto || puesto.valor !== 4000) {
          notas.push('FALLO [C6/COP->TASA]: 400000 COP por 100 USD deberia dar una tasa de 4000 y dio ' + (puesto ? puesto.valor : 'NADA'));
        }
      }

      // (c) Edita USD SIN tasa pero con COP -> deriva la tasa Y arma el seguro anti-bucle. Sin el,
      //     la siguiente pasada recalcularia COP y pisaria el valor que el usuario escribio.
      const cc = montar({ esInternacional: true, valorUsd: '100', tasaUsd: '', valorCop: '400000' });
      const inpUsd2 = buscarNodo(cc.arbol, SEL_USD);
      if (inpUsd2) {
        inpUsd2.props.onChange({ target: { value: '100' } });
        correrEfectos(cc.c);
        const puesto = cc.c.__setState.filter(x => x.ranura === IDX.tasaUsd).pop();
        if (!puesto || puesto.valor !== 4000) {
          notas.push('FALLO [C6/USD-SIN-TASA]: deberia derivar la tasa (4000) y derivo ' + (puesto ? puesto.valor : 'NADA'));
        }
        if (!refDe(cc.c, 'cop')) {
          notas.push('FALLO [C6/BUCLE]: tras derivar la tasa, el seguro anti-bucle no quedo armado -> la siguiente pasada recalcularia COP y pisaria lo que escribio el usuario');
        }
        // Y la comprobacion de verdad: una segunda pasada no puede tocar el COP.
        const antes = cc.c.__setState.filter(x => x.ranura === IDX.valorCop).length;
        correrEfectos(cc.c);
        const despues = cc.c.__setState.filter(x => x.ranura === IDX.valorCop).length;
        if (despues !== antes) notas.push('FALLO [C6/BUCLE]: una segunda pasada del efecto volvio a escribir el Valor COP (' + antes + ' -> ' + despues + ')');
      }

      // (d) Edita la tasa -> recalcula COP.
      const d = montar({ esInternacional: true, valorUsd: '100', tasaUsd: '4200', valorCop: '400000' });
      const inpTasa = buscarNodo(d.arbol, SEL_TASA);
      if (!inpTasa) notas.push('FALLO [C6]: no se encontro el campo Tasa USD');
      else {
        inpTasa.props.onChange('4200');
        correrEfectos(d.c);
        const puesto = d.c.__setState.filter(x => x.ranura === IDX.valorCop).pop();
        if (!puesto || puesto.valor !== 420000) {
          notas.push('FALLO [C6/TASA->COP]: 100 USD a 4200 deberia dar 420000 y dio ' + (puesto ? puesto.valor : 'NADA'));
        }
      }

      // (e) Tarjeta DUAL: nada de auto-calculo reciproco (el COP en 0 es un valor esperado, no un hueco).
      const dual = Object.assign({}, tarjeta, { franquicia: 'Mastercard' });
      const e5 = montar({ esInternacional: true, valorUsd: '100', tasaUsd: '4000', valorCop: '' }, { tarjeta: dual });
      const inpUsd3 = buscarNodo(e5.arbol, SEL_USD);
      if (inpUsd3) {
        inpUsd3.props.onChange({ target: { value: '100' } });
        correrEfectos(e5.c);
        if (e5.c.__setState.some(x => x.ranura === IDX.valorCop)) {
          notas.push('FALLO [C6/DUAL]: en una tarjeta dual el efecto auto-calculo el Valor COP -> pisa el 0 que la moneda nativa USD deja a proposito');
        }
      }
      cifras.ramasUsd = 5;
    }

    // ══ C7 — la TRM se pide por la FECHA DE LA COMPRA ══
    {
      const fechaCompra = '2029-06-15';
      const r = montar({ fecha: fechaCompra }, null, (url) => (url.indexOf('/trm-fecha') !== -1 ? { ok: true, trm: 3900 } : { trm: 3100 }));
      correrEfectos(r.c);
      await vaciarCola();
      const porFecha = r.red.peticiones.filter(p => p.url.indexOf('/trm-fecha') !== -1);
      if (porFecha.length === 0) {
        notas.push('FALLO [C7]: no se pidio la TRM por fecha -> se usaria la de hoy para una compra de otro dia');
      } else if (porFecha[0].url.indexOf('fecha=' + fechaCompra) === -1) {
        notas.push('FALLO [C7/FECHA]: la TRM se pidio con "' + porFecha[0].url + '" en vez de la fecha de la compra (' + fechaCompra + ')');
      }
      // Fallback: si no hay TRM para esa fecha, cae a la actual. Es lo que evita quedarse sin dato.
      const r2 = montar({ fecha: fechaCompra }, null, (url) => (url.indexOf('/trm-fecha') !== -1 ? { ok: false } : { trm: 3100 }));
      correrEfectos(r2.c);
      await vaciarCola();
      if (!r2.red.peticiones.some(p => p.url.indexOf('/trm-actual') !== -1)) {
        notas.push('FALLO [C7/FALLBACK]: sin TRM para esa fecha no se recurrio a la actual -> el formulario se queda sin tasa');
      }
      cifras.trm = porFecha.length;
    }

    // ══ C8 — el autocompletado se pide POR TARJETA ══
    {
      const r = montar({});
      correrEfectos(r.c);
      await vaciarCola();
      const nombres = r.red.peticiones.filter(p => p.url.indexOf('nombres-unicos') !== -1);
      if (nombres.length === 0) notas.push('FALLO [C8]: no se pidieron los nombres para el autocompletado');
      else if (nombres[0].url.indexOf('tarjeta_id=' + tarjeta.id) === -1) {
        notas.push('FALLO [C8/AISLAMIENTO]: los nombres se piden con "' + nombres[0].url + '", sin acotar a la tarjeta -> una tarjeta sugiere comercios de otra');
      }
      const otra = Object.assign({}, tarjeta, { id: 9999 });
      const r2 = montar({}, { tarjeta: otra });
      correrEfectos(r2.c);
      await vaciarCola();
      const nombres2 = r2.red.peticiones.filter(p => p.url.indexOf('nombres-unicos') !== -1);
      if (nombres2.length && nombres2[0].url.indexOf('tarjeta_id=9999') === -1) {
        notas.push('FALLO [C8/AISLAMIENTO]: al cambiar de tarjeta la peticion no cambio de tarjeta_id (' + nombres2[0].url + ')');
      }
      cifras.autocompletado = nombres.length;
    }

    // ══ C9 — division CON cuotas: una diferida por parte, ANTES del POST ══
    {
      let seq = 0;
      const responder = (url) => (url.indexOf('/diferidas') !== -1 ? { id: ++seq } : {});
      const splits = [{ persona_id: '7', monto: '60000' }, { persona_id: 'personal', monto: '30000' }];
      const r = montar({ valorCop: '90000', dividir: true, numCuotas: 3, splits: splits, facturaSiguienteCorte: true, fecha: '2029-06-15' }, null, responder);
      await enviarForm(r.arbol);

      const difs = r.red.peticiones.filter(p => p.url.indexOf('/diferidas') !== -1);
      if (difs.length !== 2) {
        notas.push('FALLO [C9]: se esperaba una diferida por parte (2) y se crearon ' + difs.length);
      } else {
        const montos = difs.map(d => d.cuerpo.monto).sort((x, y) => x - y);
        if (montos[0] !== 30000 || montos[1] !== 60000) {
          notas.push('FALLO [C9/CONSERVACION]: cada parte debe amortizar SU monto (30000 y 60000) y se pidieron ' + JSON.stringify(montos) +
            (montos.some(m => m === 90000) ? ' -> se le paso el TOTAL a una parte: su proyeccion de intereses queda inflada' : ''));
        }
        if (montos[0] + montos[1] !== 90000) notas.push('FALLO [C9/CONSERVACION]: los montos de las diferidas suman ' + (montos[0] + montos[1]) + ' y el total es 90000');
        if (difs.some(d => d.cuerpo.num_cuotas !== 3)) notas.push('FALLO [C9]: alguna diferida no se creo a 3 cuotas');
        // Spillover Fase 2 (v5.0.0): cada plan arranca en el corte del ciclo DESTINO, no en el natural.
        const destino = cortes.siguienteCiclo(cortes.cicloConCorte('2029-06-15', 30, {}));
        const corteEsperado = cortes.corteDeCiclo(destino, 30);
        const malCorte = difs.filter(d => d.cuerpo.fecha_primer_corte !== corteEsperado);
        if (malCorte.length) {
          notas.push('FALLO [C9/SPILLOVER]: con "canje retrasado" el plan debe arrancar en el corte de ' + destino + ' (' + corteEsperado +
            ') y arranca en ' + JSON.stringify(malCorte.map(d => d.cuerpo.fecha_primer_corte)));
        }
        // La fecha REAL de la compra se conserva: es lo que evita que syncData paso 11 reajuste el corte.
        if (difs.some(d => d.cuerpo.fecha_compra !== '2029-06-15')) {
          notas.push('FALLO [C9]: la diferida no conserva la fecha real de la compra -> syncData reajustaria su primer corte');
        }
      }
      // Y el payload: cada parte vinculada a SU diferida, ninguna compartiendo plan.
      const partes = r.guardado[0];
      if (!Array.isArray(partes) || partes.length !== 2) {
        notas.push('FALLO [C9]: no se guardaron las dos partes (' + JSON.stringify(r.avisos) + ')');
      } else {
        const ids = partes.map(p => p.diferida_id);
        if (ids.some(x => !x) || ids[0] === ids[1]) {
          notas.push('FALLO [C9/VINCULO]: las partes no quedaron vinculadas a diferidas distintas (' + JSON.stringify(ids) + ')');
        }
        if (partes.reduce((s, p) => s + p.valor_cop, 0) !== 90000) notas.push('FALLO [C9/CONSERVACION]: las partes guardadas no suman el total');
        if (partes.some(p => p.ciclo !== destinoDe(cortes, '2029-06-15') || p.ciclo_manual !== 1)) {
          notas.push('FALLO [C9/SPILLOVER]: alguna parte no viaja al ciclo destino con ciclo_manual=1');
        }
      }
      cifras.diferidasPorParte = difs.length;
    }

    // ══ C10 — el plan arranca en el corte del ciclo de SU compra (dia del corte incluido) ══
    //
    // Hasta el 24-ago-2026 el primer corte se calculaba con un bloque inline propio que usaba
    // ">= diaCorte", mientras el ciclo de la compra sale de calcCicloLocal, que usa "> diaCorte".
    // Divergian en UNA fecha por mes -el propio dia del corte- y ahi la compra quedaba en el ciclo
    // que cierra con su plan arrancando un mes despues: la primera cuota no se facturaba en el
    // extracto donde aparece la compra. El bloque vivia TRIPLICADO (dividida, individual y
    // DiferidaForm), asi que se comprueban los tres caminos.
    //
    // El oraculo es la derivacion del BACKEND para esa fecha, no el `ciclo` del payload: en el
    // camino natural ese campo es el ciclo de la VISTA (el backend deriva el real de la fecha).
    {
      const diaCorte = 30;
      const corteCanonico = (f, desde) => cortes.corteDeCiclo(cortes.cicloConCorte(f, diaCorte, {}, desde), diaCorte);
      const responder = (url) => (url.indexOf('/diferidas') !== -1 ? { id: 1 } : {});
      let comprobadas = 0;
      // El ultimo caso es la Visa de Bancolombia: lo del dia del corte ya es del extracto siguiente (R31).
      for (const [f, desde] of [['2029-06-15'], ['2029-06-29'], ['2029-06-30'], ['2029-07-01'], ['2029-05-31'], ['2029-06-30', '2026-12-30']]) {
        const esperado = corteCanonico(f, desde), conTj = { tarjeta: Object.assign({}, tarjeta, { corte_al_siguiente_desde: desde }) };

        const div = montar({ valorCop: '90000', dividir: true, numCuotas: 3, fecha: f,
          splits: [{ persona_id: '7', monto: '60000' }, { persona_id: 'personal', monto: '30000' }] }, conTj, responder);
        await enviarForm(div.arbol);
        const pDiv = div.red.peticiones.filter(x => x.url.indexOf('/diferidas') !== -1);
        const malDiv = pDiv.filter(x => x.cuerpo.fecha_primer_corte !== esperado);
        if (!pDiv.length) notas.push('FALLO [C10]: la compra dividida a cuotas del ' + f + ' no creo ningun plan');
        else if (malDiv.length) {
          notas.push('FALLO [C10/COHERENCIA]: compra DIVIDIDA del ' + f + ' -> su plan arranca en ' +
            malDiv[0].cuerpo.fecha_primer_corte + ' y su ciclo cierra el ' + esperado +
            ' -> la primera cuota no se facturaria en el extracto donde aparece la compra');
        }

        const uni = montar({ valorCop: '90000', numCuotas: 3, fecha: f }, conTj, responder);
        await enviarForm(uni.arbol);
        const pUni = uni.red.peticiones.filter(x => x.url.indexOf('/diferidas') !== -1);
        if (!pUni.length) notas.push('FALLO [C10]: la compra individual a cuotas del ' + f + ' no creo su plan');
        else if (pUni[0].cuerpo.fecha_primer_corte !== esperado) {
          notas.push('FALLO [C10/COHERENCIA]: compra INDIVIDUAL del ' + f + ' -> su plan arranca en ' +
            pUni[0].cuerpo.fecha_primer_corte + ' y deberia arrancar el ' + esperado);
        }
        comprobadas++;
      }

      // Tercer camino: DiferidaForm (standalone) llevaba el mismo bloque por tercera vez.
      const red = espiaRed(() => ({}));
      const semDf = [];
      semDf[4] = '2029-06-30';                       // fechaCompra: el dia del corte, el caso que fallaba
      for (const desde of [undefined, '2026-12-30']) {
      const cdf = montarConEstado(raiz, semDf, { fetch: red.fetch });
      cdf.DiferidaForm({ item: null, tarjeta: Object.assign({}, tarjeta, { corte_al_siguiente_desde: desde }), onSave: () => {}, onCancel: () => {} });
      const ordenDf = cdf.__hooks || [];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ordenDf[4])) || ordenDf[5] !== '') {
        notas.push('FALLO de sanidad: las ranuras de DiferidaForm se movieron (4=fechaCompra, 5=fechaPrimerCorte); el fixture mediria otra variable');
      } else {
        correrEfectos(cdf);
        const puesto = cdf.__setState.filter(x => x.ranura === 5).pop();
        const esperadoDf = corteCanonico('2029-06-30', desde);
        if (!puesto || puesto.valor !== esperadoDf) {
          notas.push('FALLO [C10/COHERENCIA]: DiferidaForm propone arrancar el plan en ' + (puesto ? puesto.valor : 'NADA') +
            ' para una compra del dia del corte, y le corresponde ' + esperadoDf);
        }
      }
      }
      cifras.coherenciaCorte = comprobadas;
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'cada parte de una compra dividida a cuotas amortiza el TOTAL en vez de su propia parte',
  mutar(raiz) {
    // Defecto silencioso y caro: la compra se guarda bien (las partes suman el total) pero CADA plan
    // de cuotas proyecta el total, asi que los intereses se multiplican por el numero de personas y
    // no se ve hasta que llega el extracto. Nada sincrono lo detecta: hay que mirar la peticion.
    const aguja = 'tarjeta_id: tarjeta.id, etiqueta: descripcion, monto: part.monto,';
    if (!mutarEnAlgunaPieza(raiz, aguja, 'tarjeta_id: tarjeta.id, etiqueta: descripcion, monto: Math.round(totalCop),')) {
      throw new Error('no se encontro la creacion de diferidas por parte en CompraForm');
    }
  },
};
function destinoDe(cortes, fecha) { return cortes.siguienteCiclo(cortes.cicloConCorte(fecha, 30, {})); }

// ─── F14: ReprogramarForm — el PAYLOAD de "Sellar y Renacer" ────────────────
//
// POR QUE EXISTE: es el formulario con el que se reprograma un plan teniendo el extracto delante, y
// desde v6.5.0 decide DOS cosas que el backend no puede adivinar: cual era el plan ORIGINAL del
// banco -de ahi sale la cuota base con la que comprime- y en que ciclo fue EFECTIVA la
// reprogramacion. Lo segundo no es cosmetico: un extracto llega SIEMPRE despues de su corte, asi
// que sin declararlo el endpoint sella un mes de mas y corre la compresion al siguiente (medido con
// NETFLIX en agosto-2026). Ninguna otra pieza de la suite dibuja este formulario -F12/F13 cubren
// CompraForm y F8 la vista principal-, asi que hasta un ReferenceError en su render salia en VERDE.
// Se mide como F12: capturando el payload que sale por `onSave`, que es un prop, en vez de fiarse
// de lo que el formulario dibuja.
const F14 = {
  id: 'F14',
  nombre: 'ReprogramarForm: el payload de Sellar y Renacer (plan original + ciclo efectivo)',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    // Escenario SEMBRADO (criterio de R6/R8/F8), y es el caso real que destapo el sprint: NETFLIX de
    // 46.100 que la app tiene a 3 cuotas y el banco venia de un plan de 4 (cuota base 11.525).
    const item = { id: 71, compra_id: 678, etiqueta: 'NETFLIX', monto: 46100, tasa_mv: 0.021285, num_cuotas: 3,
      amortizacion: [
        { numCuota: 1, fechaCorte: '2026-07-30', cuotaCapital: 14966.67 },
        { numCuota: 2, fechaCorte: '2026-08-30', cuotaCapital: 14966.67 },
        { numCuota: 3, fechaCorte: '2026-09-30', cuotaCapital: 14966.66 },
      ] };
    const tarjeta = { id: 4, dia_corte: 30, ciclo_vigente: '2026-09' };
    const props = { item: item, tarjeta: tarjeta, onSave: () => {}, onCancel: () => {} };

    // Huella de ranuras: se comprueba DESPUES de un render de descubrimiento (antes __hooks esta
    // vacio) y por la FORMA del valor inicial, nunca por un indice escrito a mano.
    let sonda;
    try {
      sonda = montarConEstado(raiz, []);
      if (typeof sonda.ReprogramarForm !== 'function') {
        return resultado(false, {}, ['FALLO: ReprogramarForm no es alcanzable en el ambito global']);
      }
      sonda.ReprogramarForm(props);
    } catch (e) {
      return resultado(false, {}, ['FALLO renderizando ReprogramarForm: ' + e.message]);
    }
    const h = sonda.__hooks;
    const forma = h.map(v => typeof v).join(',');
    cifras.hooks = h.length;
    // La septima (v7.1.4) es la ultima simulacion que respondio el backend: null hasta que llega.
    if (h.length !== 7 || forma !== 'number,boolean,string,boolean,string,string,object') {
      return resultado(false, cifras, ['FALLO: la huella de ranuras es [' + forma + '] (' + h.length + ') y se esperaba ' +
        '[number,boolean,string,boolean,string,string,object] (7) -> alguien reordeno, anadio o quito un useState y el detector estaria sembrando en la ranura equivocada']);
    }
    if (h[4] !== '3') notas.push('FALLO: el campo del plan original no arranca con el plan que la app tiene hoy (llego "' + h[4] + '", se esperaba "3")');
    if (h[5] !== tarjeta.ciclo_vigente) notas.push('FALLO: el ciclo efectivo no arranca en el vigente (llego "' + h[5] + '")');

    // La pantalla de confirmacion (ranura 3) es donde vive el boton que llama a onSave.
    const payloadDe = (slots) => {
      const capt = [];
      const semilla = [];
      semilla[3] = true;
      Object.keys(slots).forEach(i => { semilla[i] = slots[i]; });
      const c = montarConEstado(raiz, semilla);
      let arbol;
      try { arbol = c.ReprogramarForm({ item: item, tarjeta: tarjeta, onSave: (d) => capt.push(d), onCancel: () => {} }); }
      catch (e) { return { error: 'reventó al dibujar: ' + e.message }; }
      const btn = buscarNodo(arbol, n => n.type === 'button' && /Confirmar reprogramaci[oó]n/.test(textoDe(n)));
      if (!btn || typeof btn.props.onClick !== 'function') return { error: 'no se hallo el boton "Confirmar reprogramación"', texto: textoDe(arbol) };
      btn.props.onClick();
      return { payload: capt[0], texto: textoDe(arbol) };
    };

    // ── A) POR DEFECTO: el plan original es el de la app y el ciclo es el vigente ──────
    // El ciclo efectivo NO debe viajar: sin el, el endpoint se comporta exactamente como siempre.
    const A = payloadDe({});
    if (A.error) notas.push('FALLO [A/defecto]: ' + A.error);
    else if (!A.payload) notas.push('FALLO [A/defecto]: confirmar no llamo a onSave');
    else {
      cifras.defecto = JSON.stringify(A.payload);
      if (Number(A.payload.num_cuotas_original) !== 3) {
        notas.push('FALLO [A/defecto]: viaja num_cuotas_original=' + JSON.stringify(A.payload.num_cuotas_original) + ' en vez de 3');
      }
      if ('ciclo_efectivo' in A.payload) {
        notas.push('FALLO [A/defecto]: viaja ciclo_efectivo=' + JSON.stringify(A.payload.ciclo_efectivo) + ' aunque es el vigente -> el camino de siempre deja de ser el de siempre');
      }
    }

    // ── B) CONCILIANDO: plan original 4 y la reprogramacion efectiva en el ciclo del extracto ──
    const Bp = payloadDe({ 4: '4', 5: '2026-08' });
    if (Bp.error) notas.push('FALLO [B/conciliando]: ' + Bp.error);
    else if (!Bp.payload) notas.push('FALLO [B/conciliando]: confirmar no llamo a onSave');
    else {
      cifras.conciliando = JSON.stringify(Bp.payload);
      if (Bp.payload.ciclo_efectivo !== '2026-08') {
        notas.push('FALLO [B/ciclo efectivo]: viaja ciclo_efectivo=' + JSON.stringify(Bp.payload.ciclo_efectivo) + ' en vez de 2026-08 ' +
          '-> el backend sellaria la cuota de agosto y correria la compresion a septiembre, al reves que el banco');
      }
      if (Number(Bp.payload.num_cuotas_original) !== 4) {
        notas.push('FALLO [B/plan original]: viaja num_cuotas_original=' + JSON.stringify(Bp.payload.num_cuotas_original) + ' en vez de 4 ' +
          '-> la cuota base saldria del plan de la app (15.367) y no del banco (11.525)');
      }
      // Y lo que ENSEÑA antes de aplicar: con el original en 4 la cuota base es 11.525. Si la
      // pantalla no lo dice, el usuario confirma a ciegas un reparto que no puede prever.
      if (String(Bp.texto || '').indexOf('11.525') === -1) {
        notas.push('FALLO [B/vista previa]: la confirmacion no muestra la cuota base 11.525 que implica el plan original declarado: ' + String(Bp.texto || '').slice(0, 200));
      }
    }

    // ── C) ESCAPE: vaciar el plan original vuelve al reparto uniforme de siempre ───────
    // El modelo de compresion descansa hoy en UNA sola observacion; tiene que poder apagarse.
    const C = payloadDe({ 4: '' });
    if (C.error) notas.push('FALLO [C/uniforme]: ' + C.error);
    else if (!C.payload) notas.push('FALLO [C/uniforme]: confirmar no llamo a onSave');
    else {
      cifras.uniforme = JSON.stringify(C.payload);
      if ('num_cuotas_original' in C.payload) {
        notas.push('FALLO [C/uniforme]: con el campo vacio sigue viajando num_cuotas_original=' + JSON.stringify(C.payload.num_cuotas_original) +
          ' -> no hay forma de pedir el reparto en partes iguales');
      }
    }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'el formulario deja de declarar el ciclo EFECTIVO (vuelve a mandar solo el total de cuotas)',
  mutar(raiz) {
    // Se busca por CONTENIDO y se LANZA si no aparece. Ancla de UNA linea: los archivos estan en CRLF
    // y una aguja con salto de linea no casa nunca.
    const ruta = require('path').join(raiz, 'public', 'js', 'formularios.js');
    const src = leer(ruta);
    const aguja = "if (cicloEfectivo && cicloEfectivo !== vigente) data.ciclo_efectivo = cicloEfectivo;";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la linea que manda ciclo_efectivo en ReprogramarForm');
    fs.writeFileSync(ruta, src.replace(aguja, "if (false) data.ciclo_efectivo = cicloEfectivo;"), 'utf8');
  },
};

// ─── F15: el Dashboard v7 (nov-2026) ─────────────────────────────────────────
//
// POR QUE EXISTE: el Dashboard es la primera pantalla que ve el usuario y, hasta el rediseno v7,
// NINGUN detector lo dibujaba: un identificador mal escrito en su render dejaba la app en blanco al
// abrirla con la suite en verde. El rediseno ademas le dio un dato nuevo al backend (la serie de
// compras de los ultimos seis ciclos) y reparte la deuda en mas sitios que antes (cifra grande,
// leyenda, cada tarjeta, proximos pagos, intereses), asi que hay mas sitios donde dos cifras que
// deben cuadrar pueden dejar de hacerlo. Tres partes, cada una con su propio oraculo:
//   A  BACKEND real sobre una copia: la serie son 6 ciclos consecutivos que terminan en el vigente,
//      la ultima barra vale EXACTAMENTE la card "Compras del ciclo", solo viaja en la vista global, y
//      su universo es el de esa card: una compra a una cuota suma (pagada o no) y una diferida, una
//      anulada o una de tarjeta inactiva NO. Se siembran en un ciclo pasado y se mide el DELTA, asi
//      que los datos del usuario no pueden hacer pasar ni caer el aserto.
//   B  RENDER con las respuestas REALES de ese mismo backend: no revienta, la cifra grande es la
//      deuda, la leyenda la reparte entera, cada tarjeta dice la deuda de SU dashboard, el total de
//      proximos pagos es la suma de lo que falta, la ultima barra es la cifra del ciclo y las filas
//      de intereses suman el total.
//   C  RENDER con un fixture SINTETICO que fuerza lo que los datos reales pueden no tener hoy: los
//      umbrales del cupo, el sobrecupo, el orden de los pagos (vencido primero), la fila de la cola
//      de intereses, una tarjeta cuyo listado difiere de su dashboard (saldo a favor) y los clics.
//   D  la BARRA LATERAL (deuda de /api/tarjetas) dice exactamente la deuda neta de cada tarjeta
//      (/api/dashboard?tarjeta_id), activas e inactivas. Decision del director del 8-nov: hasta
//      v7.0.0 el listado no restaba los saldos a favor ni apartaba las diferidas solo-USD. Se
//      siembran las dos cosas para que el aserto no dependa de que el usuario las tenga.
// OJO con el reloj: congelarReloj solo parchea el backend del arbol REAL. En el arbol mutado del
// control negativo el backend corre con la fecha de hoy, asi que el ciclo vigente y el ciclo
// sembrado se derivan del `dates` del arbol que se mide. Fijarlos a mano hacia que el negativo
// "detectara" por la fecha y no por su defecto (paso en la primera corrida de estos controles).
const f15CicloAnterior = (c) => { const [y, m] = c.split('-').map(Number); return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0'); };
// Huella de las ranuras de useState de GlobalDashboard, comprobada por FORMA tras un render de
// descubrimiento: dashData (null), cardDash ({}), cardDashListo (false).
const F15_RANURAS = ['null', 'objeto', 'false'];

function formaDe(v) { return v === null ? 'null' : v === false ? 'false' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'objeto' : typeof v; }
function nodosConClase(arbol, clase) {
  const out = [];
  recorrerArbol(arbol, n => { if (n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(clase) !== -1) out.push(n); });
  return out;
}
function decimalDe(s) { const m = /([\d.]+),(\d{2})/.exec(String(s)); return m ? parseFloat(m[1].replace(/\./g, '') + '.' + m[2]) : null; }
function textoPlano(nodo) { return textoDe(nodo).replace(/\s+/g, ' ').trim(); }

// Monta GlobalDashboard con su estado sembrado y devuelve el arbol, los espias y la huella de ranuras.
function dibujarDashboard(raiz, estado, props) {
  const desc = montarConEstado(raiz, []);
  desc.GlobalDashboard(Object.assign({ tarjetas: [], onSelectCard: () => {}, onNewCard: () => {} }, props));
  const ranuras = desc.__hooks.slice(0, 3).map(formaDe);
  const ctx = montarConEstado(raiz, [estado.dashData, estado.cardDash, estado.listo]);
  const clics = [];
  const arbol = ctx.GlobalDashboard({ tarjetas: props.tarjetas, onSelectCard: (id, tab) => clics.push([id, tab || null]), onNewCard: () => clics.push(['nueva']) });
  return { arbol, clics, ranuras, ctx };
}

const F15 = {
  id: 'F15',
  nombre: 'Dashboard v7: la serie del backend y lo que dibuja cuadran',
  async medir(raiz) {
    const notas = [];
    const cifras = {};

    // ── A + recogida para B: backend REAL ──
    const vigente = require(path.join(raiz, 'backend', 'helpers', 'dates.js')).hoyLocal().slice(0, 7);
    const F15_CICLO_SEMBRADO = f15CicloAnterior(f15CicloAnterior(vigente));   // dentro de la ventana de 6
    let real;
    try {
      real = await conApp(raiz, 'F15', async (port, db) => {
        const antes = await pedir(port, 'GET', '/api/dashboard');
        const tjAct = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, cupo_total, estado) VALUES ('F15 TARJETA', 'Bancolombia', 'Visa', 30, 1000000, 'activa')").run().lastInsertRowid;
        const tjInact = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, cupo_total, estado) VALUES ('F15 INACTIVA', 'Bancolombia', 'Visa', 30, 1000000, 'inactiva')").run().lastInsertRowid;
        const ins = db.prepare('INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, anulada) VALUES (?,?,?,?,?,?,?)');
        const f = F15_CICLO_SEMBRADO + '-10';
        ins.run(tjAct, f, 'F15 PAGADA', 123457, 'pagado', F15_CICLO_SEMBRADO, 0);     // suma
        ins.run(tjAct, f, 'F15 PENDIENTE', 1000, 'pendiente', F15_CICLO_SEMBRADO, 0); // suma
        ins.run(tjAct, f, 'F15 ANULADA', 50000, 'pagado', F15_CICLO_SEMBRADO, 1);     // no suma
        ins.run(tjAct, f, 'F15 DIFERIDA', 70000, 'diferida', F15_CICLO_SEMBRADO, 0);  // no suma
        ins.run(tjInact, f, 'F15 INACTIVA', 9999, 'pagado', F15_CICLO_SEMBRADO, 0);   // no suma
        // Para D: un saldo a favor y una diferida SOLO-USD en la tarjeta sembrada. Son las dos reglas en
        // que la deuda del listado (barra lateral) se separaba de la de la tarjeta; sembrarlas hace el
        // aserto independiente de que los datos del usuario las tengan.
        db.prepare("INSERT INTO creditos_reverso (tarjeta_id, monto, fecha, ciclo_origen, ciclo_destino, estado, descripcion) VALUES (?,?,?,?,?, 'activo', 'F15 CREDITO')")
          .run(tjAct, 4321, f, F15_CICLO_SEMBRADO, F15_CICLO_SEMBRADO);
        const difUsd = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?, 'F15 USD', 50, 0.02, 6, ?, ?, 'activo')")
          .run(tjAct, f, f15CicloAnterior(vigente) + '-30').lastInsertRowid;
        db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, valor_usd, estado, ciclo, diferida_id) VALUES (?, ?, 'F15 USD', 0, 50, 'diferida', ?, ?)")
          .run(tjAct, f, F15_CICLO_SEMBRADO, difUsd);
        const despues = await pedir(port, 'GET', '/api/dashboard');
        const porTarjeta = await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + tjAct);
        // Para B: las respuestas que la app pediria al abrir el Dashboard, ya con la siembra. Para D,
        // el dashboard de TODAS las tarjetas (la barra lateral tambien lista las inactivas).
        const tarjetas = await pedir(port, 'GET', '/api/tarjetas');
        const dashTodas = {};
        for (const t of (tarjetas.j || [])) dashTodas[t.id] = (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + t.id)).j;
        const cardDash = {};
        for (const t of (tarjetas.j || []).filter(t => t.estado === 'activa')) cardDash[t.id] = dashTodas[t.id];
        return { antes: antes.j, despues: despues.j, porTarjeta: porTarjeta.j, tarjetas: tarjetas.j, cardDash, dashTodas, tjAct };
      });
    } catch (e) { return resultado(false, {}, ['FALLO montando el backend: ' + e.message]); }

    const serieDe = (r) => (r && Array.isArray(r.comprasPorCiclo)) ? r.comprasPorCiclo : null;
    const s0 = serieDe(real.antes), s1 = serieDe(real.despues);
    if (!s1) notas.push('FALLO [A]: /api/dashboard (vista global) no trae comprasPorCiclo -> las mini-barras quedan vacias');
    else {
      const ciclos = s1.map(x => x.ciclo);
      const esperado = [];
      let c = vigente;
      for (let i = 0; i < 6; i++) { esperado.unshift(c); c = f15CicloAnterior(c); }
      if (ciclos.join() !== esperado.join()) notas.push('FALLO [A]: los ciclos de la serie son ' + ciclos.join(',') + '; se esperaban los 6 consecutivos que terminan en el vigente: ' + esperado.join(','));
      const ultima = s1[s1.length - 1];
      if (!ultima || ultima.total !== real.despues.comprasCiclo) notas.push('FALLO [A]: la ultima barra vale ' + (ultima && ultima.total) + ' y la card "Compras del ciclo" ' + real.despues.comprasCiclo + ' -> la barra y el numero grande que tiene encima se contradicen');
      const delta = (s1.find(x => x.ciclo === F15_CICLO_SEMBRADO) || {}).total - ((s0 || []).find(x => x.ciclo === F15_CICLO_SEMBRADO) || {}).total;
      cifras.deltaSembrado = delta;
      if (delta !== 124457) notas.push('FALLO [A]: sembrar en ' + F15_CICLO_SEMBRADO + ' una compra pagada (123457), una pendiente (1000), una anulada (50000), una diferida (70000) y una de tarjeta inactiva (9999) movio la barra ' + delta + '; esperado 124457 (solo las dos a una cuota de tarjeta activa)');
    }
    if (real.porTarjeta && 'comprasPorCiclo' in real.porTarjeta) notas.push('FALLO [A]: la vista POR TARJETA tambien trae comprasPorCiclo -> cambia una respuesta que el rediseno no debia tocar');

    // ── D: la barra lateral dice la MISMA deuda neta que la tarjeta (decision del director, 8-nov) ──
    let distintas = 0;
    for (const t of (real.tarjetas || [])) {
      const d = real.dashTodas[t.id];
      if (!d || t.deudaTotal !== d.deudaTotal) {
        distintas++;
        notas.push('FALLO [D]: la barra lateral de ' + (t.id === real.tjAct ? 'la tarjeta sembrada (saldo a favor 4321 + diferida solo-USD de 50)' : 'la tarjeta ' + t.id) +
          ' dice ' + t.deudaTotal + ' y la tarjeta ' + (d && d.deudaTotal) + ' -> el listado no descuenta lo mismo que el dashboard de la tarjeta');
      }
    }
    cifras.barraLateral = (real.tarjetas || []).length - distintas + '/' + (real.tarjetas || []).length;

    // ── B: RENDER con las respuestas reales ──
    try {
      const d = real.despues;
      const activas = (real.tarjetas || []).filter(t => t.estado === 'activa');
      const r = dibujarDashboard(raiz, { dashData: d, cardDash: real.cardDash, listo: true }, { tarjetas: real.tarjetas });
      if (r.ranuras.join() !== F15_RANURAS.join()) notas.push('FALLO [B]: las ranuras de useState de GlobalDashboard tienen forma ' + r.ranuras.join(',') + ' (esperada ' + F15_RANURAS.join(',') + ') -> se sembraria la ranura equivocada');
      const fmt = r.ctx.fmtCOP;
      const deuda = d.deudaTotalEnCop != null ? d.deudaTotalEnCop : d.deudaTotal;
      const fig = nodosConClase(r.arbol, 'dash-hero-figure')[0];
      const digitos = fmt(deuda).replace(/^-?\$/, '');
      if (!fig || (fig.hijos || []).indexOf(digitos) === -1) notas.push('FALLO [B]: la cifra grande no dice la deuda total (' + fmt(deuda) + ')');
      const leyenda = nodosConClase(nodosConClase(r.arbol, 'dash-legend')[0], 'val').map(n => numeroDe(textoPlano(n)));
      cifras.leyenda = leyenda.length;
      if ((d.deudaAvances || 0) + (d.deudaDiferidas || 0) <= deuda) {
        const suma = leyenda.slice(0, 3).reduce((s, x) => s + (x || 0), 0);
        if (suma !== Math.round(deuda)) notas.push('FALLO [B]: compras + diferidas + avances de la leyenda suman ' + suma + ' y la deuda es ' + Math.round(deuda));
      }
      const cards = nodosConClase(r.arbol, 'dash-tcard');
      cifras.tarjetas = cards.length;
      if (cards.length !== activas.length) notas.push('FALLO [B]: se dibujan ' + cards.length + ' tarjetas y hay ' + activas.length + ' activas');
      for (const card of cards) {
        const t = activas.find(x => 'Abrir ' + x.nombre === card.props['aria-label']);
        if (!t) { notas.push('FALLO [B]: una tarjeta dibujada no corresponde a ninguna activa (' + card.props['aria-label'] + ')'); continue; }
        const v = numeroDe(textoPlano(nodosConClase(nodosConClase(card, 'dash-tcard-debt')[0], 'v')[0]));
        const esperado = Math.abs(Math.round(real.cardDash[t.id].deudaTotal));
        if (v !== esperado) notas.push('FALLO [B]: la tarjeta ' + t.nombre + ' dice deuda ' + v + ' y su dashboard ' + esperado);
      }
      const nPagos = activas.reduce((s, t) => s + ((real.cardDash[t.id] || {}).extractosVencidos || []).length, 0);
      const botones = nodosConClase(r.arbol, 'dash-pago');
      cifras.pagos = botones.length;
      if (botones.length !== nPagos) notas.push('FALLO [B]: proximos pagos dibuja ' + botones.length + ' extractos y los dashboards de las tarjetas traen ' + nPagos);
      if (nPagos > 0) {
        const total = numeroDe(textoPlano(nodosConClase(nodosConClase(r.arbol, 'dash-pagos-total')[0], 'v')[0]));
        const suma = activas.reduce((s, t) => s + ((real.cardDash[t.id] || {}).extractosVencidos || []).reduce((a, x) => a + x.falta, 0), 0);
        if (total !== suma) notas.push('FALLO [B]: "Total por pagar" dice ' + total + ' y lo que falta de los extractos suma ' + suma);
      }
      const barras = nodosConClase(nodosConClase(r.arbol, 'dash-spark-bars')[0], 'b');
      cifras.barras = barras.length;
      if (barras.length !== 6) notas.push('FALLO [B]: se dibujan ' + barras.length + ' mini-barras; esperadas 6');
      else if (String(barras[5].props['aria-label']).indexOf(fmt(d.comprasCiclo)) === -1) notas.push('FALLO [B]: la ultima barra no dice la cifra del ciclo (' + fmt(d.comprasCiclo) + '): ' + barras[5].props['aria-label']);
      const tileInt = nodosConClase(r.arbol, 'dash-tile').find(n => textoPlano(n).indexOf('Intereses del mes') !== -1);
      if (!tileInt) notas.push('FALLO [B]: no se dibujo el indicador "Intereses del mes"');
      else {
        const filas = nodosConClase(tileInt, 'ds-row').map(n => decimalDe(textoPlano(nodosConClase(n, 'v')[0] || n))).filter(x => x != null);
        const suma = Math.round(filas.reduce((s, x) => s + x, 0) * 100) / 100;
        if ((d.interesesMes || 0) > 0 && Math.abs(suma - d.interesesMes) > 0.011) notas.push('FALLO [B]: las filas de intereses suman ' + suma + ' y el total es ' + d.interesesMes + ' -> falta una parte (la cola?)');
      }
    } catch (e) { notas.push('FALLO [B]: el render del Dashboard con datos reales lanzo ' + e.message); }

    // ── C: RENDER con fixture sintetico ──
    try {
      const ctx0 = montarConEstado(raiz, []);
      const hoy = ctx0.todayISO();
      const mas = (n) => { const x = new Date(hoy + 'T00:00:00'); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
      const tarjetas = [
        { id: 901, nombre: 'F15 A', banco: 'Banco F15', franquicia: 'Visa', color: '#2f6fd0', estado: 'activa', cupo_total: 1000000, deudaTotal: 900000, comprasCiclo: 10000, numDiferidasActivas: 2, numAvancesActivos: 1 },
        { id: 902, nombre: 'F15 B', banco: 'Banco F15', franquicia: 'Mastercard', color: '#7b61d9', estado: 'activa', cupo_total: 0, deudaTotal: 50000, comprasCiclo: 0, numDiferidasActivas: 0, numAvancesActivos: 0 },
        { id: 903, nombre: 'F15 C', banco: 'Banco F15', franquicia: 'Visa', color: '#3a3a3a', estado: 'inactiva', cupo_total: 500000, deudaTotal: 0, comprasCiclo: 0 }
      ];
      // La A tiene 50.000 de saldo a favor: su dashboard (850.000) difiere del listado (900.000).
      const cardDash = {
        901: { deudaTotal: 850000, deudaTotalEnCop: 850000, deudaUsd: 0, proximoCorte: { fecha: '2026-12-03' }, extractosVencidos: [
          { ciclo: '2026-10', falta: 300000, pagado: 0, fechaPago: mas(12), tipo: 'proximo' },
          { ciclo: '2026-09', falta: 20000, pagado: 5000, fechaPago: mas(-6), tipo: 'vencido' }] },
        902: { deudaTotal: 50000, deudaTotalEnCop: 50000, deudaUsd: 0, proximoCorte: { fecha: '2026-11-25' }, extractosVencidos: [
          { ciclo: '2026-10', falta: 40000, pagado: 0, fechaPago: mas(3), tipo: 'proximo' }] }
      };
      const base = { cupoTotal: 1000000, deudaTotal: 900000, deudaTotalEnCop: 900000, deudaAvances: 100000, deudaDiferidas: 300000, comprasCiclo: 10000,
        comprasPorCiclo: ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map((c, i) => ({ ciclo: c, total: i === 5 ? 10000 : 20000 + i })),
        interesesMes: 1234.56, interesesMesDiferidas: 1000, interesesMesAvances: 200, interesesComprasIntl: 0, interesesMesCuotasFinales: 34.56,
        meDeben: { total: 70000, totalUsd: 0, detalle: [{ nombre: 'F15 Tercero', color: '#888888', total: 70000, totalUsd: 0 }] } };

      const r = dibujarDashboard(raiz, { dashData: base, cardDash, listo: true }, { tarjetas });
      const chip = nodosConClase(r.arbol, 'ds-chip')[0];
      if (!chip || textoPlano(chip).indexOf('90,0 % del cupo · Uso alto') === -1) notas.push('FALLO [C1]: con 900.000 de 1.000.000 el cupo debe decir "90,0 % del cupo · Uso alto"; dice "' + (chip ? textoPlano(chip) : 'nada') + '"');
      const cards = nodosConClase(r.arbol, 'dash-tcard');
      if (cards.length !== 2) notas.push('FALLO [C2]: se dibujan ' + cards.length + ' tarjetas; esperadas las 2 activas (la inactiva no)');
      const cardA = cards.find(n => n.props['aria-label'] === 'Abrir F15 A');
      if (cardA) {
        const v = numeroDe(textoPlano(nodosConClase(nodosConClase(cardA, 'dash-tcard-debt')[0], 'v')[0]));
        if (v !== 850000) notas.push('FALLO [C2]: la tarjeta A dice deuda ' + v + '; su dashboard dice 850000 (el listado, 900000, no descuenta el saldo a favor)');
        if (textoPlano(cardA).indexOf('85,0 %') === -1) notas.push('FALLO [C2]: el medidor de la tarjeta A no dice 85,0 % del cupo');
        cardA.props.onClick();
      } else notas.push('FALLO [C2]: no se dibujo la tarjeta A');
      const cardB = cards.find(n => n.props['aria-label'] === 'Abrir F15 B');
      if (cardB && textoPlano(cardB).indexOf('Cupo sin configurar') === -1) notas.push('FALLO [C2]: una tarjeta sin cupo debe decir "Cupo sin configurar"');
      const pagos = nodosConClase(r.arbol, 'dash-pago');
      const orden = pagos.map(p => textoPlano(nodosConClase(p, 's')[0]));
      cifras.ordenPagos = orden.map(s => s.split(' · ')[0]).join(' > ');
      if (pagos.length !== 3 || orden[0].indexOf('Vencido') !== 0 || orden[1].indexOf('Vence en 3 días') !== 0 || orden[2].indexOf('Vence en 12 días') !== 0) {
        notas.push('FALLO [C3]: los pagos deben ir del mas urgente al menos (Vencido > Vence en 3 dias > Vence en 12 dias); van: ' + orden.join(' | '));
      } else {
        if (nodosConClase(pagos[1], 'dash-s-warn').length !== 1) notas.push('FALLO [C3]: a 3 dias del limite el pago debe ir en estado de aviso');
        if (nodosConClase(pagos[2], 'dash-s-neutral').length !== 1) notas.push('FALLO [C3]: a 12 dias del limite el pago va en estado neutro');
        pagos[0].props.onClick();
      }
      const total = numeroDe(textoPlano(nodosConClase(nodosConClase(r.arbol, 'dash-pagos-total')[0], 'v')[0]));
      if (total !== 360000) notas.push('FALLO [C3]: "Total por pagar" dice ' + total + '; esperado 360000');
      if (JSON.stringify(r.clics) !== JSON.stringify([[901, null], [901, 'pagos']])) notas.push('FALLO [C6]: los clics llegaron como ' + JSON.stringify(r.clics) + '; esperado abrir la tarjeta A y luego su pestaña Pagos');
      const tileInt = nodosConClase(r.arbol, 'dash-tile').find(n => textoPlano(n).indexOf('Intereses del mes') !== -1);
      const filas = tileInt ? nodosConClase(tileInt, 'ds-row').map(textoPlano) : [];
      if (filas.length !== 3 || !filas.some(f => f.indexOf('Última cuota de planes terminados') !== -1) || filas.some(f => f.indexOf('internacionales') !== -1)) {
        notas.push('FALLO [C4]: los intereses deben mostrar Diferidas, Avances y la cola (y NO internacionales, que vale 0); filas: ' + filas.join(' | '));
      }

      const rs = dibujarDashboard(raiz, { dashData: Object.assign({}, base, { deudaTotal: 1050000, deudaTotalEnCop: 1050000 }), cardDash, listo: true }, { tarjetas });
      const chipS = nodosConClase(rs.arbol, 'ds-chip')[0];
      const textoS = textoPlano(nodosConClase(rs.arbol, 'dash-hero')[0]);
      if (!chipS || textoPlano(chipS).indexOf('105,0 % del cupo · Sobrecupo') === -1 || textoS.indexOf('Sobrecupo') === -1 || nodosConClase(nodosConClase(rs.arbol, 'dash-legend')[0], 'track').length !== 0) {
        notas.push('FALLO [C5]: con la deuda por encima del cupo deben decirse "105,0 % del cupo · Sobrecupo" y "Sobrecupo", sin segmento de disponible; chip: ' + (chipS ? textoPlano(chipS) : 'nada'));
      }

      // C7: el render que llega con las tarjetas recien cargadas corre ANTES que el efecto que pide
      // sus dashboards (la bandera de carga sigue en true desde el render con la lista vacia). Ahi
      // NO se puede decir "No tienes pagos proximos": todavia no se sabe. Defecto real del primer
      // montaje de v7, visto en una captura de la app.
      const rc = dibujarDashboard(raiz, { dashData: base, cardDash: {}, listo: true }, { tarjetas });
      const textoP = textoPlano(nodosConClase(rc.arbol, 'dash-pagos')[0]);
      if (textoP.indexOf('No tienes pagos') !== -1 || textoP.indexOf('Cargando pagos') === -1) {
        notas.push('FALLO [C7]: con las tarjetas cargadas y sus dashboards aun en camino, "Proximos pagos" debe decir "Cargando pagos…"; dice: ' + textoP.slice(0, 120));
      }
    } catch (e) { notas.push('FALLO [C]: el render del Dashboard con el fixture sintetico lanzo ' + e.message); }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la serie de compras vuelve a contar las compras DIFERIDAS (la barra de un ciclo pasado deja de ser comparable con la card "Compras del ciclo")',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'dashboard.js');
    const src = leer(p);
    const aguja = "FROM compras WHERE ciclo=? AND estado != 'diferida' AND COALESCE(anulada,0) = 0\" + tjFilter);";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la consulta de la serie de compras en dashboard.js');
    fs.writeFileSync(p, src.replace(aguja, "FROM compras WHERE ciclo=? AND COALESCE(anulada,0) = 0\" + tjFilter);"), 'utf8');
  },
};

// ─── F16: el panel superior de Resumen v7 (nov-2026) ────────────────────────
//
// POR QUE EXISTE: el rediseno FUNDIO cards (deuda + cupo; corte + fecha + tasas; los dos "Me deben") y
// movio el selector de ciclo. Fundir es donde se pierden cosas sin que nada falle: una persona que
// solo debe en este corte y no aparece, un extracto ya PAGADO anunciado como "Vencio hace N dias",
// una fila que deja de sumar. F8 sigue vigilando que el panel se dibuje con sus cifras basicas; F16
// mide lo que la fusion pudo romper, con escenarios sembrados (no dependen de los datos del usuario).
const F16_PANEL_DEUDA = 'dash-hero';
function textoPanel(arbol, titulo) {
  const n = nodosConClase(arbol, 'ds-panel').find(p => { const t = nodosConClase(p, 'ds-panel-title')[0]; return t && textoPlano(t) === titulo; });
  return n ? textoPlano(n) : null;
}
function panelPorTitulo(arbol, titulo) {
  return nodosConClase(arbol, 'ds-panel').find(p => { const t = nodosConClase(p, 'ds-panel-title')[0]; return t && textoPlano(t) === titulo; }) || null;
}
const F16 = {
  id: 'F16',
  nombre: 'Resumen v7: lo que la fusion de cards pudo perder',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const dib = (data, tarjeta) => dibujarCardResumen(raiz, { data, tarjeta });

    try {
      // A. "Me deben": una fila por persona de CUALQUIERA de las dos listas.
      const r = dib({
        meDeben: { total: 450000, totalUsd: 0, detalle: [{ nombre: 'F16 Ana', color: '#111111', total: 300000 }, { nombre: 'F16 Beto', color: '#222222', total: 100000 }, { nombre: 'F16 Cami', color: '#333333', total: 50000 }] },
        meDebenCorte: { total: 127000, totalUsd: 0, detalle: [{ nombre: 'F16 Ana', color: '#111111', total: 120000 }, { nombre: 'F16 Dora', color: '#444444', total: 7000 }] },
      });
      const filas = nodosConClase(r.arbol, 'res-tabla-fila').filter(n => (n.props.className || '').indexOf('cab') === -1).map(textoPlano);
      cifras.filasMeDeben = filas.length;
      if (filas.length !== 4) F('[A]: la tabla "Me deben" tiene ' + filas.length + ' filas; esperadas 4 (3 del total + 1 que solo debe en este corte): ' + filas.join(' | '));
      const fila = (n) => filas.find(f => f.indexOf(n) !== -1) || '';
      if (fila('F16 Ana').indexOf('$120.000') === -1 || fila('F16 Ana').indexOf('$300.000') === -1) F('[A]: la fila de quien debe en las dos listas no trae sus dos montos: ' + fila('F16 Ana'));
      if (fila('F16 Beto').indexOf('—') === -1 || fila('F16 Beto').indexOf('$100.000') === -1) F('[A]: quien no debe en este corte debe mostrar "—" y su total: ' + fila('F16 Beto'));
      if (fila('F16 Dora').indexOf('$7.000') === -1 || fila('F16 Dora').indexOf('—') === -1) F('[A]: quien SOLO debe en este corte desaparecio o perdio su monto: ' + fila('F16 Dora'));
      // Cada monto en SU columna: que existan no basta, cruzar "Este corte" y "Total" los deja todos presentes.
      const celdas = (n) => { const f = nodosConClase(r.arbol, 'res-tabla-fila').find(x => textoPlano(x).indexOf(n) !== -1); const out = []; recorrerArbol(f, x => { if (x.props && x.props.role === 'cell') out.push(textoPlano(x)); }); return out; };
      const cA = celdas('F16 Ana'), cD = celdas('F16 Dora');
      if (cA[1] !== '$120.000' || cA[2] !== '$300.000') F('[A]: las columnas Este corte / Total estan cruzadas: ' + cA.join(' | '));
      if (cD[1] !== '$7.000' || cD[2] !== '—') F('[A]: quien solo debe en este corte debe tener su monto en "Este corte" y "—" en "Total": ' + cD.join(' | '));
      const tMD = textoPanel(r.arbol, 'Me deben') || '';
      if (tMD.indexOf('$127.000') === -1 || tMD.indexOf('$450.000') === -1) F('[A]: faltan las dos cifras grandes de "Me deben": ' + tMD.slice(0, 120));

      // B. Pago minimo: sus tres estados.
      const pend = textoPanel(dib({ pagoMinimo: 3000000, pagoMinimoBruto: 3000000, montoPagadoExtracto: 0, comprasCiclo: 1000000, cuotasCorte: 2000000 }).arbol, 'Pago mínimo') || '';
      if (pend.indexOf('Sin abonos') === -1 || pend.indexOf('Compras del ciclo') === -1 || pend.indexOf('$2.000.000') === -1) F('[B/pendiente]: ' + pend.slice(0, 140));
      const parc = dib({ pagoMinimo: 2500000, pagoMinimoBruto: 3000000, montoPagadoExtracto: 500000 });
      const tParc = textoPanel(parc.arbol, 'Pago mínimo') || '';
      if (tParc.indexOf('$2.500.000') === -1 || tParc.indexOf('Abonado $500.000') === -1 || tParc.indexOf('de $3.000.000') === -1) F('[B/parcial]: debe mostrar lo que falta y "Abonado X de Y": ' + tParc.slice(0, 140));
      const pag = dib({ pagoMinimoBruto: 3000000, montoPagadoExtracto: 3000000, extractoCiclo: { estado: 'pagado', pago_minimo: 3000000, monto_pagado: 3000000, fecha_pagado: '2026-09-15' }, fechaPago: { fecha: '2026-09-02', diasFaltan: -6, esManual: false } });
      const tPag = textoPanel(pag.arbol, 'Pago mínimo') || '';
      if (tPag.indexOf('Pagado el 15 sep') === -1 || tPag.indexOf('$3.000.000') === -1) F('[B/pagado]: ' + tPag.slice(0, 140));

      // C. Fecha limite: un extracto PAGADO no "vencio", aunque su fecha ya haya pasado.
      const tFPag = textoPanel(pag.arbol, 'Fechas y tasas') || '';
      if (tFPag.indexOf('Venció') !== -1 || tFPag.indexOf('Extracto pagado') === -1) F('[C]: un ciclo ya pagado se anuncia como vencido: ' + tFPag.slice(0, 120));
      const est = (diasFaltan, esManual) => textoPanel(dib({ fechaPago: { fecha: '2026-09-15', diasFaltan, esManual: !!esManual } }).arbol, 'Fechas y tasas') || '';
      if (est(-6).indexOf('Venció hace 6 días') === -1) F('[C]: sin pagar y con la fecha pasada debe decir "Venció hace 6 días"');
      if (est(3).indexOf('Vence en 3 días') === -1) F('[C]: a 3 dias debe decir "Vence en 3 días"');
      if (est(0).indexOf('Vence hoy') === -1) F('[C]: el dia limite debe decir "Vence hoy"');
      if (est(20, true).indexOf('Manual') === -1) F('[C]: una fecha manual perdio su etiqueta');
      const lapiz = buscarNodo(panelPorTitulo(r.arbol, 'Fechas y tasas'), n => n.type === 'button' && n.props && /Editar la fecha/.test(String(n.props.title || '')));
      if (!lapiz || typeof lapiz.props.onClick !== 'function') F('[C]: desaparecio el boton para editar la fecha de pago');

      // D. Intereses: las filas suman el total, con la cola.
      const ri = dib({ interesesMes: 1234.56, interesesMesDiferidas: 1000, interesesMesAvances: 200, interesesComprasIntl: 0, interesesMesCuotasFinales: 34.56 });
      const pInt = panelPorTitulo(ri.arbol, 'Intereses del mes');
      const vals = nodosConClase(pInt, 'ds-row').map(n => decimalDe(textoPlano(nodosConClase(n, 'v')[0])));
      const sumaI = Math.round(vals.reduce((s, x) => s + (x || 0), 0) * 100) / 100;
      if (sumaI !== 1234.56) F('[D]: las filas de intereses suman ' + sumaI + ' y el total es 1234.56');

      // E. La leyenda reparte la deuda; sobrecupo y tarjeta sin cupo.
      const re = dib({ deudaTotal: 10000000, deudaTotalEnCop: 10000000, deudaAvances: 1000000, deudaDiferidas: 4000000 });
      const leg = nodosConClase(nodosConClase(re.arbol, 'dash-legend')[0], 'val').map(n => numeroDe(textoPlano(n)));
      if (leg.slice(0, 3).reduce((s, x) => s + x, 0) !== 10000000) F('[E]: compras + diferidas + avances no reparten la deuda: ' + leg.join(','));
      const sc = textoPlano(nodosConClase(dib({ deudaTotal: 45000000, deudaTotalEnCop: 45000000 }).arbol, F16_PANEL_DEUDA)[0]);
      if (sc.indexOf('$5.000.000') === -1 || sc.indexOf('112,5 % del cupo · Sobrecupo') === -1) F('[E]: el sobrecupo debe decir el exceso en positivo y el porcentaje real: ' + sc.slice(0, 140));
      const sinCupo = textoPlano(nodosConClase(dibujarCardResumen(raiz, { tarjeta: { cupo_total: 0 } }).arbol, F16_PANEL_DEUDA)[0]);
      if (sinCupo.indexOf('Sin configurar') === -1 || sinCupo.indexOf('% del cupo') !== -1) F('[E]: una tarjeta sin cupo no puede anunciar un % del cupo: ' + sinCupo.slice(0, 140));

      // F. Tarjeta dual: los dolares no se pierden al fundir.
      const rd = dib({ dualExtracto: true, deudaTotal: 4000000, deudaTotalEnCop: 4400000, deudaUsd: 100, trmUsdCop: 4000, comprasTotalPendientesUsd: 60, deudaDiferidasUsd: 40, pagoMinimoUsd: 30, minimoUsd: 30, interesesMesUsd: 2, interesesComprasUsd: 2 });
      const tHero = textoPlano(nodosConClase(rd.arbol, F16_PANEL_DEUDA)[0]);
      ['USD $100.00', 'USD $60.00', 'USD $40.00', 'En dólares', '$400.000', 'TRM de referencia'].forEach(x => { if (tHero.indexOf(x) === -1) F('[F]: en una tarjeta dual el panel de deuda perdio "' + x + '"'); });
      const tUsd = textoPanel(rd.arbol, 'Pago mínimo en dólares') || '';
      if (tUsd.indexOf('USD $30.00') === -1) F('[F]: falta el pago minimo en dolares: ' + tUsd.slice(0, 120));
      if (!panelPorTitulo(rd.arbol, 'Pago mínimo en pesos')) F('[F]: en una tarjeta dual el minimo debe decir que es en pesos');

      // G. Un solo selector de ciclo, junto a "Datos del corte", y sigue gobernando las tablas.
      const c = r.ctx;
      const picks = [];
      recorrerArbol(r.arbol, n => { if (n.type === c.CicloPicker) picks.push(n); });
      cifras.selectores = picks.length;
      if (picks.length !== 1) F('[G]: hay ' + picks.length + ' selectores de ciclo; debe haber exactamente uno');
      else {
        const cab = nodosConClase(r.arbol, 'res-section-head')[0];
        if (!cab || !buscarNodo(cab, n => n === picks[0])) F('[G]: el selector de ciclo no esta junto a "Datos del corte"');
        const ranura = c.__hooks.indexOf(TARJETA_F8.ciclo_sugerido);
        if (picks[0].props.value !== TARJETA_F8.ciclo_sugerido) F('[G]: el selector no muestra el ciclo vigente de la vista');
        c.__setState.length = 0;
        picks[0].props.onChange('2026-05');
        if (!c.__setState.some(x => x.ranura === ranura && x.valor === '2026-05')) F('[G]: cambiar el selector no actualiza el estado `ciclo` de la vista');
        // El ciclo elegido tiene que llegar a las cuatro cargas: datos del corte y las tres tablas.
        const urls = [];
        const espia = (url) => { urls.push(String(url)); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]), text: () => Promise.resolve('[]') }); };
        const conCiclo = dibujarCardResumen(raiz, { ciclo: '2026-05', fetch: espia });
        if (conCiclo.ctx.__hooks[4] !== TARJETA_F8.ciclo_sugerido) F('[G]: la ranura 4 ya no es `ciclo` -> el fixture sembraria otra variable');
        conCiclo.ctx.__efectos.forEach(x => { try { x.fn(); } catch (e) { /* los efectos ajenos a la carga no importan aqui */ } });
        cifras.cargasConCiclo = urls.filter(u => u.indexOf('ciclo=2026-05') !== -1).length;
        ['/dashboard', '/compras', '/avances', '/diferidas'].forEach(ruta => {
          if (!urls.some(u => u.indexOf(ruta) !== -1 && u.indexOf('ciclo=2026-05') !== -1)) F('[G]: la carga de ' + ruta + ' no usa el ciclo elegido en el selector');
        });
      }
    } catch (e) { F('renderizando el panel superior: ' + e.message); }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la tabla "Me deben" deja fuera a quien solo debe en este corte (la fusion de las dos tarjetas pierde personas)',
  mutar(raiz) {
    const aguja = "(corte.detalle || []).forEach(d => { const x = fila(d); x.corte = d.total || 0; x.corteUsd = d.totalUsd || 0; });";
    if (!mutarEnAlgunaPieza(raiz, aguja, "(corte.detalle || []).forEach(d => { const x = porNombre[d.nombre]; if (!x) return; x.corte = d.total || 0; x.corteUsd = d.totalUsd || 0; });")) {
      throw new Error('no se encontro la fusion de "Me deben" en el panel de Resumen');
    }
  },
};

// ─── F17: la app arranca SIN internet (nov-2026) ─────────────────────────────
//
// POR QUE EXISTE: React se cargaba de unpkg.com con la version sin fijar (react@18): sin red la
// ventana quedaba en blanco, y cualquier 18.x publicada afuera cambiaba la app sin que nadie la
// entregara. Volver a poner una URL externa es de una linea y ningun otro detector lo veria (F1 se
// salta las URLs a proposito, y en la suite React siempre es un doble). Por eso F17 mira lo que la
// pagina pide al abrirse y EJECUTA los archivos incluidos, para saber que son el React que dicen.
const F17_VERSION_REACT = '18.3.1';
const F17_ORDEN = ['vendor/react.production.min.js', 'vendor/react-dom.production.min.js', 'js/core.js'];
const F17 = {
  id: 'F17',
  nombre: 'La app arranca sin internet (React y fuente incluidos)',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const html = leer(INDEX(raiz));
    const externos = [];
    const re = /<(?:script|link|img|iframe)\b[^>]*?\b(?:src|href)\s*=\s*["'](https?:)?\/\/[^"']+["']/gi;
    let m;
    while ((m = re.exec(html)) !== null) externos.push(m[0].slice(0, 110));
    (html.match(/@import\s+[^;]*https?:|url\(\s*["']?https?:/gi) || []).forEach(x => externos.push(x.slice(0, 110)));
    cifras.recursosExternos = externos.length;
    if (externos.length) notas.push('FALLO: la pagina pide recursos a internet al abrirse: ' + externos.join(' | '));

    const { tags } = analizarIndexHtml(INDEX(raiz));
    const srcs = tags.filter(t => t.src).map(t => t.src);
    const pos = F17_ORDEN.map(x => srcs.indexOf(x));
    if (pos.some(x => x === -1)) notas.push('FALLO: index.html no carga ' + F17_ORDEN.filter((x, i) => pos[i] === -1).join(', '));
    else if (!(pos[0] < pos[1] && pos[1] < pos[2])) notas.push('FALLO: orden de carga roto; tiene que ser ' + F17_ORDEN.join(' -> ') + ' (hallado: ' + srcs.slice(0, 3).join(', ') + ')');

    // Se EJECUTAN: que el archivo exista no dice que sea React, ni cual.
    try {
      const sandbox = {};
      sandbox.globalThis = sandbox; sandbox.self = sandbox;
      const ctx = vm.createContext(sandbox);
      vm.runInContext(leer(path.join(raiz, 'public', 'vendor', 'react.production.min.js')), ctx);
      vm.runInContext(leer(path.join(raiz, 'public', 'vendor', 'react-dom.production.min.js')), ctx);
      cifras.react = sandbox.React && sandbox.React.version;
      cifras.reactDom = sandbox.ReactDOM && sandbox.ReactDOM.version;
      if (cifras.react !== F17_VERSION_REACT) notas.push('FALLO: el React incluido es ' + cifras.react + '; se esperaba ' + F17_VERSION_REACT);
      // ReactDOM 18.3.1 reporta "18.3.1-next-...": lo que se fija es que sea de la 18.3.1.
      if (String(cifras.reactDom).indexOf(F17_VERSION_REACT) !== 0) notas.push('FALLO: el ReactDOM incluido es ' + cifras.reactDom + '; se esperaba ' + F17_VERSION_REACT);
      if (!sandbox.ReactDOM || typeof sandbox.ReactDOM.createRoot !== 'function') notas.push('FALLO: el ReactDOM incluido no expone createRoot, que es lo que usa el bootstrap');
    } catch (e) { notas.push('FALLO: los archivos de React no se pueden ejecutar: ' + e.message); }

    // La fuente local que declara el CSS tiene que existir.
    const fuentes = (html.match(/url\(fonts\/[^)]+\)/g) || []).map(x => x.slice(4, -1));
    cifras.fuentes = fuentes.length;
    if (!fuentes.length) notas.push('FALLO: el CSS ya no declara la fuente local');
    fuentes.forEach(f => { if (!fs.existsSync(path.join(raiz, 'public', f))) notas.push('FALLO: falta la fuente ' + f); });

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'React vuelve a cargarse de unpkg.com (sin internet la ventana queda en blanco)',
  mutar(raiz) {
    const p = INDEX(raiz);
    const src = leer(p);
    const aguja = '<script src="vendor/react.production.min.js"></script>';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la etiqueta local de React en index.html');
    fs.writeFileSync(p, src.replace(aguja, '<script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>'), 'utf8');
  },
};

// ─── F18: las tablas del Resumen v7 (nov-2026) ───────────────────────────────
//
// POR QUE EXISTE: la barra Movimientos/Compras/Diferidas/Avances suma lo que entra al corte, y una
// compra diferida se ve en dos tablas el mes en que se hizo. Sumarla dos veces infla el corte sin que
// nada se rompa a la vista, y un plan anulado o liquidado sigue listado aunque el banco ya no lo cobre.
// Lo demas son decisiones del director que se pierden con un cambio de una linea: los botones de accion
// solo con el raton encima, y la cuota resaltada del ciclo que se mira. Escenario sembrado.
const F18_COMPRAS = [
  { id: 921, fecha: '2026-08-20', descripcion: 'COMPRA NORMAL F18', valor_cop: 100000, estado: 'pendiente', ciclo: '2026-08', notas: null, monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 922, fecha: '2026-08-18', descripcion: 'COMPRA ABONADA F18', valor_cop: 200000, estado: 'pendiente', ciclo: '2026-08', notas: null, monto_abonado: 50000, monto_bolsillo: 0, persona_id: null },
  { id: 923, fecha: '2026-08-15', descripcion: 'DIFERIDA PRIMER MES F18', valor_cop: 90000, estado: 'diferida', ciclo: '2026-08', notas: null, diferida_id: 811, cuotaCorte: 30000, cuota_num: 1, cuotas_total: 3, monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 924, fecha: '2026-06-10', descripcion: 'SELLADA CUOTA 3 F18', valor_cop: 40000, estado: 'pendiente', ciclo: '2026-08', notas: 'Cuota 3/4 sellada por reprogramacion de saldo (6->4)', monto_abonado: 0, monto_bolsillo: 0, persona_id: null },
  { id: 925, fecha: '2026-08-12', descripcion: 'COMPRA ANULADA F18', valor_cop: 70000, estado: 'pagado', ciclo: '2026-08', notas: null, anulada: 1, monto_abonado: 70000, monto_bolsillo: 0, persona_id: null },
];
const F18_DIFERIDAS = [
  { id: 811, etiqueta: 'PLAN ACTIVO F18', monto: 90000, tasa_mv: 0.02, num_cuotas: 3, fecha_compra: '2026-08-15', estado: 'activo', saldoActual: 60000, cuotaCorte: 30000, cuotasRestantes: 2,
    ciclos: ['2026-08', '2026-09', '2026-10'], compra_id: 923, grupo_id: null, es_de_tercero: false, persona_id: null, monto_bolsillo: 0, bolsillo_por_cuota: {}, bloqueo_banco: null, es_usd_pura: false, tiene_abono_parcial: false, tercero_con_reembolso: false, reprog_total: null },
  { id: 812, etiqueta: 'PLAN ANULADO F18', monto: 55555, tasa_mv: 0, num_cuotas: 3, fecha_compra: '2026-06-02', estado: 'anulado', saldoActual: 0, cuotaCorte: 55555, cuotasRestantes: 0,
    ciclos: ['2026-08'], compra_id: 926, grupo_id: null, es_de_tercero: false, persona_id: null, monto_bolsillo: 0, bolsillo_por_cuota: {}, bloqueo_banco: null, es_usd_pura: false, tiene_abono_parcial: false, tercero_con_reembolso: false, reprog_total: null },
  { id: 'sellada-924', _sellada: true, etiqueta: 'SELLADA CUOTA 3 DIF F18', fecha_compra: '2026-06-10', cuotaCorte: 40000, saldoActual: 40000, cuotasRestantes: 0, ciclos: ['2026-08'], cuota_num_sellada: 3, reprog_total_sellada: 4,
    estado_sellada: 'pendiente', es_de_tercero: false, persona_id: null, compra_id: 924, valor_cop: 40000, interes_sellado: 0, monto_bolsillo: 0, bolsillo_por_cuota: {} },
];
const F18_AVANCES = [
  { id: 701, etiqueta: 'AVANCE ACTIVO F18', monto: 300000, tasa_mv: 0.02, plazo: 12, fecha_desembolso: '2026-05-01', estado: 'activo', saldoActual: 200000, cuotaCorte: 25000, ciclos: ['2026-07', '2026-08'], bolsillo_por_cuota: {} },
  { id: 702, etiqueta: 'AVANCE LIQUIDADO F18', monto: 99990, tasa_mv: 0.02, plazo: 12, fecha_desembolso: '2026-05-01', estado: 'liquidado', saldoActual: 0, cuotaCorte: 9999, ciclos: ['2026-08'], bolsillo_por_cuota: {} },
];
const F18_DETALLE = { id: 811, etiqueta: 'PLAN ACTIVO F18', tasa_mv: 0.02, num_cuotas: 3, fecha_compra: '2026-06-15', reprog_total: null, compra_id: 923, grupo_id: null, es_usd_pura: false,
  bloqueo_banco: null, tiene_abono_parcial: false, tercero_con_reembolso: false, resumen: { cuotaCapitalFija: 30000, totalIntereses: 300, saldoActual: 60000 },
  amortizacion: [
    { numCuota: 1, fechaCorte: '2026-07-30', dias: 30, saldoInicial: 90000, interesPeriodo: 100, interesTotal: 0, cuotaCapital: 30000, totalPagar: 30000 },
    { numCuota: 2, fechaCorte: '2026-08-30', dias: 31, saldoInicial: 60000, interesPeriodo: 200, interesTotal: 300, cuotaCapital: 30000, totalPagar: 30300 },
    { numCuota: 3, fechaCorte: '2026-09-30', dias: 30, saldoInicial: 30000, interesPeriodo: 0, interesTotal: 0, cuotaCapital: 30000, totalPagar: 30000 },
  ] };
const F18 = {
  id: 'F18',
  nombre: 'Tablas del Resumen v7: sumas sin duplicar, hover y amortizacion',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    // Estas celdas mezclan numeros y listas ([texto, <span>]): se leen enteras, sin perder nada.
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const textoPlano = n => crudo(n).replace(/\s+/g, ' ').trim();
    const esc = { compras: F18_COMPRAS, diferidas: F18_DIFERIDAS, avances: F18_AVANCES };
    let r;
    try { r = dibujarCardResumen(raiz, Object.assign({ selDiferida: 811, detalleDiferida: F18_DETALLE }, esc)); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando CardResumen: ' + e.message]); }
    const tablas = nodosConClase(r.arbol, 'tb-t');
    const tabla = etiqueta => tablas.find(t => t.props['aria-label'] === etiqueta);
    const tCompras = tabla('Compras del ciclo'), tDif = tabla('Diferidas del ciclo'), tAv = tabla('Avances del ciclo');
    if (!tCompras || !tDif || !tAv) return resultado(false, { tablas: tablas.length }, ['FALLO de sanidad: la vista inicial tiene que mostrar las tres tablas (hay ' + tablas.length + ')']);

    // [A] Una compra diferida sale en Compras SOLO en el ciclo en que se hizo.
    const c = textoPlano(tCompras), d = textoPlano(tDif);
    if (c.indexOf('DIFERIDA PRIMER MES F18') === -1) F('[A]: la diferida del mes en que se hizo no aparece en Compras');
    if (d.indexOf('PLAN ACTIVO F18') === -1) F('[A]: la diferida del primer mes no aparece en Diferidas (se pierde el acceso a su plan)');
    if (c.indexOf('SELLADA CUOTA 3 F18') !== -1) F('[A]: la cuota sellada de un mes POSTERIOR al de la compra sigue en Compras');
    if (d.indexOf('SELLADA CUOTA 3 DIF F18') === -1) F('[A]: la cuota sellada de un mes posterior desaparecio tambien de Diferidas');
    if (c.indexOf('Cuenta en Diferidas') === -1) F('[A]: la diferida del primer mes no avisa que se cuenta en Diferidas');

    // [B] La barra: cada cobro una sola vez, y solo lo que el banco cobra.
    const barra = {};
    nodosConClase(r.arbol, 'tb-tab').forEach(t => {
      const nom = textoPlano(nodosConClase(t, 'l')[0]).replace(/\s*\d+$/, '');
      barra[nom] = { valor: textoPlano(nodosConClase(t, 'v')[0]), n: parseInt(textoPlano(nodosConClase(t, 'n')[0]), 10) };
    });
    cifras.barra = Object.keys(barra).map(k => k + '=' + (barra[k] ? barra[k].valor + '/' + barra[k].n : '?')).join(' ');
    const espera = { Compras: ['$250.000', 4], Diferidas: ['$70.000', 3], Avances: ['$25.000', 2], Movimientos: ['$345.000', 8] };
    Object.keys(espera).forEach(k => {
      const b = barra[k];
      if (!b) { F('[B]: falta la pestana "' + k + '" en la barra'); return; }
      if (b.valor !== espera[k][0]) F('[B]: "' + k + '" suma ' + b.valor + ' y deberia sumar ' + espera[k][0]);
      if (b.n !== espera[k][1]) F('[B]: "' + k + '" cuenta ' + b.n + ' filas y deberian ser ' + espera[k][1]);
    });

    // [C] Editar, eliminar, reversar y ordenar: solo con el raton sobre su fila, en el dibujo y en el CSS.
    const titulos = /^Editar|^Eliminar|^Reversar|^Mover |^Reprogramar el saldo|n[uú]mero de cuotas|no permite cambiar/;
    let acciones = 0, sueltas = [];
    (function andar(n, dentro) {
      if (n == null || typeof n === 'boolean') return;
      if (Array.isArray(n)) { n.forEach(x => andar(x, dentro)); return; }
      if (typeof n !== 'object') return;
      const cl = n.props && typeof n.props.className === 'string' ? n.props.className.split(' ') : [];
      const es = dentro || cl.indexOf('b') !== -1;
      if (n.type === 'button' && n.props && typeof n.props.title === 'string' && titulos.test(n.props.title) && cl.indexOf('btn-ghost') === -1) { acciones++; if (!es) sueltas.push(n.props.title); }
      (n.hijos || []).forEach(h => andar(h, es));
    })(tablas, false);
    cifras.acciones = acciones;
    if (!acciones) F('[C]: de sanidad, no se encontro ningun boton de accion en las tablas');
    if (sueltas.length) F('[C]: estos botones quedan visibles sin el raton encima: ' + sueltas.slice(0, 4).join(' | '));
    const css = leer(INDEX(raiz));
    if (css.indexOf('.tb-t .b { visibility: hidden; }') === -1) F('[C]: el CSS ya no oculta los botones de accion');
    if (css.indexOf('.tb-t tr.f:hover .b { visibility: visible; }') === -1) F('[C]: el CSS ya no enciende los botones solo con el raton sobre su fila');
    if (/\.tb-t[^{}]*:focus-within/.test(css)) F('[C]: volvio :focus-within en las tablas (un clic deja los botones encendidos sin el raton)');
    if (css.indexOf('.tb-t tr.f > td { border-bottom: 1px solid var(--line); }') === -1) F('[C]: se perdio la linea tenue entre filas');
    // El renglon "Int." solo existe cuando la columna Interes se oculta: sin esta especificidad, .tb .sub lo enciende siempre.
    if (css.indexOf('.tb .int-inline { display: none; }') === -1 && !/\.tb \.int-inline \{ display: none; \}/.test(css)) F('[C]: el renglon "Int." se ve tambien con la columna Interes presente');

    // [D] Amortizacion: bajo SU fila, con la cuota del ciclo mirado y el interes diferido por resta.
    const det = nodosConClase(tDif, 'tb-det');
    cifras.detalles = det.length;
    if (det.length !== 1) F('[D]: la diferida abierta deberia desplegar exactamente una amortizacion y hay ' + det.length);
    else {
      const filas = nodosConClase(det[0], 'actual');
      if (filas.length !== 1) F('[D]: deberia resaltarse exactamente una cuota y hay ' + filas.length);
      else if (textoPlano(filas[0]).indexOf('30 ago') === -1) F('[D]: la cuota resaltada no es la del ciclo que se esta viendo (2026-08): "' + textoPlano(filas[0]).slice(0, 50) + '"');
      if (filas.length === 1) {
        const dif = nodosConClase(filas[0], 'x-dif')[0];
        const texto = dif ? textoPlano(dif) : '';
        if (texto !== '$100,00') F('[D]: el interes diferido de la cuota deberia ser total - periodo ($100,00) y es "' + texto + '"');
      }
      const otros = nodosConClase(det[0], 'x-dif').filter(n => n.type === 'td').map(textoPlano).filter(Boolean);
      if (otros.length !== 1) F('[D]: solo la cuota que cobra por encima de su periodo lleva interes diferido; hay ' + otros.length + ' celdas llenas');
      if (nodosConClase(det[0], 'ds-seg').length !== 3) F('[D]: el avance del plan deberia tener un segmento por cuota');
    }
    // [E] El interes de una compra internacional lo cobra el extracto siguiente: se ve en su fila y dice
    // cuando, pero no suma en este corte. La que cobra este mismo mes (la cuenta de antes) si suma.
    const intl = (id, desc, x) => Object.assign({ id, fecha: '2026-08-10', descripcion: desc, valor_cop: 100000, estado: 'pendiente', ciclo: '2026-08', notas: null, es_internacional: 1, tasa_intl: 0.02, monto_abonado: 0, monto_bolsillo: 0, persona_id: null }, x);
    const e2 = dibujarCardResumen(raiz, { diferidas: [], compras: [intl(931, 'INTL DESPUES F18', { interes_intl: 7777, interes_intl_ciclo: '2026-09', monto_bolsillo: 100000, estado: 'bolsillo' }), intl(932, 'INTL ESTE MES F18', { interes_intl: 3333, interes_intl_ciclo: '2026-08' })],
      data: { interesesComprasIntl: 4444, interesesComprasIntlDe: '2026-07', interesesMesCuotasFinales: 1111 } });
    const filaDe = t => { let h = null; recorrerArbol(e2.arbol, n => { if (!h && n.type === 'tr' && textoPlano(n).indexOf(t) !== -1) h = n; }); return h ? textoPlano(h) : ''; };
    const despues = filaDe('INTL DESPUES F18'), ahora = filaDe('INTL ESTE MES F18');
    cifras.intl = despues.slice(0, 120);
    if (despues.indexOf('$7.777') === -1 || despues.indexOf('Se cobra en septiembre') === -1) F('[E]: la fila no dice el interes ni que mes lo cobra: "' + despues + '"');
    if (despues.indexOf('$107.777') !== -1) F('[E]: suma en este corte un interes que cobra el siguiente: "' + despues + '"');
    if (/Falta/.test(despues)) F('[E]: le pide apartar este mes el interes del siguiente: "' + despues + '"');
    if (ahora.indexOf('$103.333') === -1 || /Se cobra en/.test(ahora)) F('[E]: el interes que cobra este mismo mes deberia sumar sin nota: "' + ahora + '"');
    const todo = textoPlano(e2.arbol);
    if (!/internacional(es)? de julio/.test(todo)) F('[E]: el panel no dice de que mes son las compras cuyo interes cobra este extracto');
    if (todo.split('Última cuota de planes terminados').length !== 3) F('[E]: la ultima cuota de los planes terminados tiene que verse en el pago minimo y en los intereses');

    const orden = (tDif.hijos || []).reduce((a, h) => a.concat(h), []).filter(h => h && h.type === 'tbody').reduce((a, t) => a.concat(t.hijos), []);
    const planos = []; (function ap(x) { if (Array.isArray(x)) x.forEach(ap); else if (x) planos.push(x); })(orden);
    const i = planos.findIndex(n => n.type === 'tr' && textoPlano(n).indexOf('PLAN ACTIVO F18') !== -1 && !(n.props.className || '').includes('tb-det'));
    if (i === -1 || !planos[i + 1] || (planos[i + 1].props.className || '') !== 'tb-det') F('[D]: la amortizacion no se abre justo debajo de su fila');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la barra vuelve a sumar en Compras la cuota de una diferida (se cobra dos veces en el total del corte)',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'resumen.js');
    const src = leer(p);
    const aguja = 'if (esCuotaDeDiferida(c)) return;            // su cuota se suma una sola vez, en Diferidas';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la exclusion de la cuota diferida en resumen.js');
    fs.writeFileSync(p, src.replace(aguja, ''), 'utf8');
  },
};

// ─── F19: la pestana Pagos v7 (nov-2026) ─────────────────────────────────────
//
// POR QUE EXISTE: la linea de tiempo reemplazo dos cosas que engañaban o sobraban: un contador que
// tomaba los meses futuros por deuda, y una lista aparte de pagos que era el UNICO sitio para revertir
// uno. Al quitar esa lista, cualquier pago que no quede bajo su mes se vuelve irreversible sin que nada
// se rompa a la vista. Escenario sembrado, con fechas muy lejanas para no depender del dia de hoy.
const F19_BASE = { fecha_pagado: null, monto_pagado: 0, pago_total: 500000, compras: 0, diferidas_total: 0, avances_total: 0, intereses_intl: 0, detalle_compras: [], detalle_avances: [], detalle_diferidas: [], estado_usd: 'no_aplica', dual_extracto: false, pago_minimo_usd: 0, monto_pagado_usd: 0, tiene_oficial: false, oficial_es_ajuste: false, creditos_reverso: [], credito_reverso_total: 0, es_fecha_pago_manual: false, es_corte_adelantado: false };
const f19Ext = (id, ciclo, estado, corte, limite, minimo, extra) => Object.assign({}, F19_BASE, { id, ciclo, estado, fecha_corte: corte, fecha_pago: limite, pago_minimo: minimo, compras: minimo, detalle_compras: [{ id, fecha: ciclo + '-10', descripcion: 'COMPRA F19 ' + ciclo, total: minimo, interes_intl: 0, grupo_id: null }] }, extra);
const F19_EXTRACTOS = [
  f19Ext(1, '2020-02', 'pagado', '2020-02-28', '2020-03-15', 100000, { monto_pagado: 100000, fecha_pagado: '2020-03-10' }),
  f19Ext(2, '2020-03', 'pagado', '2020-03-30', '2020-04-15', 200000, { monto_pagado: 200000, fecha_pagado: '2020-04-12' }),
  f19Ext(3, '2020-04', 'pendiente', '2020-04-30', '2020-05-15', 90000, { monto_pagado: 30000 }),
  f19Ext(4, '2020-05', 'pagado', '2020-05-30', '2020-06-15', 40000, { monto_pagado: 40000, fecha_pagado: '2020-06-10', dual_extracto: true, pago_minimo_usd: 50, monto_pagado_usd: 20, estado_usd: 'pendiente' }),
  f19Ext(5, '2090-01', 'pendiente', '2090-01-30', '2090-02-15', 11000, {}),
  f19Ext(6, '2090-02', 'pendiente', '2090-02-28', '2090-03-15', 22000, {}),
];
const F19_PAGOS = [
  { id: 1, ciclo: '2020-02', fecha: '2020-03-10', monto: 100000, tipo: 'pago_minimo', moneda: 'COP' },
  { id: 2, ciclo: '2020-03', fecha: '2020-04-05', monto: 120000, tipo: 'abono_extracto', moneda: 'COP' },
  { id: 3, ciclo: '2020-03', fecha: '2020-04-12', monto: 80000, tipo: 'abono_extracto', moneda: 'COP' },
  { id: 4, ciclo: '2020-03', fecha: '2020-04-13', monto: 9990, tipo: 'abono_capital', moneda: 'COP' },
  { id: 5, ciclo: '2020-04', fecha: '2020-05-05', monto: 30000, tipo: 'abono_extracto', moneda: 'COP' },
  { id: 6, ciclo: '2019-01', fecha: '2019-02-05', monto: 7777, tipo: 'abono_extracto', moneda: 'COP' },
];
const F19 = {
  id: 'F19',
  nombre: 'Pestana Pagos v7: linea de tiempo y cada pago reversible bajo su mes',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const tieneClase = (n, c) => !!(n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) !== -1);
    const TJ = { id: 19, nombre: 'T', dia_corte: 30, banco: 'Banco', franquicia: 'Visa', ciclo_vigente: '2090-01' };
    const dibujar = (vista, abierto, listo) => {
      const sem = []; sem[0] = F19_EXTRACTOS; sem[1] = F19_PAGOS; sem[8] = abierto == null ? null : abierto; sem[9] = vista; sem[10] = listo !== false;
      const c = montarConEstado(raiz, sem);
      const arbol = c.Pagos({ tarjeta: TJ, onDataChange: () => {} });
      return { arbol, hooks: c.__hooks || [] };
    };
    let pag, pp, pr;
    try { pag = dibujar('pagados'); pp = dibujar('porpagar'); pr = dibujar('proximos'); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando la pestana Pagos: ' + e.message]); }
    if (pag.hooks[9] !== 'pagados' || pag.hooks[10] !== false) return resultado(false, {}, ['FALLO de sanidad: las ranuras 9 (vista) y 10 (listo) de Pagos cambiaron de orden -> el escenario sembraria otra variable']);
    const filasDe = arbol => { const t = nodosConClase(arbol, 'pg-tabla')[0]; const out = []; if (t) recorrerArbol(t, n => { if (n.type === 'tr' && n.props && (tieneClase(n, 'f') || tieneClase(n, 'tb-det'))) out.push(n); }); return out; };

    // [A] Cada mes en su lugar: lo futuro NO es deuda exigible.
    const barra = {};
    nodosConClase(pag.arbol, 'tb-tab').forEach(t => { barra[texto(nodosConClase(t, 'l')[0]).replace(/\s*\d+$/, '')] = { v: texto(nodosConClase(t, 'v')[0]), n: parseInt(texto(nodosConClase(t, 'n')[0]), 10) }; });
    cifras.barra = Object.keys(barra).map(k => k + '=' + barra[k].v + '/' + barra[k].n).join(' ');
    const espera = { Pagados: ['$300.000', 2], 'Por pagar': ['$60.000+ USD $30.00', 2], 'Próximos': ['$33.000', 2] };
    Object.keys(espera).forEach(k => {
      const b = barra[k];
      if (!b) { F('[A]: falta "' + k + '" en la barra'); return; }
      if (b.v !== espera[k][0]) F('[A]: "' + k + '" suma "' + b.v + '" y deberia sumar "' + espera[k][0] + '"');
      if (b.n !== espera[k][1]) F('[A]: "' + k + '" tiene ' + b.n + ' extractos y deberian ser ' + espera[k][1]);
    });

    // [B] Lo viejo no vuelve.
    const src = leer(path.join(raiz, 'public', 'js', 'pagos.js'));
    ['Historial de Pagos', 'Historial de Extractos', 'Extractos Pendientes', 'Total Pagado Historico', 'renderExtractoTable'].forEach(x => { if (src.indexOf(x) !== -1) F('[B]: volvio "' + x + '" a la pestana Pagos'); });

    // [C] Cada pago bajo su mes, y ninguno sin su reversa.
    const fp = filasDe(pag.arbol);
    const i = fp.findIndex(n => texto(n).indexOf('Marzo 2020') === 0);
    if (i === -1) F('[C]: de sanidad, no aparece el mes con varios pagos');
    else if (!(fp[i + 1] && tieneClase(fp[i + 1], 'hija') && fp[i + 2] && tieneClase(fp[i + 2], 'hija') && fp[i + 3] && tieneClase(fp[i + 3], 'hija'))) F('[C]: los pagos del mes no quedan justo debajo de su mes');
    const reversas = (arbol) => { const l = []; recorrerArbol(arbol, n => { if (n.type === 'button' && n.props && n.props.title === 'Revertir este pago') l.push(n); }); return l; };
    const rPag = reversas(pag.arbol), rPP = reversas(pp.arbol);
    cifras.reversas = rPag.length + '+' + rPP.length;
    if (rPag.length + rPP.length !== F19_PAGOS.length) F('[C]: hay ' + F19_PAGOS.length + ' pagos y solo ' + (rPag.length + rPP.length) + ' se pueden revertir -> un pago quedo sin salida');
    if (rPag.concat(rPP).some(b => !tieneClase(b, 'b'))) F('[C]: un boton de revertir queda visible sin el raton encima');
    if (texto(pag.arbol).indexOf('Pagos sin extracto') === -1) F('[C]: un pago cuyo mes no tiene extracto desaparecio de la pantalla');

    // [D] El boton de pagar: fijo en lo exigible. En lo futuro, desde v7.0.1 (orden del director), SOLO el
    // mes en curso admite un abono ("Abonar", con el raton): a un mes sin cortar no se le ofrece su minimo,
    // y a uno que ni siquiera ha empezado no se le paga.
    const pagar = (arbol) => { const l = []; recorrerArbol(arbol, n => { if (tieneClase(n, 'pg-pagar')) l.push(n); }); return l; };
    const bPP = pagar(pp.arbol), bPr = pagar(pr.arbol);
    if (bPP.length !== 2 || bPP.some(b => tieneClase(b, 'b'))) F('[D]: en "Por pagar" el boton tiene que estar siempre visible en cada mes');
    if (bPr.length !== 1 || !tieneClase(bPr[0], 'b') || texto(bPr[0]) !== 'Abonar') F('[D]: en "Proximos" solo el mes en curso admite un abono ("Abonar", con el raton sobre la fila); hay ' + bPr.length + ' boton(es): ' + bPr.map(texto).join(' | '));

    // [E] El desglose, debajo de su mes y de sus pagos.
    let conDet;
    try { conDet = filasDe(dibujar('pagados', 2).arbol); } catch (e) { F('[E]: el desglose revienta: ' + e.message); }
    if (conDet) {
      const k = conDet.findIndex(n => tieneClase(n, 'tb-det'));
      const j = conDet.findIndex(n => texto(n).indexOf('Marzo 2020') === 0);
      if (k !== j + 4) F('[E]: el desglose abierto debe ir justo despues de los pagos de su mes (mes en ' + j + ', desglose en ' + k + ')');
      else if (texto(conDet[k]).indexOf('COMPRA F19 2020-03') === -1) F('[E]: el desglose no muestra lo que compuso ese mes');
    }

    // [F] Mientras carga no afirma nada.
    const cargando = texto(dibujar('pagados', null, false).arbol);
    if (cargando.indexOf('Cargando') === -1 || cargando.indexOf('Al día') !== -1) F('[F]: mientras carga la pantalla afirma "Al dia" en vez de esperar los datos');
    const fig = nodosConClase(pag.arbol, 'dash-hero-figure')[0];
    if (!fig || texto(fig).indexOf('60.000') === -1 || texto(fig).indexOf('USD $30.00') === -1) F('[F]: el panel no muestra lo que falta en pesos y dolares ("' + (fig ? texto(fig) : '') + '")');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'los meses futuros vuelven a contar como deuda por pagar (el contador que decia 35 pendientes)',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'pagos.js');
    const src = leer(p);
    const aguja = "x.estado === 'pendiente' && x.ciclo !== cicloAct && x.fecha_corte <= hoy";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el criterio de Por pagar en pagos.js');
    fs.writeFileSync(p, src.replace(aguja, "x.estado === 'pendiente' && x.ciclo !== cicloAct"), 'utf8');
  },
};

// ─── F20: la pestana Terceros v7 (nov-2026) ──────────────────────────────────
//
// POR QUE EXISTE: la pantalla lleva dos libros -lo que yo debo al banco y lo que me devuelven- y sus
// totales se suman en tres niveles (fila, mes, persona). Si un nivel se calcula aparte, deriva sin que
// nada se rompa. F11 vigila el dinero del deudor; F20 vigila que los niveles cuadren entre si, que el
// acordeon no oculte de mas y que el bolsillo se abra desde el estado. Escenario sembrado.
const F20_C = (id, persona, nombre, extra) => Object.assign({ id, persona_id: persona, persona_nombre: nombre, persona_color: '#888888', descripcion: 'COMPRA F20 ' + id, fecha: '2020-01-10', ciclo: '2020-01', valor_cop: 0, valor_usd: 0, estado: 'pendiente', tercero_pagado: 0, monto_bolsillo: 0, interes_sellado: 0, es_internacional: 0, nota_personal: null }, extra);
const F20_COMPRAS = [
  F20_C(1, 1, 'PERSONA F20 UNO', { valor_cop: 100000 }),
  F20_C(2, 1, 'PERSONA F20 UNO', { valor_cop: 200000, monto_bolsillo: 50000 }),
  F20_C(3, 1, 'PERSONA F20 UNO', { valor_cop: 40000, tercero_pagado: 1, ciclo: '2020-02', fecha: '2020-02-05' }),
  F20_C(4, 1, 'PERSONA F20 UNO', { valor_cop: 60000, estado: 'diferida', es_diferida: true, valor_pendiente: 20000, valor_usd_pendiente: 0, reprog_total: null, cuotas: [
    { num: 1, fecha_corte: '2020-01-30', total: 30000, monto_bolsillo_cuota: 30000, cubierta_bolsillo: true, ciclo_pagado: true },
    { num: 2, fecha_corte: '2020-02-28', total: 30000, monto_bolsillo_cuota: 10000, cubierta_bolsillo: false, ciclo_pagado: false }] }),
  F20_C(5, 2, 'PERSONA F20 DOS', { valor_cop: 500000, estado: 'pagado' }),
];
const F20 = {
  id: 'F20',
  nombre: 'Pestana Terceros v7: fila, mes y persona cuadran; acordeon y bolsillo',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const num = s => { const m = /\$([\d.]+)/.exec(String(s)); return m ? parseInt(m[1].replace(/\./g, ''), 10) : 0; };
    const tieneClase = (n, c) => !!(n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) !== -1);
    const TJ = { id: 20, nombre: 'T', dia_corte: 30, banco: 'Bancolombia', franquicia: 'Visa', tasa_mv_avances: 0.02 };
    const SALDOS = { creditos: [], porPersona: {}, gestionables: {} };
    const dibujar = (abiertas, compras, listo) => {
      const sem = []; sem[0] = compras === undefined ? F20_COMPRAS : compras; sem[2] = SALDOS; sem[5] = abiertas; sem[6] = listo !== false;
      const c = montarConEstado(raiz, sem);
      return { arbol: c.Terceros({ tarjeta: TJ }), c };
    };
    let todas, porDefecto;
    try { todas = dibujar({ 1: true, 2: true }); porDefecto = dibujar(); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando Terceros: ' + e.message]); }
    const ini5 = todas.c.__hooks[5];
    if (!ini5 || typeof ini5 !== 'object' || Array.isArray(ini5) || Object.keys(ini5).length !== 0 || todas.c.__hooks[6] !== false) return resultado(false, {}, ['FALLO de sanidad: las ranuras 5 (abiertas, {} al entrar) y 6 (listo) de Terceros cambiaron de orden o de valor inicial']);

    // [A] Fila, mes, persona y panel: los mismos pesos a todos los niveles.
    const hero = nodosConClase(todas.arbol, 'dash-hero-figure')[0];
    const pendHero = hero ? parseInt(texto(hero).replace(/[^\d]/g, ''), 10) : null;
    cifras.hero = pendHero;
    if (pendHero !== 770000) F('[A]: el panel deberia decir 770000 (500000 + 100000 + 150000 + 20000) y dice ' + pendHero);
    const tProm = texto(nodosConClase(todas.arbol, 'dash-meter-lbl')[0]);
    if (tProm.indexOf('$130.000') === -1 || tProm.indexOf('$900.000') === -1) F('[A]: el avance deberia ser $130.000 de $900.000 y dice "' + tProm + '"');
    const personas = nodosConClase(todas.arbol, 'tc-persona');
    if (personas.length !== 2) return resultado(false, cifras, ['FALLO de sanidad: se esperaban 2 personas y hay ' + personas.length]);
    if (texto(personas[0]).indexOf('PERSONA F20 DOS') === -1) F('[A]: las personas no van ordenadas por lo que deben');
    let sumaHero = 0;
    const detalles = nodosConClase(todas.arbol, 'tb-det');
    personas.forEach((p, i) => {
      const debe = num(texto(nodosConClase(p, 'tc-debe')[0])), rec = num(texto(nodosConClase(p, 'x-rec')[0]));
      sumaHero += debe;
      const det = detalles[i];
      if (!det) { F('[A]: falta el libro de la persona ' + i); return; }
      let debeMes = 0, recMes = 0;
      nodosConClase(det, 'res').forEach(r => { const t = texto(r), d = /Debe \$([\d.]+)/.exec(t), c = /Recibido \$([\d.]+)/.exec(t); debeMes += d ? parseInt(d[1].replace(/\./g, ''), 10) : 0; recMes += c ? parseInt(c[1].replace(/\./g, ''), 10) : 0; });
      const filas = nodosConClase(det, 'fl');
      const total = filas.reduce((s, f) => s + num(texto(nodosConClase(f, 'm')[0])), 0);
      const banco = filas.reduce((s, f) => { const b = nodosConClase(f, 'tc-banco')[0]; s[tieneClase(b, 'pagado') ? 'pagado' : 'porPagar'] += num(texto(nodosConClase(f, 'm')[0])); return s; }, { pagado: 0, porPagar: 0 });
      if (debe !== debeMes) F('[A]: la persona debe ' + debe + ' y sus meses suman ' + debeMes);
      if (rec !== recMes) F('[A]: la persona recibio ' + rec + ' y sus meses suman ' + recMes);
      if (debe + rec !== total) F('[A/PARTICION]: debe(' + debe + ') + recibido(' + rec + ') != total de sus filas (' + total + ')');
      if (banco.pagado + banco.porPagar !== total) F('[A/BANCO]: Pagado + Por pagar no suman el total de la persona');
      cifras['banco' + i] = banco.pagado + '+' + banco.porPagar;
    });
    if (sumaHero !== pendHero) F('[A]: las personas suman ' + sumaHero + ' y el panel dice ' + pendHero);

    // [B] Acordeon: al entrar, todas cerradas (v7.1.1; antes se abria sola la que mas debe). Cada
    // persona se abre y se cierra por su cuenta. F30 vigila la entrada con su propio control negativo.
    const detDef = nodosConClase(porDefecto.arbol, 'tb-det');
    cifras.abiertasAlEntrar = detDef.length;
    if (detDef.length !== 0) F('[B]: al entrar deben estar todas cerradas y hay ' + detDef.length + ' abiertas');
    const unaAbierta = dibujar({ 2: true });
    const detUna = nodosConClase(unaAbierta.arbol, 'tb-det');
    if (detUna.length !== 1 || texto(detUna[0]).indexOf('COMPRA F20 5') === -1) F('[B]: con una persona abierta se ven ' + detUna.length + ' libros');
    const filasP = nodosConClase(unaAbierta.arbol, 'tc-persona');
    const tras = (fila) => {
      fila.props.onClick();
      const ll = unaAbierta.c.__setState.filter(x => x.ranura === 5).pop();
      return ll && typeof ll.valor === 'function' ? ll.valor({ 2: true }) : (ll && ll.valor);
    };
    if (!filasP[1] || !filasP[1].props.onClick) F('[B]: la fila de la persona no despliega sus compras');
    else {
      const res = tras(filasP[1]);
      if (!res || !res[1] || !res[2]) F('[B]: abrir una persona cierra la que ya estaba abierta (' + JSON.stringify(res) + ')');
      const res0 = tras(filasP[0]);
      if (!res0 || res0[2]) F('[B]: pulsar una persona abierta no la cierra (' + JSON.stringify(res0) + ')');
    }

    // [C] El estado es el boton del bolsillo; lo cerrado no ofrece nada.
    const filaDe = t => { let h = null; recorrerArbol(todas.arbol, n => { if (!h && n.type === 'tr' && tieneClase(n, 'fl') && texto(n).indexOf(t) !== -1) h = n; }); return h; };
    const botonEstado = f => { let b = null; recorrerArbol(f, n => { if (!b && n.type === 'button' && tieneClase(n, 'tb-est')) b = n; }); return b; };
    const f1 = filaDe('COMPRA F20 1');
    const b1 = f1 && botonEstado(f1);
    if (!b1) F('[C]: el estado de una compra pendiente no es un boton');
    else {
      b1.props.onClick();
      const ll = todas.c.__setState.filter(x => x.ranura === 1).pop();
      if (!ll || !ll.valor || ll.valor.target !== 100000) F('[C]: el estado no abre el bolsillo con el objetivo de la compra (' + JSON.stringify(ll && ll.valor && ll.valor.target) + ')');
    }
    const cuota2 = filaDe('Cuota 2 de 2'), bq = cuota2 && botonEstado(cuota2);
    if (!bq) F('[C]: el estado de una cuota abierta no es un boton');
    else { bq.props.onClick(); const ll = todas.c.__setState.filter(x => x.ranura === 1).pop(); if (!ll || !ll.valor || ll.valor.compra._cuota_num !== 2) F('[C]: el bolsillo de una cuota no sabe de que cuota es'); }
    const saldada = filaDe('Cuota 1 de 2');
    if (saldada && (botonEstado(saldada) || texto(saldada).indexOf('Saldada') === -1)) F('[C]: una cuota de un mes pagado y saldada debe decir "Saldada" sin boton');
    const pagada = filaDe('COMPRA F20 3');
    if (pagada) {
      if (botonEstado(pagada)) F('[C]: una compra marcada como recibida ofrece bolsillo en vez de Desmarcar');
      const des = (() => { let b = null; recorrerArbol(pagada, n => { if (!b && n.type === 'button' && /Desmarcar/.test(texto(n))) b = n; }); return b; })();
      if (!des) F('[C]: falta "Desmarcar" en la compra recibida');
      else if (!tieneClase(des, 'b')) F('[C]: "Desmarcar" queda visible sin el raton encima');
    }

    // [D] Limpieza: sin monoespaciada ni etiquetas de colores, y el hover en el CSS.
    let ruido = 0;
    recorrerArbol(nodosConClase(todas.arbol, 'res')[0], n => { const cl = n.props && n.props.className, st = n.props && n.props.style; if ((typeof cl === 'string' && /text-mono|badge/.test(cl)) || (st && st.fontFamily)) ruido++; });
    cifras.ruido = ruido;
    if (ruido) F('[D]: la pantalla volvio a usar monoespaciada o etiquetas de color (' + ruido + ')');
    const css = leer(INDEX(raiz));
    if (css.indexOf('.tc-ledger .b { visibility: hidden; }') === -1 || css.indexOf('.tc-ledger tr.fl:hover .b { visibility: visible; }') === -1) F('[D]: se perdio la regla de hover de "Desmarcar"');

    // [E] Mientras carga no afirma nada.
    const carg = texto(dibujar(undefined, [], false).arbol);
    if (carg.indexOf('Cargando') === -1 || carg.indexOf('Todo cobrado') !== -1) F('[E]: mientras carga afirma "Todo cobrado"');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'una cuota cuenta como recibida entera aunque el tercero solo haya puesto una parte',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'terceros.js');
    const src = leer(p);
    const aguja = 'const recibido = c.tercero_pagado ? q.total : reembolsoCuota(q);';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el reparto de la cuota en terceros.js');
    fs.writeFileSync(p, src.replace(aguja, 'const recibido = q.total;'), 'utf8');
  },
};

// ═══ F21 — Proyecciones v7 ═══
// El defecto que la vigila: la fecha de "libre de cuotas" salia del ultimo mes DENTRO del horizonte elegido,
// asi que con 12 meses y un plan de 36 anunciaba una fecha falsa. Aqui el selector solo recorta lo dibujado.
const F21_MES = (inicio, k) => { const p = inicio.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1 + k, 1)); return d.toISOString().slice(0, 7); };
const F21_SERIE = (n) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const mes = F21_MES('2020-03', i), dif = 300000 - 1000 * i, av = i < 18 ? 200000 : 0;
    // El mes 2 imita el redondeo del backend: totalExtracto no siempre es la suma exacta de las dos columnas.
    out.push({ mes, fechaCorte: mes + '-30', totalDiferidas: dif, totalAvances: av, interesesDiferidas: 10000, interesesAvances: av ? 5000 : 0, totalExtracto: dif + av + (i === 2 ? 1 : 0) });
  }
  return out;
};
const F21 = {
  id: 'F21',
  nombre: 'Pestana Proyecciones v7: la fecha no depende del selector y las cifras cuadran',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const num = s => { const m = /\$([\d.]+)/.exec(String(s)); return m ? parseInt(m[1].replace(/\./g, ''), 10) : 0; };
    const TJ = { id: 21 };
    const dibujar = (datos, rango, hoy) => {
      const sem = []; sem[0] = datos === null ? null : Object.assign({ tarjetaId: TJ.id }, datos); sem[1] = rango || 24;
      const c = montarConEstado(raiz, sem);
      c.todayISO = () => hoy || '2020-03-10';
      return { arbol: c.Proyecciones({ tarjeta: TJ }), c };
    };
    const celda = (fila, clase, valor) => num(texto(nodosConClase(nodosConClase(fila, clase)[0], valor)[0]));
    const LARGA = { proyeccion: F21_SERIE(40) }, CORTA = { proyeccion: F21_SERIE(20) };
    let v12, v24, v36;
    try { v12 = dibujar(LARGA, 12); v24 = dibujar(LARGA, 24); v36 = dibujar(LARGA, 36); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando Proyecciones: ' + e.message]); }
    if (v24.c.__hooks[0] !== null || v24.c.__hooks[1] !== 24) return resultado(false, {}, ['FALLO de sanidad: las ranuras 0 (data) y 1 (rango) de Proyecciones cambiaron']);

    // [A] La fecha y lo que se pide al backend no dependen del selector.
    [[v12, 12], [v24, 24], [v36, 36]].forEach(([v, r]) => {
      const fig = texto(nodosConClase(v.arbol, 'dash-hero-figure')[0]);
      if (fig !== 'Julio 2023') F('[A]: con ' + r + ' meses la fecha dice "' + fig + '" y debe decir "Julio 2023"');
      const chip = texto(nodosConClase(v.arbol, 'ds-chip')[0]);
      if (chip !== 'En 40 meses') F('[A]: con ' + r + ' meses el chip dice "' + chip + '"');
      const urls = [];
      v.c.api = u => { urls.push(u); return Promise.resolve({ proyeccion: [] }); };
      const ef = v.c.__efectos[0];
      if (!ef) { F('[A]: no hay efecto que cargue la proyeccion'); return; }
      ef.fn();
      cifras.url = urls[0];
      if (!/meses=120(&|$)/.test(urls[0] || '')) F('[A]: con ' + r + ' meses se pide "' + urls[0] + '": el horizonte no puede salir del selector');
      if (!Array.isArray(ef.deps) || ef.deps.length !== 1 || ef.deps[0] !== TJ.id) F('[A]: el efecto vuelve a pedir datos por algo distinto a la tarjeta');
    });

    // [B] El selector recorta grafica y tabla, por mes y no por posicion.
    [[v12, 12], [v24, 24], [v36, 36]].forEach(([v, r]) => {
      const col = nodosConClase(v.arbol, 'py-col').length, fil = nodosConClase(v.arbol, 'f').length, eje = (nodosConClase(v.arbol, 'py-eje')[0].hijos[0] || []).length;
      if (col !== r || fil !== r || eje !== r) F('[B]: con ' + r + ' meses hay ' + col + ' barras, ' + fil + ' filas y ' + eje + ' marcas');
    });
    const botones = (nodosConClase(v24.arbol, 'py-rango')[0].hijos[0] || []);
    if (botones.length !== 3) F('[B]: el selector debe ofrecer 12, 24 y 36 meses');
    else {
      const activos = botones.filter(b => b.props.className === 'activa');
      if (activos.length !== 1 || texto(activos[0]) !== '24 meses') F('[B]: el selector no marca el horizonte activo');
      botones[0].props.onClick();
      const ll = v24.c.__setState.filter(x => x.ranura === 1).pop();
      if (!ll || ll.valor !== 12) F('[B]: el boton de 12 meses no cambia el horizonte');
    }
    const conHueco = { proyeccion: F21_SERIE(30).filter((f, i) => i !== 5) };
    const hueco = dibujar(conHueco, 12);
    if (nodosConClase(hueco.arbol, 'f').length !== 11) F('[B]: un mes sin cuota no debe adelantar el recorte (hay ' + nodosConClase(hueco.arbol, 'f').length + ' filas, deben ser 11)');

    // [C] Fila, tabla y panel son los mismos pesos.
    const toda = dibujar(CORTA, 36);
    const filas = nodosConClase(toda.arbol, 'f');
    if (filas.length !== 20) return resultado(false, cifras, ['FALLO de sanidad: se esperaban 20 filas y hay ' + filas.length]);
    let suma = 0, queda;
    const totalHero = num(texto(nodosConClase(toda.arbol, 'py-total')[0]));
    let restante = totalHero;
    filas.forEach((fl, i) => {
      const d = celda(fl, 'py-dif', 'm2'), a = celda(fl, 'py-av', 'm2'), t = celda(fl, 'py-tot', 'm');
      if (d + a !== t) F('[C]: la fila ' + i + ' no suma: ' + d + ' + ' + a + ' != ' + t);
      suma += t; restante -= t;
      queda = texto(nodosConClase(fl, 'py-queda')[0]);
      if (restante > 0 && num(queda) !== restante) F('[C]: en la fila ' + i + ' "Queda despues" dice ' + queda + ' y deberia ser ' + restante);
    });
    cifras.total = totalHero;
    if (suma !== totalHero) F('[C]: las filas suman ' + suma + ' y "Cuotas por pagar" dice ' + totalHero);
    if (queda !== 'Sin cuotas') F('[C]: el ultimo mes debe decir "Sin cuotas" y dice "' + queda + '"');
    const leyenda = nodosConClase(toda.arbol, 'val').reduce((s, n) => s + num(texto(n)), 0);
    if (leyenda !== totalHero) F('[C/PARTICION]: la leyenda suma ' + leyenda + ' y el total es ' + totalHero);
    const barra = nodosConClase(toda.arbol, 'ds-seg').reduce((s, n) => s + parseInt(n.props.style.flex, 10), 0);
    if (barra !== totalHero) F('[C/PARTICION]: la barra reparte ' + barra + ' de ' + totalHero);
    const intHero = num(texto(nodosConClase(toda.arbol, 'py-intereses')[0]));
    const intEsperado = F21_SERIE(20).reduce((s, f) => s + f.interesesDiferidas + f.interesesAvances, 0);
    if (intHero !== intEsperado) F('[C]: los intereses dicen ' + intHero + ' y son ' + intEsperado);
    const parcial = nodosConClase(v12.arbol, 'f');
    if (num(texto(nodosConClase(parcial[11], 'py-queda')[0])) <= 0) F('[C]: con 12 meses la ultima fila debe seguir diciendo cuanto queda de los meses no dibujados');

    // [D] Lo que viene: cada dato sale del mes correcto.
    const bloque = (v, c) => texto(nodosConClase(v.arbol, c)[0]);
    if (bloque(v24, 'py-proxima').indexOf('Marzo 2020') === -1) F('[D]: antes del corte, la proxima cuota es la de este mes: ' + bloque(v24, 'py-proxima'));
    const tras = bloque(dibujar(LARGA, 24, '2020-03-31'), 'py-proxima');
    if (tras.indexOf('Abril 2020') === -1) F('[D]: con el corte ya pasado, la proxima cuota es la del mes siguiente: ' + tras);
    const al = bloque(v24, 'py-alivio');
    if (al.indexOf('Septiembre 2021') === -1 || al.indexOf('$201.000') === -1) F('[D]: el mayor alivio debe ser septiembre de 2021 con $201.000: ' + al);
    const unAno = bloque(v24, 'py-unano');
    if (unAno.indexOf('$488.000') === -1 || unAno.indexOf('marzo de 2021') === -1) F('[D]: "En un año" debe ser $488.000 en marzo de 2021: ' + unAno);
    const unAnoHueco = bloque(hueco, 'py-unano');
    if (unAnoHueco.indexOf('$488.000') === -1 || unAnoHueco.indexOf('marzo de 2021') === -1) F('[D]: "En un año" contó posiciones y no meses: ' + unAnoHueco);
    if (bloque(dibujar({ proyeccion: F21_SERIE(6) }, 24), 'py-unano').indexOf('Ya sin cuotas') === -1) F('[D]: un plan que acaba antes de un año debe decir "Ya sin cuotas"');
    let uno;
    try { uno = dibujar({ proyeccion: F21_SERIE(1) }, 24); } catch (e) { F('[D]: una sola cuota rompe la pantalla: ' + e.message); }
    if (uno && bloque(uno, 'py-alivio').indexOf('Abril 2020') === -1) F('[D]: con una sola cuota, el alivio es el mes siguiente: ' + bloque(uno, 'py-alivio'));

    // [E] Lo que no debe afirmar nada.
    const carg = texto(dibujar(null).arbol);
    if (carg.indexOf('Calculando') === -1 || carg.indexOf('$') !== -1) F('[E]: mientras carga dibuja cifras: "' + carg + '"');
    const ajena = texto(dibujar(Object.assign({ tarjetaId: 99 }, LARGA)).arbol);
    if (ajena.indexOf('Calculando') === -1) F('[E]: muestra la proyeccion de otra tarjeta mientras llega la suya');
    if (texto(dibujar({ error: true }).arbol).indexOf('No se pudo') === -1) F('[E]: un error del backend no se dice');
    const vacia = dibujar({ proyeccion: [] });
    if (texto(vacia.arbol).indexOf('Sin cuotas futuras') === -1 || nodosConClase(vacia.arbol, 'py-col').length) F('[E]: el estado sin cuotas no se muestra');
    const larguisima = texto(nodosConClase(dibujar({ proyeccion: F21_SERIE(120) }).arbol, 'dash-hero-figure')[0]);
    if (larguisima !== 'Más de 10 años') F('[E]: un plan que llega al borde del horizonte anuncia una fecha que no sabe: ' + larguisima);

    // [F] Escala, limpieza y CSS.
    const guias = nodosConClase(v24.arbol, 'py-guia').length;
    cifras.guias = guias;
    if (guias < 1 || guias > 6) F('[F]: la grafica tiene ' + guias + ' guias');
    nodosConClase(v24.arbol, 'py-barra').forEach(b => { if (parseFloat(b.props.style.height) > 100) F('[F]: una barra se sale de la escala'); });
    let ruido = 0;
    recorrerArbol(v24.arbol, n => { const cl = n.props && n.props.className, st = n.props && n.props.style; if ((typeof cl === 'string' && /text-mono|badge/.test(cl)) || (st && st.fontFamily)) ruido++; });
    if (ruido) F('[F]: la pantalla volvio a usar monoespaciada o etiquetas de color (' + ruido + ')');
    // Las clases x-* son las columnas que las tablas v7 ocultan en ancho reducido: aqui descuadrarian la cabecera.
    let conX = 0;
    nodosConClase(v24.arbol, 'py-tabla').forEach(t => recorrerArbol(t, n => { if (n.props && typeof n.props.className === 'string' && /(^| )x-/.test(n.props.className)) conX++; }));
    if (conX) F('[F]: ' + conX + ' celdas usan clases x-*, que se ocultan en ancho reducido sin ocultar su cabecera');
    const css = leer(INDEX(raiz));
    if (css.indexOf('.py-rango button.activa') === -1 || css.indexOf('.py-col:focus-visible .ds-tip { display: block; opacity: 1; visibility: visible; }') === -1) F('[F]: se perdio el CSS de la grafica o del selector, o el tooltip quedo invisible');
    if (/^\.bar-chart /m.test(css)) F('[F]: volvio el CSS de las barras viejas');

    // [G] El backend no se salta ni repite meses cuando hoy es 29, 30 o 31.
    const dates = require(path.join(raiz, 'backend', 'helpers', 'dates.js'));
    const rutaP = require.resolve(path.join(raiz, 'backend', 'routes', 'proyecciones.js'));
    const hoyOriginal = dates.hoyLocal;
    try {
      dates.hoyLocal = () => '2026-10-31';
      delete require.cache[rutaP];
      const AV = { id: 1, tarjeta_id: 1, monto: 1200000, tasa_mv: 0.02, plazo: 12, fecha_desembolso: '2026-09-15', dia_corte: 30, comision: 0 };
      const db = { prepare: sql => ({ all: () => (/FROM avances/.test(sql) ? [AV] : []), get: () => ({ dia_corte: 30, banco: 'Otro' }) }) };
      let salida = null;
      require(rutaP)(db).stack[0].route.stack[0].handle({ query: { meses: '6', tarjeta_id: '1' } }, { json: x => { salida = x; } });
      const ms = salida.proyeccion.map(p => p.mes);
      cifras.dia31 = ms.join(',');
      if (cifras.dia31 !== '2026-10,2026-11,2026-12,2027-01,2027-02,2027-03') F('[G]: un dia 31 los meses salen mal: ' + cifras.dia31);
    } catch (e) { F('[G]: no se pudo ejecutar la ruta: ' + e.message); }
    finally { dates.hoyLocal = hoyOriginal; delete require.cache[rutaP]; }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la fecha de libre de cuotas vuelve a depender del horizonte que se elige en el selector',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'proyecciones.js');
    const src = leer(p);
    const aguja = "'&meses=' + HORIZONTE";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la peticion en proyecciones.js');
    fs.writeFileSync(p, src.replace(aguja, "'&meses=' + rango"), 'utf8');
  },
};

// ═══ F22 — Mis compras v7 ═══
// El dinero de esta pantalla sale de dos fuentes que se pisan: una compra a cuotas vive en /compras y en
// /diferidas. Si se cuenta dos veces, o se cuela la cuota de un tercero, "cuanto gaste" deja de ser cierto.
const F22_C = (id, extra) => Object.assign({ id, persona_id: null, descripcion: 'COMPRA ' + id, fecha: '2020-03-10', ciclo: '2020-03', valor_cop: 0, valor_usd: 0, estado: 'pendiente', grupo_id: null, notas: null, nota_personal: null, anulada: 0, reversada: 0 }, extra);
const F22_D = (id, extra) => Object.assign({ id, etiqueta: 'PLAN ' + id, estado: 'activo', es_de_tercero: false, cuotaCorte: 0, monto: 600000, num_cuotas: 6, ciclos: ['2020-03', '2020-04', '2020-05', '2020-06', '2020-07', '2020-08'], fecha_compra: '2020-03-05', grupo_id: null, nota_personal: null, reprog_total: null, sin_gracia_cuota1: 0, es_usd_pura: false }, extra);
const F22_COMPRAS = [
  F22_C(1, { descripcion: 'PERSONAL UNO', valor_cop: 100000 }),
  F22_C(2, { descripcion: 'DIVIDIDA MIA', valor_cop: 50000, grupo_id: 'g' }),
  F22_C(3, { descripcion: 'DIVIDIDA AJENA', valor_cop: 30000, grupo_id: 'g', persona_id: 9 }),
  F22_C(4, { descripcion: 'DE TERCERO', valor_cop: 999000, persona_id: 9 }),
  F22_C(5, { descripcion: 'ANULADA', valor_cop: 7000, anulada: 1 }),
  F22_C(6, { descripcion: 'REVERSADA', valor_cop: 8000, reversada: 1 }),
  // v7.1.0: el banco devolvio 15.000 de 20.000 -> quedan 5.000 de gasto propio en el mes de la compra.
  F22_C(11, { descripcion: 'REVERSO PARCIAL', valor_cop: 20000, reversada: 1, monto_reversado: 15000, fecha: '2020-03-12' }),
  F22_C(7, { descripcion: 'EN DOLARES', valor_usd: 12.5, fecha: '2020-03-02' }),
  F22_C(8, { descripcion: 'A CUOTAS', valor_cop: 600000, estado: 'diferida', diferida_id: 11, fecha: '2020-03-05' }),
  F22_C(9, { descripcion: 'SELLADA EN COMPRAS', valor_cop: 40000, notas: 'Cuota 2/12 sellada por reprogramacion' }),
  F22_C(10, { descripcion: 'RENACIDA', valor_cop: 30000, sin_gracia_cuota1: 1 }),
];
const F22_DIFERIDAS = [
  F22_D(11, { etiqueta: 'PLAN NUEVO', cuotaCorte: 110000 }),
  F22_D(12, { etiqueta: 'PLAN VIEJO', cuotaCorte: 70000, monto: 1200000, num_cuotas: 12, ciclos: ['2020-01', '2020-02', '2020-03'] }),
  F22_D(13, { etiqueta: 'PLAN DE TERCERO', cuotaCorte: 55000, es_de_tercero: true, persona_id: 9 }),
  F22_D(14, { etiqueta: 'PLAN ANULADO', cuotaCorte: 15000, estado: 'anulado' }),
  F22_D(15, { etiqueta: 'PLAN LIQUIDADO', cuotaCorte: 25000, estado: 'liquidado', ciclos: ['2020-02', '2020-03'] }),
  F22_D(16, { etiqueta: 'PLAN SIN CUOTA', cuotaCorte: 0, ciclos: ['2020-04'] }),
  F22_D(17, { etiqueta: 'PLAN HIJO', cuotaCorte: 30000, sin_gracia_cuota1: 1, num_cuotas: 4, reprog_total: 12 }),
  F22_D('sellada-1', { etiqueta: 'PLAN SELLADO', _sellada: true, cuotaCorte: 40000, fecha_compra: '2020-01-10', cuota_num_sellada: 2, reprog_total_sellada: 12, ciclos: ['2020-03'] }),
  F22_D('sellada-2', { etiqueta: 'SELLADO DE TERCERO', _sellada: true, cuotaCorte: 45000, es_de_tercero: true, fecha_compra: '2020-01-10', cuota_num_sellada: 2, ciclos: ['2020-03'] }),
];
const F22 = {
  id: 'F22',
  nombre: 'Mis compras v7: solo lo personal, cada cuota una vez y subtotales que cuadran',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const num = s => { const m = /\$([\d.]+)/.exec(String(s)); return m ? parseInt(m[1].replace(/\./g, ''), 10) : 0; };
    const T1 = { id: 1, nombre: 'TARJETA UNO', estado: 'activa', dia_corte: 30, color: '#111111', ciclo_vigente: '2020-03' };
    const T2 = { id: 2, nombre: 'TARJETA DOS', estado: 'activa', dia_corte: 20, color: '#222222', ciclo_vigente: '2020-04' };
    const T3 = { id: 3, nombre: 'TARJETA INACTIVA', estado: 'inactiva', dia_corte: 15, color: '#333333', ciclo_vigente: '2020-03' };
    const TARJETAS = [T1, T2, T3];
    const fila = (t, compras, diferidas, pagado) => ({ t, compras, diferidas, pagado: !!pagado, cortes: {} });
    const paquete = (ciclo, pagado) => ({ clave: ciclo + '|1,2', filas: [fila(T1, F22_COMPRAS, F22_DIFERIDAS, pagado), fila(T2, [], [], false)] });
    const dibujar = (datos, elegido, abiertas, tarjetas) => {
      const sem = []; sem[0] = elegido === undefined ? null : elegido; sem[1] = datos; sem[2] = abiertas === undefined ? null : abiertas;
      const c = montarConEstado(raiz, sem);
      return { arbol: c.MisCompras({ tarjetas: tarjetas || TARJETAS }), c };
    };
    const hero = (v, c) => num(texto(nodosConClase(v.arbol, c)[0]));
    let base;
    try { base = dibujar(paquete('2020-03')); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando Mis compras: ' + e.message]); }
    if (base.c.__hooks[0] !== null || base.c.__hooks[1] !== null || base.c.__hooks[2] !== null) return resultado(false, {}, ['FALLO de sanidad: las ranuras 0 (elegido), 1 (datos) y 2 (abiertas) cambiaron']);
    if (!nodosConClase(base.arbol, 'mc-compras').length) return resultado(false, {}, ['FALLO de sanidad: la pantalla no llego a dibujar el panel: "' + texto(base.arbol).slice(0, 80) + '"']);

    // [A] Los tres numeros que pidio el director.
    const A = hero(base, 'mc-compras'), B = hero(base, 'mc-cuotas'), C = hero(base, 'mc-total');
    cifras.compras = A; cifras.cuotas = B; cifras.total = C;
    if (A !== 265000) F('[A]: "Compras de este mes" debe ser 265000 (100000 + 50000 + 5000 que el banco no devolvio + la cuota nueva 110000) y dice ' + A);
    if (B !== 140000) F('[A]: "Cuotas de meses anteriores" debe ser 140000 (70000 + 30000 + 40000) y dice ' + B);
    if (C !== 405000 || A + B !== C) F('[A]: el total debe ser la suma de ambos (405000) y dice ' + C);
    if (texto(nodosConClase(base.arbol, 'ds-panel-title')[0]) !== 'Compras de este mes') F('[A]: el panel debe preguntar por "Compras de este mes"');
    if (texto(nodosConClase(base.arbol, 'ds-usd-pill')[0]) !== '+ ' + base.c.fmtUsd(12.5)) F('[A]: los dolares van aparte del total en pesos');

    // [B] Lo que no debe aparecer.
    const todo = texto(base.arbol);
    ['DIVIDIDA AJENA', 'DE TERCERO', 'ANULADA', 'REVERSADA', 'SELLADA EN COMPRAS', 'RENACIDA', 'PLAN DE TERCERO', 'PLAN ANULADO', 'PLAN LIQUIDADO', 'PLAN SIN CUOTA', 'SELLADO DE TERCERO', 'TARJETA INACTIVA'].forEach(n => { if (todo.indexOf(n) !== -1) F('[B]: aparece "' + n + '"'); });
    if ((todo.match(/A CUOTAS/g) || []).length) F('[B]: la compra a cuotas se cuenta tambien como compra directa');

    // [C] Filas, subtotales por tarjeta y panel.
    const tarjetasF = nodosConClase(base.arbol, 'mc-tarjeta');
    if (tarjetasF.length !== 2) return resultado(false, cifras, ['FALLO de sanidad: se esperaban 2 tarjetas y hay ' + tarjetasF.length]);
    const celda = (f, c, v) => num(texto(nodosConClase(nodosConClase(f, c)[0], v)[0]));
    const t1 = tarjetasF[0];
    if (celda(t1, 'mc-c-nuevas', 'm2') !== A || celda(t1, 'mc-c-ant', 'm2') !== B || celda(t1, 'mc-c-tot', 'm') !== C) F('[C]: los subtotales de la tarjeta no son los del panel');
    const libro = nodosConClase(base.arbol, 'mc-libro')[0];
    if (!libro) return resultado(false, cifras, ['FALLO de sanidad: no hay tabla abierta']);
    const cuerpo = libro.hijos.find(h => h && h.type === 'tbody');
    const filas = [];
    recorrerArbol(cuerpo, n => { if (n.type === 'tr') filas.push(n); });
    const clase = (n, c) => typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) !== -1;
    const grupos = filas.filter(f => clase(f, 'mc-g'));
    if (grupos.length !== 2 || texto(grupos[0]).indexOf('Compras de este mes') === -1 || texto(grupos[1]).indexOf('Cuotas de meses anteriores') === -1) F('[C]: faltan los dos subtotales dentro de la tarjeta');
    else {
      let actual = null; const s = {};
      filas.forEach(f => { if (clase(f, 'mc-g')) { actual = f; s[filas.indexOf(f)] = 0; return; } s[filas.indexOf(actual)] += num(texto(nodosConClase(f, 'm')[0]).replace(/USD.*/, '')); });
      grupos.forEach(g => { const v = num(texto(nodosConClase(g, 'mc-g-tot')[0])); if (v !== s[filas.indexOf(g)]) F('[C]: un subtotal dice ' + v + ' y sus filas suman ' + s[filas.indexOf(g)]); });
    }
    const barra = nodosConClase(base.arbol, 'ds-seg').reduce((s, n) => s + parseInt(n.props.style.flex, 10), 0);
    if (barra !== C) F('[C/PARTICION]: la barra reparte ' + barra + ' de ' + C);
    const leyenda = nodosConClase(base.arbol, 'val').reduce((s, n) => s + num(texto(n)), 0);
    if (leyenda !== C) F('[C/PARTICION]: la leyenda suma ' + leyenda + ' y el total es ' + C);

    // [D] Cada cuota dice que es una cuota, y la fecha va una vez por dia.
    const filaDe = n => filas.find(f => texto(f).indexOf(n) !== -1);
    [['PLAN NUEVO', 'Cuota 1/6'], ['PLAN VIEJO', 'Cuota 3/12'], ['PLAN HIJO', 'Cuota 9/12'], ['PLAN SELLADO', 'Cuota 2/12'], ['DIVIDIDA MIA', 'Tu parte de $80.000'], ['REVERSO PARCIAL', 'El banco devolvió $15.000']].forEach(([n, t]) => { const f = filaDe(n); if (!f || texto(f).indexOf(t) === -1) F('[D]: "' + n + '" debe decir "' + t + '" y dice "' + (f ? texto(f) : 'nada') + '"'); });
    const fechaDe = n => texto(nodosConClase(filaDe(n), 'fe')[0]);
    if (filas.indexOf(filaDe('DIVIDIDA MIA')) < filas.indexOf(filaDe('PERSONAL UNO')) ? fechaDe('PERSONAL UNO') !== '' : fechaDe('DIVIDIDA MIA') !== '') F('[D]: la fecha se repite en dos compras del mismo dia');
    if (filas.indexOf(filaDe('PLAN VIEJO')) < filas.indexOf(grupos[1])) F('[D]: una cuota vieja quedo entre las compras del mes');
    if (filas.indexOf(filaDe('PLAN NUEVO')) > filas.indexOf(grupos[1])) F('[D]: la cuota de una diferida hecha en el ciclo no cuenta como compra del mes');

    // [E] El ciclo: abre en el mas antiguo abierto, tope hacia adelante y enlace al anterior.
    const selector = (v) => { let s = null; recorrerArbol(v.arbol, n => { if (!s && typeof n.type === 'function' && n.props && n.props.max !== undefined) s = n; }); return s; };
    const sel = selector(base);
    if (!sel || sel.props.value !== '2020-03' || sel.props.max !== '2020-04') F('[E]: el ciclo debe abrir en 2020-03 con tope 2020-04 y abre en ' + (sel && sel.props.value) + ' con tope ' + (sel && sel.props.max));
    const ver = nodosConClase(base.arbol, 'mc-ver')[0];
    if (!ver || texto(ver) !== 'Ver febrero') F('[E]: falta el enlace "Ver febrero"');
    else { ver.props.onClick(); const ll = base.c.__setState.filter(x => x.ranura === 0).pop(); if (!ll || ll.valor !== '2020-02') F('[E]: "Ver febrero" no cambia de ciclo'); }
    const feb = dibujar(paquete('2020-02'), '2020-02');
    if (texto(nodosConClase(feb.arbol, 'ds-panel-title')[0]) !== 'Compras de febrero') F('[E]: un ciclo cerrado debe nombrar su mes');
    if (nodosConClase(feb.arbol, 'mc-ver').length) F('[E]: el enlace al mes anterior es solo del ciclo en curso');

    // [F] Lo que se pide al backend.
    const urls = [];
    base.c.api = u => { urls.push(u); return Promise.resolve([]); };
    base.c.__efectos[0].fn();
    cifras.peticiones = urls.length;
    const pidio = s => urls.some(u => u.indexOf(s) === 0);
    if (urls.length !== 8 || !pidio('/compras?tarjeta_id=1&ciclo=2020-03') || !pidio('/diferidas?tarjeta_id=2&ciclo=2020-03') || !pidio('/dashboard?tarjeta_id=1&ciclo=2020-03') || !pidio('/tarjetas/2')) F('[F]: las peticiones no son las de las 2 tarjetas activas en el ciclo visto: ' + urls.join(' '));
    if (urls.some(u => /tarjeta_id=3|tarjetas\/3|extractos/.test(u))) F('[F]: pide datos de una inactiva, o toca /extractos, que escribe en la BD');
    if (base.c.__efectos[0].deps[0] !== '2020-03|1,2') F('[F]: el efecto no depende del ciclo y las tarjetas: ' + base.c.__efectos[0].deps);

    // [G] Lo que no debe afirmar nada, y el plan liquidado de un ciclo ya pagado.
    const carg = texto(dibujar(null).arbol);
    if (carg.indexOf('Cargando') === -1 || carg.indexOf('$') !== -1) F('[G]: mientras carga dibuja cifras: "' + carg.slice(0, 120) + '"');
    if (texto(dibujar(paquete('2020-02')).arbol).indexOf('Cargando') === -1) F('[G]: muestra los datos de otro ciclo mientras llegan los suyos');
    if (texto(dibujar({ clave: '2020-03|1,2', error: true }).arbol).indexOf('No se pudieron') === -1) F('[G]: un error del backend no se dice');
    if (texto(dibujar(null, null, null, [T3]).arbol).indexOf('No hay tarjetas activas') === -1) F('[G]: sin tarjetas activas debe decirlo');
    if (hero(dibujar(paquete('2020-03', true)), 'mc-cuotas') !== 165000) F('[G]: en un ciclo pagado, la cuota de un plan luego liquidado si se cobro (debe dar 165000)');
    const vacia = dibujar({ clave: '2020-03|1,2', filas: [fila(T1, [], []), fila(T2, [], [])] });
    if (texto(vacia.arbol).indexOf('Aún no hay compras ni cuotas') === -1 || nodosConClase(vacia.arbol, 'ds-segbar').length) F('[G]: el ciclo vacio debe decirlo, sin barra');
    if (texto(nodosConClase(vacia.arbol, 'mc-ver')[0]) !== 'Ver febrero') F('[G]: el ciclo vacio debe invitar al mes anterior');

    // [H] Acordeon.
    if (nodosConClase(base.arbol, 'tb-det').length !== 1) F('[H]: por defecto debe abrirse solo la primera tarjeta con movimientos');
    if (nodosConClase(tarjetasF[1], 'tb-chev').length || tarjetasF[1].props.onClick) F('[H]: una tarjeta sin movimientos no debe desplegarse');
    if (nodosConClase(dibujar(paquete('2020-03'), undefined, {}).arbol, 'tb-det').length) F('[H]: con todas cerradas sigue mostrando una tabla');
    t1.props.onClick();
    const al = base.c.__setState.filter(x => x.ranura === 2).pop();
    const nuevoEstado = al && typeof al.valor === 'function' ? al.valor(null) : null;
    if (!nuevoEstado || nuevoEstado[1] !== false) F('[H]: clic en la tarjeta abierta debe cerrarla');

    // [I] Lo que comparte con el resto de la app: selector, ruta, panel del Dashboard y CSS.
    const picker = (max, value) => { const c = montarConEstado(raiz, []); const a = c.CicloPicker({ value, onChange: () => {}, max }); return a.hijos[2]; };
    if (!picker('2020-04', '2020-04').props.disabled) F('[I]: en el tope, "Ciclo siguiente" debe estar deshabilitado');
    if (picker('2020-04', '2020-03').props.disabled) F('[I]: antes del tope, "Ciclo siguiente" debe funcionar');
    if (picker(undefined, '2030-01').props.disabled) F('[I]: sin tope (el Resumen), el selector debe seguir igual');
    const app = leer(path.join(raiz, 'public', 'js', 'app.js'));
    if (app.indexOf("view === 'compras' && e(MisCompras") === -1 || app.indexOf('onMisCompras: irAMisCompras') === -1 || app.indexOf("'Mis compras'") === -1) F('[I]: se perdio la ruta, el enlace o la entrada de la barra lateral');
    const dash = montarConEstado(raiz, [{ comprasCiclo: 1000, comprasPorCiclo: [], deudaTotal: 0, cupoTotal: 0, intereses: 0 }, {}, true]);
    let abre = 0, arbolD = null;
    try { arbolD = dash.GlobalDashboard({ tarjetas: [], onSelectCard: () => {}, onNewCard: () => {}, onMisCompras: () => { abre++; } }); }
    catch (e) { F('[I]: el Dashboard no dibuja: ' + e.message); }
    if (arbolD) {
      const tile = nodosConClase(arbolD, 'dash-tile-ir')[0];
      if (!tile || texto(tile).indexOf('incluye terceros') === -1) F('[I]: el panel "Compras del ciclo" debe decir "incluye terceros"');
      if (tile) { if (tile.props.onClick) tile.props.onClick(); nodosConClase(tile, 'dash-tile-link')[0].props.onClick({ stopPropagation: () => {} }); if (abre !== 2) F('[I]: el panel no lleva a Mis compras (' + abre + ')'); }
    }
    const css = leer(INDEX(raiz));
    if (css.indexOf('.mc-libro tr.sd > td.fe') === -1 || css.indexOf('.res-ciclo button:disabled') === -1) F('[I]: se perdio el CSS de la tabla o del selector');
    let conX = 0, ruido = 0;
    recorrerArbol(base.arbol, n => { const cl = n.props && n.props.className, st = n.props && n.props.style; if (typeof cl === 'string' && /(^| )x-/.test(cl)) conX++; if ((typeof cl === 'string' && /text-mono|badge/.test(cl)) || (st && st.fontFamily)) ruido++; });
    if (conX) F('[I]: ' + conX + ' celdas usan clases x-*, que se ocultan en ancho reducido');
    if (ruido) F('[I]: volvio la monoespaciada o las etiquetas de color (' + ruido + ')');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la cuota de la diferida de un tercero se cuela en el gasto personal del mes',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'mis_compras.js');
    const src = leer(p);
    const aguja = 'if (d.es_de_tercero || !(d.cuotaCorte > 0)) return;';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el filtro de terceros en mis_compras.js');
    fs.writeFileSync(p, src.replace(aguja, 'if (!(d.cuotaCorte > 0)) return;'), 'utf8');
  },
};

// ═══ F23 — Calculadora v7 ═══
// Recalcula sola mientras se escribe: lo que hay que vigilar es que nunca muestre cifras de datos
// incompletos (NaN, $0 inventados), que no pinte la respuesta de una peticion ya superada, y que la
// cifra grande sea la cuota MAS ALTA, no la primera (la primera cubre menos dias y suele ser menor).
const F23_AVANCE = { tabla: [
  { numCuota: 1, fechaCorte: '2020-03-30', dias: 20, saldoInicio: 1000000, cuotaCapital: 333333.333, interes: 6000.4, comision: 10000 },
  { numCuota: 2, fechaCorte: '2020-04-30', dias: 31, saldoInicio: 666666.67, cuotaCapital: 333333.333, interes: 20000.6, comision: 0 },
  { numCuota: 3, fechaCorte: '2020-05-30', dias: 30, saldoInicio: 333333.33, cuotaCapital: 333333.334, interes: 13333.7, comision: 0 },
], resumen: { totalIntereses: 39334.7, cuotaCapitalFija: 333333.33 } };
const F23_DIFERIDA = { tabla: [
  { numCuota: 1, fechaCorte: '2020-03-15', dias: 5, saldoInicial: 1200000, cuotaCapital: 400000, interesTotal: 0 },
  { numCuota: 2, fechaCorte: '2020-04-15', dias: 31, saldoInicial: 800000, cuotaCapital: 400000, interesTotal: 30000 },
  { numCuota: 3, fechaCorte: '2021-05-15', dias: 30, saldoInicial: 400000, cuotaCapital: 400000, interesTotal: 15000 },
], resumen: { totalIntereses: 45000, cuotaCapitalFija: 400000 } };
const F23 = {
  id: 'F23',
  nombre: 'Calculadora v7: recalculo en vivo, sin NaN, y la cuota mas alta como cifra principal',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const num = s => { const m = /\$([\d.]+)/.exec(String(s)); return m ? parseInt(m[1].replace(/\./g, ''), 10) : 0; };
    const TX = { id: 5, nombre: 'TARJETA CALC', estado: 'activa', dia_corte: 30, banco: 'Banco X', tasa_mv_avances: 0.02, tasa_mv_diferidas: 0.018 };
    const TNU = { id: 6, nombre: 'TARJETA NU', estado: 'activa', dia_corte: 15, banco: 'Nu Colombia', tasa_mv_avances: 0.02, tasa_mv_diferidas: 0.019 };
    const TOFF = { id: 7, nombre: 'TARJETA INACTIVA', estado: 'inactiva', dia_corte: 10, banco: 'Banco X', tasa_mv_avances: 0.03, tasa_mv_diferidas: 0.03 };
    const ENTRADA = { tipo: 'avance', tarjetaId: null, monto: '1000000', fecha: '2020-03-10', cuotas: '3', comision: '10000' };
    const montar = (o, calculo, tarjetas) => {
      const v = Object.assign({}, ENTRADA, o);
      const sem = [v.tipo, v.tarjetaId, v.monto, v.fecha, v.cuotas, v.comision, calculo === undefined ? null : calculo];
      const c = montarConEstado(raiz, sem);
      return { c, arbol: c.Calculadora({ tarjetas: tarjetas || [TX, TNU, TOFF] }) };
    };
    // Corre el efecto con temporizadores controlados y devuelve lo que pidio y lo que guardo.
    const correr = async (v, respuesta) => {
      const pedidos = [], timers = [];
      v.c.setTimeout = (fn) => { timers.push(fn); return timers.length; };
      v.c.clearTimeout = (id) => { timers[id - 1] = null; };
      v.c.api = (url, opts) => { pedidos.push({ url, opts }); return Promise.resolve(respuesta); };
      const ef = v.c.__efectos[0];
      const limpiar = ef ? ef.fn() : null;
      return { pedidos, timers, limpiar, ef };
    };
    let base;
    try { base = montar({}); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando la Calculadora: ' + e.message]); }
    if (base.c.__hooks[0] !== 'avance' || base.c.__hooks[6] !== null) return resultado(false, {}, ['FALLO de sanidad: cambiaron las ranuras de la Calculadora (0 tipo, 6 calculo)']);

    // [A] Lo que se pide al motor, y solo cuando los datos estan completos.
    const r1 = await correr(base, F23_AVANCE);
    const deps = r1.ef && r1.ef.deps;
    if (!Array.isArray(deps) || deps.length !== 1 || typeof deps[0] !== 'string' || deps[0].indexOf('"monto":1000000') === -1) F('[A]: el recalculo no depende de los datos de la simulacion: ' + JSON.stringify(deps));
    if (r1.pedidos.length) F('[A]: pidio al motor sin esperar a que se deje de escribir');
    if (r1.timers.length !== 1) F('[A]: el recalculo no espera a que se deje de escribir');
    else { r1.timers[0](); await vaciarCola(); }
    const p = r1.pedidos[0];
    const cuerpo = p && p.opts && p.opts.body;
    cifras.pedido = cuerpo ? [cuerpo.tipo, cuerpo.plazo, cuerpo.tasa_mv, cuerpo.comision].join('|') : null;
    if (!p || p.url !== '/calculadora' || !p.opts || p.opts.method !== 'POST') F('[A]: no pide la amortizacion al motor (' + (p && p.url) + ')');
    else if (cuerpo.tipo !== 'avance' || cuerpo.monto !== 1000000 || cuerpo.tasa_mv !== 2 || cuerpo.plazo !== 24 || cuerpo.fecha !== '2020-03-10' || cuerpo.dia_corte !== 30 || cuerpo.comision !== 10000 || cuerpo.tarjeta_id !== 5) F('[A]: el avance se pide con datos equivocados: ' + JSON.stringify(cuerpo));
    const guardado = base.c.__setState.filter(x => x.ranura === 6).pop();
    if (!guardado || !guardado.valor || guardado.valor.res !== F23_AVANCE || guardado.valor.tipo !== 'avance') F('[A]: la respuesta del motor no queda guardada con su tipo');
    const dif = montar({ tipo: 'diferida', tarjetaId: '6', comision: '5000' });
    const r2 = await correr(dif, F23_DIFERIDA); if (r2.timers[0]) { r2.timers[0](); await vaciarCola(); }
    const c2 = r2.pedidos[0] && r2.pedidos[0].opts.body;
    if (!c2 || c2.plazo !== 3 || c2.tasa_mv !== 1.9 || c2.comision !== 0 || c2.tarjeta_id !== 6 || c2.dia_corte !== 15) F('[A]: la compra a cuotas se pide con datos equivocados: ' + JSON.stringify(c2));
    // Datos que cambian antes de que venza la espera: no se pide nada.
    const r3v = montar({});
    const r3 = await correr(r3v, F23_AVANCE);
    if (typeof r3.limpiar !== 'function') F('[A]: el efecto no se limpia: una respuesta vieja pisaria a la nueva');
    else { r3.limpiar(); if (r3.timers[0]) r3.timers[0](); await vaciarCola(); if (r3.pedidos.length) F('[A]: siguio pidiendo al motor con datos que ya cambiaron'); }
    // Datos que cambian con la peticion ya en vuelo: la respuesta se descarta.
    const r4v = montar({});
    const r4 = await correr(r4v, F23_AVANCE);
    if (r4.timers[0]) r4.timers[0]();
    if (typeof r4.limpiar === 'function') r4.limpiar();
    await vaciarCola();
    if (r4v.c.__setState.some(x => x.ranura === 6)) F('[A]: una respuesta de datos ya superados se guardo igual');

    // [B] Datos incompletos: un mensaje, ninguna cifra inventada y ninguna peticion.
    const casos = [
      ['sin tarjetas', {}, null, [], 'Agrega una tarjeta'],
      ['sin monto', { monto: '' }, null, null, 'Escribe el monto'],
      ['monto cero', { monto: '0' }, null, null, 'Escribe el monto'],
      ['sin fecha', { fecha: '' }, null, null, 'Elige la fecha'],
      ['cero cuotas', { tipo: 'diferida', cuotas: '0' }, null, null, 'Las cuotas van de 1 a 120'],
      ['121 cuotas', { tipo: 'diferida', cuotas: '121' }, null, null, 'Las cuotas van de 1 a 120'],
      ['sin tasa', {}, null, [Object.assign({}, TX, { tasa_mv_avances: null })], 'no tiene tasa de avances'],
    ];
    for (const [nombre, o, calc, tarjetas, msg] of casos) {
      const v = montar(o, calc, tarjetas);
      const t = texto(v.arbol);
      if (t.indexOf(msg) === -1) F('[B] ' + nombre + ': debe decir "' + msg + '"');
      if (/NaN|undefined|Infinity/.test(t)) F('[B] ' + nombre + ': aparece NaN, undefined o Infinity');
      if (nodosConClase(v.arbol, 'cl-alta').length || nodosConClase(v.arbol, 'cl-tabla').length) F('[B] ' + nombre + ': dibuja un resultado con datos incompletos');
      const r = await correr(v, F23_AVANCE);
      if (r.timers.length || r.pedidos.length) F('[B] ' + nombre + ': pide al motor con datos incompletos');
    }
    if (texto(montar({}, null).arbol).indexOf('Calculando') === -1) F('[B]: antes de la primera respuesta debe decir "Calculando"');
    if (texto(montar({}, { clave: 'otra', error: 'x' }).arbol).indexOf('Calculando') === -1) F('[B]: el error de unos datos ya superados se muestra como actual');

    // [C] El resultado del avance: cuota mas alta, particion exacta y capital completo.
    const clave = guardado && guardado.valor && guardado.valor.clave;
    const av = montar({}, { clave, tipo: 'avance', res: F23_AVANCE });
    const alta = num(texto(nodosConClase(av.arbol, 'cl-alta')[0]));
    const total = num(texto(nodosConClase(av.arbol, 'cl-total')[0]));
    const intereses = num(texto(nodosConClase(av.arbol, 'cl-intereses')[0]));
    cifras.alta = alta; cifras.total = total; cifras.intereses = intereses;
    if (alta !== 353334) F('[C]: la cifra grande debe ser la cuota mas alta (353334, la 2) y dice ' + alta);
    if (total !== 1049335) F('[C]: el total debe ser 1049335 y dice ' + total);
    if (intereses !== 39335) F('[C]: los intereses deben ser 39335 y dicen ' + intereses);
    const sub = texto(nodosConClase(av.arbol, 'cl-sub')[0]);
    if (sub.indexOf('Es la cuota 2') === -1 || sub.indexOf('porque cubre menos días') === -1 || sub.indexOf('$349.333') === -1 || sub.indexOf('$346.668') === -1) F('[C]: el texto de la cuota mas alta no cuenta la primera y la ultima: "' + sub + '"');
    const filas = nodosConClase(av.arbol, 'f');
    let sumaTot = 0, sumaCap = 0;
    filas.forEach((f, i) => {
      const cap = num(texto(nodosConClase(f, 'cl-c-cap')[0])), int = num(texto(nodosConClase(f, 'cl-c-int')[0])), tot = num(texto(nodosConClase(nodosConClase(f, 'cl-c-tot')[0], 'm')[0]));
      const com = i === 0 ? 10000 : 0;
      if (cap + int + com !== tot) F('[C]: la cuota ' + (i + 1) + ' no suma: ' + cap + ' + ' + int + ' + ' + com + ' != ' + tot);
      sumaTot += tot; sumaCap += cap;
    });
    if (sumaTot !== total) F('[C]: las filas suman ' + sumaTot + ' y el total dice ' + total);
    if (sumaCap !== 1000000) F('[C]: el capital de la tabla suma ' + sumaCap + ' y debe ser exactamente 1000000');
    if (texto(filas[0]).indexOf('Incluye comisión $10.000') === -1) F('[C]: la primera cuota no dice que incluye la comision');
    const leyenda = nodosConClase(av.arbol, 'val').reduce((s, n) => s + num(texto(n)), 0);
    const barra = nodosConClase(av.arbol, 'ds-seg').reduce((s, n) => s + parseInt(n.props.style.flex, 10), 0);
    if (leyenda !== total || barra !== total) F('[C/PARTICION]: leyenda ' + leyenda + ' y barra ' + barra + ' frente al total ' + total);
    if (texto(av.arbol).indexOf('2,0000 % MV') === -1) F('[C]: la tasa usada no se muestra');

    // [D] La compra a cuotas: campos de la otra columna del motor, ano como separador y la tarjeta Nu.
    const dv = montar({ tipo: 'diferida', tarjetaId: '6' }, { clave: 'vieja', tipo: 'diferida', res: F23_DIFERIDA });
    if (num(texto(nodosConClase(dv.arbol, 'cl-alta')[0])) !== 430000) F('[D]: la cuota mas alta de la compra debe ser 430000');
    if (texto(nodosConClase(dv.arbol, 'cl-sub')[0]).indexOf('porque no cobra intereses') === -1) F('[D]: una primera cuota sin intereses debe decirlo');
    if (nodosConClase(dv.arbol, 'cl-anio').length !== 2) F('[D]: el plan de pagos debe separar los anios (2020 y 2021)');
    if (texto(dv.arbol).indexOf('Cuota 1 sin intereses') === -1) F('[D]: una tarjeta Nu en compra a cuotas debe marcar la cuota 1 sin intereses');
    if (texto(montar({ tipo: 'diferida' }, { clave: 'x', tipo: 'diferida', res: F23_DIFERIDA }).arbol).indexOf('Cuota 1 sin intereses') !== -1) F('[D]: marca la cuota 1 sin intereses en una tarjeta que no es Nu');
    if (!nodosConClase(dv.arbol, 'cl-viejo').length) F('[D]: un resultado de datos ya cambiados debe verse atenuado mientras recalcula');
    if (nodosConClase(av.arbol, 'cl-viejo').length) F('[D]: el resultado al dia no debe verse atenuado');

    // [E] Interaccion: sin boton, tipo segmentado, solo tarjetas activas y montos con miles.
    let submit = 0;
    recorrerArbol(av.arbol, n => { if (n.type === 'form' || (n.props && n.props.type === 'submit')) submit++; });
    if (submit || /Calcular amortización|Selecciona una tarjeta primero/.test(texto(av.arbol))) F('[E]: volvio el boton Calcular');
    const botones = nodosConClase(av.arbol, 'cl-tipo')[0].hijos[0] || [];
    if (botones.length !== 2) F('[E]: el tipo debe ser un control de dos opciones');
    else { botones[1].props.onClick(); const ll = av.c.__setState.filter(x => x.ranura === 0).pop(); if (!ll || ll.valor !== 'diferida') F('[E]: "Compra a cuotas" no cambia el tipo'); }
    let opciones = [];
    recorrerArbol(av.arbol, n => { if (n.type === 'option') opciones.push(texto(n)); });
    if (opciones.indexOf('TARJETA INACTIVA') !== -1 || opciones.length !== 2) F('[E]: el selector debe ofrecer solo las tarjetas activas: ' + opciones.join(', '));
    let monto = null;
    recorrerArbol(av.arbol, n => { if (!monto && n.type === 'input' && n.props.id === 'cl-monto') monto = n; });
    if (!monto || monto.props.value !== '1.000.000') F('[E]: el monto se muestra sin separador de miles');
    else { monto.props.onChange({ target: { value: '1.500.000abc' } }); const ll = av.c.__setState.filter(x => x.ranura === 2).pop(); if (!ll || ll.valor !== '1500000') F('[E]: el monto no se limpia al escribir (' + (ll && ll.valor) + ')'); }

    // [F] Limpieza, CSS y encabezado.
    let ruido = 0, conX = 0;
    recorrerArbol(av.arbol, n => { const cl = n.props && n.props.className, st = n.props && n.props.style; if ((typeof cl === 'string' && /text-mono|card-danger|card-purple|card-warning|card-accent/.test(cl)) || (st && st.fontFamily)) ruido++; if (typeof cl === 'string' && /(^| )x-/.test(cl)) conX++; });
    if (ruido) F('[F]: volvieron la monoespaciada o las tarjetas de colores (' + ruido + ')');
    if (conX) F('[F]: ' + conX + ' celdas usan clases x-*, que se ocultan en ancho reducido');
    const css = leer(INDEX(raiz));
    if (css.indexOf('.cl-tipo button.activa') === -1 || css.indexOf('.cl-viejo { opacity') === -1) F('[F]: se perdio el CSS del selector o del recalculo');
    if (leer(path.join(raiz, 'public', 'js', 'app.js')).indexOf("view === 'calculadora' ? 'Calculadora'") !== -1) F('[F]: el encabezado repite el titulo que ya lleva la pantalla');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la cifra grande vuelve a ser la primera cuota, que cubre menos dias y promete pagar menos de lo real',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'calculadora.js');
    const src = leer(p);
    const aguja = 'const alta = filas.reduce((a, f) => (f.total > a.total ? f : a), filas[0]);';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la cuota mas alta en calculadora.js');
    fs.writeFileSync(p, src.replace(aguja, 'const alta = filas[0];'), 'utf8');
  },
};

// ═══ F24 — Modal base y formularios v7 ═══
// Lo que se vigila: el modal base que consumen los 20 modales, el campo de dinero con su moneda y, en el
// formulario de compra, que "Asignar restante" conserve el dinero (lo que falta va entero a las filas sin
// monto) y que el rediseno no esconda la nota ni vuelva a los avisos en colores saturados.
const F24 = {
  id: 'F24',
  nombre: 'Modal base y formularios v7: estructura, "Asignar restante" sin perder pesos y nota a la vista',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const clase = (n, c) => !!(n && n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) !== -1);

    // [A] El modal base.
    let m;
    try { const c = montarConEstado(raiz, []); const cerrar = () => {}; m = { c, cerrar, arbol: c.Modal({ show: true, onClose: cerrar, title: 'TITULO F24', subtitulo: 'CONTEXTO F24', children: 'CUERPO F24' }) }; }
    catch (e) { return resultado(false, {}, ['FALLO renderizando Modal: ' + e.message]); }
    const caja = nodosConClase(m.arbol, 'modal')[0];
    if (!clase(m.arbol, 'modal-overlay') || !caja || !clase(caja, 'v7')) F('[A]: el modal no usa el velo y la caja v7');
    if (texto(nodosConClase(m.arbol, 'modal-title')[0]) !== 'TITULO F24' || texto(nodosConClase(m.arbol, 'modal-sub')[0]) !== 'CONTEXTO F24') F('[A]: falta el titulo o el contexto de la cabecera');
    if (texto(nodosConClase(m.arbol, 'modal-cuerpo')[0]) !== 'CUERPO F24') F('[A]: el contenido no va en el cuerpo que se desplaza');
    const x = nodosConClase(m.arbol, 'modal-close-btn')[0];
    if (!x || x.props.onClick !== m.cerrar || x.props['aria-label'] !== 'Cerrar' || /✕/.test(texto(x))) F('[A]: el boton de cerrar no es el icono accesible que llama a onClose');
    if (nodosConClase(m.arbol, 'modal-handle').length) F('[A]: volvio el asa decorativa');
    if (m.c.Modal({ show: false, onClose: () => {}, title: 'T' }) !== null) F('[A]: un modal oculto dibuja algo');

    // [B] El campo de dinero lleva la moneda dentro.
    const dinero = (p) => montarConEstado(raiz, []).MoneyInput(Object.assign({ value: '1500', onChange: () => {} }, p));
    const pre = a => texto(nodosConClase(a, 'pre')[0]);
    const d1 = dinero({});
    if (!clase(d1, 'mf-dinero') || pre(d1) !== '$') F('[B]: el campo de dinero no muestra el $ dentro');
    if (nodosConClase(dinero({ prefijo: '' }), 'pre').length) F('[B]: prefijo vacio deberia quitar la moneda');
    if (pre(dinero({ prefijo: 'USD' })) !== 'USD') F('[B]: el prefijo de moneda no se puede cambiar');

    // [C] El formulario de compra.
    const personas = [{ id: 7, nombre: 'PERSONA F24 A' }, { id: 8, nombre: 'PERSONA F24 B' }];
    const tarjeta = { id: 24, nombre: 'TARJETA F24', banco: 'Banco X', franquicia: 'Visa', dia_corte: 30, tasa_mv_diferidas: 0.018, tasa_mv_avances: 0.02, ciclo_vigente: '2029-06' };
    const montar = (campos, props) => {
      const c = montarConEstado(raiz, semillaF12(campos));
      const avisos = [], guardado = [];
      c.window.__addToast = (msg, tipo) => avisos.push({ msg: String(msg), tipo });
      const arbol = c.CompraForm(Object.assign({ item: null, personas, ciclo: '2029-06', tarjeta, onSave: p => guardado.push(p), onCancel: () => {} }, props || {}));
      return { c, arbol, avisos, guardado };
    };
    let f;
    try { f = montar({}); } catch (e) { return resultado(false, cifras, ['FALLO renderizando CompraForm: ' + e.message]); }
    const segDuenio = a => { const s = buscarNodo(a, n => clase(n, 'mf-seg') && n.props['aria-label'] === '¿De quién es?'); return s ? (s.hijos[0] || []) : []; };
    const bD = segDuenio(f.arbol);
    if (bD.map(texto).join('|') !== 'Mía|De otra persona|Dividida') F('[C]: "¿De quién es?" debe ofrecer Mía, De otra persona y Dividida: ' + bD.map(texto).join('|'));
    else {
      if (!clase(bD[0], 'activa')) F('[C]: por defecto la compra debe ser "Mía"');
      bD[2].props.onClick();
      if (!f.c.__setState.some(x => x.ranura === IDX.dividir && x.valor === true)) F('[C]: "Dividida" no activa la division');
      const g = montar({});
      segDuenio(g.arbol)[1].props.onClick();
      if (!g.c.__setState.some(x => x.ranura === IDX.personaId && x.valor === '7') || !g.c.__setState.some(x => x.ranura === IDX.dividir && x.valor === false)) F('[C]: "De otra persona" no elige a una persona');
      const h = montar({ personaId: '8' });
      segDuenio(h.arbol)[0].props.onClick();
      if (!h.c.__setState.some(x => x.ranura === IDX.personaId && x.valor === '')) F('[C]: "Mía" no quita a la persona');
    }
    const grupo = montar({ dividir: true }, { item: { _isGrupo: true, _grupoId: 'g', _partes: [{ persona_id: 7, valor_cop: 1 }], fecha: '2029-06-01', descripcion: 'X', valor_cop: 1 } });
    if (segDuenio(grupo.arbol).some(b => texto(b) === 'De otra persona')) F('[C]: una compra dividida existente no puede pasar a ser de otra persona');
    if (montar({}, { personas: [] }).arbol && !segDuenio(montar({}, { personas: [] }).arbol)[1].props.disabled) F('[C]: sin personas, "De otra persona" debe estar deshabilitado');
    // La nota personal va a la vista; ciclo y notas del sistema, plegados.
    const mas = nodosConClase(f.arbol, 'mf-mas')[0];
    let notaInput = null, notaPlegada = false;
    recorrerArbol(f.arbol, n => { if (n.type === 'input' && n.props.value === '' && /recordatorio/.test(n.props.placeholder || '')) notaInput = n; });
    if (mas) recorrerArbol(mas, n => { if (n === notaInput) notaPlegada = true; });
    if (!notaInput) F('[C]: falta el campo de la nota personal');
    else if (notaPlegada) F('[C]: la nota personal quedo escondida en "Más opciones"');
    if (!mas || mas.type !== 'details' || texto(mas).indexOf('Notas del sistema') === -1) F('[C]: las notas del sistema deben quedar plegadas en "Más opciones"');
    const ed = montar({}, { item: { id: 1, fecha: '2029-06-01', descripcion: 'X', valor_cop: 1000, estado: 'pendiente' } });
    const masEd = nodosConClase(ed.arbol, 'mf-mas')[0];
    let cicloEnMas = false; if (masEd) recorrerArbol(masEd, n => { if (n.type === 'input' && n.props.type === 'month') cicloEnMas = true; });
    if (!cicloEnMas) F('[C]: el ciclo manual debe ir en "Más opciones"');
    // Interruptores, sin colores saturados.
    const sw = nodosConClase(f.arbol, 'mf-opcion');
    if (sw.length < 2 || sw.some(l => !buscarNodo(l, n => n.type === 'input' && n.props.type === 'checkbox'))) F('[C]: las opciones de si o no deben ser interruptores');
    const conColor = [];
    // Tambien un formulario con avisos: convertir una compra de contado a cuotas muestra uno.
    const conAviso = montar({ numCuotas: 3 }, { item: { id: 1, fecha: '2029-06-01', descripcion: 'X', valor_cop: 1000, estado: 'pendiente', cuotas_facturadas: 0 } });
    if (!nodosConClase(conAviso.arbol, 'aviso').length) F('[C]: convertir a cuotas debe mostrar su aviso con icono');
    [f, conAviso, montar({ dividir: true, valorCop: '100000', esInternacional: true })].forEach(v => recorrerArbol(v.arbol, n => { const st = n.props && n.props.style; if (st && /#fb923c|#4FC3F7|var\(--(warning|danger|success|accent)\)/i.test(JSON.stringify(st))) conColor.push(JSON.stringify(st).slice(0, 40)); }));
    if (conColor.length) F('[C]: volvieron los colores saturados en linea: ' + conColor.slice(0, 2).join(' '));

    // [D] Asignar restante: lo que falta va a las filas sin monto, sin perder ni un peso.
    const asignar = (total, splits) => {
      const v = montar({ dividir: true, valorCop: total, splits });
      const b = buscarNodo(v.arbol, n => n.type === 'button' && /Asignar restante/.test(texto(n)));
      if (!b) return { v, boton: null };
      b.props.onClick();
      const ll = v.c.__setState.filter(x => x.ranura === IDX.splits).pop();
      const nuevo = ll && typeof ll.valor === 'function' ? ll.valor(splits) : (ll && ll.valor);
      return { v, boton: b, nuevo };
    };
    const montos = s => (s || []).map(x => x.monto);
    const suma = s => (s || []).reduce((t, x) => t + (Math.round(parseFloat(x.monto) || 0)), 0);
    const r1 = asignar('500000', [{ persona_id: '7', monto: '300000' }, { persona_id: '8', monto: '' }]);
    if (!r1.boton) F('[D]: con una fila sin monto y $200.000 por asignar no aparece "Asignar restante"');
    else {
      if (texto(r1.boton).indexOf('$200.000') === -1) F('[D]: el boton debe decir cuanto asigna ($200.000): ' + texto(r1.boton));
      if (montos(r1.nuevo).join('|') !== '300000|200000') F('[D]: con una fila libre debe llevarse todo lo que falta: ' + montos(r1.nuevo).join('|'));
    }
    const r2 = asignar('500000', [{ persona_id: '7', monto: '300000' }, { persona_id: '8', monto: '' }, { persona_id: 'personal', monto: '0' }]);
    if (!r2.boton || montos(r2.nuevo).join('|') !== '300000|100000|100000') F('[D]: con dos filas libres debe repartir en partes iguales: ' + montos(r2.nuevo).join('|'));
    const r3 = asignar('500001', [{ persona_id: '7', monto: '300000' }, { persona_id: '8', monto: '' }, { persona_id: 'personal', monto: '' }]);
    cifras.impar = montos(r3.nuevo).join('|');
    if (!r3.boton || suma(r3.nuevo) !== 500001 || montos(r3.nuevo).join('|') !== '300000|100001|100000') F('[D/CONSERVACION]: con un total impar se pierde o se mueve un peso: ' + montos(r3.nuevo).join('|'));
    const r4 = asignar('900000', [{ persona_id: '7', monto: '' }, { persona_id: '8', monto: '' }, { persona_id: 'personal', monto: '' }]);
    if (!r4.boton || montos(r4.nuevo).join('|') !== '300000|300000|300000') F('[D]: sin montos debe repartir todo en partes iguales: ' + montos(r4.nuevo).join('|'));
    if (asignar('500000', [{ persona_id: '7', monto: '300000' }, { persona_id: '8', monto: '100000' }]).boton) F('[D]: sin filas libres no hay a quien asignar: el boton sobra');
    if (asignar('500000', [{ persona_id: '7', monto: '300000' }, { persona_id: '8', monto: '200000' }]).boton) F('[D]: con el total cuadrado el boton sobra');
    if (asignar('500000', [{ persona_id: '7', monto: '600000' }, { persona_id: '8', monto: '' }]).boton) F('[D]: con las partes pasadas del total no hay restante que asignar');
    // Y lo asignado pasa la validacion del guardado y llega completo al payload.
    if (r3.nuevo) {
      const env = montar({ dividir: true, valorCop: '500001', descripcion: 'COMPRA F24', splits: r3.nuevo });
      await enviarForm(env.arbol);
      const lote = env.guardado[0];
      const totalLote = Array.isArray(lote) ? lote.reduce((t, x) => t + x.valor_cop, 0) : null;
      cifras.guardado = totalLote;
      if (env.avisos.some(a => a.tipo === 'error')) F('[D]: el guardado rechaza lo asignado: ' + env.avisos.map(a => a.msg).join(' | ').slice(0, 120));
      if (totalLote !== 500001) F('[D/CONSERVACION]: el guardado lleva ' + totalLote + ' de 500001');
    }

    // [E] Lo que comparten las demas pantallas: el selector de movimiento, el icono y el CSS.
    if (leer(path.join(raiz, 'public', 'js', 'resumen.js')).indexOf("className: 'mf-seg mf-movimiento'") === -1) F('[E]: "Registrar movimiento" volvio a los botones de colores');
    const iconos = leer(path.join(raiz, 'public', 'js', 'iconos.js'));
    if (iconos.indexOf("calculator: 'M4 2h16a2 2 0 012 2v16a2 2 0 01-2 2H4a2 2 0 01-2-2V4a2 2 0 012-2z M8 8h8v3H8z") !== -1 || !/calculator: '[^']*h\.01/.test(iconos)) F('[E]: volvio el icono viejo de la Calculadora');
    const css = leer(INDEX(raiz));
    ['.modal.v7 .modal-actions { position: sticky', '.modal input[type="checkbox"] { appearance: none', '.modal-overlay { z-index: 1000', '.mf-dinero > .pre'].forEach(r => { if (css.indexOf(r) === -1) F('[E]: falta en el CSS: ' + r); });

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: '"Asignar restante" deja de darle a la primera fila el peso que sobra del redondeo y la compra no cuadra',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'formularios.js');
    const src = leer(p);
    const aguja = "monto: String(parte + (k === 0 ? sobra : 0))";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el reparto del restante en formularios.js');
    fs.writeFileSync(p, src.replace(aguja, 'monto: String(parte)'), 'utf8');
  },
};

// ═══ F25 — Historial y Configuracion v7 ═══
// Historial: la linea de tiempo agrupa por dia y "Ver mas antiguos" AGREGA sin repetir. Configuracion: el
// interruptor de direccion oficial, las palabras a ocultar como etiquetas y el aviso de cambios sin guardar
// (que una palabra escrita sin Enter no se pierda al guardar).
const F25 = {
  id: 'F25',
  nombre: 'Historial y Configuracion v7: dias, carga progresiva, interruptor, etiquetas y cambios sin guardar',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const ultimo = (c, r) => { const l = c.__setState.filter(x => x.ranura === r).pop(); return l ? l.valor : undefined; };
    const aplicar = (v, prev) => (typeof v === 'function' ? v(prev) : v);

    // ── [A] Historial ──
    const L = (id, fecha, accion, descripcion, detalles) => ({ id, fecha, accion, descripcion, detalles: detalles || null });
    const LOGS = [
      L(9, '2020-03-10 16:42:00', 'crear', '[TARJETA F25] Compra registrada: TIENDA F25 ($1.000)', 'Detalle F25'),
      L(8, '2020-03-10 09:05:00', 'pago', 'Pago registrado: $2.000'),
      L(7, '2020-03-09 21:30:00', 'eliminar', '[TARJETA F25] Compra eliminada: OTRA F25'),
      L(6, '2020-03-02 08:00:00', 'editar', 'Persona agregada: ALGUIEN'),
    ];
    const historial = (logs, total, estado) => {
      const c = montarConEstado(raiz, [logs, total, estado]);
      c.todayISO = () => '2020-03-10';
      return { c, arbol: c.Historial({ tarjetas: [{ nombre: 'TARJETA F25', color: '#123456' }] }) };
    };
    let h;
    try { h = historial(LOGS, 50, 'listo'); } catch (e) { return resultado(false, {}, ['FALLO renderizando Historial: ' + e.message]); }
    const dias = nodosConClase(h.arbol, 'hi-dia');
    cifras.dias = dias.length;
    if (dias.length !== 3) F('[A]: 4 registros de 3 dias deben dar 3 grupos y dan ' + dias.length);
    else {
      const cab = dias.map(d => texto(nodosConClase(d, 'hi-dia-cab')[0]));
      if (cab[0].indexOf('Hoy') !== 0 || cab[1].indexOf('Ayer') !== 0 || !/^Lunes 2 de marzo/.test(cab[2])) F('[A]: los dias deben llamarse Hoy, Ayer y la fecha: ' + cab.join(' | '));
      if (cab[0].indexOf('2 acciones') === -1) F('[A]: un dia completo dice cuantas acciones tiene');
      if (/acci/.test(cab[2])) F('[A]: el ultimo dia cargado puede estar a medias: no debe afirmar su conteo');
    }
    const items = nodosConClase(h.arbol, 'hi-item');
    if (items.length !== 4) F('[A]: deben verse los 4 registros y se ven ' + items.length);
    else {
      const t0 = texto(items[0]);
      if (t0.indexOf('[TARJETA') !== -1 || texto(nodosConClase(items[0], 'hi-meta')[0]) !== 'TARJETA F25') F('[A]: la tarjeta debe salir del texto a su propia linea: ' + t0);
      if (!buscarNodo(items[0], n => n.type === 'b' && texto(n) === 'TIENDA F25 ($1.000)')) F('[A]: lo que va despues de los dos puntos debe resaltarse');
      if (texto(nodosConClase(items[0], 'hi-hora')[0]) !== '16:42' || texto(nodosConClase(items[0], 'hi-det')[0]) !== 'Detalle F25') F('[A]: falta la hora o el detalle');
      if (!nodosConClase(items[1], 'hi-meta').length === false) F('[A]: un registro sin tarjeta no debe inventar una');
    }
    let tablas = 0; recorrerArbol(h.arbol, n => { if (n.type === 'table') tablas++; });
    if (tablas) F('[A]: el historial volvio a ser una tabla');
    const mas = buscarNodo(h.arbol, n => n.type === 'button' && /Ver más antiguos/.test(texto(n)));
    if (!mas) F('[A]: con 4 de 50 cargados debe ofrecer "Ver más antiguos"');
    else {
      const pedidos = [];
      h.c.api = (url) => { pedidos.push(url); return Promise.resolve({ total: 50, rows: [L(6, '2020-03-02 08:00:00', 'editar', 'Persona agregada: ALGUIEN'), L(5, '2020-03-01 10:00:00', 'crear', 'Nueva F25')] }); };
      mas.props.onClick();
      await vaciarCola();
      cifras.pedido = pedidos[0];
      if (!/offset=4(&|$)/.test(pedidos[0] || '')) F('[A]: "Ver más antiguos" debe pedir desde el registro 4: ' + pedidos[0]);
      const nuevo = aplicar(ultimo(h.c, 0), LOGS);
      if (!Array.isArray(nuevo) || nuevo.map(l => l.id).join(',') !== '9,8,7,6,5') F('[A]: debe agregar al final sin repetir: ' + (Array.isArray(nuevo) ? nuevo.map(l => l.id).join(',') : JSON.stringify(nuevo)));
    }
    if (buscarNodo(historial(LOGS, 4, 'listo').arbol, n => n.type === 'button' && /Ver más antiguos/.test(texto(n)))) F('[A]: con todo cargado no hay mas antiguos');
    const carg = texto(historial([], 0, 'cargando').arbol);
    if (carg.indexOf('Cargando') === -1 || /Aún no hay/.test(carg)) F('[A]: mientras carga no puede decir que no hay actividad');
    if (texto(historial([], 0, 'listo').arbol).indexOf('Aún no hay actividad') === -1) F('[A]: falta el estado vacio');

    // ── [B] Bancos ──
    const DEF = leer(path.join(raiz, 'public', 'js', 'tarjetas.js')).match(/'Bancolombia': '([^']+)'/)[1];
    const URLS = [{ nombre: 'Bancolombia', url: DEF, nota: '', color: '#ff0', builtin: true }, { nombre: 'BANCO F25', url: 'https://f25.test/tasas', nota: '', color: '#666', builtin: false }];
    const bancos = (urls, saved, editando) => { const c = montarConEstado(raiz, [urls, saved, '', editando || {}]); return { c, arbol: c.BancosUrlsConfig() }; };
    let b;
    try { b = bancos(URLS, true); } catch (e) { return resultado(false, cifras, ['FALLO renderizando BancosUrlsConfig: ' + e.message]); }
    const sw = buscarNodo(b.arbol, n => n.type === 'input' && n.props.type === 'checkbox');
    const urlInputs = a => { const out = []; recorrerArbol(a, n => { if (n.type === 'input' && n.props.type === 'url') out.push(n); }); return out; };
    if (!sw || sw.props.checked !== true) F('[B]: un banco predefinido con su direccion de fabrica debe tener "Dirección oficial" encendido');
    if (urlInputs(b.arbol).length !== 1) F('[B]: con la oficial encendida solo el banco propio lleva campo de direccion');
    const filasB = nodosConClase(b.arbol, 'cf-fila');
    if (filasB.length !== 2 || buscarNodo(filasB[0], n => n.type === 'button' && n.props['aria-label'] && /Quitar/.test(n.props['aria-label'])) || !buscarNodo(filasB[1], n => n.type === 'button' && /Quitar/.test(n.props['aria-label'] || ''))) F('[B]: solo los bancos agregados se pueden quitar');
    if (texto(nodosConClase(b.arbol, 'cf-card-cab')[0]).indexOf('Cambios sin guardar') !== -1) F('[B]: sin cambios no debe decir "Cambios sin guardar"');
    if (sw) {
      sw.props.onChange({ target: { checked: false } });
      const ed = aplicar(ultimo(b.c, 3), {});
      if (!ed || ed.Bancolombia !== true) F('[B]: apagar el interruptor debe dejar escribir una direccion propia');
      const apagado = bancos(URLS, true, { Bancolombia: true });
      if (urlInputs(apagado.arbol).length !== 2 || buscarNodo(apagado.arbol, n => n.type === 'input' && n.props.type === 'checkbox').props.checked) F('[B]: con la oficial apagada aparece el campo y el interruptor queda apagado');
      // Encender: vuelve a la oficial (con la misma logica de "Restaurar", que la propaga a las tarjetas).
      const modif = [Object.assign({}, URLS[0], { url: 'https://propia.f25/x' }), URLS[1]];
      const enc = bancos(modif, true);
      const pedidos = [];
      enc.c.api = (url, o) => { pedidos.push(url); return Promise.resolve({ tarjetasActualizadas: 0 }); };
      buscarNodo(enc.arbol, n => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } });
      await vaciarCola();
      const nuevas = ultimo(enc.c, 0);
      if (!nuevas || nuevas[0].url !== DEF || ultimo(enc.c, 1) !== false) F('[B]: encender debe volver a la direccion oficial y marcar cambios sin guardar');
      if (!pedidos.some(u => /sync-bank-url/.test(u))) F('[B]: volver a la oficial debe propagarla a las tarjetas, como "Restaurar"');
    }
    const sucioB = bancos(URLS, false);
    const cabB = nodosConClase(sucioB.arbol, 'cf-card-cab')[0];
    if (texto(cabB).indexOf('Cambios sin guardar') === -1 || !buscarNodo(cabB, n => n.type === 'button' && /Guardar cambios/.test(texto(n)))) F('[B]: con cambios debe decir "Cambios sin guardar" y ofrecer guardarlos');

    // ── [C] Configuracion: etiquetas, cambios sin guardar y personas ──
    const PII = { nombre: 'NOMBRE F25', ciudad: '', departamento: '', direccion: '', documento: '', palabras: 'uno, dos' };
    const guardadoDe = p => JSON.stringify({ nombre: p.nombre.trim(), ciudad: '', departamento: '', direccion: '', documento: '', palabras: p.palabras.split(',').map(s => s.trim()).filter(Boolean) });
    const config = (pii, guardado, nueva, personas) => {
      const sem = []; sem[0] = personas || [{ id: 1, nombre: 'PERSONA F25', color: '#abcdef', telefono: '300' }]; sem[8] = pii; sem[10] = guardado; sem[11] = nueva || '';
      const c = montarConEstado(raiz, sem);
      return { c, arbol: c.Configuracion({ iaConfig: { provider: 'openai', model: '', hasKey: true }, onIaConfigChange: () => {} }) };
    };
    let cf;
    try { cf = config(PII, guardadoDe(PII)); } catch (e) { return resultado(false, cifras, ['FALLO renderizando Configuracion: ' + e.message]); }
    // __hooks guarda los valores INICIALES de cada ranura: sirve para comprobar que la siembra cae donde se cree.
    const hk = cf.c.__hooks;
    if (!hk[8] || !('palabras' in hk[8]) || hk[10] !== null || hk[11] !== '' || hk[12] !== null) return resultado(false, cifras, ['FALLO de sanidad: cambiaron las ranuras de Configuracion (8 pii, 10 guardado, 11 palabra nueva, 12 ubicacion)']);
    const secc = nodosConClase(cf.arbol, 'cf-seccion').map(s => texto(nodosConClase(s, 'cf-lado')[0]).split(' ')[0]);
    cifras.secciones = secc.length;
    if (secc.length !== 6) F('[C]: deben ser 6 secciones de dos columnas y hay ' + secc.length);
    const chips = nodosConClase(cf.arbol, 'cf-chip');
    if (chips.map(texto).join('|') !== 'uno|dos') F('[C]: las palabras a ocultar deben ser etiquetas: ' + chips.map(texto).join('|'));
    else {
      buscarNodo(chips[0], n => n.type === 'button').props.onClick();
      const sinUno = aplicar(ultimo(cf.c, 8), PII);
      if (!sinUno || sinUno.palabras !== 'dos') F('[C]: quitar una etiqueta debe sacarla de la lista: ' + (sinUno && sinUno.palabras));
    }
    const entrada = buscarNodo(cf.arbol, n => n.type === 'input' && n.props.id === 'pii-palabra');
    if (!entrada) F('[C]: falta el campo para agregar palabras');
    else {
      entrada.props.onChange({ target: { value: 'tres,' } });
      const conTres = aplicar(cf.c.__setState.filter(x => x.ranura === 8).pop().valor, PII);
      if (!conTres || conTres.palabras !== 'uno, dos, tres') F('[C]: escribir una coma debe convertir la palabra en etiqueta: ' + (conTres && conTres.palabras));
      const conEnter = config(PII, guardadoDe(PII), 'cuatro');
      const ent2 = buscarNodo(conEnter.arbol, n => n.type === 'input' && n.props.id === 'pii-palabra');
      ent2.props.onKeyDown({ key: 'Enter', preventDefault: () => {} });
      const conCuatro = aplicar(conEnter.c.__setState.filter(x => x.ranura === 8).pop().valor, PII);
      if (!conCuatro || conCuatro.palabras !== 'uno, dos, cuatro') F('[C]: Enter debe agregar la palabra escrita');
      const conRep = config(PII, guardadoDe(PII), 'UNO');
      buscarNodo(conRep.arbol, n => n.type === 'input' && n.props.id === 'pii-palabra').props.onKeyDown({ key: 'Enter', preventDefault: () => {} });
      const rep = aplicar(conRep.c.__setState.filter(x => x.ranura === 8).pop().valor, PII);
      if (rep.palabras !== 'uno, dos') F('[C]: una palabra repetida (sin importar mayusculas) no debe duplicarse');
    }
    const accionesPii = a => nodosConClase(nodosConClase(a, 'cf-seccion')[3], 'cf-acciones')[0];
    const botonGuardar = a => buscarNodo(accionesPii(a), n => n.type === 'button' && /Guardar/.test(texto(n)));
    if (texto(accionesPii(cf.arbol)).indexOf('Cambios sin guardar') !== -1 || !botonGuardar(cf.arbol).props.disabled) F('[C]: sin cambios en privacidad no debe decir "Cambios sin guardar" ni dejar guardar');
    const editado = config(Object.assign({}, PII, { nombre: 'OTRO F25' }), guardadoDe(PII));
    if (texto(accionesPii(editado.arbol)).indexOf('Cambios sin guardar') === -1 || botonGuardar(editado.arbol).props.disabled) F('[C]: al cambiar un dato debe decir "Cambios sin guardar" y dejar guardar');
    const pendiente = config(PII, guardadoDe(PII), 'cinco');
    if (texto(accionesPii(pendiente.arbol)).indexOf('Cambios sin guardar') === -1) F('[C]: una palabra escrita sin Enter tambien es un cambio sin guardar');
    else {
      const cuerpos = [];
      pendiente.c.api = (url, o) => { cuerpos.push(o && o.body); return Promise.resolve({ ok: true }); };
      await botonGuardar(pendiente.arbol).props.onClick();
      await vaciarCola();
      const guardado = cuerpos[0] && JSON.parse(cuerpos[0].value);
      if (!guardado || guardado.palabras.join('|') !== 'uno|dos|cinco') F('[C]: al guardar se pierde la palabra escrita sin Enter: ' + (guardado && guardado.palabras.join('|')));
      if (ultimo(pendiente.c, 10) !== JSON.stringify(guardado)) F('[C]: tras guardar, lo guardado debe ser la nueva referencia');
    }
    if (config(PII, null).arbol && texto(accionesPii(config(PII, null).arbol)).indexOf('Cambios sin guardar') !== -1) F('[C]: mientras carga el perfil no hay cambios que avisar');
    const filaP = nodosConClase(nodosConClase(cf.arbol, 'cf-seccion')[0], 'cf-fila')[0];
    const accP = []; recorrerArbol(filaP, n => { if (n.type === 'button') accP.push(n); });
    if (accP.length !== 2 || accP.some(x => (x.props.className || '').split(' ').indexOf('b') === -1)) F('[C]: editar y eliminar a una persona deben aparecer solo con el raton encima');
    let mono = 0; [cf.arbol, h.arbol].forEach(a => recorrerArbol(a, n => { const st = n.props && n.props.style; if (st && st.fontFamily) mono++; }));
    if (mono) F('[C]: volvio la letra monoespaciada');
    const css = leer(INDEX(raiz));
    ['.cf-fila .b { visibility: hidden; }', '.cf-fila:hover .b', '.hi-item:not(:last-child)::before', '.cf-oficial:has(input:checked) .cf-switch'].forEach(r => { if (css.indexOf(r) === -1) F('[C]: falta en el CSS: ' + r); });
    const app = leer(path.join(raiz, 'public', 'js', 'app.js'));
    if (/view === 'config' \? 'Configuracion'|view === 'historial' \? 'Historial'/.test(app) || app.indexOf("e(Historial, { tarjetas })") === -1) F('[C]: el encabezado repite el titulo, o el Historial no recibe las tarjetas');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: '"Ver más antiguos" reemplaza la lista en vez de agregar: lo ya leido desaparece',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'historial.js');
    const src = leer(p);
    const aguja = 'return prev.concat(data.rows.filter(l => !vistos.has(l.id)));';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la carga progresiva en historial.js');
    fs.writeFileSync(p, src.replace(aguja, 'return data.rows;'), 'utf8');
  },
};

// ─── F26: IA Asistente v7, los tres pasos y sus estados ─────────────────────
//
// POR QUE EXISTE: F7 dibuja el resultado (la lista, el candado y la confirmacion), pero nadie dibuja
// el CAMINO hasta ahi: conectar una IA, cargar el PDF (con su contrasena en linea), revisar lo leido
// y lanzar el analisis. Lo que se mide son las decisiones del rediseno aprobado: la lectura es local
// y el analisis es lo unico que envia datos (y el aviso dice a quien), el texto crudo va plegado con
// lo oculto como etiqueta, cada estado (contrasena, analisis en curso, error del proveedor) se ve en
// su sitio y la zona para soltar el PDF rechaza lo que no es PDF antes de leerlo.
const F26 = {
  id: 'F26',
  nombre: 'IA Asistente v7: los tres pasos, la contrasena en linea, el texto plegado y los estados del analisis',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const texto = n => textoDe(n).replace(/\s+/g, ' ').trim();
    const TJ = { id: 4, nombre: 'TARJETA F26', estado: 'activa', dia_corte: 30, ciclo_vigente: '2026-11', banco: 'BANCO F26' };
    const irConfig = () => {}, activarDemo = () => {};
    const props = (hasKey, demo) => ({ iaConfig: { provider: 'openai', model: 'gpt-6.2-sol', hasKey: hasKey }, onIaConfigChange: () => {},
      tarjetas: [TJ], onGoConfig: irConfig, demoMode: !!demo, onActivarDemo: activarDemo, onSalirDemo: () => {}, onRefrescarTarjetas: () => {} });
    const PDF = { name: 'extracto_f26.pdf', type: 'application/pdf', size: 217088 };
    // Ranuras de IaAsistente: 0 tarjeta, 1 ciclo, 2 ciclos, 4 nombre del PDF, 5 archivo, 7 vista previa,
    // 8 pide contrasena, 10 contrasena incorrecta, 12 analizando, 13 resultado, 14 error, 15 modelo.
    const montar = (sem, p) => {
      const c = montarConEstado(raiz, sem);
      const toasts = [];
      if (c.window) c.window.__addToast = (m, t) => toasts.push([m, t]);
      return { c, toasts, arbol: c.IaAsistente(p || props(true)) };
    };
    const base = () => { const s = []; s[0] = '4'; s[1] = '2026-10'; s[2] = ['2026-11', '2026-10', '2026-09']; s[15] = 'gpt-6.2-sol'; return s; };
    let m;
    try { m = montar([]); } catch (e) { return resultado(false, {}, ['FALLO renderizando IaAsistente: ' + e.message]); }
    const hk = m.c.__hooks;
    if (!Array.isArray(hk[2]) || hk[5] !== null || hk[7] !== null || hk[13] !== null || hk[14] !== '' || hk[16] !== null || hk[17] !== false) {
      return resultado(false, {}, ['FALLO de sanidad: cambiaron las ranuras de IaAsistente (2 ciclos, 5 archivo, 7 vista previa, 13 resultado, 14 error, 16 paso, 17 arrastre)']);
    }
    const pasosDe = a => nodosConClase(a, 'ia-paso').map(p => (p.props.className.replace('ia-paso', '').trim() || 'pendiente'));
    const boton = (a, re) => buscarNodo(a, n => n.type === 'button' && re.test(texto(n)));

    // ── [A] Sin conexion: los proveedores, y las dos salidas (Configuracion y el modo demo) ──
    const sin = montar([], props(false)).arbol;
    cifras.proveedores = nodosConClase(sin, 'ia-prov').length;
    if (cifras.proveedores !== 4) F('[A]: sin IA conectada deben verse los 4 proveedores y se ven ' + cifras.proveedores);
    const bCfg = boton(sin, /Ir a Configuración/), bDemo = boton(sin, /Probar modo demo/);
    if (!bCfg || bCfg.props.onClick !== irConfig || !bDemo || bDemo.props.onClick !== activarDemo) F('[A]: faltan "Ir a Configuración" o "Probar modo demo", o no llevan a donde dicen');
    if (pasosDe(sin).join() !== 'pendiente,pendiente,pendiente') F('[A]: sin IA los tres pasos se explican, ninguno esta en curso: ' + pasosDe(sin).join());

    // ── [B] Paso 1: la zona para soltar, el filtro de PDF y la contrasena en linea ──
    const p1 = montar(base());
    if (pasosDe(p1.arbol).join() !== 'actual,pendiente,pendiente') F('[B]: sin PDF el paso actual es Documento: ' + pasosDe(p1.arbol).join());
    const zona = nodosConClase(p1.arbol, 'ia-soltar')[0];
    const bLeer = boton(p1.arbol, /^Leer extracto$/);
    if (!zona) F('[B]: falta la zona para soltar el PDF');
    if (!bLeer || !bLeer.props.disabled) F('[B]: sin PDF, "Leer extracto" debe estar deshabilitado');
    if (zona) {
      zona.props.onDrop({ preventDefault: () => {}, dataTransfer: { files: [{ name: 'foto.png', type: 'image/png' }] } });
      if (p1.c.__setState.some(x => x.ranura === 5) || !p1.toasts.some(t => t[1] === 'error')) F('[B]: soltar algo que no es PDF debe rechazarse con un aviso, sin cargarlo');
      zona.props.onDrop({ preventDefault: () => {}, dataTransfer: { files: [PDF] } });
      const cargado = p1.c.__setState.filter(x => x.ranura === 5).pop();
      if (!cargado || cargado.valor !== PDF) F('[B]: soltar un PDF en la zona debe cargarlo');
    }
    const sClave = base(); sClave[4] = PDF.name; sClave[5] = PDF; sClave[8] = true; sClave[10] = true;
    const p1c = montar(sClave).arbol;
    const archivo = nodosConClase(p1c, 'ia-archivo')[0];
    const clave = archivo && buscarNodo(archivo, n => n.type === 'input' && n.props.type === 'password');
    cifras.contrasena = clave ? clave.props.id : 'no';
    if (!clave) F('[B]: con un PDF protegido la contrasena va en linea, dentro de la fila del archivo');
    if (archivo && texto(archivo).indexOf('no abre el PDF') === -1) F('[B]: una contrasena incorrecta debe decirse junto al campo');
    const abrir = boton(p1c, /Abrir y leer extracto/);
    if (!abrir || abrir.props.disabled) F('[B]: con el PDF y la contrasena se debe poder "Abrir y leer extracto"');
    if (nodosConClase(p1c, 'ia-soltar').length) F('[B]: con el PDF elegido la zona para soltar se reemplaza por la fila del archivo');

    // ── [C] Paso 2: el resumen, el texto plegado, el aviso de envio y los estados del analisis ──
    const PREVIEW = { paginas: 3, texto_redactado: 'Titular: [DATO_OCULTO]\nPAGO MINIMO: $100', redaccion: { nombres: 1, tarjetas: 1 }, perfil_configurado: true,
      movimientos: { compras: [{}, {}], diferidas: [{}], avances: [], pago_minimo_app: 123456, banco_doc: 'Banco_F26', banco_doc_existe: true } };
    const s2 = base(); s2[4] = PDF.name; s2[5] = PDF; s2[7] = PREVIEW;
    const p2 = montar(s2);
    cifras.pasos2 = pasosDe(p2.arbol).join();
    if (cifras.pasos2 !== 'hecho,actual,pendiente') F('[C]: con la lectura lista el paso actual es Revision y Documento queda hecho: ' + cifras.pasos2);
    const volver = buscarNodo(nodosConClase(p2.arbol, 'ia-paso')[0], n => n.type === 'button');
    if (!volver) F('[C]: el paso hecho debe poder abrirse de nuevo');
    else { volver.props.onClick(); const v = p2.c.__setState.filter(x => x.ranura === 16).pop(); if (!v || v.valor !== 1) F('[C]: pulsar Documento debe volver al paso 1'); }
    const plegado = nodosConClase(p2.arbol, 'ia-texto')[0];
    if (!plegado || plegado.type !== 'details') F('[C]: el texto extraido debe ir en un plegable');
    else {
      if (plegado.props.open) F('[C]: el texto crudo debe ir PLEGADO por defecto ("Ver texto extraído")');
      if (!buscarNodo(plegado, n => n.type === 'mark')) F('[C]: lo oculto debe verse como etiqueta dentro del texto');
      if (texto(plegado).indexOf('[DATO_OCULTO]') !== -1) F('[C]: el marcador crudo [DATO_OCULTO] no debe verse tal cual');
    }
    const aviso = nodosConClase(p2.arbol, 'ia-aviso').map(texto).join(' | ');
    if (!/se envían a OpenAI/.test(aviso) || !/créditos/.test(aviso)) F('[C]: junto a "Analizar" debe decirse que se envia y a quien: ' + aviso.slice(0, 120));
    const modelo = buscarNodo(p2.arbol, n => n.type === 'select' && n.props.id === 'ia-modelo');
    const bAnalizar = boton(p2.arbol, /^Analizar con IA$/);
    if (!modelo || modelo.props.disabled) F('[C]: el selector de modelo debe estar disponible antes de analizar');
    if (!bAnalizar || bAnalizar.props.disabled) F('[C]: falta "Analizar con IA" habilitado');
    if (texto(p2.arbol).indexOf('Datos ocultos') === -1 || texto(p2.arbol).indexOf('1 nombre y 1 número de tarjeta') === -1) F('[C]: el resumen debe decir que datos se ocultaron, en castellano');
    const sCurso = s2.slice(); sCurso[12] = true;
    const curso = montar(sCurso).arbol;
    const modeloC = buscarNodo(curso, n => n.type === 'select' && n.props.id === 'ia-modelo');
    const bCurso = boton(curso, /Analizando/);
    if (!bCurso || !bCurso.props.disabled || !modeloC || !modeloC.props.disabled || !buscarNodo(curso, n => n.props && n.props.role === 'progressbar')) F('[C]: en curso, el boton gira deshabilitado, el modelo queda fijo y hay una barra de progreso');
    const sErr = s2.slice(); sErr[14] = 'Limite de uso alcanzado (rate limit) o sin credito disponible.';
    const err = montar(sErr).arbol;
    const caja = nodosConClase(err, 'ia-error')[0];
    if (!caja || texto(caja).indexOf('Limite de uso alcanzado') === -1) F('[C]: el error del proveedor debe mostrarse con su mensaje');
    if (!boton(err, /Intentar de nuevo/)) F('[C]: tras un error, el boton dice "Intentar de nuevo"');

    // ── [D] Paso 3: el resultado se dibuja con IaResultado ──
    const s3 = s2.slice(); s3[13] = { conciliacion_pago_minimo: { pago_minimo_extracto: 200, pago_minimo_app: 100 }, discrepancias: [] };
    const p3m = montar(s3), p3 = p3m.arbol;
    cifras.pasos3 = pasosDe(p3).join();
    if (cifras.pasos3 !== 'hecho,hecho,actual') F('[D]: con resultado el paso actual es Conciliacion: ' + cifras.pasos3);
    if (!buscarNodo(p3, n => n.type === p3m.c.IaResultado)) F('[D]: el paso 3 debe dibujar IaResultado');

    // ── [E] Lo que no se ve en el arbol: el raton, la letra y el encabezado ──
    const css = leer(INDEX(raiz));
    ['.ia-dif .b { visibility: hidden; }', '.ia-dif:hover .b { visibility: visible; }', '.ia-paso.actual .num'].forEach(r => { if (css.indexOf(r) === -1) F('[E]: falta en el CSS: ' + r); });
    if (/\.ia-[a-z-]+:focus-within/.test(css)) F('[E]: las acciones de fila aparecen solo con el raton encima, sin :focus-within');
    const ia = leer(path.join(raiz, 'public', 'js', 'ia.js'));
    if (/monospace|Consolas/.test(ia)) F('[E]: volvio la letra monoespaciada al Asistente');
    if (/view === 'ia' \? 'IA Asistente'/.test(leer(path.join(raiz, 'public', 'js', 'app.js')))) F('[E]: el encabezado repite el titulo que ya trae la pantalla');

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'el texto crudo del extracto vuelve a mostrarse abierto en la revision (deja de ir plegado)',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'ia.js');
    const src = leer(p);
    const aguja = "e('details', { className: 'ia-texto' },";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el plegable del texto extraido en ia.js');
    fs.writeFileSync(p, src.replace(aguja, "e('details', { className: 'ia-texto', open: true },"), 'utf8');
  },
};

// ─── F27: avisos y dialogos v7 ───────────────────────────────────────────────
//
// POR QUE EXISTE: los avisos son lo que la app dice cuando algo sale bien, sale mal o hay que decidir,
// y casi todos viven en la raiz (App) o en globales que ningun otro detector dibuja. Lo que se mide son
// las decisiones aprobadas: el error se puede cerrar y dura mas que un exito; toda confirmacion lleva
// titulo propio y la X real; la pantalla de reinicio dice POR QUE y donde queda la base; el modal de
// Bancolombia no deja guardar hasta que TODAS las tarjetas tienen su eleccion. La ventana de novedades
// tiene su propio detector (F39).
const F27 = {
  id: 'F27',
  nombre: 'Avisos y dialogos v7: toasts, confirmaciones con titulo, reinicio con motivo y Bancolombia',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const texto = n => textoDe(n).replace(/\s+/g, ' ').trim();
    const aplicar = (v, prev) => (typeof v === 'function' ? v(prev) : v);

    // ── [A] Toasts: icono siempre, X solo en el error, y el error dura mas ──
    try {
      const c = montarConEstado(raiz, [[{ id: 1, msg: 'ERROR F27', type: 'error' }, { id: 2, msg: 'OK F27', type: 'success' }, { id: 3, msg: 'INFO F27', type: 'info' }]]);
      const arbol = c.ToastContainer();
      const ts = nodosConClase(arbol, 'toast');
      if (ts.length !== 3) F('[A]: se esperaban 3 avisos dibujados y hay ' + ts.length);
      else {
        if (ts.some(t => !nodosConClase(t, 'toast-ic').length)) F('[A]: cada aviso lleva su icono');
        const conX = ts.map(t => !!buscarNodo(t, n => n.type === 'button' && /\btoast-x\b/.test(n.props.className || '')));
        if (conX.join() !== 'true,false,false') F('[A]: solo el error lleva X para cerrarlo: ' + conX.join());
      }
      const demoras = {};
      const c2 = montarConEstado(raiz, []);
      c2.setTimeout = (fn, ms) => { (demoras.actual = demoras.actual || []).push(ms); return 0; };
      c2.ToastContainer();
      c2.window.__addToast('x', 'error'); demoras.error = Math.min.apply(null, demoras.actual); demoras.actual = [];
      c2.window.__addToast('x', 'success'); demoras.exito = Math.min.apply(null, demoras.actual);
      cifras.duraError = demoras.error; cifras.duraExito = demoras.exito;
      if (!(demoras.error > demoras.exito)) F('[A]: el error debe quedarse mas que un exito (' + demoras.error + ' ms vs ' + demoras.exito + ' ms)');
    } catch (e) { F('[A] dibujando los avisos: ' + e.message); }

    // ── [B] ConfirmDialog: titulo, X real, rojo solo al borrar, informativo con un boton ──
    try {
      const respuestas = [];
      const estado = (opts) => ({ message: 'MENSAJE F27', resolve: v => respuestas.push(v), opts: opts });
      const dibujar = (opts) => montarConEstado(raiz, [estado(opts)]).ConfirmDialog();
      const borrar = dibujar({ title: '¿Eliminar F27?', confirmText: 'Eliminar', resumen: { nombre: 'COMPRA F27', detalle: '3 nov', valor: '$1.000' } });
      const cab = nodosConClase(borrar, 'modal-cab')[0];
      if (!cab || texto(cab).indexOf('¿Eliminar F27?') === -1) F('[B]: la confirmacion debe llevar su titulo en el encabezado del modal base');
      const x = buscarNodo(borrar, n => n.type === 'button' && /\bmodal-close-btn\b/.test(n.props.className || ''));
      if (!x) F('[B]: falta la X real del encabezado');
      else { x.props.onClick(); if (respuestas.pop() !== false) F('[B]: la X de una confirmacion debe cancelar'); }
      if (texto(nodosConClase(borrar, 'av-resumen')[0] || {}).indexOf('COMPRA F27') === -1) F('[B]: el resumen de lo que se va a tocar no se muestra');
      const bts = []; recorrerArbol(borrar, n => { if (n.type === 'button') bts.push(n); });
      const ok = bts.find(b => /Eliminar/.test(texto(b)));
      if (!ok || !/\bbtn-danger\b/.test(ok.props.className)) F('[B]: borrar va en rojo');
      const decidir = dibujar({ title: 'DECIDIR F27', confirmText: 'Abrir', danger: false });
      const okD = buscarNodo(decidir, n => n.type === 'button' && /Abrir/.test(texto(n)));
      if (!okD || /btn-danger/.test(okD.props.className)) F('[B]: una eleccion normal (danger: false) no va en rojo');
      const info = dibujar({ mode: 'info', title: 'INFO F27' });
      const btsI = []; recorrerArbol(info, n => { if (n.type === 'button' && !/modal-close-btn/.test(n.props.className || '')) btsI.push(n); });
      if (btsI.length !== 1 || texto(btsI[0]) !== 'Entendido') F('[B]: el informativo lleva un solo boton "Entendido"');
      const xI = buscarNodo(info, n => n.type === 'button' && /modal-close-btn/.test(n.props.className || ''));
      if (xI) { xI.props.onClick(); if (respuestas.pop() !== true) F('[B]: cerrar un informativo con la X equivale a "Entendido"'); }
    } catch (e) { F('[B] dibujando la confirmacion: ' + e.message); }

    // ── [C] Toda confirmacion de la app lleva un titulo propio ──
    const sinTitulo = [];
    let llamadas = 0;
    fs.readdirSync(path.join(raiz, 'public', 'js')).filter(f => f.endsWith('.js')).forEach(f => {
      const src = leer(path.join(raiz, 'public', 'js', f));
      const re = /\b(confirmDialog|infoDialog)\(/g;
      let m;
      while ((m = re.exec(src))) {
        const antes = src.slice(Math.max(0, m.index - 30), m.index);
        const linea = src.slice(src.lastIndexOf(String.fromCharCode(10), m.index) + 1, m.index);
        if (/function\s+$/.test(antes) || linea.indexOf('//') !== -1) continue;
        // Los argumentos de la llamada: hasta cerrar el parentesis que abre.
        let prof = 0, i = m.index + m[0].length - 1, fin = -1;
        for (; i < src.length; i++) { const ch = src[i]; if (ch === '(') prof++; else if (ch === ')') { prof--; if (prof === 0) { fin = i; break; } } }
        const args = src.slice(m.index, fin + 1);
        llamadas++;
        const conTitulo = m[1] === 'infoDialog' ? /,\s*['"][^'"]+['"]\s*\)$/.test(args.replace(/\s+/g, ' ')) : /\btitle\s*:/.test(args);
        if (!conTitulo) sinTitulo.push(f + ': ' + args.slice(0, 70).replace(/\s+/g, ' '));
      }
    });
    cifras.confirmaciones = llamadas;
    if (llamadas < 15) F('[C]: se esperaban al menos 15 confirmaciones en la app y se hallaron ' + llamadas + ' (cambio el patron de la busqueda)');
    if (sinTitulo.length) F('[C]: ' + sinTitulo.length + ' confirmacion(es) sin titulo propio: ' + sinTitulo.slice(0, 3).join(' | '));

    // ── [D] La raiz: reinicio con motivo, franja de descarga y Bancolombia ──
    try {
      const sonda = montarConEstado(raiz, []);
      sonda.App();
      const h = sonda.__hooks;
      let iUpd = -1, iBc = -1;
      for (let i = 0; i < h.length - 3; i++) if (iUpd < 0 && h[i] === null && h[i + 1] === false && h[i + 2] === null && h[i + 3] === '') iUpd = i;
      for (let i = 0; i < h.length - 2; i++) if (iBc < 0 && Array.isArray(h[i]) && h[i].length === 0 && h[i + 1] && typeof h[i + 1] === 'object' && !Array.isArray(h[i + 1]) && Object.keys(h[i + 1]).length === 0 && h[i + 2] === false) iBc = i;
      if (iUpd < 0 || iBc < 0) { F('de sanidad [D]: cambiaron las ranuras de App (actualizacion, reinicio, novedades / pendientes de Bancolombia)'); }
      else {
        cifras.ranuras = iUpd + '/' + iBc;
        const PEND = [{ id: 1, nombre: 'TJ F27 A', banco: 'Bancolombia', franquicia: 'Visa', color: '#123456' }, { id: 2, nombre: 'TJ F27 B', banco: 'Bancolombia', franquicia: 'Mastercard', color: '#654321' }];
        const sem = (selecciones, extra) => { const s = []; s[iBc] = PEND; s[iBc + 1] = selecciones; Object.assign(s, extra || {}); return s; };
        const ex = {}; ex[iUpd] = { status: 'downloading', version: '9.9.9', percent: 42 }; ex[iUpd + 1] = { motivo: 'mover', ruta: 'X:\\F27\\data.db' };
        const cA = montarConEstado(raiz, sem({ 1: 0 }, ex));
        const app = cA.App();
        const rein = nodosConClase(app, 'av-reinicio')[0];
        if (!rein || texto(rein).indexOf('nueva ubicación') === -1 || texto(rein).indexOf('X:\\F27\\data.db') === -1) F('[D]: el reinicio por mover la base debe decirlo y mostrar la ruta nueva');
        const restaurar = {}; restaurar[iUpd + 1] = { motivo: 'restaurar' };
        const reinR = nodosConClase(montarConEstado(raiz, sem({}, restaurar)).App(), 'av-reinicio')[0];
        if (!reinR || texto(reinR).indexOf('copia de seguridad') === -1) F('[D]: el reinicio tras restaurar una copia debe decirlo, no "ruta actualizada"');
        const barra = buscarNodo(app, n => n.props && n.props.role === 'progressbar' && /\bbarra\b/.test(n.props.className || ''));
        if (!barra || barra.props['aria-valuenow'] !== 42) F('[D]: la franja de descarga debe llevar su progreso (42 %)');
        if (nodosConClase(app, 'modal-handle').length) F('[D]: volvio el asa decorativa');
        // Bancolombia: con una tarjeta sin elegir, guardar esta bloqueado y dice cuantas faltan.
        const bloq = nodosConClase(app, 'av-bloqueo')[0];
        const guardar = bloq && buscarNodo(bloq, n => n.type === 'button' && /Guardar configuración/.test(texto(n)));
        if (!bloq || buscarNodo(bloq, n => n.type === 'button' && /modal-close-btn/.test(n.props.className || ''))) F('[D]: el modal de Bancolombia es bloqueante: sin X');
        if (!guardar || !guardar.props.disabled || texto(bloq).indexOf('Falta elegir en 1 tarjeta') === -1) F('[D]: con una tarjeta sin elegir, "Guardar configuración" debe estar bloqueado y decir cuantas faltan');
        const tarjetas = nodosConClase(bloq || {}, 'av-tarjeta');
        const b2 = tarjetas[1] && buscarNodo(tarjetas[1], n => n.type === 'button' && /cuota 2/.test(texto(n)));
        if (!b2) F('[D]: falta el control segmentado de la segunda tarjeta');
        else {
          b2.props.onClick();
          const v = cA.__setState.filter(x => x.ranura === iBc + 1).pop();
          const sel = v && aplicar(v.valor, { 1: 0 });
          if (!sel || sel[2] !== 1 || sel[1] !== 0) F('[D]: "Pasa el interés a la cuota 2" debe guardar 1 para esa tarjeta sin tocar las demas: ' + JSON.stringify(sel));
          const completo = montarConEstado(raiz, sem({ 1: 0, 2: 1 })).App();
          const g2 = buscarNodo(nodosConClase(completo, 'av-bloqueo')[0] || {}, n => n.type === 'button' && /Guardar configuración/.test(texto(n)));
          if (!g2 || g2.props.disabled) F('[D]: con todas las tarjetas elegidas, "Guardar configuración" se habilita');
        }
      }
    } catch (e) { F('[D] dibujando la raiz: ' + e.message); }

    // ── [E] Lo que no se ve en un arbol: los motivos que manda Configuracion y el CSS ──
    const cfg = leer(path.join(raiz, 'public', 'js', 'configuracion.js'));
    ["motivo: 'mover'", "motivo: 'restaurar'", "motivo: 'original'"].forEach(m => { if (cfg.indexOf(m) === -1) F('[E]: Configuracion no manda el motivo del reinicio (' + m + ')'); });
    if (/__setNeedsRestart\(true\)/.test(cfg)) F('[E]: queda un reinicio sin motivo en Configuracion');
    const ter = leer(path.join(raiz, 'public', 'js', 'terceros.js'));
    if (/monospace|modal-handle|className: 'modal-overlay'/.test(ter)) F('[E]: los dialogos de Terceros deben usar el modal base, sin asa ni letra monoespaciada');
    const css = leer(INDEX(raiz));
    ['.toast-x {', '.av-franja {', '.av-reinicio {', '.modal.v7.modal-chico'].forEach(r => { if (css.indexOf(r) === -1) F('[E]: falta en el CSS: ' + r); });

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: '"Guardar configuración" de Bancolombia se habilita aunque falten tarjetas por elegir',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'app.js');
    const src = leer(p);
    const aguja = 'disabled: savingBancolombia || faltan > 0';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el bloqueo de guardar en el modal de Bancolombia');
    fs.writeFileSync(p, src.replace(aguja, 'disabled: savingBancolombia'), 'utf8');
  },
};

// ─── F28: Flujo de pago — un mes sin cortar no se ofrece ni se salda; el pago compara al dia ───────
//
// POR QUE EXISTE: el director lo vio en uso real (19-nov-2026). Con octubre ya pagado, "Registrar pago"
// abria el extracto de NOVIEMBRE (sin cortar) y le ofrecia su minimo proyectado como "Pago minimo", y el
// backend aceptaba saldarlo: un clic cerraba el mes antes del corte, con todas sus compras por llegar
// cayendo en un mes pagado. Ademas el sellado comparaba contra el minimo GUARDADO en la fila (la
// proyeccion del ultimo GET), no contra el de hoy.
//   [A] backend real: completar el minimo de un mes sin cortar se RECHAZA (409, nada escrito), por las
//       dos rutas (PUT /pagar y POST /registrar-pago de la IA); un abono menor SI se acepta.
//   [B] backend real: con la fila del minimo vieja (inflada a proposito), pagar el minimo real SELLA,
//       porque el backend recalcula antes de comparar.
//   [C] render: al dia, el boton principal no aparece; en "Proximos" solo el mes en curso tiene accion
//       ("Abonar"); y su modal no ofrece minimo ni total, solo un abono.
const F28 = {
  id: 'F28',
  nombre: 'Flujo de pago: un mes sin cortar no se salda y el minimo se compara al dia',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = m => notas.push('FALLO ' + m);
    const hoy = hoyLocalISO();

    // ── Escenario: un extracto pendiente SIN CORTAR, sin abonos y sin cifra oficial ──
    let base = null;
    try {
      base = await conApp(raiz, 'F28base', async (port, db) => {
        for (const t of db.prepare('SELECT id FROM tarjetas ORDER BY id').all()) {
          const r = await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + t.id);
          const lista = (Array.isArray(r.j) ? r.j : []).slice().sort((a, b) => a.ciclo.localeCompare(b.ciclo));
          const x = lista.find(e => e.estado === 'pendiente' && e.fecha_corte > hoy && !e.tiene_oficial &&
            !(e.monto_pagado > 0) && Number(e.pago_minimo) > 5000 && !(e.dual_extracto && e.pago_minimo_usd > 0));
          if (x) return { id: x.id, tarjeta_id: t.id, ciclo: x.ciclo, minimo: Math.ceil(Number(x.pago_minimo)), corte: x.fecha_corte };
        }
        return null;
      });
    } catch (e) { return resultado(false, {}, ['FALLO leyendo los extractos: ' + e.message]); }
    if (!base) return resultado(false, {}, ['FALLO: no hay ningun extracto pendiente sin cortar con minimo > 5.000 -> el candado quedaria sin probar']);
    cifras.ciclo = base.ciclo;
    cifras.corte = base.corte;

    // [A] Completar el minimo de un mes sin cortar se rechaza; un abono menor no.
    try {
      await conApp(raiz, 'F28A', async (port, db) => {
        const pagosAntes = db.prepare('SELECT COUNT(*) n FROM pagos').get().n;
        const r1 = await pedir(port, 'PUT', '/api/extractos/' + base.id + '/pagar', { monto_pagado: base.minimo, fecha_pagado: hoy, moneda: 'COP' });
        cifras.statusMinimo = r1.s;
        if (r1.s !== 409 || !(r1.j && r1.j.sin_cortar)) F('[A1]: pagar el minimo completo de un mes sin cortar debe dar 409 sin_cortar, dio ' + r1.s + ' ' + String(r1.b).slice(0, 120));
        const e1 = db.prepare('SELECT estado, monto_pagado FROM extractos WHERE id=?').get(base.id);
        if (e1.estado !== 'pendiente' || (e1.monto_pagado || 0) !== 0) F('[A1]: el rechazo escribio algo: estado=' + e1.estado + ' monto_pagado=' + e1.monto_pagado);
        if (db.prepare('SELECT COUNT(*) n FROM pagos').get().n !== pagosAntes) F('[A1]: el rechazo dejo una fila en pagos');
        const r2 = await pedir(port, 'POST', '/api/extractos/registrar-pago', { tarjeta_id: base.tarjeta_id, ciclo: base.ciclo, monto: base.minimo, moneda: 'COP' });
        cifras.statusIA = r2.s;
        if (r2.s !== 409 || !(r2.j && r2.j.sin_cortar)) F('[A2]: la via de la IA (registrar-pago, que fuerza el sellado) debe rechazar el mes sin cortar, dio ' + r2.s + ' ' + String(r2.b).slice(0, 120));
        if (db.prepare('SELECT estado FROM extractos WHERE id=?').get(base.id).estado !== 'pendiente') F('[A2]: la via de la IA sello el mes sin cortar');
        const r3 = await pedir(port, 'PUT', '/api/extractos/' + base.id + '/pagar', { monto_pagado: 1000, fecha_pagado: hoy, moneda: 'COP' });
        if (r3.s !== 200 || !(r3.j && r3.j.pagadoCompleto === false)) F('[A3]: un abono menor al minimo durante el mes debe aceptarse sin sellar, dio ' + r3.s + ' ' + String(r3.b).slice(0, 120));
        const e3 = db.prepare('SELECT estado, monto_pagado FROM extractos WHERE id=?').get(base.id);
        if (e3.estado !== 'pendiente' || Math.round(e3.monto_pagado) !== 1000) F('[A3]: el abono quedo mal: estado=' + e3.estado + ' monto_pagado=' + e3.monto_pagado);
      });
    } catch (e) { F('[A]: excepcion ' + e.message); }

    // [B] La fila del minimo inflada a proposito: el backend recalcula y el pago real SELLA.
    try {
      await conApp(raiz, 'F28B', async (port, db) => {
        db.prepare(SEMBRAR_CORTE).run(base.tarjeta_id, base.ciclo, hoy);            // ya corto (adelantado a hoy)
        db.prepare('UPDATE extractos SET pago_minimo=? WHERE id=?').run(base.minimo * 3 + 100000, base.id);
        const r = await pedir(port, 'PUT', '/api/extractos/' + base.id + '/pagar', { monto_pagado: base.minimo, fecha_pagado: hoy, moneda: 'COP' });
        cifras.selloConFilaVieja = !!(r.j && r.j.pagadoCompleto);
        if (!(r.s === 200 && r.j && r.j.pagadoCompleto)) F('[B]: con la fila del minimo vieja, pagar el minimo real debe sellar (el backend recalcula), dio ' + r.s + ' ' + String(r.b).slice(0, 120));
        const fila = db.prepare('SELECT pago_minimo FROM extractos WHERE id=?').get(base.id).pago_minimo;
        if (Math.abs(fila - base.minimo) > 1) F('[B]: la fila no quedo con el minimo recalculado: ' + fila + ' (esperado ~' + base.minimo + ')');
      });
    } catch (e) { F('[B]: excepcion ' + e.message); }

    // [C] Lo que dibuja la pestana con una fecha fija: al dia (abril y mayo pagados, junio en curso).
    try {
      const X = (id, ciclo, corte, pago, estado, minimo) => ({ id, ciclo, fecha_corte: corte, fecha_pago: pago, estado, estado_usd: 'no_aplica',
        pago_minimo: minimo, pago_total: minimo * 4, monto_pagado: estado === 'pagado' ? minimo : 0, dual_extracto: false, compras: 0, tiene_oficial: false });
      const extractos = [X(1, '2026-04', '2026-04-30', '2026-05-18', 'pagado', 500000), X(2, '2026-05', '2026-05-30', '2026-06-17', 'pagado', 600000),
        X(3, '2026-06', '2026-06-30', '2026-07-17', 'pendiente', 700000), X(4, '2026-07', '2026-07-30', '2026-08-18', 'pendiente', 300000)];
      const TJ = { id: 9, nombre: 'TARJETA F28', dia_corte: 30, banco: 'Bancolombia', franquicia: 'Visa', ciclo_vigente: '2026-06' };
      const dibujar = (semilla) => {
        const c = montarConEstado(raiz, semilla);
        c.todayISO = () => '2026-06-15';
        const arbol = c.Pagos({ tarjeta: TJ, onDataChange: () => {} });
        const orden = c.__hooks || [];
        if (!Array.isArray(orden[0]) || orden[3] !== null || orden[9] !== 'pagados' || orden[10] !== false) throw new Error('las ranuras de Pagos cambiaron de orden (0=extractos, 3=pagoExtracto, 9=vistaPagos, 10=listo)');
        return arbol;
      };
      const S = (cambios) => { const s = []; s[0] = extractos; s[1] = []; s[10] = true; Object.assign(s, cambios); return s; };
      // C1: al dia, el boton principal no aparece
      const alDia = dibujar(S({}));
      if (botonesDe(alDia).some(b => /Registrar pago/.test(b.texto))) F('[C1]: al dia, "Registrar pago" sigue apareciendo (apuntaria al mes en curso, sin cortar)');
      // C2: en "Proximos" solo el mes en curso tiene accion, y es un abono
      const prox = botonesDe(dibujar(S({ 9: 'proximos' }))).filter(b => /pg-pagar/.test(b.clase));
      cifras.accionesProximos = prox.map(b => b.texto).join('|');
      if (prox.length !== 1 || prox[0].texto !== 'Abonar') F('[C2]: en Proximos solo el mes en curso debe tener accion ("Abonar"), hay: ' + (cifras.accionesProximos || 'ninguna'));
      // C3: el modal del mes en curso no ofrece minimo ni total
      const modal = dibujar(S({ 2: true, 3: extractos[2], 4: '' }));
      const tx = textoDe(modal);
      const opciones = []; recorrerArbol(modal, n => { if (n.type === 'option') opciones.push(textoDe(n).trim()); });
      if (opciones.some(o => /Pago mínimo|Pago total|Pagar el restante/.test(o))) F('[C3]: el modal del mes en curso ofrece pagar su minimo o su total: ' + opciones.join(' | '));
      if (tx.indexOf('todavía no ha cortado') === -1) F('[C3]: el modal del mes en curso no avisa que el mes no ha cortado');
      if (botonesDe(modal).some(b => /Completar pago/.test(b.texto))) F('[C3]: el modal del mes en curso promete "Completar pago"');
      // C4: con un mes YA cortado por pagar, todo sigue como antes (boton principal y opcion del minimo)
      const conDeuda = extractos.map(x => x.id === 2 ? Object.assign({}, x, { estado: 'pendiente', monto_pagado: 0 }) : x);
      const s4 = S({}); s4[0] = conDeuda;
      if (!botonesDe(dibujar(s4)).some(b => /Registrar pago/.test(b.texto))) F('[C4]: con un mes cortado por pagar, el boton principal desaparecio');
      const s5 = S({ 2: true, 3: conDeuda[1], 4: '600000' }); s5[0] = conDeuda;
      const op5 = []; recorrerArbol(dibujar(s5), n => { if (n.type === 'option') op5.push(textoDe(n).trim()); });
      if (!op5.some(o => /Pago mínimo/.test(o))) F('[C4]: el modal de un mes cortado ya no ofrece el pago minimo: ' + op5.join(' | '));
    } catch (e) { F('[C]: excepcion renderizando la pestaña Pagos: ' + e.message); }

    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'el backend vuelve a dejar saldar un mes que todavia no ha cortado (el clic de noviembre del 19-nov)',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'extractos', '_compartido.js');
    const src = leer(p);
    const aguja = 'if (pagadoCompleto && sinCortar(ext)) return rechazoSinCortar(ext);';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el candado del mes sin cortar en extractos/_compartido.js');
    fs.writeFileSync(p, src.replace(aguja, 'if (false) return rechazoSinCortar(ext);'), 'utf8');
  },
};

// ─── F29: "Reprogramar saldo" en un plan con abonos a capital ───────────────────────────────────────
//
// POR QUE EXISTE (v7.1.0): el endpoint de reprogramar el saldo rechaza con 400 un plan con abonos a
// capital, pero el boton de la fila y el del detalle seguian activos: el usuario pulsaba y recibia un
// error. Los dos leen el mismo helper (motivoNoReprogramable) y el mismo flag del backend
// (tiene_abono_capital, que R15 comprueba en la lista y en el detalle).
const F29_CON_ABONO = { id: 831, etiqueta: 'PLAN CON ABONO F29', monto: 600000, tasa_mv: 0.02, num_cuotas: 6, fecha_compra: '2026-06-01', estado: 'activo',
  saldoActual: 200000, cuotaCorte: 100000, cuotasRestantes: 2, ciclos: ['2026-07', '2026-08'], compra_id: 931, grupo_id: null, es_de_tercero: false, persona_id: null,
  monto_bolsillo: 0, bolsillo_por_cuota: {}, bloqueo_banco: null, es_usd_pura: false, tiene_abono_parcial: false, tiene_abono_capital: true, tercero_con_reembolso: false, reprog_total: null };
const F29_SIN_ABONO = Object.assign({}, F29_CON_ABONO, { id: 832, etiqueta: 'PLAN SIN ABONO F29', compra_id: 932, tiene_abono_capital: false });
const F29_DETALLE = Object.assign({}, F29_CON_ABONO, {
  resumen: { cuotaCapitalFija: 100000, totalIntereses: 0, saldoActual: 200000 },
  abonos: [{ id: 1, fecha: '2026-07-15', monto: 100000, notas: null }],
  amortizacion: [
    { numCuota: 1, fechaCorte: '2026-07-30', dias: 30, saldoInicial: 600000, interesPeriodo: 0, interesTotal: 0, cuotaCapital: 100000, abonoCapital: 100000, totalPagar: 100000 },
    { numCuota: 2, fechaCorte: '2026-08-30', dias: 31, saldoInicial: 400000, interesPeriodo: 0, interesTotal: 0, cuotaCapital: 100000, totalPagar: 100000 },
  ] });
const F29 = {
  id: 'F29',
  nombre: 'Un plan con abonos a capital no ofrece "Reprogramar saldo" (fila y detalle)',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const filaDe = (arbol, nombre) => buscarNodo(arbol, n => n.type === 'tr' && textoDe(n).indexOf(nombre) !== -1);
    const reprogDe = (nodo) => buscarNodo(nodo, n => n.type === 'button' && /eprogramar|abonos a capital|saldo/i.test(String((n.props && n.props.title) || '')) && !/Eliminar|Editar/.test(String(n.props.title)));
    let r;
    try { r = dibujarCardResumen(raiz, { diferidas: [F29_CON_ABONO, F29_SIN_ABONO] }); }
    catch (e) { return resultado(false, {}, ['FALLO renderizando CardResumen: ' + e.message]); }
    const fCon = filaDe(r.arbol, 'PLAN CON ABONO F29'), fSin = filaDe(r.arbol, 'PLAN SIN ABONO F29');
    if (!fCon || !fSin) return resultado(false, {}, ['FALLO de sanidad: las diferidas sembradas no llegaron a la tabla -> ningun aserto valdria']);
    const bCon = reprogDe(fCon), bSin = reprogDe(fSin);
    cifras.fila = bCon ? String(bCon.props.title).slice(0, 60) : 'sin boton';
    if (!bCon) F('[FILA]: el plan con abonos no tiene el boton de reprogramar (ni desactivado)');
    else {
      if (!bCon.props.disabled) F('[FILA]: el boton de reprogramar de un plan con abonos a capital quedo ACTIVO -> el backend lo rechaza con 400');
      if (!/abonos a capital/i.test(String(bCon.props.title))) F('[FILA]: el boton desactivado no dice el motivo (title: "' + bCon.props.title + '")');
    }
    // Control: el mismo plan sin abonos sigue ofreciendolo.
    if (!bSin) F('[FILA/PAR]: el plan sin abonos perdio el boton de reprogramar');
    else if (bSin.props.disabled) F('[FILA/PAR]: el plan SIN abonos quedo con el boton desactivado (title: "' + bSin.props.title + '")');
    // El detalle abierto: su boton lee el mismo helper.
    try {
      const rd = dibujarCardResumen(raiz, { diferidas: [F29_CON_ABONO, F29_SIN_ABONO], selDiferida: 831, detalleDiferida: F29_DETALLE });
      const btn = buscarNodo(rd.arbol, n => n.type === 'button' && String((n.props && n.props.className) || '').indexOf('btn-ghost') !== -1 && /abonos a capital|eprogramar|plan completo/i.test(String(n.props.title || '')));
      cifras.detalle = btn ? String(btn.props.title).slice(0, 60) : 'sin boton';
      if (!btn) F('[DETALLE]: el detalle del plan no muestra su boton de reprogramar');
      else if (!btn.props.disabled || !/abonos a capital/i.test(String(btn.props.title))) F('[DETALLE]: el boton del detalle quedo activo o sin motivo (title: "' + btn.props.title + '", disabled: ' + !!btn.props.disabled + ')');
    } catch (e) { F('[DETALLE]: excepcion renderizando el detalle: ' + e.message); }
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'motivoNoReprogramable deja de mirar los abonos a capital (el boton vuelve a ofrecer algo que el backend rechaza)',
  mutar(raiz) {
    const { piezas } = piezasEnOrden(raiz);
    const pieza = piezas.find(p => p.ruta && p.fuente && p.fuente.indexOf('function motivoNoReprogramable') !== -1);
    if (!pieza) throw new Error('no se encontro la pieza que declara motivoNoReprogramable');
    const src = leer(pieza.ruta);
    const aguja = 'if (d.tiene_abono_capital) return ';
    if (src.split(aguja).length !== 2) throw new Error('no se encontro (una sola vez) el motivo de los abonos a capital');
    fs.writeFileSync(pieza.ruta, src.replace(aguja, 'if (false) return '), 'utf8');
  },
};

// ─── F30: Terceros arranca con todas las personas cerradas (v7.1.1) ──────────────────────────────
//
// POR QUE EXISTE: el prototipo abria sola a la persona que mas debe, y como la pantalla se vuelve a
// montar en cada visita, el director tenia que cerrarla cada vez que entraba. La orden (dic-2026) es
// que al entrar todas arranquen cerradas. Se mira el arbol dibujado, no la variable: un "abrir la
// primera" metido en cualquier otro sitio (el estado inicial, estaAbierta o el render) tambien cuenta.
const F30 = {
  id: 'F30',
  nombre: 'Terceros: al entrar, todas las personas cerradas',
  medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const TJ = { id: 30, nombre: 'T', dia_corte: 30, banco: 'Bancolombia', franquicia: 'Visa', tasa_mv_avances: 0.02 };
    const SALDOS = { creditos: [], porPersona: {}, gestionables: {} };
    const dibujar = (compras, abiertas) => {
      const sem = []; sem[0] = compras; sem[2] = SALDOS; sem[5] = abiertas; sem[6] = true;
      return montarConEstado(raiz, sem).Terceros({ tarjeta: TJ });
    };
    const escenarios = {
      dos_personas: F20_COMPRAS,
      una_persona: F20_COMPRAS.filter(c => c.persona_id === 2),
      // La que mas debe tiene una cuota abierta: el caso que mas tentaria a "abrirla para que se vea".
      con_diferida: F20_COMPRAS.filter(c => c.persona_id === 1),
    };
    try {
      Object.keys(escenarios).forEach(k => {
        const arbol = dibujar(escenarios[k]);
        const personas = nodosConClase(arbol, 'tc-persona').length;
        const abiertas = nodosConClase(arbol, 'tb-det').length;
        cifras[k] = personas + ' personas, ' + abiertas + ' abiertas';
        if (!personas) F('[' + k + ']: no se dibujo ninguna persona (sanidad)');
        if (abiertas !== 0) F('[' + k + ']: al entrar hay ' + abiertas + ' persona(s) desplegada(s); deben arrancar todas cerradas');
        nodosConClase(arbol, 'tc-persona').forEach(f => { if (!f.props || typeof f.props.onClick !== 'function') F('[' + k + ']: una persona no se puede desplegar'); });
      });
      // Sanidad del propio detector: si el render nunca dibujara libros, "0 abiertas" no probaria nada.
      const abierta = nodosConClase(dibujar(F20_COMPRAS, { 1: true }), 'tb-det').length;
      cifras.sanidad_una_abierta = abierta;
      if (abierta !== 1) F('[sanidad]: con una persona abierta a mano deberia verse 1 libro y se ven ' + abierta);
      // Cambiar de tarjeta sin salir de Terceros tambien es entrar: el efecto atado a la tarjeta cierra
      // lo que se habia abierto en la otra (el componente no se vuelve a montar al cambiar de tarjeta).
      const sem = []; sem[0] = F20_COMPRAS; sem[2] = SALDOS; sem[5] = { 1: true }; sem[6] = true;
      const cT = montarConEstado(raiz, sem);
      cT.Terceros({ tarjeta: TJ });
      const efT = (cT.__efectos || []).find(x => Array.isArray(x.deps) && x.deps.length === 1 && x.deps[0] === TJ.id);
      if (!efT) F('[cambio de tarjeta]: no hay un efecto atado a la tarjeta que cierre las personas');
      else {
        efT.fn();
        const ll = cT.__setState.filter(x => x.ranura === 5).pop();
        const tras = ll && typeof ll.valor === 'function' ? ll.valor({ 1: true }) : (ll && ll.valor);
        cifras.cambio_de_tarjeta = JSON.stringify(tras);
        if (!tras || Object.keys(tras).some(k => tras[k])) F('[cambio de tarjeta]: al cambiar de tarjeta la persona abierta sigue abierta (' + JSON.stringify(tras) + ')');
      }
    } catch (e) { return resultado(false, cifras, ['FALLO renderizando Terceros: ' + e.message]); }
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'al entrar a Terceros se despliega sola la persona que mas debe',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'terceros.js');
    const src = leer(p);
    const aguja = 'const estaAbierta = (p) => !!abiertas[p.persona_id];';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro estaAbierta en terceros.js');
    fs.writeFileSync(p, src.replace(aguja, 'const estaAbierta = (p) => !!abiertas[p.persona_id] || (Object.keys(abiertas).length === 0 && personas[0] === p);'), 'utf8');
  },
};

// ─── F31: "Crear compra" desde la conciliacion respeta la fecha (v7.1.1) ──────────────────────────
//
// POR QUE EXISTE: ejecutarAccion enviaba SIEMPRE `ciclo: <el del extracto>, ciclo_manual: 1`, asi que una
// compra omitida fechada semanas antes caia en el mes conciliado (caso de jun-2026: fecha 1-abr y
// ciclo mayo). Ahora manda la fecha, como en una compra registrada a mano; solo el DESFASE DE CORTE (la
// compra se hizo hasta 5 dias antes del corte del mes anterior, o hasta 5 despues del de este, y el banco
// la facturo en este extracto) o la falta de fecha fijan el ciclo del extracto. Se mide el cuerpo que sale
// por fetch al confirmar en el modal (el camino real) y la regla pura en una rejilla de fechas.
const F31 = {
  id: 'F31',
  nombre: 'Crear compra desde la IA: el ciclo sale de la fecha (solo el desfase de corte fija el del extracto)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    let ctx;
    try { ctx = montarConEstado(raiz, []); }
    catch (e) { return resultado(false, {}, ['FALLO cargando el frontend: ' + e.message]); }
    if (typeof ctx.cicloCompraConciliada !== 'function') return resultado(false, {}, ['FALLO: cicloCompraConciliada no es alcanzable en el ambito global']);

    // [A] La regla pura. Tarjeta de corte 30 y otra de corte 15 con un corte real adelantado.
    const T30 = { dia_corte: 30, cortes_custom: {} };
    const T15 = { dia_corte: 15, cortes_custom: { '2026-04': '2026-04-13' } };
    const rejilla = [
      ['misma fecha y ciclo', '2026-05-12', T30, '2026-05', false],
      ['fecha de un mes antes', '2026-04-01', T30, '2026-04', false],
      ['seis dias antes del corte anterior', '2026-04-24', T30, '2026-04', false],
      ['cinco dias antes del corte anterior', '2026-04-25', T30, '2026-05', true],
      ['el dia del corte anterior', '2026-04-30', T30, '2026-05', true],
      ['tres dias despues del corte del extracto', '2026-06-02', T30, '2026-05', true],
      ['seis dias despues del corte del extracto', '2026-06-05', T30, '2026-06', false],
      ['dos meses antes', '2026-03-29', T30, '2026-03', false],
      ['sin fecha', '', T30, '2026-05', true],
      ['corte real adelantado: despues de el ya es de este ciclo', '2026-04-14', T15, '2026-05', false],
      ['corte real adelantado: dos dias antes de el', '2026-04-11', T15, '2026-05', true],
      ['corte real adelantado: seis dias antes de el', '2026-04-07', T15, '2026-04', false],
    ];
    let bienA = 0;
    rejilla.forEach(([nombre, fecha, tj, ciclo, fijar]) => {
      const r = ctx.cicloCompraConciliada(fecha, '2026-05', tj);
      if (r && r.ciclo === ciclo && r.fijar === fijar) bienA++;
      else F('[A ' + nombre + ']: ' + fecha + ' en el extracto 2026-05 da ' + JSON.stringify(r) + '; esperado ciclo ' + ciclo + (fijar ? ' fijado' : ' por la fecha'));
    });
    cifras.rejilla = bienA + '/' + rejilla.length;

    // [B] El camino real: el modal de confirmacion y el POST que sale por fetch.
    const TJ = { id: 4, dia_corte: 30, cortes_custom: {} };
    const disc = (fecha) => ({ tipo: 'compra_omitida', severidad: 'media', descripcion: 'compra que la app no tiene', valor_extracto: 52000, valor_app: 0,
      accion_sugerida: { operacion: 'crear_compra', parametros: Object.assign({ descripcion: 'COMERCIO F31', valor_cop: 52000 }, fecha ? { fecha } : {}) } });
    const props = (d) => ({ resultado: { conciliacion_pago_minimo: {}, pagos_detectados: [], discrepancias: [d] }, isMock: false, tarjetaId: 4, ciclo: '2026-05',
      onAplicada: () => {}, onReanalizar: () => {}, reanalizando: false });
    const sonda = montarConEstado(raiz, []);
    try { sonda.IaResultado(props(disc('2026-05-12'))); } catch (e) { return resultado(false, cifras, ['FALLO renderizando IaResultado: ' + e.message]); }
    const orden = sonda.__hooks;
    // Ranura 8 = tarjetaViva (null al montar), justo despues de comprasTj (array) y minimoAppVivo.
    if (!Array.isArray(orden[6]) || orden[8] !== null) return resultado(false, cifras, ['FALLO de sanidad: la ranura 8 de IaResultado ya no es tarjetaViva (comprasTj en la 6, tarjetaViva en la 8)']);
    const casos = [
      { nombre: 'fecha de un mes antes', fecha: '2026-04-01', tj: TJ, fijado: false, ciclo: null, fila: 'Ciclo Abril 2026 Por qué es el mes de su fecha' },
      { nombre: 'desfase de corte', fecha: '2026-04-29', tj: TJ, fijado: true, ciclo: '2026-05', fila: 'Ciclo Mayo 2026 Por qué su fecha es de abril 2026, pero el banco la facturó en este extracto por el desfase del corte' },
      { nombre: 'misma fecha y ciclo', fecha: '2026-05-12', tj: TJ, fijado: false, ciclo: null, fila: 'Ciclo Mayo 2026 Cancelar' },
      { nombre: 'sin fecha', fecha: null, tj: TJ, fijado: true, ciclo: '2026-05', fila: 'Ciclo Mayo 2026 Por qué el extracto no trae la fecha' },
      { nombre: 'tarjeta aun sin cargar', fecha: '2026-04-01', tj: null, fijado: false, ciclo: null, fila: null },
    ];
    for (const caso of casos) {
      const enviados = [];
      const espia = (url, opts) => {
        const u = String(url), metodo = (opts && opts.method) || 'GET';
        let cuerpo = null;
        try { cuerpo = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e2) { cuerpo = opts && opts.body; }
        enviados.push({ url: u, metodo, cuerpo });
        const datos = (metodo === 'GET' && /\/tarjetas\/4$/.test(u)) ? TJ : (metodo === 'POST' ? { id: 9001 } : []);
        return Promise.resolve({ ok: true, json: () => Promise.resolve(datos) });
      };
      const d = disc(caso.fecha);
      const sem = []; sem[0] = { d, idx: 0 }; sem[8] = caso.tj;
      const c = montarConEstado(raiz, sem, { fetch: espia });
      if (c.window) c.window.__addToast = () => {};
      let arbol, btn;
      try {
        arbol = c.IaResultado(props(d));
        btn = buscarNodo(arbol, n => n.type === 'button' && /\bia-confirmar-btn\b/.test(n.props.className || ''));
      } catch (e3) { F('[B ' + caso.nombre + '] renderizando el modal: ' + e3.message); continue; }
      if (caso.fila) {
        const modal = buscarNodo(arbol, n => n.props && n.props.className === 'ia-confirmar');
        const t = modal ? textoPlano(modal) : '';
        if (t.indexOf(caso.fila) === -1) F('[B ' + caso.nombre + ']: la vista previa no dice "' + caso.fila + '" en el ciclo (dice: ' + t.slice(0, 220) + ')');
      }
      if (!btn || typeof btn.props.onClick !== 'function') { F('[B ' + caso.nombre + ']: no se encontro el boton de confirmar (ia-confirmar-btn)'); continue; }
      await btn.props.onClick();
      const post = enviados.filter(x => x.metodo === 'POST' && /\/compras$/.test(x.url))[0];
      if (!post) { F('[B ' + caso.nombre + ']: confirmar no envio el POST /compras'); continue; }
      const cu = post.cuerpo || {};
      cifras[caso.nombre] = JSON.stringify({ fecha: cu.fecha, ciclo: cu.ciclo, ciclo_manual: cu.ciclo_manual });
      if (caso.fijado) {
        if (cu.ciclo !== caso.ciclo || cu.ciclo_manual !== 1) F('[B ' + caso.nombre + ']: debia fijar el ciclo ' + caso.ciclo + ' con ciclo_manual y envio ' + cifras[caso.nombre]);
      } else if (cu.ciclo_manual || cu.ciclo) {
        F('[B ' + caso.nombre + ']: impuso el ciclo ' + cu.ciclo + ' (ciclo_manual ' + cu.ciclo_manual + ') en vez de dejar que lo decida la fecha ' + cu.fecha);
      }
      if (caso.fecha && cu.fecha !== caso.fecha) F('[B ' + caso.nombre + ']: la fecha viajo como ' + cu.fecha + ' en vez de ' + caso.fecha);
      if (!caso.fecha && cu.fecha !== '2026-05-15') F('[B sin fecha]: sin fecha debia usar el dia 15 del ciclo y envio ' + cu.fecha);
      if (cu.desde_conciliacion !== true) F('[B ' + caso.nombre + ']: se perdio desde_conciliacion');
      if (!caso.tj && !enviados.some(x => x.metodo === 'GET' && /\/tarjetas\/4$/.test(x.url))) F('[B tarjeta sin cargar]: decidio el ciclo sin pedir la tarjeta');
    }
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'Crear compra vuelve a imponer el ciclo del extracto (ciclo_manual) aunque la fecha diga otro mes',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'ia.js');
    const src = leer(p);
    const aguja = 'if (dest.fijar) { body.ciclo = dest.ciclo; body.ciclo_manual = 1; }';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro la decision del ciclo de crear_compra en ia.js');
    fs.writeFileSync(p, src.replace(aguja, 'body.ciclo = ciclo; body.ciclo_manual = 1;'), 'utf8');
  },
};

// ═══ F32 — Atajos de fecha en "Registrar movimiento" (v7.1.2) ═══
// Hoy / Ayer / Anteayer bajo el campo Fecha de las DOS pestanas (Compra y Avance de dinero), solo al
// registrar. Lo que vigila: que cada boton escriba SU fecha LOCAL contada desde todayISO() -tambien al
// cruzar un mes y un ano, que es donde una resta mal hecha se delata-, que el activo salga de la fecha
// del campo (una fecha escrita a mano no marca ninguno), que sean type="button" (un submit guardaria el
// movimiento al pulsarlos), que vivan junto al campo Fecha y que al EDITAR no aparezcan. La ranura de la
// fecha se localiza por su valor inicial (la fecha congelada), no por indice.
const F32 = {
  id: 'F32',
  nombre: 'Registrar movimiento: atajos Hoy, Ayer y Anteayer en Compra y Avance de dinero',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    const F = (m) => notas.push('FALLO ' + m);
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const texto = n => crudo(n).replace(/\s+/g, ' ').trim();
    const clase = (n, c) => !!(n && n.props && typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) !== -1);
    const tarjeta = { id: 32, nombre: 'TARJETA F32', banco: 'Banco X', franquicia: 'Visa', dia_corte: 30, tasa_mv_diferidas: 0.018, tasa_mv_avances: 0.02, ciclo_vigente: '2027-01', url_tasas: '' };
    const FORMS = {
      Compra: (c, item) => c.CompraForm({ item, personas: [], ciclo: '2027-01', tarjeta, onSave: () => {}, onCancel: () => {} }),
      'Avance de dinero': (c, item) => c.AvanceForm({ item, tarjeta, onSave: () => {}, onCancel: () => {} }),
    };
    const EDITAR = {
      Compra: { id: 1, fecha: '2026-12-15', descripcion: 'COMPRA F32', valor_cop: 1000, estado: 'pendiente', ciclo: '2027-01' },
      'Avance de dinero': { id: 1, etiqueta: 'AVANCE F32', monto: 1000000, tasa_mv: 0.02, fecha_desembolso: '2026-12-15', comision: 0, notas: '' },
    };
    // Monta el formulario con "hoy" congelado; `fecha` siembra la ranura de la fecha (undefined = la de hoy).
    const montar = (tab, hoy, fecha) => {
      const c0 = montarConEstado(raiz, []);
      c0.todayISO = () => hoy;
      FORMS[tab](c0, null);
      const ranuras = c0.__hooks.map((v, i) => (v === hoy ? i : -1)).filter(i => i >= 0);
      if (ranuras.length !== 1) throw new Error(tab + ': la fecha no esta en una sola ranura (' + ranuras.join(',') + ')');
      const s = [];
      if (fecha !== undefined) s[ranuras[0]] = fecha;
      const c = montarConEstado(raiz, s);
      c.todayISO = () => hoy;
      return { c, arbol: FORMS[tab](c, null), ranura: ranuras[0] };
    };
    const grupo = a => nodosConClase(a, 'mf-atajos')[0] || null;
    const botones = g => { const out = []; recorrerArbol(g, n => { if (n.type === 'button') out.push(n); }); return out; };
    const activos = g => botones(g).filter(b => clase(b, 'activa')).map(texto);

    const CASOS = [
      { hoy: '2027-01-01', ayer: '2026-12-31', anteayer: '2026-12-30' },   // cruza ano
      { hoy: '2026-03-01', ayer: '2026-02-28', anteayer: '2026-02-27' },   // cruza mes (febrero corto)
    ];
    for (const tab of Object.keys(FORMS)) {
      for (const caso of CASOS) {
        let m;
        try { m = montar(tab, caso.hoy); } catch (e) { F('[' + tab + ']: no se pudo dibujar: ' + e.message); break; }
        const g = grupo(m.arbol);
        if (!g) { F('[' + tab + ']: no hay atajos de fecha al registrar'); break; }
        const bs = botones(g);
        if (bs.map(texto).join('|') !== 'Hoy|Ayer|Anteayer') F('[' + tab + ']: los atajos deben ser Hoy, Ayer y Anteayer, en ese orden: ' + bs.map(texto).join('|'));
        if (bs.some(b => b.props.type !== 'button')) F('[' + tab + ']: un atajo no es type="button" (pulsarlo enviaria el formulario)');
        // Junto al campo Fecha: el mismo form-group que el input de fecha.
        const campo = buscarNodo(m.arbol, n => clase(n, 'form-group') && buscarNodo(n, x => x.type === 'input' && x.props.type === 'date') && buscarNodo(n, x => x === g));
        if (!campo) F('[' + tab + ']: los atajos no estan junto al campo Fecha');
        // Cada boton escribe su fecha.
        bs.forEach(b => { if (typeof b.props.onClick === 'function') b.props.onClick(); });
        const escritas = m.c.__setState.filter(x => x.ranura === m.ranura).map(x => x.valor);
        cifras[tab + ' ' + caso.hoy] = escritas.join(' ');
        if (escritas.join('|') !== [caso.hoy, caso.ayer, caso.anteayer].join('|')) F('[' + tab + ' ' + caso.hoy + ']: Hoy/Ayer/Anteayer escriben ' + escritas.join('|') + ' (esperado ' + [caso.hoy, caso.ayer, caso.anteayer].join('|') + ')');
        // El activo sale de la fecha del campo.
        const marca = (fecha, esperado, nombre) => {
          const a = activos(grupo(montar(tab, caso.hoy, fecha).arbol));
          if (a.join('|') !== esperado) F('[' + tab + ' ' + caso.hoy + ']: con ' + nombre + ' (' + (fecha === undefined ? caso.hoy : fecha || 'vacia') + ') el activo es "' + a.join('|') + '" y debia ser "' + esperado + '"');
        };
        marca(undefined, 'Hoy', 'la fecha de hoy');
        marca(caso.ayer, 'Ayer', 'la de ayer');
        marca(caso.anteayer, 'Anteayer', 'la de anteayer');
        marca('2026-12-15', '', 'una fecha escrita a mano');
        marca('', '', 'el campo vacio');
        const ap = botones(grupo(montar(tab, caso.hoy, caso.ayer).arbol)).map(b => b.props['aria-pressed']);
        if (ap.join('|') !== 'false|true|false') F('[' + tab + ']: aria-pressed no acompana al activo: ' + ap.join('|'));
      }
      // Al editar no hay atajos.
      try {
        const c = montarConEstado(raiz, []);
        c.todayISO = () => CASOS[0].hoy;
        if (grupo(FORMS[tab](c, EDITAR[tab]))) F('[' + tab + ']: al editar no deben aparecer los atajos');
      } catch (e) { F('[' + tab + ']: no se pudo dibujar en edicion: ' + e.message); }
    }
    // El modal "Registrar movimiento" monta las dos pestanas SIN item (si no, los atajos no saldrian) y el CSS existe.
    const res = leer(path.join(raiz, 'public', 'js', 'resumen.js'));
    if (res.indexOf("movType === 'compra' && e(CompraForm, { personas, ciclo, tarjeta,") === -1 || res.indexOf("movType === 'avance' && e(AvanceForm, { tarjeta,") === -1) F('[modal]: "Registrar movimiento" ya no monta Compra y Avance de dinero como registro nuevo');
    const css = leer(INDEX(raiz));
    ['.mf-atajos {', '.mf-atajos button.activa {'].forEach(r => { if (css.indexOf(r) === -1) F('[CSS]: falta ' + r); });
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: '"Ayer" vuelve a escribir la fecha de hoy (y queda marcado junto con "Hoy")',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'formularios.js');
    const src = leer(p);
    const aguja = "[['Hoy', 0], ['Ayer', 1], ['Anteayer', 2]]";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontraron los atajos de fecha en formularios.js');
    fs.writeFileSync(p, src.replace(aguja, "[['Hoy', 0], ['Ayer', 0], ['Anteayer', 2]]"), 'utf8');
  },
};

// ─── F33: editar una compra no la mueve dentro de su dia (camino real del usuario) ───
//
// POR QUE EXISTE (v7.1.2): editar una compra la hacia saltar al primer lugar de su dia. Venia del
// diseno de v5.4.0 (el dia se desempataba por la ULTIMA EDICION) y vivia en DOS sitios a la vez: el
// ORDER BY del backend y el sort de la tabla del Resumen, que reordena EN VIVO al guardar. R21 mide el
// backend por HTTP; F33 mide el camino entero que recorre el usuario, que es donde v6.0.0 aprendio que
// se esconden los fallos (la suite probaba el handler y no la capa api()): el `saveCompra` REAL de
// CardResumen, el `api()` real, un backend real sobre una copia de la BD y la tabla dibujada.
//
// Un dia con tres compras registradas a horas distintas: UNO (la mas vieja), DOS (dividida) y TRES.
//   1  editar UNO desde el formulario -> sigue de ultima
//   2  editar la dividida DOS          -> sigue en el medio
//   3  convertir UNO en dividida       -> las partes quedan en el lugar de UNO (nacen heredandolo y la
//                                         original se borra DESPUES; antes se borraba primero y las
//                                         partes nuevas saltaban arriba)
// Y con el dia YA ordenado por una flecha (v7.1.3: lo nuevo nace sin numero, "sin numero" valia 999999 y
// toda compra registrada despues de una flecha caia al fondo de su dia):
//   4  registrar una compra por "Registrar movimiento"    -> arriba
//   5  registrar una dividida nueva                        -> arriba, sobre la anterior
//   6  editar la fecha de una compra de otro dia a este    -> arriba
// La tabla se dibuja ademas con las filas en orden INVERSO al del backend: asi el sort del frontend se
// mide solo, sin apoyarse en que el GET ya venga bien ordenado.
const F33_DIA = '2026-07-20';
const F33 = {
  id: 'F33',
  nombre: 'Orden dentro del dia: editar no mueve y lo nuevo va arriba, tambien tras usar flechas (saveCompra real -> tabla)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    const igual = (a, b) => a.join(',') === b.join(',');
    const crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(crudo).join('') : (n.hijos || []).map(crudo).join(''));
    const TOK = ['F33-UNO', 'F33-DOS', 'F33-TRES', 'F33-CUATRO', 'F33-CINCO', 'F33-VIAJERA'];
    try {
      await conApp(raiz, 'F33', async (port, db) => {
        const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('F33 TARJETA', 'Banco F33', 30, 15, 'activa', 5000000)").run().lastInsertRowid;
        const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA F33', '#557733')").run().lastInsertRowid;
        const ins = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, grupo_id, created_at, updated_at) VALUES (?,?,?,?,?, 'pendiente', '2026-07', ?, ?, ?)");
        const sem = (desc, valor, persona, grupo, hora) => ins.run(T, F33_DIA, desc, valor, persona, grupo, F33_DIA + ' ' + hora, F33_DIA + ' ' + hora).lastInsertRowid;
        const UNO = sem('F33-UNO', 10000, null, null, '08:00:00');
        sem('F33-DOS', 30000, P, 'F33-G', '09:00:00');
        sem('F33-DOS', 20000, null, 'F33-G', '09:00:00');
        sem('F33-TRES', 40000, null, null, '10:00:00');

        // fetch del frontend -> backend real. Se lleva la cuenta de lo que sigue en vuelo para saber
        // cuando termino la cadena de saveCompra (que no devuelve promesa).
        const log = [];
        const avisos = [];
        let enVuelo = 0;
        const fetchReal = (url, opts) => {
          const ruta = String(url).replace(/^https?:\/\/[^/]+/, '');
          const metodo = (opts && opts.method) || 'GET';
          let cuerpo = null;
          try { cuerpo = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e) { cuerpo = null; }
          log.push({ metodo, ruta, cuerpo });
          enVuelo++;
          return pedir(port, metodo, ruta, cuerpo).then(r => {
            enVuelo--;
            return { ok: typeof r.s === 'number' && r.s < 400, status: r.s, json: () => Promise.resolve(r.j) };
          });
        };
        const calma = async () => {
          let quietos = 0;
          for (let i = 0; i < 400 && quietos < 4; i++) {
            await new Promise(r => setTimeout(r, 15));
            quietos = enVuelo === 0 ? quietos + 1 : 0;
          }
        };
        const leerDia = async () => {
          const r = await pedir(port, 'GET', '/api/compras?tarjeta_id=' + T);
          if (r.s !== 200 || !Array.isArray(r.j)) throw new Error('GET /api/compras respondio ' + r.s);
          return r.j;
        };
        // CardResumen montado con estas compras y, si se pide, con una compra abierta en "Editar".
        const tarjeta = Object.assign({}, TARJETA_F8, { id: T, nombre: 'F33 TARJETA', banco: 'Banco F33', franquicia: 'Mastercard', ciclo_vigente: '2026-07', ciclo_sugerido: '2026-07' });
        const montar = (compras, editCompra) => {
          const semilla = [];
          semilla[0] = fixtureDataF8();
          semilla[1] = compras;
          semilla[4] = '2026-07';
          if (editCompra) semilla[12] = editCompra;
          const c = montarConEstado(raiz, semilla, { fetch: fetchReal });
          c.window.__addToast = (msg, tipo) => avisos.push({ msg, tipo });
          return { c, arbol: c.CardResumen({ tarjeta, onDataChange: () => {} }) };
        };
        const ordenTabla = (compras) => {
          const { arbol } = montar(compras);
          const t = nodosConClase(arbol, 'tb-t').find(n => n.props['aria-label'] === 'Compras del ciclo');
          if (!t) return ['(sin tabla de Compras)'];
          const txt = crudo(t);
          return TOK.map(k => [k, txt.indexOf(k)]).filter(x => x[1] !== -1).sort((a, b) => a[1] - b[1]).map(x => x[0]);
        };
        // El orden que pinta la tabla, alimentada con las filas tal cual y al REVES.
        const tabla = (filas, etiqueta, espera) => {
          const directa = ordenTabla(filas), inversa = ordenTabla(filas.slice().reverse());
          chk(etiqueta + '-tabla', igual(directa, espera) && igual(inversa, espera),
            'la tabla del Resumen pinta ' + directa.join(', ') + ' (con las filas al reves: ' + inversa.join(', ') + '); deberia ser ' + espera.join(', '));
          return directa;
        };
        const backend = (filas, etiqueta, espera) => {
          const toks = [];
          filas.filter(c => c.fecha === F33_DIA).forEach(c => { const k = String(c.descripcion).split(' ')[0]; if (toks[toks.length - 1] !== k) toks.push(k); });
          chk(etiqueta + '-backend', igual(toks, espera), 'el GET devuelve el dia como ' + toks.join(', ') + '; deberia ser ' + espera.join(', '));
        };
        const ESPERA = ['F33-TRES', 'F33-DOS', 'F33-UNO'];

        // 0) de sanidad: el punto de partida ya es el orden de registro
        let filas = await leerDia();
        tabla(filas, '0', ESPERA);

        // 1) editar UNO por el formulario: saveCompra -> PUT -> refreshAll
        const filaUno = filas.find(c => c.id === UNO);
        let m = montar(filas, filaUno);
        let form = buscarNodo(m.arbol, n => n.type === m.c.CompraForm && n.props.item === filaUno);
        chk('1-sanidad', !!form, 'no se encontro el formulario de "Editar compra" con UNO abierta (la ranura de editCompra se movio)');
        if (form) {
          form.props.onSave({ fecha: F33_DIA, descripcion: 'F33-UNO EDITADA', valor_cop: 15000, valor_usd: null, tasa_usd: null, persona_id: null, estado: 'pendiente', notas: null, nota_personal: null, es_internacional: 0 });
          await calma();
        }
        chk('1-sanidad', log.some(x => x.metodo === 'PUT' && x.ruta === '/api/compras/' + UNO), 'guardar la edicion no envio el PUT de UNO');
        filas = await leerDia();
        const uno = filas.find(c => c.id === UNO) || {};
        chk('1-sanidad', uno.descripcion === 'F33-UNO EDITADA' && String(uno.updated_at || '') > String(uno.created_at || ''), 'la edicion no se aplico o no marco la ultima edicion: el caso no mide nada');
        backend(filas, '1', ESPERA);
        cifras.tras_editar = tabla(filas, '1', ESPERA).join(' > ');

        // 2) editar la dividida DOS (handleEditGrupo: un PUT por parte)
        const partesDos = filas.filter(c => c.grupo_id === 'F33-G');
        m = montar(filas, null);
        form = buscarNodo(m.arbol, n => n.type === m.c.CompraForm && 'item' in n.props);
        if (form) {
          form.props.onSave({ _editGrupo: true, _grupoId: 'F33-G', _partesOriginales: partesDos, fecha: F33_DIA, descripcion: 'F33-DOS EDITADA',
            valor_usd: null, tasa_usd: null, es_internacional: 0, splits: [{ persona_id: String(P), monto: '30000' }], remainder: 25000, ciclo: null, ciclo_manual: 0 });
          await calma();
        }
        filas = await leerDia();
        chk('2-sanidad', filas.filter(c => c.grupo_id === 'F33-G').every(c => c.descripcion === 'F33-DOS EDITADA'), 'la edicion de la dividida no se aplico');
        backend(filas, '2', ESPERA);
        tabla(filas, '2', ESPERA);

        // 3) convertir UNO en dividida, como lo hace el formulario: un arreglo de partes con _replaceItemId
        const nLog = log.length;
        const base = { fecha: F33_DIA, descripcion: 'F33-UNO DIVIDIDA', valor_usd: null, tasa_usd: null, estado: 'pendiente', ciclo: '2026-07', ciclo_manual: 0, notas: null, nota_personal: null, es_internacional: 0, grupo_id: 'F33-G2' };
        const partes = [Object.assign({}, base, { persona_id: P, valor_cop: 9000, diferida_id: null }), Object.assign({}, base, { persona_id: null, valor_cop: 6000, diferida_id: null })];
        partes._replaceItemId = UNO;
        m = montar(filas, null);
        form = buscarNodo(m.arbol, n => n.type === m.c.CompraForm && 'item' in n.props);
        if (form) { form.props.onSave(partes); await calma(); }
        const escrituras = log.slice(nLog).filter(x => x.metodo !== 'GET');
        const posts = escrituras.filter(x => x.metodo === 'POST' && x.ruta === '/api/compras');
        const iBorrado = escrituras.findIndex(x => x.metodo === 'DELETE' && x.ruta === '/api/compras/' + UNO);
        cifras.conversion = escrituras.map(x => x.metodo).join(' ');
        chk('3', posts.length === 2 && posts.every(x => x.cuerpo && Number(x.cuerpo.hereda_orden_de) === UNO), 'las partes no piden heredar el lugar de la original (hereda_orden_de)');
        chk('3', iBorrado !== -1 && escrituras.slice(0, iBorrado).filter(x => x.metodo === 'POST').length === 2, 'la original no se borra DESPUES de crear las partes (orden: ' + cifras.conversion + ')');
        filas = await leerDia();
        chk('3-sanidad', !filas.some(c => c.id === UNO) && filas.filter(c => c.grupo_id === 'F33-G2').length === 2, 'la conversion no dejo dos partes y la original borrada');
        backend(filas, '3', ESPERA);
        tabla(filas, '3', ESPERA);

        // ── Con el dia ya ordenado por una flecha (v7.1.3) ──
        const TRES = (filas.find(c => c.descripcion === 'F33-TRES') || {}).id;
        const flecha = async (id, direccion) => {
          const r = await pedir(port, 'POST', '/api/compras/' + id + '/mover', { direccion });
          chk('flecha-sanidad', r.s === 200, 'la flecha ' + direccion + ' respondio ' + r.s + ' ' + (r.b || '').slice(0, 120));
          return leerDia();
        };
        filas = await flecha(TRES, 'abajo');
        const TRAS_FLECHA = ['F33-DOS', 'F33-TRES', 'F33-UNO'];
        tabla(filas, 'flecha', TRAS_FLECHA);
        chk('flecha-sanidad', filas.filter(c => c.fecha === F33_DIA).every(c => c.orden_dia != null), 'la flecha no numero el dia entero: los casos 4-6 no medirian nada');

        // El formulario de "Registrar movimiento": el unico CompraForm sin `item`.
        const registrar = async (datos) => {
          const n = montar(filas, null);
          const f = buscarNodo(n.arbol, x => x.type === n.c.CompraForm && !('item' in x.props));
          chk('registrar-sanidad', !!f, 'no se encontro el formulario de "Registrar movimiento"');
          if (f) { f.props.onSave(datos); await calma(); }
          filas = await leerDia();
        };
        const nueva = { fecha: F33_DIA, valor_usd: null, tasa_usd: null, estado: 'pendiente', ciclo: '2026-07', ciclo_manual: 0, notas: null, nota_personal: null, es_internacional: 0, persona_id: null, diferida_id: null };

        // 4) compra suelta
        await registrar(Object.assign({}, nueva, { descripcion: 'F33-CUATRO', valor_cop: 8000 }));
        chk('4-sanidad', filas.some(c => c.descripcion === 'F33-CUATRO' && c.orden_dia == null), 'la compra nueva no se registro o nacio con numero');
        backend(filas, '4', ['F33-CUATRO'].concat(TRAS_FLECHA));
        cifras.nueva_tras_flecha = tabla(filas, '4', ['F33-CUATRO'].concat(TRAS_FLECHA)).join(' > ');

        // 5) compra dividida (un arreglo de partes, sin _replaceItemId)
        await registrar([Object.assign({}, nueva, { descripcion: 'F33-CINCO', valor_cop: 5000, persona_id: P, grupo_id: 'F33-G5' }), Object.assign({}, nueva, { descripcion: 'F33-CINCO', valor_cop: 4000, grupo_id: 'F33-G5' })]);
        chk('5-sanidad', filas.filter(c => c.grupo_id === 'F33-G5').length === 2, 'la dividida nueva no se registro en dos partes');
        backend(filas, '5', ['F33-CINCO', 'F33-CUATRO'].concat(TRAS_FLECHA));
        tabla(filas, '5', ['F33-CINCO', 'F33-CUATRO'].concat(TRAS_FLECHA));

        // 6) una compra vieja de otro dia cuya fecha se edita a este; otra flecha numera antes el dia entero
        filas = await flecha((filas.find(c => c.grupo_id === 'F33-G5') || {}).id, 'abajo');
        const VIAJERA = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, created_at, updated_at) VALUES (?, '2026-07-10', 'F33-VIAJERA', 7000, 'pendiente', '2026-07', '2026-07-10 08:00:00', '2026-07-10 08:00:00')").run(T).lastInsertRowid;
        filas = await leerDia();
        const filaV = filas.find(c => c.id === VIAJERA);
        m = montar(filas, filaV);
        form = buscarNodo(m.arbol, n => n.type === m.c.CompraForm && n.props.item === filaV);
        if (form) { form.props.onSave(Object.assign({}, nueva, { descripcion: 'F33-VIAJERA', valor_cop: 7000 })); await calma(); }
        filas = await leerDia();
        chk('6-sanidad', (filas.find(c => c.id === VIAJERA) || {}).fecha === F33_DIA, 'el cambio de fecha no se aplico');
        const CON_VIAJERA = ['F33-VIAJERA', 'F33-CUATRO', 'F33-CINCO'].concat(TRAS_FLECHA);
        backend(filas, '6', CON_VIAJERA);
        tabla(filas, '6', CON_VIAJERA);

        const errores = avisos.filter(a => a.tipo === 'error');
        chk('avisos', errores.length === 0, 'el frontend aviso errores: ' + errores.map(a => a.msg).join(' | ').slice(0, 200));
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  defecto: 'la tabla del Resumen vuelve a ordenar como antes de v7.1.2: la editada salta al primer lugar y lo registrado tras usar las flechas cae al fondo',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'resumen.js');
    let src = leer(p);
    const cambios = [
      ["const ta = a.tipo === 'grupo' ? a._ordenTs : (a.data.created_at || '');", "const ta = a.tipo === 'grupo' ? a._ordenTs : (a.data.updated_at || a.data.created_at || '');"],
      ["const tb = b.tipo === 'grupo' ? b._ordenTs : (b.data.created_at || '');", "const tb = b.tipo === 'grupo' ? b._ordenTs : (b.data.updated_at || b.data.created_at || '');"],
      ["_ordenTs: items.reduce((m, c) => { const t = c.created_at || ''; return m == null || t < m ? t : m; }, null) || '',", "_ordenTs: items.reduce((m, c) => { const t = c.updated_at || c.created_at || ''; return t > m ? t : m; }, ''),"],
      ["const byOrden = (oa == null ? 0 : oa) - (ob == null ? 0 : ob);", "const byOrden = (oa == null ? 999999 : oa) - (ob == null ? 999999 : ob);"],
    ];
    cambios.forEach(([a, b]) => {
      if (src.indexOf(a) === -1) throw new Error('no se encontro en resumen.js: ' + a.slice(0, 60));
      src = src.replace(a, b);
    });
    fs.writeFileSync(p, src, 'utf8');
  },
};

// ─── F34 y F35: el orden del libro de una persona en Terceros (v7.1.3) ───
//
// POR QUE EXISTEN: Terceros no tenia regla para las compras de un mismo dia. El endpoint ordenaba solo por
// fecha y ni enviaba el orden manual ni el de registro, asi que salia la mas VIEJA arriba, al reves que en
// Compras (F34). Y los meses iban todos en descendente: las cuotas FUTURAS de una diferida quedaban encima
// y empujaban el mes en curso al fondo del libro y fuera de los 6 meses del panel "Por mes" (F35). Los dos dibujan Terceros con lo que responde un backend real
// sobre una copia de la BD.
const f34Crudo = n => (n == null || typeof n === 'boolean' ? '' : (typeof n === 'string' || typeof n === 'number') ? String(n) : Array.isArray(n) ? n.map(f34Crudo).join('') : (n.hijos || []).map(f34Crudo).join(''));
// El libro de UNA persona, tal como se pinta: [{ mes: 'Julio 2026', filas: ['TOKEN', ...] }].
function libroTerceros(raiz, compras, personaId, tarjeta, hoy) {
  const semilla = [];
  semilla[0] = compras.filter(c => c.persona_id === personaId);
  semilla[2] = { creditos: [], porPersona: {}, gestionables: {} };
  semilla[5] = { [personaId]: true };
  semilla[6] = true;
  const c = montarConEstado(raiz, semilla);
  if (hoy) c.todayISO = () => hoy;
  const det = nodosConClase(c.Terceros({ tarjeta }), 'tb-det');
  if (det.length !== 1) throw new Error('se esperaba un libro abierto y hay ' + det.length);
  const meses = [];
  recorrerArbol(det[0], n => {
    if (n.type !== 'tr' || !n.props) return;
    const clases = String(n.props.className || '').split(' ');
    if (clases.indexOf('mes') !== -1) meses.push({ mes: f34Crudo(nodosConClase(n, 'nom')[0]).trim(), filas: [] });
    else if (clases.indexOf('fl') !== -1 && meses.length) { const m = /F3[45]-[A-Z]+?(?=Cuota|[^A-Z]|$)/.exec(f34Crudo(n)); meses[meses.length - 1].filas.push(m ? m[0] : '?'); }
  });
  return meses;
}
// El panel "Por mes" (lo que falta cobrar entre todas las personas): [{ mes, valor }], tal como se pinta.
function panelPorMes(raiz, compras, tarjeta) {
  const semilla = [];
  semilla[0] = compras;
  semilla[2] = { creditos: [], porPersona: {}, gestionables: {} };
  semilla[5] = {};
  semilla[6] = true;
  const c = montarConEstado(raiz, semilla);
  const panel = nodosConClase(c.Terceros({ tarjeta }), 'tc-por-mes')[0];
  if (!panel) throw new Error('no se encontro el panel "Por mes"');
  return nodosConClase(panel, 'ds-row').map(f => ({ mes: f34Crudo(nodosConClase(f, 'k')[0]).trim(), valor: f34Crudo(nodosConClase(f, 'v')[0]).replace(/[^\d]/g, '') }));
}
const F34_DIA = '2026-07-20';
const F34 = {
  id: 'F34',
  nombre: 'Terceros ordena las compras de un mismo dia igual que Compras (flechas, registro, divididas y Recibido)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    const igual = (a, b) => a.join(',') === b.join(',');
    try {
      await conApp(raiz, 'F34', async (port, db) => {
        const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('F34 TARJETA', 'Banco F34', 30, 15, 'activa', 5000000)").run().lastInsertRowid;
        const persona = n => db.prepare('INSERT INTO personas (nombre, color) VALUES (?, ?)').run(n, '#446688').lastInsertRowid;
        const P = persona('PERSONA F34 UNO'), Q = persona('PERSONA F34 DOS');
        const tarjeta = { id: T, nombre: 'F34 TARJETA', dia_corte: 30, banco: 'Banco F34', franquicia: 'Mastercard', ciclo_vigente: '2026-07' };
        const ins = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, grupo_id, created_at, updated_at) VALUES (?,?,?,?,?, 'pendiente', '2026-07', ?, ?, ?)");
        const sem = (desc, quien, grupo, hora, fecha) => ins.run(T, fecha || F34_DIA, desc, 10000, quien, grupo, F34_DIA + ' ' + hora, F34_DIA + ' ' + hora).lastInsertRowid;
        sem('F34-OTRODIA', P, null, '23:00:00', '2026-07-10');          // otro dia, registrada la ultima: la fecha manda
        sem('F34-UNO', P, null, '08:00:00');
        sem('F34-DOS', P, 'F34-G', '09:00:00'); sem('F34-DOS', null, 'F34-G', '09:00:00');
        const TRES = sem('F34-TRES', P, null, '10:00:00');

        // Lo que pinta Terceros (con las filas tal cual y al REVES: el sort del frontend se mide solo) y, al
        // lado, las mismas compras en el orden del GET de Compras. Los tres tienen que coincidir.
        const comparar = async (letra, quien, espera, que, compasCompras) => {
          const ter = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + T)).j;
          const com = (await pedir(port, 'GET', '/api/compras?tarjeta_id=' + T)).j;
          if (!Array.isArray(ter) || !Array.isArray(com)) throw new Error('las rutas no devolvieron listas');
          const pinta = f => { const l = libroTerceros(raiz, f, quien, tarjeta); if (l.length !== 1) throw new Error('se esperaba un solo mes y hay ' + l.length); return l[0].filas; };
          const directa = pinta(ter), inversa = pinta(ter.slice().reverse());
          const api = ter.filter(c => c.persona_id === quien).map(c => c.descripcion);
          chk(letra + '-tabla', igual(directa, espera) && igual(inversa, espera), que + ': Terceros pinta ' + directa.join(', ') + ' (filas al reves: ' + inversa.join(', ') + ') y deberia ser ' + espera.join(', '));
          if (compasCompras !== false) {
            chk(letra + '-api', igual(api, espera), que + ': GET /api/terceros devuelve ' + api.join(', ') + ' y deberia ser ' + espera.join(', '));
            const compras = com.filter(c => c.persona_id === quien).map(c => c.descripcion);
            chk(letra + '-compras', igual(compras, espera), que + ': de sanidad, Compras las ordena ' + compras.join(', ') + ' y no como se espera aqui (' + espera.join(', ') + ')');
          }
          return directa;
        };

        // a) sin flechas: la ultima registrada arriba
        cifras.sin_flechas = (await comparar('a', P, ['F34-TRES', 'F34-DOS', 'F34-UNO', 'F34-OTRODIA'], 'sin flechas')).join(' > ');
        // b) una flecha en Compras tambien manda aqui, y lo registrado despues queda arriba
        const rm = await pedir(port, 'POST', '/api/compras/' + TRES + '/mover', { direccion: 'abajo' });
        chk('b-sanidad', rm.s === 200, 'la flecha respondio ' + rm.s);
        await comparar('b', P, ['F34-DOS', 'F34-TRES', 'F34-UNO', 'F34-OTRODIA'], 'tras bajar TRES con la flecha');
        const nueva = (desc, quien, grupo) => pedir(port, 'POST', '/api/compras', { tarjeta_id: T, fecha: F34_DIA, descripcion: desc, valor_cop: 10000, persona_id: quien, estado: 'pendiente', grupo_id: grupo || null, es_internacional: 0 });
        const r4 = await nueva('F34-CUATRO', P);
        chk('b-sanidad', r4.s === 200, 'registrar CUATRO respondio ' + r4.s);
        const B = ['F34-CUATRO', 'F34-DOS', 'F34-TRES', 'F34-UNO', 'F34-OTRODIA'];
        cifras.con_flechas = (await comparar('b', P, B, 'compra registrada despues de la flecha')).join(' > ');
        // c) otra persona entra DESPUES a una dividida: su parte nace sin numero y con registro nuevo, pero
        //    Compras pinta la dividida ENTERA en su lugar, y aqui su parte tiene que ir en ese mismo lugar.
        //    El dia 20 (numerado) lo decide el orden manual del grupo: VIAJERA no tiene numero y es mas vieja,
        //    asi que solo queda sobre DOS si DOS usa el numero de su grupo. El dia 12 (sin flechas) lo decide
        //    el registro del grupo: HACHE nacio antes que SOLA aunque la parte de esta persona sea posterior.
        sem('F34-VIAJERA', Q, null, '07:00:00');
        const r6 = await nueva('F34-DOS', Q, 'F34-G');
        chk('c-sanidad', r6.s === 200 && db.prepare('SELECT orden_dia o FROM compras WHERE id=?').get(r6.j.id).o === null, 'la parte nueva de DOS no se registro o nacio con numero (' + r6.s + ')');
        sem('F34-HACHE', null, 'F34-H', '09:00:00', '2026-07-12'); sem('F34-SOLA', Q, null, '10:00:00', '2026-07-12'); sem('F34-HACHE', Q, 'F34-H', '11:00:00', '2026-07-12');
        // (Sin comparar con el GET de Compras fila a fila: alli las partes sueltas se agrupan en la tabla.)
        await comparar('c', Q, ['F34-VIAJERA', 'F34-DOS', 'F34-SOLA', 'F34-HACHE'], 'parte agregada despues a una dividida', false);
        // d) "Recibido": la marcada baja al final de SU dia, sin pasar al otro dia; y la que solo tiene el
        //    bolsillo completo (el clic de todos los dias, que tambien dice "Recibido") conserva su lugar.
        const idCuatro = r4.j && r4.j.id;
        const rb = await pedir(port, 'PUT', '/api/compras/' + TRES + '/bolsillo', { monto_bolsillo: 10000, desde_terceros: true });
        chk('d-sanidad', rb.s === 200 && (db.prepare('SELECT monto_bolsillo m FROM compras WHERE id=?').get(TRES) || {}).m === 10000, 'apartar el bolsillo de TRES respondio ' + rb.s + ' ' + (rb.b || '').slice(0, 100));
        await comparar('d', P, B, 'con el bolsillo de TRES completo');
        const rt = await pedir(port, 'PUT', '/api/terceros/' + idCuatro + '/toggle');
        chk('d-sanidad', rt.s === 200 && (db.prepare('SELECT tercero_pagado t FROM compras WHERE id=?').get(idCuatro) || {}).t === 1, 'marcar CUATRO como Recibido respondio ' + rt.s);
        cifras.con_recibido = (await comparar('d', P, ['F34-DOS', 'F34-TRES', 'F34-UNO', 'F34-CUATRO', 'F34-OTRODIA'], 'con CUATRO marcada Recibido', false)).join(' > ');
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  defecto: 'Terceros vuelve a ordenar solo por fecha, en el backend y en la pantalla: dentro del dia sale la mas vieja arriba',
  mutar(raiz) {
    const cambiar = (archivo, a, b) => {
      const p = path.join(raiz, archivo), src = leer(p);
      if (src.indexOf(a) === -1) throw new Error('no se encontro en ' + archivo + ': ' + a.slice(0, 60));
      fs.writeFileSync(p, src.replace(a, b), 'utf8');
    };
    cambiar('backend/routes/terceros.js', 'c.fecha DESC, COALESCE(lugar_orden, 0) ASC, lugar_registro DESC, lugar_id DESC, c.id DESC', 'c.fecha DESC');
    cambiar('public/js/terceros.js', '.slice().sort(ordenFilas)', '.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))');
  },
};

const F35 = {
  id: 'F35',
  nombre: 'Terceros: mes en curso arriba, anteriores debajo y cuotas futuras al final (libro y panel Por mes)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    const igual = (a, b) => a.join(',') === b.join(',');
    try {
      await conApp(raiz, 'F35', async (port, db) => {
        const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('F35 TARJETA', 'Banco F35', 30, 15, 'activa', 5000000)").run().lastInsertRowid;
        const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA F35', '#664488')").run().lastInsertRowid;
        const Q = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA F35 DOS', '#886644')").run().lastInsertRowid;
        const plan = (desc, fecha, registrada, corte, cuotas, quien) => {
          const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,60000,0,?,?,?, 'activo')").run(T, desc, cuotas, fecha, corte).lastInsertRowid;
          db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, diferida_id, created_at) VALUES (?,?,?,60000,?, 'diferida', ?, ?, ?)").run(T, fecha, desc, quien || P, corte.slice(0, 7), D, registrada);
        };
        // 6 cuotas de mayo a octubre, con julio como mes en curso: dos meses atras y tres por venir.
        plan('F35-LARGA', '2026-05-10', '2026-05-10 08:00:00', '2026-05-30', 6);
        // Tres planes que comparten el corte de julio: dos comprados el mismo dia y uno mas reciente, que se
        // registro ANTES que ellos: si se ignorara la fecha de la compra, el registro lo mandaria al fondo.
        plan('F35-RECIENTE', '2026-07-09', '2026-07-09 07:00:00', '2026-07-30', 1);
        plan('F35-VIEJA', '2026-07-05', '2026-07-15 08:00:00', '2026-07-30', 1);
        plan('F35-NUEVA', '2026-07-05', '2026-07-15 09:00:00', '2026-07-30', 1);
        // Otra persona con 10 cuotas, todas futuras (agosto 2026 a mayo 2027): entre las dos hay 13 meses por
        // cobrar y el panel "Por mes" solo muestra 6.
        plan('F35-FUTURA', '2026-07-12', '2026-07-12 08:00:00', '2026-08-30', 10, Q);
        const ter = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + T)).j;
        if (!Array.isArray(ter) || ter.length !== 5) throw new Error('GET /api/terceros deberia devolver 5 compras');
        const TJ = { id: T, nombre: 'F35 TARJETA', dia_corte: 30, banco: 'Banco F35', franquicia: 'Mastercard' };
        const meses = (tarjeta, hoy, filas) => libroTerceros(raiz, filas || ter, P, tarjeta, hoy);
        const ver = (letra, libro, espera, que) => chk(letra, igual(libro.map(m => m.mes), espera), que + ': los meses salen ' + libro.map(m => m.mes).join(', ') + ' y deberian ser ' + espera.join(', '));

        const libro = meses(Object.assign({ ciclo_vigente: '2026-07' }, TJ));
        cifras.meses = libro.map(m => m.mes).join(' > ');
        ver('a', libro, ['Julio 2026', 'Junio 2026', 'Mayo 2026', 'Agosto 2026', 'Septiembre 2026', 'Octubre 2026'], 'con julio en curso');
        // b) al avanzar el mes en curso, el nuevo pasa arriba y el resto se acomoda solo
        ver('b', meses(Object.assign({ ciclo_vigente: '2026-09' }, TJ)), ['Septiembre 2026', 'Agosto 2026', 'Julio 2026', 'Junio 2026', 'Mayo 2026', 'Octubre 2026'], 'con septiembre en curso');
        // c) sin ciclo_vigente (backend viejo) se deduce del dia de corte: el 10 de julio corre julio
        ver('c', meses(TJ, '2026-07-10'), ['Julio 2026', 'Junio 2026', 'Mayo 2026', 'Agosto 2026', 'Septiembre 2026', 'Octubre 2026'], 'sin ciclo_vigente, el 10 de julio');
        // d) una fila sin ciclo no se cuela entre los meses: va al final
        const suelta = Object.assign({}, ter[0], { id: 99999991, persona_id: P, descripcion: 'F35-SUELTA', es_diferida: false, cuotas: null, estado: 'pendiente', ciclo: null });
        const conSuelta = meses(Object.assign({ ciclo_vigente: '2026-07' }, TJ), null, ter.concat([suelta])).map(m => m.mes);
        chk('d', conSuelta.length === 7 && conSuelta[0] === 'Julio 2026' && conSuelta[6] === 'Sin ciclo', 'la compra sin ciclo deberia ir al final y los meses salen ' + conSuelta.join(', '));
        // e) las cuotas de un mismo corte: la compra mas reciente primero y, del mismo dia, la ultima registrada
        const julio = (libro.find(m => m.mes === 'Julio 2026') || { filas: [] }).filas;
        chk('e', igual(julio, ['F35-RECIENTE', 'F35-NUEVA', 'F35-VIEJA', 'F35-LARGA']), 'las cuotas del corte de julio salen ' + julio.join(', ') + ' y deberian ser RECIENTE, NUEVA, VIEJA, LARGA');
        // f) ordenar no pierde ni repite filas: 6 cuotas de LARGA y una de cada una de las otras
        const n = libro.reduce((s, m) => s + m.filas.length, 0);
        chk('f', n === 9, 'el libro deberia tener 9 cuotas y tiene ' + n);

        // ── Panel "Por mes": la misma regla, y el mes en curso siempre dentro de los 6 visibles ──
        const panel = panelPorMes(raiz, ter, Object.assign({ ciclo_vigente: '2026-07' }, TJ));
        cifras.panel = panel.map(m => m.mes).join(' > ');
        ver('g', panel, ['Julio 2026', 'Junio 2026', 'Mayo 2026', 'Agosto 2026', 'Septiembre 2026', 'Octubre 2026'], 'panel Por mes con julio en curso');
        // h) cada mes conserva SU cifra: julio = 10.000 de LARGA + 60.000 de cada una de las otras tres;
        //    agosto = 10.000 de LARGA + 6.000 de FUTURA
        const valor = m => (panel.find(x => x.mes === m) || {}).valor;
        chk('h', valor('Julio 2026') === '190000' && valor('Agosto 2026') === '16000', 'el panel dice julio=' + valor('Julio 2026') + ' y agosto=' + valor('Agosto 2026') + '; deberian ser 190000 y 16000');
        // i) avanza el mes en curso: ya hay mas de 6 meses entre el actual y los anteriores, y se ven esos
        ver('i', panelPorMes(raiz, ter, Object.assign({ ciclo_vigente: '2026-11' }, TJ)), ['Noviembre 2026', 'Octubre 2026', 'Septiembre 2026', 'Agosto 2026', 'Julio 2026', 'Junio 2026'], 'panel Por mes con noviembre en curso');
        // j) un mes en curso ya cobrado no aparece (no falta nada), y el siguiente de la regla queda primero
        const cobrado = ter.map(c => Object.assign({}, c, { cuotas: (c.cuotas || []).map(q => (String(q.fecha_corte).slice(0, 7) === '2026-07' ? Object.assign({}, q, { monto_bolsillo_cuota: q.total, cubierta_bolsillo: true }) : q)) }));
        ver('j', panelPorMes(raiz, cobrado, Object.assign({ ciclo_vigente: '2026-07' }, TJ)), ['Junio 2026', 'Mayo 2026', 'Agosto 2026', 'Septiembre 2026', 'Octubre 2026', 'Noviembre 2026'], 'panel Por mes con julio ya cobrado');
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  defecto: 'los meses vuelven a ir todos en descendente, en el libro y en el panel: las cuotas futuras quedan encima y el mes en curso se hunde o desaparece',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'terceros.js');
    let src = leer(p);
    ['Object.keys(meses).sort(ordenMeses)', 'filter(k => porMes[k] > 0).sort(ordenMeses)'].forEach(aguja => {
      if (src.indexOf(aguja) === -1) throw new Error('no se encontro el orden de los meses en terceros.js: ' + aguja);
      src = src.replace(aguja, aguja.replace('ordenMeses', '(a, b) => b.localeCompare(a)'));
    });
    fs.writeFileSync(p, src, 'utf8');
  },
};

// ─── F36 y F37: lo que se VE de la simulacion y del interes final (v7.1.4) ───
//
// POR QUE EXISTEN: R22-R25 prueban el backend. Pero el defecto que dio origen a esto era de pantalla: el
// modal calculaba por su cuenta el reparto y el interes, y ensenaba una cosa y aplicaba otra. F36 dibuja el
// formulario real con la respuesta de un backend real y comprueba que cada cifra de la tabla es la que queda
// al confirmar. F37 hace lo mismo con el renglon "Interes final" de Terceros: que se vea, que cuadre con la
// deuda y que su reembolso apunte a ese renglon.
const f36Texto = n => f34Crudo(n).replace(/\s+/g, ' ').trim();
// El reloj del arbol danado (control negativo) no lo congela la suite: ver detectores/simulacion.js.
function f36Congelar(raiz) {
  const dates = require(path.join(raiz, 'backend', 'helpers', 'dates.js'));
  dates.hoyLocal = () => '2026-08-01';
  dates.cicloActualStr = () => '2026-08';
}
function f36Sembrar(db, id, o) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, dia_pago, cupo_total, tasa_mv_avances, tasa_mv_diferidas, estado, difiere_intereses_cuota1) VALUES (?, 'Bancolombia', 'Visa', 30, 16, 90000000, 0.02, 0.02, 'activa', 1)").run(id + ' TARJETA').lastInsertRowid;
  const P = db.prepare("INSERT INTO personas (nombre, color) VALUES (?, '#775577')").run('PERSONA ' + id).lastInsertRowid;
  const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,0.02,?, '2026-07-06', '2026-07-30', 'activo')").run(T, id + ' COMPRA', o.monto, o.n).lastInsertRowid;
  const C = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, diferida_id) VALUES (?, '2026-07-06', ?, ?, ?, 'diferida', '2026-07', ?)").run(T, id + ' COMPRA', o.monto, P, D).lastInsertRowid;
  return { T, P, C, D };
}
const F36 = {
  id: 'F36',
  nombre: 'Modal de reprogramacion: la tabla es lo que queda al confirmar, y lo que se simula es lo que se envia',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    try {
      f36Congelar(raiz);
      await conApp(raiz, 'F36', async (port, db) => {
        const S = f36Sembrar(db, 'F36', { monto: 1200000, n: 12 });
        const item = (await pedir(port, 'GET', '/api/diferidas/' + S.D)).j;
        const tarjeta = (await pedir(port, 'GET', '/api/tarjetas/' + S.T)).j;
        chk('sanidad', item && item.compra_id === S.C && tarjeta && tarjeta.ciclo_vigente === '2026-08', 'el escenario no es el esperado: ' + JSON.stringify({ c: item && item.compra_id, v: tarjeta && tarjeta.ciclo_vigente }));
        const pedidos = [], enviados = [];
        const fetchReal = (url, opts) => {
          const ruta = String(url).replace(/^https?:\/\/[^/]+/, ''), cuerpo = opts && opts.body ? JSON.parse(opts.body) : null;
          pedidos.push({ ruta, metodo: (opts && opts.method) || 'GET', cuerpo });
          return pedir(port, (opts && opts.method) || 'GET', ruta, cuerpo).then(r => ({ ok: r.s < 400, status: r.s, json: () => Promise.resolve(r.j) }));
        };
        const montar = (M, sim, extra) => {
          const semilla = Object.assign([], extra || {});
          semilla[0] = M;
          if (sim) semilla[6] = sim;
          const c = montarConEstado(raiz, semilla, { fetch: fetchReal });
          return { c, arbol: c.ReprogramarForm({ item, tarjeta, onSave: d => enviados.push(d), onCancel: () => {} }) };
        };
        // Monta, deja correr el efecto que pide la simulacion y vuelve a montar con la respuesta en su ranura.
        const conSimulacion = async (M, extra) => {
          const m = montar(M, null, extra);
          chk(M + ' cargando', /Calculando cu[aá]nto pagar[ií]as/.test(f36Texto(m.arbol)), 'antes de tener la respuesta deberia decir que esta calculando');
          m.c.setTimeout = fn => { fn(); return 1; };   // la espera de 220 ms al escribir: aqui, inmediata
          m.c.__efectos.forEach(ef => ef.fn());
          let respuesta = null;
          for (let i = 0; i < 200 && !respuesta; i++) { await new Promise(r => setTimeout(r, 20)); respuesta = m.c.__setState.filter(x => x.ranura === 6).map(x => x.valor).pop() || null; }
          if (!respuesta) throw new Error('el formulario no pidio la simulacion a ' + M + ' cuotas');
          return { sim: respuesta, arbol: montar(M, respuesta, extra).arbol, conf: montar(M, respuesta, Object.assign({}, extra, { 3: true })).arbol };
        };

        // [A] A 3 cuotas: la tabla, cuota por cuota, contra lo que queda DESPUES de aplicar.
        const a = await conSimulacion(3);
        const tabla = arbol => { const t = nodosConClase(arbol, 'rp-tabla')[0]; const filas = []; recorrerArbol(t, n => { if (n.type === 'tbody') recorrerArbol(n, x => { if (x.type === 'tr') filas.push(x.hijos.reduce((s, h) => s.concat(h), []).map(f36Texto)); }); }); return filas; };
        const cop = n => '$' + Math.round(n).toLocaleString('es-CO');
        const filas = tabla(a.arbol), texto = f36Texto(a.arbol);
        cifras.tabla = filas.map(x => x[3]).join(' + ');
        // Lo que se envia al confirmar tiene que ser lo mismo que se simulo.
        const boton = buscarNodo(a.conf, n => n.type === 'button' && /Confirmar reprogramaci/.test(textoDe(n)));
        boton.props.onClick();
        const simulado = Object.assign({}, pedidos.find(p => /\/reprogramar-saldo\/simular$/.test(p.ruta)).cuerpo), enviado = Object.assign({}, enviados[0]);
        const opciones = simulado.opciones; delete simulado.opciones;
        const M = enviado.num_cuotas_nuevas; delete enviado.num_cuotas_nuevas;
        chk('A envio', M === 3 && opciones.indexOf(3) !== -1 && JSON.stringify(simulado) === JSON.stringify(enviado), 'se simulo con ' + JSON.stringify(simulado) + ' y se envia ' + JSON.stringify(enviado));
        chk('A comparador', [2, 3, 4, 6].every(n => opciones.indexOf(n) !== -1) && nodosConClase(a.arbol, 'rp-op').length === opciones.length, 'el comparador deberia ofrecer 2, 3, 4 y 6 y ofrece ' + opciones.join(', '));

        const r = await pedir(port, 'POST', '/api/compras/' + S.C + '/reprogramar-saldo', enviados[0]);
        const hija = (await pedir(port, 'GET', '/api/diferidas/' + r.j.hija_id)).j;
        const ext = (await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + S.T)).j;
        hija.amortizacion.forEach((q, i) => {
          const v = filas[i] || [], minimo = (ext.find(x => x.ciclo === q.fechaCorte.slice(0, 7)) || {}).pago_minimo;
          const interes = Math.round(q.totalPagar) - Math.round(q.cuotaCapital);
          chk('A cuota ' + (i + 2), String(v[0]).indexOf((i + 2) + ' de 3') === 0 && v[1] === cop(q.cuotaCapital) && String(v[2]).indexOf(cop(interes)) === 0 && v[3] === cop(q.totalPagar) && String(v[4]).indexOf(cop(minimo)) === 0,
            'la fila dice ' + JSON.stringify(v) + ' y al aplicar queda capital ' + cop(q.cuotaCapital) + ', interes ' + cop(interes) + ', total ' + cop(q.totalPagar) + ', minimo ' + cop(minimo));
        });
        const fin = a.sim.datos.opciones.find(o => o.cuotas === 3).filas[2];
        chk('A interes final', filas.length === 3 && String(filas[2][0]).indexOf('Interés final') === 0 && fin.interes_final && filas[2][3] === cop(fin.total), 'la ultima fila deberia ser el interes final: ' + JSON.stringify(filas[2]));
        chk('A aplazado', /incluye \$19\.200 aplazados de la cuota 1/.test(filas[0][2]) && !/aplazado/.test(filas[1][2]), 'la cuota 2 deberia decir que incluye los $19.200 aplazados de la cuota 1 (1.200.000 x 2% x 24 dias) y dice "' + filas[0][2] + '"');
        chk('A avisos', texto.indexOf('El banco te mostrará $400.000 al mes') !== -1 && texto.indexOf('antes del corte del 30 ago') !== -1 && texto.indexOf('Reparto sin confirmar') === -1 && texto.indexOf('PERSONA F36') !== -1, 'faltan avisos (cifra del banco, corte, dueno de la compra) o sobra el de reparto: ' + texto.slice(-520));
        chk('A viejo', texto.indexOf('comprimido') === -1, 'volvio la frase del modal viejo');
        chk('A confirmacion', f36Texto(a.conf).indexOf(cop(hija.amortizacion[0].totalPagar)) !== -1, 'la confirmacion no dice cuanto se pagaria');

        // [B] Un reparto que ningun extracto confirma se avisa; ampliar sale como interes de mas, no como ahorro.
        const otra = f36Sembrar(db, 'F36B', { monto: 1200000, n: 12 });
        Object.assign(item, (await pedir(port, 'GET', '/api/diferidas/' + otra.D)).j); tarjeta.id = otra.T;
        chk('B seis', f36Texto((await conSimulacion(6)).arbol).indexOf('Reparto sin confirmar') !== -1, 'a 6 cuotas falta el aviso de reparto sin confirmar');
        const b18 = f36Texto((await conSimulacion(18)).arbol);
        chk('B ampliar', b18.indexOf('Interés de más frente a 12 cuotas') !== -1 && b18.indexOf('Ahorro frente') === -1, 'ampliar a 18 deberia mostrar interes de mas');
        // [C] Lo que el backend rechazaria se ve antes de confirmar, y el boton no deja seguir.
        db.prepare('UPDATE compras SET tercero_pagado=1 WHERE id=?').run(otra.C);
        const cc = await conSimulacion(3), envia = buscarNodo(cc.arbol, n => n.type === 'button' && n.props.type === 'submit');
        chk('C rechazo', nodosConClase(cc.arbol, 'mf-error').length === 1 && envia.props.disabled === true, 'una reprogramacion que el backend rechaza deberia decirlo y bloquear el boton');
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  defecto: 'el modal simula sin el plan original del banco pero al confirmar si lo envia: ensena un reparto y aplica otro',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'formularios.js'), src = leer(p);
    const aguja = 'Object.assign({ opciones }, cuerpoDelCambio())';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el cuerpo de la simulacion en ReprogramarForm');
    fs.writeFileSync(p, src.replace(aguja, '{ opciones, tasa_mv: tasaNum, cobrar_intereses: cobrarInt }'), 'utf8');
  },
};

const F37 = {
  id: 'F37',
  nombre: 'Terceros muestra el interes final como un renglon propio que cuadra con la deuda y se puede reembolsar',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    try {
      f36Congelar(raiz);
      await conApp(raiz, 'F37', async (port, db) => {
        const S = f36Sembrar(db, 'F37', { monto: 600000, n: 6 });   // julio a diciembre: el interes final cae en enero
        db.prepare("INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?, '2026-12', '2027-01-15')").run(S.T);   // 15 dias sin contar el del pago
        const cr = (await pedir(port, 'POST', '/api/saldos-favor', { persona_id: S.P, monto: 5000 })).j;
        const compras = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + S.T)).j;
        const saldos = (await pedir(port, 'GET', '/api/saldos-favor')).j;
        const tarjeta = (await pedir(port, 'GET', '/api/tarjetas/' + S.T)).j;
        const montar = extra => {
          const semilla = Object.assign([], { 0: compras, 2: saldos, 5: { [S.P]: true }, 6: true }, extra || {});
          const c = montarConEstado(raiz, semilla);
          return { c, arbol: c.Terceros({ tarjeta }) };
        };
        const m = montar();
        const num = n => parseInt(f36Texto(n).replace(/[^\d]/g, ''), 10);
        const deuda = compras[0].valor_pendiente;
        const hero = num(nodosConClase(m.arbol, 'dash-hero-figure')[0]);
        cifras.deuda = hero;
        chk('total', hero === deuda && deuda === compras[0].cuotas.reduce((s, q) => s + q.total, 0) + 1000, 'el panel dice ' + hero + ' y el backend ' + deuda);
        const det = nodosConClase(m.arbol, 'tb-det')[0], filas = nodosConClase(det, 'fl'), meses = nodosConClase(det, 'nom').map(f36Texto);
        chk('filas', filas.length === 7 && meses.indexOf('Enero 2027') !== -1, 'deberia haber 6 cuotas y el interes final, en enero: ' + filas.length + ' filas, meses ' + meses.join(', '));
        const sub = filas.map(x => f36Texto(nodosConClase(x, 'd-s')[0]));
        chk('nombres', sub.filter(s => s === 'Interés final de la última cuota').length === 1 && sub.indexOf('Cuota 6 de 6') !== -1 && !sub.some(s => /de 7|Cuota 7/.test(s)), 'los renglones se llaman ' + sub.join(' | '));
        // El boton del estado abre el bolsillo de ESE renglon.
        const fila = filas[sub.indexOf('Interés final de la última cuota')];
        const boton = fila && buscarNodo(fila, n => n.type === 'button');
        if (boton) boton.props.onClick();
        const modal = m.c.__setState.filter(x => x.ranura === 1).map(x => x.valor).pop();
        chk('bolsillo', !!modal && modal.target === 1000 && modal.compra._cuota_num === 7, 'el bolsillo deberia abrirse por $1.000 en el renglon 7: ' + JSON.stringify(modal && { t: modal.target, n: modal.compra && modal.compra._cuota_num }));
        const abierto = montar({ 1: modal }).arbol, caja = buscarNodo(abierto, n => n.props && /te ha devuelto de/.test(String(n.props.subtitulo || '')));
        const dice = caja ? caja.props.subtitulo + ' / ' + f36Texto(nodosConClase(caja, 'av-deuda-cab')[0]) : '(no se abrio)';
        chk('bolsillo nombre', /de este interés \/ .*Interés final de la última cuota/.test(dice) && dice.indexOf('Cuota 7') === -1, 'el modal del bolsillo deberia hablar del interes final, no de una cuota 7: ' + dice);
        // Y un saldo a su favor se puede cruzar contra el.
        const favor = montar({ 3: { persona_id: S.P, nombre: 'PERSONA F37', color: '#775577' }, 4: { creditoId: cr.id, compra_destino_id: null, monto: '' } });
        const destinos = []; recorrerArbol(favor.arbol, n => { if (n.type === 'option') destinos.push({ v: String(n.props.value), t: f36Texto(n) }); });
        chk('cruce', destinos.some(d => d.v === S.C + ':7' && /interés final/.test(d.t)), 'el interes final deberia ofrecerse como destino del saldo a favor: ' + destinos.map(d => d.v).join(', '));
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  defecto: 'la pantalla ignora el interes final que manda el backend: el tercero ve una deuda menor que la real',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'terceros.js'), src = leer(p);
    const aguja = 'c.cuotas.concat(c.interes_final || []).map(q => filaDeCuota(c, q))';
    if (src.indexOf(aguja) === -1) throw new Error('no se encontraron las filas de cuotas en terceros.js');
    fs.writeFileSync(p, src.replace(aguja, 'c.cuotas.map(q => filaDeCuota(c, q))'), 'utf8');
  },
};

// ─── F38 ─────────────────────────────────────────────────────────────
// POR QUE EXISTE: en la primera conciliacion real de la v7.2.0 la pantalla decia "Las diferencias de abajo explican
// el total" mientras la lista sumaba el doble. El visto verde repetia lo que decia la IA sobre su propio
// trabajo; nadie sumaba los renglones. Aqui se dibuja la pantalla y se comprueba que lo que dice cuadra con lo que
// se ve, que el signo se entiende y que no invita a aplicar nada cuando no hay nada que aplicar.
const F38 = {
  id: 'F38',
  nombre: 'IA: el visto verde suma los renglones que se ven, y los textos dicen lo que hay',
  defecto: 'el visto verde vuelve a creerle a la IA en vez de sumar la lista',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'ia.js'), s = leer(p), a = 'const cuadra = resto <= Math.max(2, suman.length);';
    if (s.split(a).length !== 2) throw new Error('aguja no unica: ' + a);
    fs.writeFileSync(p, s.replace(a, 'const cuadra = Math.round(Number(c.residual_no_explicado) || 0) === 0;'), 'utf8');
  },
  async medir(raiz) {
    const notas = [], cifras = {};
    let total = 0, ok = 0;
    const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
    const nada = { operacion: 'ninguna', parametros: {} };
    const fila = (imp, x) => Object.assign({ tipo: 'otro', descripcion: 'renglon de prueba', severidad: 'baja', impacto_pago_minimo: imp, accion_sugerida: nada }, x);
    // El banco pide 840 mas que la app: por eso los impactos que lo explican van en negativo. La IA siempre dice que no le falta nada.
    const pintar = (discrepancias, o) => {
      const x = Object.assign({ ext: 130840, app: 130000, demo: false }, o || {});
      const arbol = montarConEstado(raiz, []).IaResultado({ resultado: { conciliacion_pago_minimo: { pago_minimo_extracto: x.ext, pago_minimo_app: x.app, diferencia: 0, explicacion: [], residual_no_explicado: 0 },
        pagos_detectados: [], discrepancias }, isMock: x.demo, tarjetaId: 4, ciclo: '2029-03', onAplicada: () => {}, onReanalizar: () => {}, reanalizando: false });
      const de = (clase) => { const n = buscarNodo(arbol, m => m.props && new RegExp('(^| )' + clase + '( |$)').test(String(m.props.className || ''))); return n ? textoDe(n).replace(/\s+/g, ' ').trim() : null; };
      const icono = buscarNodo(buscarNodo(arbol, m => m.props && m.props.className === 'ia-explica') || {}, m => m.props && m.props.name);
      return { suma: de('ia-explica') || '', verde: !!icono && icono.props.name === 'check-circle', sub: de('ia-lista-sec').slice(0, 220), todo: textoDe(arbol).replace(/\s+/g, ' ') };
    };
    try {
      const interes = fila(-840, { tipo: 'intereses_corrientes', descripcion: 'El extracto cobra mas intereses.' });
      const tasa = fila(0, { tipo: 'tasa_plan_distinta', valor_extracto: 0.021, valor_app: 0.0212 });
      const a = pintar([interes, tasa]);
      cifras.bien = a.suma;
      chk('cuadra', a.verde && /explican los \$840 completos/.test(a.suma), 'con la lista exacta dice "' + a.suma + '"');
      chk('sin nada que aplicar', !/Aplica la que corresponda/.test(a.sub) && /Son informativas/.test(a.sub), 'invita a aplicar lo que no se puede: ' + a.sub);
      chk('el signo de menos', /−\$840 de menos en la app/.test(a.todo), 'el "−$840" sale sin decir de quien es la falta');
      chk('un cero no lleva signo', /Sin impacto/.test(a.todo), 'la fila sin impacto no lo dice');
      const b = pintar([interes, fila(-520), fila(-320), tasa]);
      cifras.repetida = b.suma;
      chk('repetida', !b.verde && /suman \$1\.680, \$840 más que la diferencia/.test(b.suma), 'la lista suma el doble y dice "' + b.suma + '"');
      const c = pintar([fila(-700)]);
      chk('incompleta', !c.verde && /explican \$700 de los \$840: faltan \$140/.test(c.suma), 'faltan 140 y dice "' + c.suma + '"');
      const d = pintar([fila(840)]);
      chk('al reves', !d.verde && /no explican los \$840/.test(d.suma), 'un impacto con el signo contrario dice "' + d.suma + '"');
      chk('el signo de mas', /\+\$840 de más en la app/.test(d.todo), 'el "+$840" sale sin explicar');
      const f = pintar([interes, fila(-300, { tipo: 'clasificacion_incorrecta', dentro_de_intereses: true })]);
      chk('lo que ya va en los intereses', f.verde && /−\$300 ya está en los intereses/.test(f.todo), 'suma otra vez lo que ya esta en los intereses: "' + f.suma + '"');
      const k = pintar([interes, fila(0, { tipo: 'tasa_plan_distinta', dentro_de_intereses: true, descripcion: 'El banco cobra "TIENDA" del 2029-10-24 a otra tasa.' })]);
      chk('sin impacto propio', k.verde && /Ya está en los intereses/.test(k.todo) && !/Sin impacto/.test(k.todo), 'una tasa distinta cuyo interes ya esta contado dice otra cosa');
      // El interes de una compra internacional lo cobra el extracto siguiente: no explica nada de este.
      const sig = pintar([interes, fila(0, { tipo: 'clasificacion_incorrecta', efecto_mes_siguiente: -700 })]);
      chk('lo que cobra el mes siguiente', sig.verde && /Afecta a abril/.test(sig.todo) && !/Ya está en los intereses/.test(sig.todo), 'un renglon que mueve el mes siguiente no lo dice');
      chk('fecha corta', /del 24 oct a otra tasa/.test(k.todo) && !/2029-10-24/.test(k.todo), 'la fecha sale como la guarda la base');
      // "Marcar como internacional" mas "Descartar" no caben en una linea: sin salto, el boton se monta sobre el impacto.
      chk('los botones no tapan el monto', /\.ia-dif \.acc \{[^}]*flex-flow: row-reverse wrap/.test(leer(path.join(raiz, 'public', 'index.html'))), 'los botones de la fila no saltan de linea');
      const g = pintar([interes, fila(0, { tipo: 'monto_erroneo', accion_sugerida: { operacion: 'editar_valor', parametros: { compra_id: 1, valor_cop: 5 } } })]);
      chk('con algo que aplicar', /Aplica la que corresponda/.test(g.sub), 'hay una accion y no lo dice: ' + g.sub);
      const h = pintar([fila(null, { impacto_pago_minimo: undefined })]);
      chk('renglon mudo', !h.verde && /Una no dice cuánto pesa/.test(h.suma), 'un renglon sin cifra queda en "' + h.suma + '"');
      chk('redondeo', pintar([fila(-839)]).verde, 'un peso de redondeo no es una diferencia');
      chk('demo', pintar([fila(-1)], { demo: true }).suma === '', 'el modo demo juzga cifras inventadas');
      chk('lista vacia', /no encontró nada que corregir/.test(pintar([]).sub), 'la lista vacia no lo dice');
      const j = pintar([Object.assign({}, interes, { detalle_ia: ['Quince dias de la cuota anterior.'] })]);
      chk('los intereses los cuenta una sola voz', !/Quince dias de la cuota anterior/.test(j.todo), 'debajo del renglon de la app sale otra cuenta de los intereses');
    } catch (e) { notas.push('FALLO dibujando el resultado: ' + e.message); }
    cifras.comprobaciones = ok + '/' + total;
    if (total < 19) notas.push('FALLO: solo corrieron ' + total + ' comprobaciones de 19');
    return resultado(notas.length === 0, cifras, notas);
  },
};

// ─── F39: la pildora de la version y la ventana "Novedades" ──────────────────
//
// POR QUE EXISTE: los textos se escriben a mano en cada version y nadie mas los mira, asi que lo que se
// olvida no se nota hasta que un usuario actualiza: una version sin novedades, un parrafo demasiado
// largo, un CHANGELOG.md que se quedo atras. Y la ventana tiene un trato distinto al resto de los
// dialogos (se cierra SOLO con el boton, sale sola una vez, no enseña versiones por venir) que un
// arreglo bienintencionado puede deshacer.
//   [A] los textos: la version que corre tiene los suyos, el orden y los limites
//   [B] CHANGELOG.md dice lo mismo
//   [C] la logica: por numero (1.10 despues de 1.9), sin versiones mas nuevas, una sola vez
//   [D] la ventana: un solo control, y el teclado
//   [E] la app: la pildora en todas las secciones y cuando se abre sola
//   [F] el CSS que evita que la cabecera se corte
const F39 = {
  id: 'F39',
  nombre: 'Novedades: textos y CHANGELOG.md al dia, pildora de la version y ventana que solo cierra el boton',
  medir(raiz) {
    const notas = [], cifras = {};
    let total = 0, ok = 0;
    const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
    const version = JSON.parse(leer(path.join(raiz, 'package.json'))).version;
    const { leerNovedades, textoChangelog } = require(path.join(raiz, 'verificacion', 'generar_changelog.js'));
    const mayor = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

    // ── [A] Los textos ──
    let cl = {};
    try { cl = leerNovedades(raiz); } catch (e) { return resultado(false, {}, ['FALLO leyendo changelog.js: ' + e.message]); }
    const versiones = Object.keys(cl);
    cifras.version = version; cifras.versiones = versiones.length;
    chk('A version', versiones[0] === version, 'la version que corre es la ' + version + ' y la primera con novedades es la ' + versiones[0] + ': escribelas en public/js/changelog.js');
    const desorden = versiones.filter((v, i) => !/^\d+\.\d+\.\d+$/.test(v) || (i > 0 && !mayor(versiones[i - 1], v)));
    chk('A orden', !desorden.length, 'fuera de orden (de la mas nueva a la primera, por numero): ' + desorden.slice(0, 5).join(', '));
    const malos = [];
    for (const v of versiones) {
      const secs = cl[v];
      if (!Array.isArray(secs) || !secs.length) { malos.push(v + ' no tiene secciones'); continue; }
      for (const s of secs) {
        if (!Array.isArray(s) || s.length < 2 || s.some(t => typeof t !== 'string' || !t.trim() || t !== t.trim())) { malos.push(v + ': una seccion no es [subtitulo, parrafo...]'); continue; }
        if (s[0].length > 32) malos.push(v + ': subtitulo de ' + s[0].length + ' caracteres "' + s[0] + '"');
        s.slice(1).forEach(p => { if (p.length > 300) malos.push(v + ': parrafo de ' + p.length + ' caracteres "' + p.slice(0, 40) + '..."'); });
        s.forEach(t => {
          if (/[!¡]|\p{Extended_Pictographic}/u.test(t)) malos.push(v + ': exclamacion o emoji en "' + t.slice(0, 40) + '"');
          const tec = /\b(backend|frontend|endpoint|modal|badge|refactor|schema|upsert|commit|bug|fix)\b/i.exec(t);
          if (tec) malos.push(v + ': tecnicismo "' + tec[0] + '"');
        });
      }
    }
    chk('A limites', !malos.length, malos.length + ' texto(s) fuera de las reglas: ' + malos.slice(0, 4).join(' | '));

    // ── [B] CHANGELOG.md: mismas versiones, mismo orden, mismos textos ──
    const rutaMd = path.join(raiz, 'CHANGELOG.md');
    const md = fs.existsSync(rutaMd) ? leer(rutaMd).replace(/\r\n/g, '\n') : '';
    const enMd = (md.match(/^## .+$/gm) || []).map(l => l.slice(3).trim());
    chk('B versiones', enMd.join() === versiones.join(), 'CHANGELOG.md lleva ' + enMd.length + ' versiones y la app ' + versiones.length + ' (o en otro orden): node verificacion/generar_changelog.js');
    chk('B textos', md === textoChangelog(cl), 'CHANGELOG.md no lleva los mismos textos que la ventana: node verificacion/generar_changelog.js');

    try {
      // ── [C] La logica ──
      const c = montarConEstado(raiz, []);
      const FALSO = { '1.11.0': [['Por venir', 'A medio escribir.']], '1.9.0': [['Nueve', 'Uno.', 'Dos.']], '1.2.0': [['Dos', 'Uno.']], '1.10.0': [['Diez', 'Uno.']] };
      const hist = c.historialDeNovedades('1.10.0', FALSO).map(v => v.version).join();
      cifras.historial = hist;
      chk('C orden', hist === '1.10.0,1.9.0,1.2.0', 'desde la 1.10.0 se ve ' + hist + ' (la 1.10 va antes que la 1.9 y la 1.11 no sale)');
      const toca = (v, vista) => c.novedadesAMostrar(v, vista, FALSO);
      chk('C una vez', toca('1.10.0', '1.9.0') === '1.10.0' && toca('1.10.0', null) === '1.10.0' && toca('1.10.0', '1.10.0') === null, 'sale tras actualizar y en el primer arranque, y no se repite');
      chk('C sin textos', toca('9.9.9', '1.9.0') === null && toca('', null) === null, 'sin textos o sin version no se abre');

      // ── [D] La ventana ──
      let cerradas = 0;
      const cerrar = () => { cerradas++; };
      const d = montarConEstado(raiz, []);
      const arbol = d.NovedadesModal({ desde: '1.10.0', changelogs: FALSO, onClose: cerrar });
      const conEventos = [];
      recorrerArbol(arbol, n => { if (Object.keys(n.props).some(k => /^on[A-Z]/.test(k))) conEventos.push(n); });
      chk('D solo el boton', conEventos.length === 1 && conEventos[0].props.className === 'nv-x' && conEventos[0].props.onClick === cerrar && Object.keys(conEventos[0].props).filter(k => /^on[A-Z]/.test(k)).length === 1,
        'solo el boton de cerrar puede reaccionar a un clic; hay ' + conEventos.length + ' nodos con eventos (' + conEventos.map(n => n.props.className).join(', ') + ')');
      const dib = { botones: 0, svg: 0, h3: [], h4: [], p: 0 };
      recorrerArbol(arbol, n => { if (n.type === 'button') dib.botones++; if (n.type === 'svg' || typeof n.type === 'function') dib.svg++; if (n.type === 'h3') dib.h3.push(textoDe(n).trim()); if (n.type === 'h4') dib.h4.push(textoDe(n).trim()); if (n.type === 'p') dib.p++; });
      chk('D contenido', dib.h3.join() === '1.10.0,1.9.0,1.2.0' && dib.h4.join() === 'Diez,Nueve,Dos' && dib.p === 4, 'versiones ' + dib.h3.join() + ', subtitulos ' + dib.h4.join() + ', ' + dib.p + ' parrafos');
      chk('D sobria', dib.botones === 1 && dib.svg === 1, 'un solo boton y ningun icono aparte del suyo: ' + dib.botones + ' botones, ' + dib.svg + ' iconos');
      const dialogo = buscarNodo(arbol, n => n.props.role === 'dialog');
      chk('D accesible', !!dialogo && dialogo.props['aria-modal'] === true && dialogo.props['aria-labelledby'] === 'nv-titulo', 'el dialogo no se anuncia como tal');
      // El teclado: el efecto corre contra un documento de mentira que sabe quien tiene el foco.
      const doc = d.document, oyentes = [];
      const foco = (nombre) => { const x = { nombre, focus: () => { doc.activeElement = x; } }; return x; };
      const pildora = foco('pildora');
      d.__refs[0].current = foco('texto'); d.__refs[1].current = foco('boton');
      doc.body = {}; doc.activeElement = pildora; doc.contains = () => true;
      doc.addEventListener = (tipo, fn, captura) => oyentes.push({ tipo, fn, captura });
      doc.removeEventListener = (tipo, fn) => { const i = oyentes.findIndex(o => o.fn === fn); if (i !== -1) oyentes.splice(i, 1); };
      const limpiar = d.__efectos[0].fn();
      chk('D foco al abrir', doc.activeElement.nombre === 'texto', 'al abrir, el foco debe quedar en el texto para que las flechas lo desplacen; quedo en ' + doc.activeElement.nombre);
      const teclear = (key) => { const ev = { key, parado: false, evitado: false, stopPropagation() { this.parado = true; }, preventDefault() { this.evitado = true; } }; oyentes.filter(o => o.tipo === 'keydown' && o.captura === true).forEach(o => o.fn(ev)); return ev; };
      const esc = teclear('Escape');
      chk('D Esc', cerradas === 0 && esc.parado, 'Esc no la cierra ni llega a lo que hay detras (cierres: ' + cerradas + ', frenado: ' + esc.parado + ')');
      const recorrido = [1, 2].map(() => { const ev = teclear('Tab'); return doc.activeElement.nombre + (ev.evitado ? '' : ' (sin frenar)'); }).join();
      chk('D Tab', recorrido === 'boton,texto', 'Tab alterna entre el boton y el texto: ' + recorrido);
      const flecha = teclear('ArrowDown');
      chk('D flechas', !flecha.evitado && !flecha.parado, 'las flechas deben seguir desplazando el texto');
      limpiar();
      chk('D foco al cerrar', doc.activeElement === pildora && oyentes.length === 0, 'al cerrar, el foco vuelve a donde estaba y no queda ningun oyente (' + oyentes.length + ')');

      // ── [E] La app ──
      const sonda = montarConEstado(raiz, []);
      const sinVersion = sonda.App();
      const h = sonda.__hooks;
      let iNov = -1, iBc = -1;
      for (let i = 0; i < h.length - 3; i++) if (iNov < 0 && h[i] === null && h[i + 1] === false && h[i + 2] === null && h[i + 3] === '') iNov = i + 2;
      for (let i = 0; i < h.length - 2; i++) if (iBc < 0 && Array.isArray(h[i]) && !h[i].length && h[i + 1] && typeof h[i + 1] === 'object' && !Array.isArray(h[i + 1]) && !Object.keys(h[i + 1]).length && h[i + 2] === false) iBc = i;
      const fin = h.slice(-3);
      if (iNov < 0 || iBc < 0 || fin.join() !== 'false,false,false') { notas.push('FALLO de sanidad [E]: cambiaron las ranuras de App (novedades, pendientes de Bancolombia o los tres avisos de "la app ya cargo")'); }
      else {
        const deApp = (n) => typeof n.type === 'function' && n.type.name === 'NovedadesModal';
        const pildoras = (a) => { const l = []; recorrerArbol(a, n => { if (n.type === 'button' && /\bcab-version\b/.test(n.props.className || '')) l.push(n); }); return l; };
        chk('E sin version', !pildoras(sinVersion).length, 'sin version conocida no se inventa una');
        const montar = (o) => {
          const s = []; s[iNov] = o.abierta || null; s[iNov + 1] = o.version === undefined ? '9.9.9' : o.version; s[0] = o.vista || 'dashboard';
          if (o.pendientes) s[iBc] = [{ id: 1, nombre: 'TJ F39', banco: 'Bancolombia', color: '#123456' }];
          s[iNov - 1] = o.reinicio || false;
          (o.listos || [true, true, true]).forEach((v, i) => { s[h.length - 3 + i] = v; });
          const ctx = montarConEstado(raiz, s);
          ctx.window.location = { search: o.buscar || '' };
          if (o.vio) ctx.localStorage.setItem('control-tc.ultima-version-vista', o.vio);
          return { ctx, arbol: ctx.App() };
        };
        const sinPildora = ['dashboard', 'compras', 'card', 'calculadora', 'historial', 'ia', 'config'].filter(v => {
          const a = montar({ vista: v }).arbol, l = pildoras(a);
          const acc = nodosConClase(a, 'header-actions')[0];
          const hijos = acc ? [].concat.apply([], acc.hijos).filter(Boolean).map(n => n.props.className) : [];
          return !(l.length === 1 && textoDe(l[0]).trim() === 'v9.9.9' && hijos.indexOf('cab-version') === hijos.indexOf('theme-switch') - 1 && hijos.indexOf('cab-version') !== -1);
        });
        chk('E pildora', !sinPildora.length, 'falta, sobra o no va justo antes del tema en: ' + sinPildora.join(', '));
        const m = montar({});
        pildoras(m.arbol)[0].props.onClick();
        const ult = m.ctx.__setState.filter(x => x.ranura === iNov).pop();
        chk('E clic', !!ult && ult.valor === '9.9.9', 'la pildora debe abrir la ventana desde la version que corre');
        const ab = montar({ abierta: '9.9.9' });
        const vent = []; recorrerArbol(ab.arbol, n => { if (deApp(n)) vent.push(n); });
        chk('E una ventana', vent.length === 1 && vent[0].props.desde === '9.9.9' && Object.keys(vent[0].props.changelogs || {}).length === versiones.length, 'debe haber una sola ventana de novedades, con todos los textos');
        if (vent[0]) { vent[0].props.onClose(); const z = ab.ctx.__setState.filter(x => x.ranura === iNov).pop(); chk('E cerrar', !!z && z.valor === null, 'cerrar la ventana debe cerrarla'); }
        // Cuando sale sola: el efecto que depende de "la app ya cargo".
        const arrancar = (o) => {
          const x = montar(Object.assign({ version }, o));
          const efs = x.ctx.__efectos.filter(f => f.deps && f.deps.length === 1 && typeof f.deps[0] === 'boolean');
          if (efs.length !== 1) throw new Error('se esperaba un solo efecto atado a "la app ya cargo" y hay ' + efs.length);
          efs[0].fn();
          const s = x.ctx.__setState.filter(z => z.ranura === iNov).pop();
          return (s ? s.valor : 'no') + '/' + (x.ctx.localStorage.getItem('control-tc.ultima-version-vista') || '-');
        };
        const casos = {
          'primer arranque': [arrancar({}), version + '/' + version],
          'tras actualizar': [arrancar({ vio: '1.0.0' }), version + '/' + version],
          'al reabrir': [arrancar({ vio: version }), 'no/' + version],
          'con ?novedades': [arrancar({ vio: version, buscar: '?novedades' }), version + '/' + version],
          'Bancolombia por configurar': [arrancar({ pendientes: true }), 'no/-'],
          'reinicio pendiente': [arrancar({ reinicio: { motivo: 'mover' } }), 'no/-'],
          'tarjetas o avisos sin cargar': [arrancar({ listos: [true, false, true] }), 'no/-'],
          'configuracion sin responder': [arrancar({ listos: [true, true, false] }), 'no/-'],
        };
        Object.keys(casos).forEach(k => chk('E ' + k, casos[k][0] === casos[k][1], 'esperado ' + casos[k][1] + ', dio ' + casos[k][0] + ' (abre/version guardada)'));
      }
      // La version nunca se escribe a mano en la app.
      const aMano = [];
      fs.readdirSync(path.join(raiz, 'public', 'js')).filter(f => f.endsWith('.js') && f !== 'changelog.js').forEach(f => {
        leer(path.join(raiz, 'public', 'js', f)).split('\n').forEach((l, i) => { if (/['"`]v?\d+\.\d+\.\d+['"`]/.test(l.replace(/\/\/.*$/, ''))) aMano.push(f + ':' + (i + 1)); });
      });
      chk('E a mano', !aMano.length, 'version escrita a mano en ' + aMano.join(', '));
    } catch (e) { notas.push('FALLO dibujando: ' + e.message); }

    // ── [F] Lo que un arbol no ve ──
    const css = leer(INDEX(raiz)).replace(/\r\n/g, '\n');
    const regla = (sel) => { const m = new RegExp('^' + sel.replace(/[.]/g, '\\.') + ' \\{([^}]*)\\}', 'm').exec(css); return m ? m[1] : ''; };
    chk('F fecha', /white-space: nowrap/.test(regla('.header-sub')) && /text-overflow: ellipsis/.test(regla('.header-sub')) && /overflow: hidden/.test(regla('.header-sub')), 'cuando falta sitio se acorta la fecha de la cabecera');
    chk('F pildora', /flex: none/.test(regla('.cab-version')) && /white-space: nowrap/.test(regla('.cab-version')), 'la pildora no se encoge ni se parte');
    chk('F quietos', /overflow: hidden/.test(regla('.nv')) && /overflow-y: auto/.test(regla('.nv-cuerpo')) && /flex-shrink: 0/.test(regla('.nv-cab')), 'solo se desplaza el texto');

    cifras.comprobaciones = ok + '/' + total;
    if (total < 34) notas.push('FALLO: solo corrieron ' + total + ' comprobaciones de 34');
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'un clic fuera cierra la ventana de novedades',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'novedades.js'), s = leer(p), a = "e('div', { className: 'nv-fondo' },";
    if (s.split(a).length !== 2) throw new Error('aguja no unica: ' + a);
    fs.writeFileSync(p, s.replace(a, "e('div', { className: 'nv-fondo', onClick: onClose },"), 'utf8');
  },
};

// ─── F40: las ventanas solo las cierran sus botones ──────────────────────────
//
// POR QUE EXISTE: regla del director (31-dic-2026): ninguna ventana se cierra con un clic fuera ni con
// Esc. El modal base ya lo cumplia, pero ConfirmDialog no: un clic fuera respondia "no" a la pregunta, y
// tambien soltar el raton fuera despues de seleccionar el monto de un reverso. Como cada capa nueva puede
// traer su propio cierre, no basta con mirar las de hoy:
//   [A] dibuja las ventanas y exige que solo sus botones y campos reaccionen
//   [B] toda capa que tape la pantalla esta en la lista, y su etiqueta no lleva eventos
//   [C] nadie escucha Esc ni clics en el documento, ni usa <dialog> (que se cierra solo con Esc)
//   [D] el teclado no sale de la ventana: el foco entra al abrirla, Tab da la vuelta y al cerrar regresa
const F40 = {
  id: 'F40',
  nombre: 'Ninguna ventana se cierra con un clic fuera ni con Esc: solo con sus botones',
  medir(raiz) {
    const notas = [], cifras = {};
    let total = 0, ok = 0;
    const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
    const eventos = n => Object.keys(n.props || {}).filter(k => /^on[A-Z]/.test(k) && typeof n.props[k] === 'function');
    const CONTROL = /^(button|input|select|textarea)$/;
    const CAPAS = ['modal-overlay', 'av-reinicio', 'nv-fondo'];
    const clases = n => String((n.props && n.props.className) || '').split(/\s+/);
    // De la capa hacia dentro: ningun nodo que no sea un control puede llevar un evento.
    const revisar = (nombre, arbol, clase) => {
      const capa = arbol && buscarNodo(arbol, n => clases(n).indexOf(clase) !== -1);
      if (!capa) { chk(nombre, false, 'no se dibujo la ventana (sanidad)'); return null; }
      const malos = [];
      recorrerArbol(capa, n => { if (typeof n.type === 'string' && !CONTROL.test(n.type) && eventos(n).length) malos.push((n.props.className || n.type) + ' ' + eventos(n).join('/')); });
      chk(nombre, !malos.length, 'reacciona fuera de sus botones: ' + malos.slice(0, 3).join(', '));
      // La de Novedades trae su propio cuidado del foco (F39); las demas usan la pieza comun ([D]).
      if (clase !== 'nv-fondo') chk(nombre + ': foco', capa.hijos.some(h => h && typeof h.type === 'function' && h.type.name === 'FocoEnVentana'), 'la capa no lleva FocoEnVentana: el teclado podria salirse de la ventana');
      return capa;
    };

    // ── [A] Las ventanas, dibujadas ──
    try {
      let cierres = 0;
      const cerrar = () => { cierres++; };
      const base = montarConEstado(raiz, []).Modal({ show: true, onClose: cerrar, title: 'VENTANA F40', children: 'x' });
      const capaB = revisar('A modal base', base, 'modal-overlay');
      const x = capaB && buscarNodo(capaB, n => n.type === 'button' && clases(n).indexOf('modal-close-btn') !== -1);
      chk('A la X', !!x && x.props.onClick === cerrar, 'la X del modal base debe cerrarlo');

      const FORMAS = {
        borrar: { title: 'F40', confirmText: 'Eliminar' },
        decidir: { title: 'F40', danger: false, cancelText: 'Dejarlo' },
        monto: { title: 'F40', campo: { etiqueta: 'Monto', valor: 1000, max: 1000 } },
        aviso: { mode: 'info', title: 'F40' },
      };
      Object.keys(FORMAS).forEach(k => {
        const dadas = [];
        const c = montarConEstado(raiz, [{ message: 'MENSAJE F40', resolve: v => dadas.push(v), opts: FORMAS[k] }, '1000']);
        const capa = revisar('A pregunta: ' + k, c.ConfirmDialog(), 'modal-overlay');
        if (!capa) return;
        const bs = []; recorrerArbol(capa, n => { if (n.type === 'button') bs.push(n); });
        bs.forEach(b => b.props.onClick());
        const esperadas = k === 'aviso' ? 2 : 3;
        chk('A responde: ' + k, bs.length === esperadas && dadas.length === esperadas, 'cada boton debe responder: ' + bs.length + ' botones, ' + dadas.length + ' respuestas de ' + esperadas);
      });
      revisar('A novedades', montarConEstado(raiz, []).NovedadesModal({ desde: '1.0.0', changelogs: { '1.0.0': [['Uno', 'Dos.']] }, onClose: cerrar }), 'nv-fondo');

      // Las dos de la raiz: Bancolombia por configurar y reinicio pendiente.
      const sonda = montarConEstado(raiz, []); sonda.App();
      const h = sonda.__hooks;
      let iBc = -1, iUpd = -1;
      for (let i = 0; i < h.length - 2; i++) if (iBc < 0 && Array.isArray(h[i]) && !h[i].length && h[i + 1] && typeof h[i + 1] === 'object' && !Array.isArray(h[i + 1]) && !Object.keys(h[i + 1]).length && h[i + 2] === false) iBc = i;
      for (let i = 0; i < h.length - 3; i++) if (iUpd < 0 && h[i] === null && h[i + 1] === false && h[i + 2] === null && h[i + 3] === '') iUpd = i;
      if (iBc < 0 || iUpd < 0) notas.push('FALLO de sanidad [A]: cambiaron las ranuras de App (pendientes de Bancolombia o reinicio)');
      else {
        const s = []; s[iBc] = [{ id: 1, nombre: 'TJ F40', banco: 'Bancolombia', franquicia: 'Visa', color: '#123456' }]; s[iBc + 1] = {};
        const capaBc = revisar('A Bancolombia', montarConEstado(raiz, s).App(), 'av-bloqueo');
        chk('A Bancolombia sin X', !!capaBc && !buscarNodo(capaBc, n => clases(n).indexOf('modal-close-btn') !== -1), 'es obligatoria: no lleva X');
        const r = []; r[iUpd + 1] = { motivo: 'mover', ruta: 'X:\\F40\\data.db' };
        revisar('A reinicio', montarConEstado(raiz, r).App(), 'av-reinicio');
      }
    } catch (e) { notas.push('FALLO dibujando: ' + e.message); }

    // ── [B] Las capas que tapan la pantalla ──
    const css = leer(INDEX(raiz)).replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
    const enCss = [];
    css.replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, cuerpo) => { if (/position:\s*fixed/.test(cuerpo) && /inset:\s*0|top:\s*0[^;]*;[^}]*bottom:\s*0/.test(cuerpo)) enCss.push(sel.trim().split('\n').pop().trim().replace(/^\./, '')); return ''; });
    const nuevas = enCss.filter(c => CAPAS.indexOf(c) === -1);
    chk('B capas', !nuevas.length && CAPAS.every(c => enCss.indexOf(c) !== -1), 'las capas de pantalla completa cambiaron (' + enCss.join(', ') + '): agrega la nueva a CAPAS y dibujala en [A]');
    const archivos = fs.readdirSync(path.join(raiz, 'public', 'js')).filter(f => f.endsWith('.js') && f !== 'changelog.js');
    const conEvento = [], enLinea = [], oyentes = [], esc = [], nativo = [];
    let etiquetas = 0, ventanas = 0;
    archivos.forEach(f => {
      const src = leer(path.join(raiz, 'public', 'js', f)).replace(/\r\n/g, '\n').replace(/^\s*\/\/.*$/gm, '');
      const linea = i => f + ':' + src.slice(0, i).split('\n').length;
      let m;
      const re = new RegExp("className:\\s*['\"](?:[^'\"]*\\s)?(?:" + CAPAS.join('|') + ")(?=[\\s'\"])", 'g');
      while ((m = re.exec(src))) {
        etiquetas++;
        // Las propiedades de ese elemento: desde su llave de apertura hasta la que la cierra.
        let a = src.lastIndexOf('{', m.index), prof = 0, b = a;
        for (; b < src.length; b++) { if (src[b] === '{') prof++; else if (src[b] === '}' && --prof === 0) break; }
        if (/\bon[A-Z]\w*\s*:/.test(src.slice(a, b))) conEvento.push(linea(m.index));
      }
      ventanas += (src.match(/\be\(Modal,/g) || []).length;
      const r1 = /position:\s*['"]fixed['"]/g; while ((m = r1.exec(src))) enLinea.push(linea(m.index));
      const r2 = /\b(?:document|window|document\.body)\.addEventListener\(\s*['"](\w+)['"]|\b(?:document|window)\.on(\w+)\s*=/g;
      while ((m = r2.exec(src))) { const t = m[1] || m[2]; if (/^(key|click|dblclick|mouse|pointer|touch|focus|blur)/.test(t) && f !== 'novedades.js') oyentes.push(linea(m.index) + ' ' + t + src.slice(m.index).slice(0, 60).replace(/^[^,]*/, '').split('\n')[0]); }
      const r3 = /['"]Esc(?:ape)?['"]|keyCode\s*===?\s*27/g; while ((m = r3.exec(src))) if (f !== 'novedades.js') esc.push(linea(m.index));
      const r4 = /\be\(\s*['"]dialog['"]|\.showModal\(|\bpopover\s*:/g; while ((m = r4.exec(src))) nativo.push(linea(m.index));
    });
    cifras.capas = etiquetas; cifras.ventanas = ventanas;
    chk('B sin eventos', !conEvento.length && etiquetas >= 5, etiquetas + ' capas en el codigo; con eventos: ' + conEvento.join(', '));
    chk('B en linea', !enLinea.length, 'una capa fija escrita en linea se escapa de esta vigilancia: ' + enLinea.join(', '));
    chk('B modal base', ventanas >= 15, 'se esperaban al menos 15 ventanas sobre el modal base y hay ' + ventanas);

    // ── [C] Esc y clics en todo el documento ──
    chk('C Esc', !esc.length, 'codigo que reacciona a Esc: ' + esc.join(', '));
    // El unico permitido es el de FocoEnVentana, que [D] prueba tecla por tecla.
    const ajenos = oyentes.filter(o => !/^ui\.js:\d+ keydown, tecla, true\);$/.test(o));
    chk('C oyentes', !ajenos.length && oyentes.length === 1, 'un oyente global puede cerrar la ventana sin tocarla (' + oyentes.length + '): ' + ajenos.join(' | '));
    chk('C dialog', !nativo.length, '<dialog> y popover se cierran solos con Esc: ' + nativo.join(', '));

    // ── [D] El teclado tampoco saca de la ventana: FocoEnVentana, con un documento de mentira ──
    // Hasta aqui se sabe que ninguna capa se cierra; pero con el foco DETRAS, Mayus+Tab llegaba a las
    // pestañas de la tarjeta y Enter las cambiaba: la ventana desaparecia sin tocar sus botones.
    try {
      const c = montarConEstado(raiz, []), doc = c.document;
      const oy = [];
      doc.addEventListener = (tipo, fn, captura) => oy.push({ tipo, fn, captura });
      doc.removeEventListener = (tipo, fn) => { const i = oy.findIndex(o => o.fn === fn); if (i !== -1) oy.splice(i, 1); };
      const nodo = (nombre, extra) => Object.assign({ nombre, tabIndex: 0, disabled: false, checkVisibility: () => true, focus() { doc.activeElement = this; } }, extra || {});
      // Una ventana: [X] [oculto] [campo] [apagado] [Guardar]. Las paradas buenas son tres.
      const ventana = nombre => {
        const v = { nombre, caja: nodo(nombre + ':caja', { tabIndex: -1 }), hijos: [nodo(nombre + ':x'), nodo(nombre + ':oculto', { checkVisibility: () => false }), nodo(nombre + ':campo'), nodo(nombre + ':apagado', { disabled: true }), nodo(nombre + ':guardar')] };
        v.contains = n => n === v.caja || v.hijos.indexOf(n) !== -1; v.querySelector = () => v.caja; v.querySelectorAll = () => v.hijos;
        return v;
      };
      const cuerpo = nodo('pagina'), abridor = nodo('abridor'), A = ventana('A'), B = ventana('B');
      let abiertas = [], reinicio = null;
      doc.body = cuerpo;
      doc.querySelectorAll = () => abiertas;
      doc.querySelector = () => reinicio;
      doc.contains = n => n === abridor || abiertas.concat(reinicio || []).some(v => v.contains(n));
      const montar = capa => { const r = c.__refs.length, f = c.__efectos.length; const arbol = c.FocoEnVentana(); c.__refs[r].current = { parentNode: capa }; chk('D ancla', arbol && arbol.props.hidden === true && arbol.props.ref === c.__refs[r], 'no debe dibujar nada visible'); return c.__efectos[f].fn(); };
      const pulsar = (key, shiftKey) => { const ev = { key, shiftKey: !!shiftKey, evitado: false, frenado: false, preventDefault() { this.evitado = true; }, stopPropagation() { this.frenado = true; } }; oy.slice().forEach(o => { if (o.tipo === 'keydown') o.fn(ev); }); return ev; };
      const en = () => doc.activeElement && doc.activeElement.nombre;
      const desde = (n, key, mayus) => { doc.activeElement = n; const ev = pulsar(key, mayus); return en() + (ev.evitado ? '!' : ''); };

      doc.activeElement = abridor; abiertas = [A];
      const cerrarA = montar(A);
      chk('D al abrir', en() === 'A:caja', 'el foco debe pasar a la ventana (y no a un boton, que quedaria listo para el Enter): ' + en());
      chk('D captura', oy.length === 1 && oy[0].captura === true, 'un oyente por ventana y en captura: ' + oy.length);
      const vuelta = [desde(A.hijos[4], 'Tab'), desde(A.hijos[0], 'Tab', true), desde(abridor, 'Tab'), desde(abridor, 'Tab', true), desde(A.caja, 'Tab'), desde(A.caja, 'Tab', true)].join();
      chk('D vuelta', vuelta === 'A:x!,A:guardar!,A:x!,A:guardar!,A:x!,A:guardar!', 'en los extremos, o con el foco fuera, vuelve a la ventana: ' + vuelta);
      const medio = [desde(A.hijos[2], 'Tab'), desde(A.hijos[2], 'Tab', true), desde(A.hijos[4], 'Tab', true)].join();
      chk('D en medio', medio === 'A:campo,A:campo,A:guardar', 'en medio manda el orden normal del navegador: ' + medio);
      // Desde el ultimo boton, que es donde un descuido frenaria el Enter de "Guardar".
      const otras = ['Escape', 'Enter', ' ', 'a'].map(k => desde(A.hijos[4], k)).join();
      chk('D otras teclas', otras === 'A:guardar,A:guardar,A:guardar,A:guardar', 'solo le incumbe el Tab: ' + otras);

      // Una pregunta encima: manda ella; la de abajo no compite y al cerrarse recupera su foco.
      doc.activeElement = A.hijos[4]; abiertas = [A, B];
      const cerrarB = montar(B);
      chk('D encima', en() === 'B:caja' && desde(B.hijos[4], 'Tab') === 'B:x!' && desde(abridor, 'Tab') === 'B:x!', 'con dos ventanas manda la de arriba: ' + en());
      doc.activeElement = B.hijos[4]; abiertas = [A]; cerrarB();
      chk('D vuelve a la de abajo', en() === 'A:guardar' && oy.length === 1, 'al cerrar la pregunta, el foco vuelve al boton que la abrio: ' + en());
      // Si se cierra la de ABAJO y queda otra abierta, el foco no puede irse a la pagina.
      abiertas = [A, B]; doc.activeElement = cuerpo; const cerrarB2 = montar(B);
      doc.activeElement = cuerpo; abiertas = [B]; cerrarA();
      chk('D no va a la pagina', en() === 'B:caja', 'queda una ventana abierta y el foco se fue a: ' + en());
      doc.activeElement = B.hijos[0]; abiertas = []; cerrarB2();
      // Y al cerrar la ultima, al boton que la abrio.
      doc.activeElement = abridor; abiertas = [A]; const cerrarA2 = montar(A); doc.activeElement = A.hijos[0]; abiertas = []; cerrarA2();
      chk('D al cerrar', en() === 'abridor' && oy.length === 0, 'el foco vuelve a quien la abrio y no quedan oyentes (' + oy.length + '): ' + en());
      // El reinicio pendiente tapa a todas.
      reinicio = ventana('R'); abiertas = [A]; doc.activeElement = cuerpo; montar(reinicio); montar(A);
      chk('D reinicio', en() === 'R:caja' && desde(cuerpo, 'Tab') === 'R:x!', 'el reinicio queda encima de cualquier ventana: ' + en());
    } catch (e) { notas.push('FALLO probando el foco: ' + e.message); }

    // La pregunta se dibuja DESPUES que cualquier otra ventana: con el mismo z-index, si no, queda tapada.
    const app = leer(path.join(raiz, 'public', 'js', 'app.js')).replace(/\r\n/g, '\n');
    const raizApp = app.slice(app.indexOf('\nfunction App('));
    const iPreg = raizApp.lastIndexOf('e(ConfirmDialog)'), ultima = Math.max(raizApp.lastIndexOf('e(Modal,'), raizApp.lastIndexOf("'modal-overlay"));
    chk('D pregunta encima', iPreg > 0 && ultima > 0 && iPreg > ultima, 'ConfirmDialog debe ir despues de todas las ventanas de App');

    cifras.comprobaciones = ok + '/' + total;
    if (total < 45) notas.push('FALLO: solo corrieron ' + total + ' comprobaciones de 45');
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'un clic fuera de una pregunta la responde con "no" (el defecto que habia hasta la v7.1.4)',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'avisos.js'), s = leer(p), a = "return e('div', { className: 'modal-overlay' },";
    if (s.split(a).length !== 2) throw new Error('aguja no unica: ' + a);
    fs.writeFileSync(p, s.replace(a, "return e('div', { className: 'modal-overlay', onClick: (ev) => { if (ev.target === ev.currentTarget && !isInfo) respond(false); } },"), 'utf8');
  },
};

// ─── F41: al arrancar, la sincronizacion corre UNA vez ──────────────────────
// POR QUE EXISTE: el registro de arranque mostraba "[Sync] Ejecutando sincronizacion de datos..." dos veces.
// El backend la corre al abrir la base (initDb) y la pantalla la pedia de nuevo al cargar: el mismo trabajo dos
// veces, y la segunda escribiendo mientras la app ya esta leyendo.
//   [A] abrir la app sobre una copia la corre exactamente una vez
//   [B] cargar la pantalla no escribe nada: ningun efecto de App hace una peticion que no sea de lectura
const F41 = {
  id: 'F41',
  nombre: 'Arranque: la sincronizacion de datos corre una sola vez',
  async medir(raiz) {
    const notas = [], cifras = {};
    const original = console.log;
    let corridas = 0;
    console.log = function () { if (/^\[Sync\] Ejecutando/.test(String(arguments[0]))) corridas++; };
    try { await conApp(raiz, 'F41', async () => {}); } finally { console.log = original; }
    cifras.al_abrir = corridas;
    if (corridas !== 1) notas.push('FALLO [A]: al abrir la base la sincronizacion corrio ' + corridas + ' veces');

    const pedidas = [];
    const respuesta = { ok: true, status: 200, json: async () => ({}) };
    const ctx = montarConEstado(raiz, [], { fetch: (url, o) => { pedidas.push(((o && o.method) || 'GET').toUpperCase() + ' ' + String(url).replace(/^.*\/api/, '/api')); return Promise.resolve(respuesta); } });
    ctx.App();
    ctx.__efectos.forEach(f => { try { const r = f.fn(); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) {} });
    await new Promise(r => setTimeout(r, 20));
    cifras.peticiones = pedidas.length;
    if (!pedidas.some(p => p === 'GET /api/tarjetas')) notas.push('FALLO de sanidad [B]: no se vio la carga de las tarjetas (' + pedidas.join(', ') + ')');
    const escriben = pedidas.filter(p => !/^GET /.test(p));
    if (escriben.length) notas.push('FALLO [B]: al cargar, la pantalla pide ' + escriben.join(', '));
    return resultado(notas.length === 0, cifras, notas);
  },
  defecto: 'la pantalla vuelve a pedir la sincronizacion al cargar',
  mutar(raiz) {
    const p = path.join(raiz, 'public', 'js', 'app.js'), s = leer(p), a = '  useEffect(() => { loadTarjetas(); }, [loadTarjetas]);';
    if (s.split(a).length !== 2) throw new Error('aguja no unica: ' + a);
    fs.writeFileSync(p, s.replace(a, a + " useEffect(() => { api('/sync', { method: 'POST' }); }, []);"), 'utf8');
  },
};

module.exports = [F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11, F12, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22, F23, F24, F25, F26, F27, F28, F29, F30, F31, F32, F33, F34, F35, F36, F37, F38, F39, F40, F41];
module.exports.medirSimbolos = medirSimbolos;
module.exports.cargarFrontend = cargarFrontend;
module.exports.piezasEnOrden = piezasEnOrden;
module.exports.ayudas = { montarConEstado, buscarNodo, textoDe };      // las comparte reprogramadas.js
module.exports.RUTA_SIMBOLOS = RUTA_SIMBOLOS;
