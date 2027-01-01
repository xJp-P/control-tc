'use strict';
// verificacion/detectores/rappicard.js — R26 a R28 (v7.2.0): la conciliacion de la RappiCard
//
// POR QUE EXISTEN: en dic-2026 RappiCard rediseño su extracto y el lector dejo de sacar hasta el minimo. Al
// revisarlo contra 15 extractos seguidos aparecio algo peor: las COMPRAS no se habian leido nunca, en ningun
// diseño, y nadie lo sabia porque la conciliacion seguia "funcionando" solo con la IA. Un lector que devuelve
// una lista vacia no da error: por eso hace falta un detector que cuente lo que lee.
//   R26  el lector entiende los dos diseños: cada compra, su nombre partido, los pagos, las fechas y las cifras.
//   R27  cada compra a cuotas se compara con lo impreso (tasa, interes y saldo), sin mirar el "N de M".
//   R28  con una IA que se equivoca, un pago nunca acaba en "Crear compra" y una numeracion reiniciada nunca en
//        "Reprogramar cuotas"; y las fechas del extracto salen del papel.
//
// Los textos son inventados (mismos renglones que entrega services/pdfExtract.js, cifras y comercios de mentira).
const path = require('path');
const fs = require('fs');
const { resultado, leer, conApp } = require('../lib');
const { FECHA_CONGELADA } = require('../linea_base');

const CICLO = '2029-03';
const DISENO_VIEJO = [
  'Extracto de tarjeta de crédito', 'Pago mínimo', 'Cupo utilizado $', '130.144,74', '$ Fecha de pago', '500.000,00 Periodo facturado',
  'Pago alternativo*', 'Desde 20 feb 2029 02 abr 2029', '$', '39.043,42', 'Hasta 20 mar 2029 * Puedes hacer este pago desde tu aplicación de Rappi',
  'Saldo pendiente de pago mínimo $0.00', '+ Capital facturado consumos del mes $126.300,00', '+ Intereses corrientes $3.844,74', '+ Intereses corrientes del mes $3.844,74',
  '- Pagos (incluye abonos y cancelaciones) $-88.000,00', 'Pago total $500.000,00', 'Pago mínimo $130.144,74',
  'Detalle de transacciones: TITULAR DE PRUEBA (Titular)', 'Capital', 'Valor Tasa Tasa', 'Tarjeta Fecha Descripción facturado Cuotas pendiente', 'transacción M.V E.A', 'del periodo por facturar',
  'COMERCIO FIJO', 'Virtual 2028-12-05 $240.000,00 $40.000,00 4 de 6 $80.000,00 1,8334% 24,36%', 'DE PRUEBA',
  'Virtual 2029-01-25 RAPPI $90.000,00 $30.000,00 2 de 3 $30.000,00 2,1000% 28,32%',
  '- 2029-02-28 PAGOS RAPPIPAY APP $-88.000,00 N/A N/A N/A 0% 0,00%',
  'Juego*Fantasma-', 'Virtual 2029-03-01 $14.230,00 $0,00 N/A $0,00 0,0000% 0,00%', 'Verde',
  'Virtual 2029-03-05 DLO*RAPPI $23.180,00 $23.180,00 1 de 1 $0,00 0,0000% 0,00%',
  'Fisica 2029-03-09 TIENDA DEL BARRIO 159 $33.120,00 $33.120,00 1 de 1 $0,00 0,0000% 0,00%',
  '- 2029-03-12 LIBRERIA CENTRAL $-12.000,00 N/A N/A N/A 0% 0,00%',
  'Gastos de cobranza', 'de 11 a 30 días Saldo en mora 1,30%*',
].join('\n');
// o: { interesFijo, saldoFijo, tasaRappi, eaRappi, interesRappi, extra }
const disenoNuevo = (o) => {
  const x = Object.assign({ interesFijo: '2.126,74', saldoFijo: '80.000,00', tasaRappi: '2,10', eaRappi: '28,32', interesRappi: '1.218,00', extra: [] }, o || {});
  return ['Producto emitido por un banco Extracto de tarjeta de crédito', 'Periodo de Tu cupo Estado: Activo', 'facturación', 'Paga antes del 20 feb 2029 Utilizado Total',
    '02 abr 2029 20 mar 2029 $500.000,00 $3.000.000', 'Opciones de pago', 'Pago alternativo* Pago mínimo Pago deuda total', '$39.043,42 $130.144,74 $500.000,00',
    'Capital facturado del periodo +$126.300,00 Consumos del periodo $56.300,00', 'Intereses generados en el periodo* +$3.844,74 Intereses corrientes $3.844,74',
    'Saldo pendiente de pago mínimo +$0,00 Saldo periodo anterior $527.855,26', 'Abonos (abono a la deuda y excedentes del pago mínimo) -$88.000,00', 'Transacciones',
    'Algo que debes saber antes de continuar', 'Titular de Prueba (Titular)', 'Fecha Descripción Valor Capital Cuotas Capital Tasa Intereses',
    '2028-12-05 COMERCIO FIJO $240.000,00 $40.000,00 4 de 6 $' + x.saldoFijo + ' 1,83% M.V. $' + x.interesFijo, 'DE PRUEBA 24,36% E.A.',
    '2029-01-25 RAPPI $90.000,00 $30.000,00 1 de 2 $30.000,00 ' + x.tasaRappi + '% M.V. $' + x.interesRappi, x.eaRappi + '% E.A.',
    '2029-03-05 COMPRAS RAPPI $23.180,00 $23.180,00 1 de 1 $0,00 0,00% M.V. $0,00', 'APP 0,00% E.A.',
    '2029-03-09 TIENDA DEL BARRIO 159 $33.120,00 $33.120,00 1 de 1 $0,00 0,00% M.V. $0,00', '0,00% E.A.'].concat(x.extra,
    ['Total $126.300,00 $3.344,74', 'Abonos', 'Fecha Descripción Valor transacción', '2029-02-28 PAGOS RAPPIPAY APP $88.000,00', 'Total $88.000,00',
      'Devoluciones', 'Fecha Descripción Valor transacción', '2029-03-12 LIBRERIA CENTRAL $12.000,00', 'Total $12.000,00', 'Gastos de cobranza', 'De 11 a 30 días Saldo en mora 1,3%*']).join('\n');
};

function congelar(raiz) {      // el arbol del control negativo es otra copia: la suite no le congela el reloj
  const dates = require(path.join(raiz, 'backend', 'helpers', 'dates.js'));
  dates.hoyLocal = () => FECHA_CONGELADA; dates.cicloActualStr = () => FECHA_CONGELADA.slice(0, 7);
}
const estrategiaDe = (raiz) => require(path.join(raiz, 'backend', 'services', 'extracto')).getEstrategiaExtracto('RappiCard', null);

function sembrar(db, id, tasaRappi) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, cupo_total, tasa_mv_avances, tasa_mv_diferidas, estado) VALUES (?, 'RappiCard', 20, 4, 3000000, 0.0215, 0.021, 'activa')").run(id + ' RAPPI').lastInsertRowid;
  const plan = (nombre, monto, tasa, n, fecha, corte, ciclo) => {
    const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,?,?,?,?,'activo')").run(T, nombre, monto, tasa, n, fecha, corte).lastInsertRowid;
    return db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, diferida_id) VALUES (?,?,?,?,'diferida',?,?)").run(T, fecha, nombre, monto, ciclo, D).lastInsertRowid;
  };
  const contado = (nombre, valor, fecha) => db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?,?,?,?,'pendiente',?)").run(T, fecha, nombre, valor, CICLO).lastInsertRowid;
  return { T, fijo: plan('Comercio fijo de prueba', 240000, 0.018334, 6, '2028-12-05', '2028-12-20', '2028-12'),
    rappi: plan('Rappi', 90000, tasaRappi == null ? 0.021176 : tasaRappi, 3, '2029-01-25', '2029-02-20', '2029-02'),
    pedido: contado('Rappi', 23180, '2029-03-05'), tienda: contado('Tienda del barrio', 33120, '2029-03-09') };
}

// La ruta REAL de analisis con la respuesta que se le quiera poner en la boca a la IA: se registra sobre un router
// de mentira y se intercepta la red, asi que corre todo lo demas (prompt, lectura de la respuesta y filtros).
async function analizarCon(raiz, db, T, texto, respuesta, ciclo) {
  const { construirMovimientos } = require(path.join(raiz, 'backend', 'services', 'movimientos.js'));
  let ruta = null, prompt = '';
  require(path.join(raiz, 'backend', 'routes', 'ia', 'analizar.js'))({ post: (_, f) => { ruta = f; } }, { db, readIaKey: () => 'clave-de-prueba' });
  const cuerpo = Object.assign({ conciliacion_pago_minimo: { pago_minimo_extracto: 130145, pago_minimo_app: 130000, diferencia: -145, explicacion: [], residual_no_explicado: 0 }, discrepancias: [], pagos_detectados: [] }, respuesta || {});
  const red = global.fetch, log = console.log, fallos = [];
  global.fetch = async (url, o) => { prompt = JSON.parse(o.body).messages.map(m => m.content).join('\n'); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(cuerpo) } }] }) }; };
  console.log = (...a) => { if (/^\[ia\/analizar\]/.test(String(a[0]))) fallos.push(a.join(' ')); };
  try {
    let salida = null;
    const res = { status() { return res; }, json(j) { salida = j; return res; } };
    await ruta({ body: { provider: 'openai', texto_redactado: texto, movimientos: construirMovimientos(db, T, ciclo || CICLO) } }, res);
    if (!salida || !salida.resultado) throw new Error('la ruta no devolvio resultado: ' + JSON.stringify(salida).slice(0, 200));
    return { r: salida.resultado, prompt, fallos };
  } finally { global.fetch = red; console.log = log; }
}

function crear(id, nombre, defecto, mutar, piso, escenario) {
  return { id, nombre, defecto, mutar,
    async medir(raiz) {
      const notas = [], cifras = {};
      let total = 0, ok = 0;
      const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
      try { congelar(raiz); await escenario({ raiz, chk, cifras }); } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
      cifras.comprobaciones = ok + '/' + total;
      if (total < piso) notas.push('FALLO: solo corrieron ' + total + ' comprobaciones de ' + piso);
      return resultado(notas.length === 0, cifras, notas);
    } };
}
const cambiar = (raiz, archivo, a, b) => {
  const p = path.join(raiz, archivo), s = leer(p);
  if (s.split(a).length !== 2) throw new Error('aguja no unica en ' + archivo + ': ' + a.slice(0, 70));
  fs.writeFileSync(p, s.replace(a, () => b), 'utf8');
};
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ─── R26 ─────────────────────────────────────────────────────────────
const R26 = crear('R26', 'RappiCard: el lector entiende los dos diseños del extracto (compras, pagos, fechas y cifras)',
  'el lector vuelve a no reconocer ninguna compra: devuelve una lista vacia, sin dar error',
  (raiz) => cambiar(raiz, 'backend/services/extracto/strategies/rappiCard.js', 'const cargos = leerMovimientos(limpio).cargos;', 'const cargos = [];'), 20,
  async ({ raiz, chk, cifras }) => {
    const E = estrategiaDe(raiz);
    for (const [d, texto] of [['viejo', DISENO_VIEJO], ['nuevo', disenoNuevo()]]) {
      const L = E.parsearLineas(texto), nombres = L.map(l => l.descripcion);
      cifras[d] = L.length + ' compras, ' + E.parsearPlanes(texto).length + ' planes, ' + E.parsearNegativos(texto).length + ' abonos';
      chk(d + ' compras', L.length === (d === 'viejo' ? 5 : 4), 'leyo ' + L.length + ': ' + nombres.join(' | '));
      chk(d + ' capital', L.filter(l => l.monto !== 14230).reduce((s, l) => s + l.monto, 0) === 126300, 'el capital leido no suma los 126.300 impresos: ' + L.map(l => l.monto).join(' + '));
      chk(d + ' nombre partido', nombres[0] === 'COMERCIO FIJO DE PRUEBA', 'el nombre en dos renglones quedo "' + nombres[0] + '"');
      chk(d + ' pedido de Rappi', (L.find(l => l.monto === 23180) || {}).clave === 'RAPPI', 'el pedido impreso como "' + (L.find(l => l.monto === 23180) || {}).descripcion + '" no se reconoce como Rappi');
      chk(d + ' fecha', igual(L.map(l => l.dia + '/' + l.mes).slice(-1), ['9/3']), 'fechas ' + L.map(l => l.dia + '/' + l.mes).join(' '));
      chk(d + ' abonos', igual(E.parsearNegativos(texto), [{ fecha: '2029-02-28', concepto: 'PAGOS RAPPIPAY APP', monto: 88000 }, { fecha: '2029-03-12', concepto: 'LIBRERIA CENTRAL', monto: 12000 }]), JSON.stringify(E.parsearNegativos(texto)));
      chk(d + ' cifras', igual(E.parsearResumen(texto), { pago_minimo: 130144.74, pago_total: 500000 }), JSON.stringify(E.parsearResumen(texto)));
      chk(d + ' fechas del extracto', igual(E.parsearPeriodo(texto), { desde: '2029-02-20', corte: '2029-03-20', limite: '2029-04-02' }), JSON.stringify(E.parsearPeriodo(texto)));
      chk(d + ' intereses', E.parsearIntereses(texto) === 3844.74, 'leyo ' + E.parsearIntereses(texto));
      const P = E.parsearPlanes(texto);
      chk(d + ' planes', P.length === 2 && P[0].saldo === 80000 && P[0].tasa === 0.018334 && P[1].cuota === 30000 && Math.abs(P[1].tasa - 0.021) < 0.000005, JSON.stringify(P));
      chk(d + ' interes por compra', d === 'viejo' ? P.every(p => p.interes === null) : P[0].interes === 2126.74 && P[1].interes === 1218, JSON.stringify(P.map(p => p.interes)));
    }
    // El guion une sin espacio, y una compra ya pagada (capital 0) se lee por su valor para que igual cruce.
    const L = E.parsearLineas(DISENO_VIEJO);
    chk('ya pagada', L.some(l => l.descripcion === 'Juego*Fantasma-Verde' && l.monto === 14230), L.map(l => l.descripcion + ' ' + l.monto).join(' | '));
    // La ultima cuota de un plan renumerado se imprime "1 de 1", pero no factura todo su valor: sigue siendo un plan.
    const ult = E.parsearPlanes(disenoNuevo({ extra: ['2028-11-02 PLAN QUE TERMINA $60.000,00 $20.000,00 1 de 1 $0,00 1,90% M.V. $300,00', '25,34% E.A.'] }));
    chk('ultima cuota renumerada', ult.length === 3 && ult[2].saldo === 0, JSON.stringify(ult));
    chk('mes de cuatro letras', igual(E.parsearPeriodo('Desde 21 ago 2029 01 oct 2029\nHasta 20 sept 2029'), { desde: '2029-08-21', corte: '2029-09-20', limite: '2029-10-01' }), 'no entiende "sept"');
    // Con las opciones de pago en otro orden es preferible no leer nada a fijar la cifra de al lado.
    chk('columnas cambiadas', igual(E.parsearResumen(disenoNuevo().replace('$39.043,42 $130.144,74 $500.000,00', '$130.144,74 $39.043,42 $500.000,00')), {}), 'fijo como minimo la cifra de otra columna');
    chk('un campo por linea', igual(E.parsearLineas(['Virtual', '2029-03-09', 'TIENDA DEL BARRIO', '$33.120,00', '$33.120,00', '1 de 1', '$0,00', '0,0000%', '0,00%'].join('\n')).map(l => l.monto), [33120]), 'se perdio el layout vertical que ya se soportaba');
  });

// ─── R27 ─────────────────────────────────────────────────────────────
const R27 = crear('R27', 'RappiCard: cada compra a cuotas se compara con la tasa, el interes y el saldo impresos, no con el "N de M"',
  'la tasa impresa de cada compra deja de compararse con la de la app',
  (raiz) => cambiar(raiz, 'backend/routes/ia/_planes.js', 'if (tBanco && Math.abs(tBanco - tApp) > TOL_TASA) {', 'if (false) {'), 14,
  ({ raiz, chk, cifras }) => conApp(raiz, 'R27', async (port, db) => {
    const S = sembrar(db, 'R27'), tipos = r => r.discrepancias.map(d => d.tipo).sort();
    const de = (r, t) => r.discrepancias.filter(d => d.tipo === t);
    const planes = r => r.discrepancias.filter(d => /_plan_/.test(d.tipo) || /reprogram/.test(d.tipo));
    // [1] El papel dice "1 de 2" y la app va en la 2 de 3: mismo plan. Solo se avisa la tasa.
    const a = (await analizarCon(raiz, db, S.T, disenoNuevo())).r, t = de(a, 'tasa_plan_distinta');
    cifras.alertas = tipos(a).join(',');
    chk('1 solo la tasa', planes(a).length === 1 && t.length === 1 && t[0].compra_id === S.rappi, 'alertas de planes: ' + planes(a).map(d => d.tipo + ' ' + d.compra_id).join(', '));
    chk('1 con sus cifras', t[0] && Math.abs(t[0].valor_extracto - 0.021) < 0.000005 && t[0].valor_app === 0.021176 && Math.abs(t[0].efecto_interes - 60000 * 0.000176 * 29 / 30) < 0.3 && /2,(1000|0997)%/.test(t[0].descripcion) && /2,1176%/.test(t[0].descripcion), JSON.stringify(t[0]).slice(0, 400));
    chk('1 no cuenta dos veces', t[0] && t[0].impacto_pago_minimo === 0 && t[0].dentro_de_intereses === true && t[0].severidad === 'baja', 'impacto ' + (t[0] || {}).impacto_pago_minimo + ', severidad ' + (t[0] || {}).severidad);
    chk('1 comparo las dos', igual([a.interes_por_compra.comparados, a.interes_por_compra.sin_pareja, a.saldos_planes.comparados, a.saldos_planes.distintos], [2, 0, 2, 0]), JSON.stringify([a.interes_por_compra, a.saldos_planes]).slice(0, 300));
    chk('1 cruza las compras', a.cruce_determinista.conciliadas === 4 && a.cruce_determinista.compras_sin_cruce.length === 0, 'cruzo ' + a.cruce_determinista.conciliadas + ' de 4');
    // El total de intereses se explica con lo impreso: 3.344,74 de las compras y 500 de la cuota anterior.
    const i = de(a, 'intereses_corrientes')[0] || {};
    chk('1 el total se explica', /\$3\.345/.test(i.descripcion) && /\$500 /.test(i.descripcion) && /29 días/.test(i.descripcion), String(i.descripcion));
    // [2] Con la tasa que cobra el banco no queda ninguna alerta: 29 dias en vez de 30 no es una diferencia del plan.
    const S2 = sembrar(db, 'R27B', 0.021), b = (await analizarCon(raiz, db, S2.T, disenoNuevo())).r;
    chk('2 sin ruido', planes(b).length === 0, 'con todo igual avisa ' + planes(b).map(d => d.tipo).join(', '));
    // [2b] Si el banco publica una tasa menor que la de origen, la app ya cobra esa: tampoco hay nada que avisar.
    const S3 = sembrar(db, 'R27C');
    db.prepare('UPDATE tarjetas SET tasa_mv_avances=0.021 WHERE id=?').run(S3.T);
    const b2 = (await analizarCon(raiz, db, S3.T, disenoNuevo())).r;
    chk('2 la menor de las dos', planes(b2).length === 0 && b2.interes_por_compra.detalle.find(x => x.valor === 90000).tasa_app === 0.021, JSON.stringify(b2.interes_por_compra).slice(0, 300));
    // [3] Un interes que no cuadra con el saldo, la tasa y los dias que imprime el mismo banco.
    const c = (await analizarCon(raiz, db, S2.T, disenoNuevo({ interesFijo: '2.900,00' }))).r, x = de(c, 'interes_plan_distinto');
    chk('3 interes', planes(c).length === 1 && x.length === 1 && x[0].compra_id === S2.fijo && Math.abs(x[0].valor_app - 240000 / 2 * 0.018334 * 29 / 30) < 0.01 && Math.abs(x[0].diferencia - 773.26) < 0.02, JSON.stringify(x).slice(0, 400));
    // [4] El saldo.
    const e = (await analizarCon(raiz, db, S2.T, disenoNuevo({ saldoFijo: '70.000,00', interesFijo: '1.949,51' }))).r;
    chk('4 saldo', igual(planes(e).map(d => d.tipo), ['saldo_plan_distinto']) && de(e, 'saldo_plan_distinto')[0].diferencia === -10000, planes(e).map(d => d.tipo + ' ' + d.diferencia).join(', '));
    // [5] El diseño viejo no trae el interes por compra, pero si la tasa.
    const v = (await analizarCon(raiz, db, S.T, DISENO_VIEJO)).r;
    chk('5 diseño viejo', igual(planes(v).map(d => d.tipo), ['tasa_plan_distinta']) && v.interes_por_compra.comparados === 2, planes(v).map(d => d.tipo).join(', '));
    // [6] La primera vez el interes corre desde el dia de la compra, incluido.
    const { compararInteresPlanes } = require(path.join(raiz, 'backend', 'routes', 'ia', '_planes.js'));
    const nueva = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?, 'NUEVA R27', 60000, 0.021, 3, '2029-03-11', '2029-03-20', 'activo')").run(S2.T).lastInsertRowid;
    const n = compararInteresPlanes(db, S2.T, CICLO, [{ fecha: '2029-03-11', descripcion: 'NUEVA R27', valor: 60000, cuota_n: 1, cuota_m: 3, cuota: 20000, saldo: 40000, tasa: 0.021, interes: 420 }], { desde: '2029-02-20', corte: '2029-03-20' });
    chk('6 compra nueva', nueva > 0 && n.comparados === 1 && n.detalle[0].dias === 10 && n.discrepancias.length === 0, JSON.stringify(n).slice(0, 300));
    chk('6 sin periodo', compararInteresPlanes(db, S2.T, CICLO, [{ fecha: '2029-03-11', descripcion: 'NUEVA R27', valor: 60000, cuota: 20000, saldo: 40000, tasa: 0.021, interes: 9999 }], null).discrepancias.length === 0, 'sin el periodo impreso no puede juzgar el interes');
    // [7] Nombres que el usuario ve en pantalla.
    const ui = leer(path.join(raiz, 'public', 'js', 'ia.js'));
    chk('7 etiquetas', /tasa_plan_distinta: '/.test(ui) && /interes_plan_distinto: '/.test(ui), 'la pantalla no tiene nombre para las alertas nuevas');
    chk('7 la tasa como tasa', /esTasa \? fmtPct\(d\.valor_extracto\)/.test(ui), 'la tasa se dibujaria como dinero ($0)');
  }));

// ─── R28 ─────────────────────────────────────────────────────────────
const accion = (tipo, operacion, parametros, x) => Object.assign({ tipo, descripcion: tipo, severidad: 'alta', accion_sugerida: { operacion, parametros } }, x);
const R28 = crear('R28', 'RappiCard: aunque la IA se equivoque, un pago no acaba en "Crear compra" ni un "1 de 2" en "Reprogramar cuotas"',
  'el pago impreso en positivo vuelve a poder registrarse como una compra que falta',
  (raiz) => cambiar(raiz, 'backend/routes/ia/_planes.js', 'if (!montos.some(v => pagos.some(p => cerca(v, p)))) return true;', 'return true;'), 12,
  ({ raiz, chk, cifras }) => conApp(raiz, 'R28', async (port, db) => {
    const S = sembrar(db, 'R28', 0.021);
    const pago = accion('compra_omitida', 'crear_compra', { descripcion: 'PAGOS RAPPIPAY APP', valor_cop: 88000, fecha: '2029-02-28' }, { valor_extracto: 88000 });
    const pagoCuotas = accion('diferida_omitida', 'crear_diferida_omitida', { descripcion: 'PAGOS RAPPIPAY APP', capital: 88000, num_cuotas: 1 }, { valor_extracto: 88000 });
    const falta = accion('compra_omitida', 'crear_compra', { descripcion: 'PANADERIA QUE FALTA', valor_cop: 9500, fecha: '2029-03-15' }, { valor_extracto: 9500 });
    const aparente = accion('cuota_reprogramada', 'reprogramar_cuotas', { compra_id: S.rappi, num_cuotas: 2, capital_cuota: 30000 }, { compra_id: S.rappi, valor_extracto: 30000 });
    const real = accion('cuota_reprogramada', 'reprogramar_cuotas', { compra_id: S.fijo, num_cuotas: 9, capital_cuota: 20000 }, { compra_id: S.fijo, valor_extracto: 20000 });
    const es = (r, x) => r.discrepancias.some(d => d.tipo === x.tipo && igual(d.accion_sugerida, x.accion_sugerida));
    for (const [d, texto] of [['nuevo', disenoNuevo()], ['viejo', DISENO_VIEJO]]) {
      const { r, prompt, fallos } = await analizarCon(raiz, db, S.T, texto, { discrepancias: [pago, pagoCuotas, falta, aparente], fecha_corte_extracto: '2029-02-20', fecha_pago_extracto: '2029-03-20' });
      cifras[d] = 'quitados ' + (r.pagos_como_compra_descartados || 0) + '+' + (r.reprogramaciones_aparentes_descartadas || 0);
      chk(d + ' el pago no es una compra', !es(r, pago) && !es(r, pagoCuotas) && r.pagos_como_compra_descartados === 2, 'sigue ofreciendo registrar el pago como compra');
      chk(d + ' la compra que falta se conserva', es(r, falta), 'tambien quito una compra que si falta');
      chk(d + ' numeracion reiniciada', !es(r, aparente) && r.reprogramaciones_aparentes_descartadas === 1, 'ofrece reprogramar un plan que no cambio');
      chk(d + ' fechas del papel', r.fecha_corte_extracto === '2029-03-20' && r.fecha_pago_extracto === '2029-04-02', 'uso ' + r.fecha_corte_extracto + ' y ' + r.fecha_pago_extracto + ', las que entendio la IA');
      const f = r.discrepancias.find(x => x.tipo === 'fecha_pago_movida') || {};
      chk(d + ' fecha limite', f.fecha_extracto === '2029-04-02' && (f.accion_sugerida || {}).operacion === 'actualizar_fecha_pago', 'no propone la fecha limite impresa: ' + JSON.stringify(f).slice(0, 200));
      chk(d + ' sin errores internos', fallos.length === 0, fallos.join(' ; '));
      chk(d + ' la regla para la IA', /R4\. "PAGOS RAPPIPAY APP" es SIEMPRE el PAGO/.test(prompt) && !/es un desembolso del producto/.test(prompt) && /R6\. NUMERO DE CUOTA/.test(prompt), 'el prompt sigue tratando el pago en positivo como un desembolso');
    }
    // Un plan que SI cambio (otra cuota y otro saldo) se sigue proponiendo.
    const cambiado = disenoNuevo().replace('$40.000,00 4 de 6 $80.000,00', '$20.000,00 1 de 6 $100.000,00');
    chk('reprogramacion de verdad', es((await analizarCon(raiz, db, S.T, cambiado, { discrepancias: [real] })).r, real), 'quito una reprogramacion verdadera');
    // Una compra que vale lo mismo que el pago no se pierde.
    const gemela = accion('compra_omitida', 'crear_compra', { descripcion: 'MUEBLES', valor_cop: 88000, fecha: '2029-03-16' }, { valor_extracto: 88000 });
    const conGemela = disenoNuevo({ extra: ['2029-03-16 MUEBLES $88.000,00 $88.000,00 1 de 1 $0,00 0,00% M.V. $0,00', '0,00% E.A.'] });
    chk('una compra del mismo valor', es((await analizarCon(raiz, db, S.T, conGemela, { discrepancias: [gemela] })).r, gemela), 'quito una compra real porque valia lo mismo que el pago');
  }));

module.exports = [R26, R27, R28];
module.exports.ayudas = { crear, cambiar, sembrar, disenoNuevo, analizarCon, CICLO };      // las comparte ia_suma.js
