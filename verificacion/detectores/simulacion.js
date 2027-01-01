'use strict';
// verificacion/detectores/simulacion.js — R22 a R25 (v7.1.4)
//
// POR QUE EXISTEN: el modal de reprogramacion decia cuanto se pagaria con una frase calculada en el
// frontend, y no coincidia con lo que despues se aplicaba. Ahora el backend SIMULA: ejecuta la
// reprogramacion de verdad sobre una copia en memoria. Eso trae cuatro obligaciones, una por detector:
//   R22  simular no escribe en la BD.
//   R23  lo simulado es lo que se aplica: cuotas, interes, interes final y minimo de cada mes.
//   R24  el reparto reproduce lo que IMPRIMIO el banco en los dos planes reprogramados que hay con dos
//        cuotas vivas (NETFLIX 4->3 y APPLE 36->3), y la cuota 2 cobra el interes aplazado de la 1.
//   R25  el interes final de un plan lo debe el tercero dueno de la compra, en todas las pantallas, sin
//        revivir los planes que ya habian terminado y sin perder el dinero que ya adelanto.
//
// Reloj congelado en 2026-08-01 y corte 30: el ciclo vigente es agosto y la cuota de julio ya se facturo.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { resultado, leer, pedir, conApp } = require('../lib');
const { FECHA_CONGELADA } = require('../linea_base');

const V = '2026-08';
const PAGO_JULIO = '2026-08-15';   // 16 dias despues del corte del 30 de julio
const f = n => Math.round(n).toLocaleString('es-CO');

function sembrarTarjeta(db, id, banco) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, franquicia, dia_corte, dia_pago, cupo_total, tasa_mv_avances, tasa_mv_diferidas, estado, difiere_intereses_cuota1) VALUES (?,?,'Visa',30,16,90000000,0.02,0.02,'activa',?)")
    .run(id + ' TARJETA', banco || 'Bancolombia', banco ? null : 1).lastInsertRowid;
  db.prepare('INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?,?,?)').run(T, '2026-07', PAGO_JULIO);
  return T;
}
const persona = (db, nombre) => db.prepare("INSERT INTO personas (nombre, color) VALUES (?, '#557799')").run(nombre).lastInsertRowid;
// Compra a cuotas con su plan. o: { monto, tasa, n, fecha, corte, persona, estado, grupo }
function sembrarPlan(db, T, etiqueta, o) {
  const D = db.prepare('INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,?,?,?,?,?)')
    .run(T, etiqueta, o.monto, o.tasa, o.n, o.fecha, o.corte, o.estado || 'activo').lastInsertRowid;
  const C = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, diferida_id, grupo_id, notas) VALUES (?,?,?,?,?, 'diferida', ?,?,?,?)")
    .run(T, o.fecha, etiqueta, o.monto, o.persona || null, o.corte.slice(0, 7), D, o.grupo || null, 'Diferida a ' + o.n + ' cuotas').lastInsertRowid;
  return { C, D };
}
function apartar(db, C, cuotas) {
  Object.keys(cuotas).forEach(n => db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,?,?,'COP')").run(C, Number(n), cuotas[n]));
  db.prepare('UPDATE compras SET monto_bolsillo=(SELECT SUM(monto) FROM bolsillo_cuotas WHERE compra_id=?) WHERE id=?').run(C, C);
}
// TODO lo que hay en la BD, incluidos los contadores de id. Una fila nueva, borrada o tocada cambia la foto.
function foto(db) {
  const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const h = crypto.createHash('sha256');
  tablas.forEach(t => h.update(t.name + JSON.stringify(db.prepare('SELECT * FROM "' + t.name + '"').all())));
  return h.digest('hex').slice(0, 16);
}
const cambios = db => db.prepare('SELECT total_changes() n').get().n;

// La suite congela el reloj del arbol REAL; el arbol danado del control negativo es otra copia y correria con
// la fecha de hoy. Aqui casi todo depende del mes vigente, asi que sin esto el control negativo se pondria
// rojo por el calendario y no por el defecto: no probaria nada. Hay que hacerlo antes de cargar la app.
function congelar(raiz) {
  const dates = require(path.join(raiz, 'backend', 'helpers', 'dates.js'));
  dates.hoyLocal = () => FECHA_CONGELADA;
  dates.cicloActualStr = () => FECHA_CONGELADA.slice(0, 7);
}

function crear(id, nombre, defecto, mutar, escenario) {
  return {
    id, nombre, defecto, mutar,
    async medir(raiz) {
      const notas = [], cifras = {};
      let total = 0, ok = 0;
      const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
      try { congelar(raiz); await conApp(raiz, id, (port, db) => escenario({ raiz, port, db, chk, cifras })); }
      catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
      cifras.comprobaciones = ok + '/' + total;
      return resultado(notas.length === 0 && total > 0, cifras, notas);
    },
  };
}
const cambiar = (raiz, archivo, pares) => {
  const p = path.join(raiz, archivo);
  let s = leer(p);
  pares.forEach(([a, b]) => { if (s.split(a).length !== 2) throw new Error('aguja no unica en ' + archivo + ': ' + a.slice(0, 70)); s = s.replace(a, () => b); });
  fs.writeFileSync(p, s, 'utf8');
};
const SIM = 'backend/helpers/simulacionCuotas.js';
const simular = (port, C, body) => pedir(port, 'POST', '/api/compras/' + C + '/reprogramar-saldo/simular', body);
const aplicar = (port, C, body) => pedir(port, 'POST', '/api/compras/' + C + '/reprogramar-saldo', body);

// ─── R22 ─────────────────────────────────────────────────────────────
const R22 = crear('R22', 'Simular una reprogramacion no escribe en la BD (ni con opciones validas ni con rechazadas)',
  'la simulacion corre sobre la BD real en vez de la copia: cada consulta del modal reprograma la compra',
  (raiz) => cambiar(raiz, SIM, [
    ['const mem = copiaEnMemoria(db);', 'const mem = db;'],
    ["finally { mem.exec('ROLLBACK TO opcion'); mem.exec('RELEASE opcion'); }", "finally { mem.exec('RELEASE opcion'); }"],
    ['finally { mem.close(); }', 'finally { }'],
  ]),
  async ({ port, db, chk, cifras }) => {
    const T = sembrarTarjeta(db, 'R22'), P = persona(db, 'PERSONA R22');
    const propia = sembrarPlan(db, T, 'R22 PROPIA', { monto: 1200000, tasa: 0.02, n: 12, fecha: '2026-07-06', corte: '2026-07-30' });
    const ajena = sembrarPlan(db, T, 'R22 DE TERCERO', { monto: 600000, tasa: 0.02, n: 6, fecha: '2026-07-06', corte: '2026-07-30', persona: P });
    apartar(db, ajena.C, { 1: 100000, 2: 50000, 3: 20000 });   // aplicarla crearia un saldo a favor: mas cosas que podria escribir
    await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + T);   // ese GET si guarda proyecciones: que lo haga ANTES de la foto
    const antes = foto(db), n = cambios(db);
    const cuerpo = { opciones: [1, 2, 3, 4, 6, 12, 18], tasa_mv: 0.02, cobrar_intereses: true };
    const a = await simular(port, propia.C, Object.assign({ num_cuotas_original: 12 }, cuerpo));
    const b = await simular(port, ajena.C, Object.assign({ num_cuotas_original: 6 }, cuerpo));
    const c = await simular(port, propia.C, Object.assign({}, cuerpo, { ciclo_efectivo: '2099-01' }));   // rechazada entera
    const d = await simular(port, 99999999, cuerpo);
    chk('sanidad', a.s === 200 && b.s === 200 && a.j.opciones.length === 7 && a.j.opciones.filter(o => !o.error).length === 6, 'la simulacion no trajo sus 7 opciones (una rechazada): ' + a.s + ' ' + (a.b || '').slice(0, 200));
    chk('sanidad', b.j && b.j.opciones.some(o => o.saldo_favor_creado > 0), 'la compra del tercero deberia anunciar un saldo a favor: el caso no ejercita esas escrituras');
    chk('rechazos', a.j && a.j.opciones[0].error && c.s === 200 && c.j.opciones.every(o => o.error) && d.s === 404, 'una opcion imposible debe salir con su error y una compra inexistente con 404 (' + c.s + '/' + d.s + ')');
    cifras.foto = antes + ' -> ' + foto(db);
    chk('foto', antes === foto(db), 'la BD cambio al simular (' + cifras.foto + ')');
    chk('escrituras', cambios(db) === n, 'la conexion real registro ' + (cambios(db) - n) + ' escrituras al simular');
    chk('transaccion', db.inTransaction === false, 'la simulacion dejo una transaccion abierta en la BD real');
  });

// ─── R23 ─────────────────────────────────────────────────────────────
const R23 = crear('R23', 'Lo que se simula es lo que se aplica: cuotas, interes final y minimo de cada mes, al peso',
  'la simulacion pierde el plan original del banco: ensena partes iguales y despues se aplica el reparto comprimido',
  (raiz) => cambiar(raiz, SIM, [['Object.assign({}, b, { num_cuotas_nuevas: M })', 'Object.assign({}, b, { num_cuotas_nuevas: M, num_cuotas_original: null })']]),
  async ({ raiz, port, db, chk, cifras }) => {
    const { calcExtracto } = require(path.join(raiz, 'backend', 'engine', 'extracto.js'));
    const casos = [
      { M: 2, n: 12 }, { M: 3, n: 12 }, { M: 4, n: 12 }, { M: 6, n: 12 }, { M: 12, n: 12 }, { M: 18, n: 12 },   // ampliar tambien
      { M: 3, n: 12, original: null }, { M: 3, n: 12, sinInteres: true }, { M: 5, n: 24, k: 3 }, { M: 6, n: 12, tercero: true },
      { M: 3, n: 3, original: 4, ciclo: '2026-07', k: 0 },   // conciliando: el cambio fue efectivo en el mes anterior
    ];
    for (let i = 0; i < casos.length; i++) {
      const c = casos[i], nombre = c.n + '->' + c.M + (c.k ? ' con ' + c.k + ' facturadas' : '') + (c.original === null ? ' sin plan original' : '') + (c.sinInteres ? ' sin interes' : '') + (c.tercero ? ' de tercero' : '') + (c.ciclo ? ' conciliando' : '');
      const T = sembrarTarjeta(db, 'R23-' + i);
      const facturadas = c.k == null ? 1 : c.k;
      const corte = facturadas === 3 ? '2026-05-30' : '2026-07-30';
      const p = sembrarPlan(db, T, 'R23 PLAN ' + i, { monto: 1200000 + i * 1111, tasa: 0.02, n: c.n, fecha: corte.slice(0, 8) + '06', corte, persona: c.tercero ? persona(db, 'PERSONA R23') : null });
      if (c.tercero) apartar(db, p.C, { 1: 100926, 2: 40000 });
      // Otra compra a cuotas y una de contado en la misma tarjeta: el minimo del mes no es solo este plan.
      sembrarPlan(db, T, 'R23 OTRO PLAN', { monto: 300000, tasa: 0.02, n: 10, fecha: '2026-07-10', corte: '2026-07-30' });
      db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?, '2026-08-01', 'R23 CONTADO', 45000, 'pendiente', ?)").run(T, V);
      const cuerpo = { tasa_mv: 0.02, cobrar_intereses: !c.sinInteres };
      if (c.original !== null) cuerpo.num_cuotas_original = c.original || c.n;
      if (c.ciclo) cuerpo.ciclo_efectivo = c.ciclo;
      const s = await simular(port, p.C, Object.assign({ opciones: [c.M] }, cuerpo));
      const op = s.j && s.j.opciones && s.j.opciones[0];
      if (!op || op.error) { chk(nombre, false, 'no se pudo simular: ' + (op ? op.error : s.s)); continue; }
      const r = await aplicar(port, p.C, Object.assign({ num_cuotas_nuevas: c.M }, cuerpo));
      if (r.s !== 200) { chk(nombre, false, 'se simulo pero no se pudo aplicar: ' + r.s + ' ' + (r.b || '').slice(0, 160)); continue; }
      const hija = (await pedir(port, 'GET', '/api/diferidas/' + r.j.hija_id)).j;
      const ext = (await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + T)).j;
      const cuotas = op.filas.filter(q => !q.interes_final), fin = op.filas.find(q => q.interes_final);
      const visto = cuotas.map(q => q.corte + ':' + q.capital + '/' + q.total).join(' '), real = hija.amortizacion.map(q => q.fechaCorte + ':' + Math.round(q.cuotaCapital) + '/' + Math.round(q.totalPagar)).join(' ');
      chk(nombre + ' cuotas', visto === real, 'se simulo ' + visto + ' y se aplico ' + real);
      // Un mes que solo tiene el interes final no llega a tener extracto (la lista se arma con las cuotas): ahi
      // se compara con el motor, que es quien lo calcula.
      const minimoReal = ciclo => { const e = ext.find(x => x.ciclo === ciclo); return e ? e.pago_minimo : calcExtracto(db, T, ciclo).pagoMinimo; };
      const malos = op.filas.filter(q => minimoReal(q.ciclo) !== q.minimo_despues);
      chk(nombre + ' minimos', malos.length === 0, 'el minimo simulado no es el que queda: ' + malos.map(q => q.ciclo + ' simulado ' + f(q.minimo_despues) + ' real ' + f(minimoReal(q.ciclo))).join(', '));
      chk(nombre + ' suma', cuotas.reduce((a, q) => a + q.capital, 0) >= Math.floor(r.j.saldo_restante) - cuotas.length && cuotas.every(q => q.capital > 0 && q.capital + q.interes === q.total), 'las cuotas no suman el saldo, o alguna no cuadra capital + interes = total');
      chk(nombre + ' interes final', c.sinInteres ? !fin : !!fin && fin.ciclo > cuotas[cuotas.length - 1].ciclo, 'interes final simulado: ' + JSON.stringify(fin));
      if (c.M === 3 && c.original === undefined && !c.sinInteres && !c.k && !c.ciclo) cifras.ejemplo = op.filas.map(q => f(q.total)).join(' + ');
      if (c.tercero) chk(nombre + ' a favor', op.saldo_favor_creado === r.j.saldo_favor_creado && r.j.saldo_favor_creado === 40000, 'saldo a favor simulado ' + op.saldo_favor_creado + ', aplicado ' + r.j.saldo_favor_creado + ', esperado 40000');
    }
    cifras.casos = casos.length;
  });

// ─── R24 ─────────────────────────────────────────────────────────────
const R24 = crear('R24', 'El reparto reproduce lo impreso por el banco (NETFLIX 4->3, APPLE 36->3) y la cuota 2 cobra el interes aplazado',
  'el reparto vuelve a ser el que decia el modal viejo: toda la compresion en la primera cuota y la base en las demas (NETFLIX encaja igual; APPLE no)',
  (raiz) => cambiar(raiz, 'backend/routes/compras/cuotas.js', [['    caps.push((porCuota + (extra > 0 ? 1 : 0)) * base);', '    caps.push((i === 0 ? unidades - cuotas + 1 : 1) * base);']]),
  async ({ port, db, chk, cifras }) => {
    const T = sembrarTarjeta(db, 'R24');
    // Lo que imprimieron los extractos: "2/3" y "3/3" de cada plan. (Los montos estan
    // cambiados y conservan la proporcion. La ultima cuota del banco trae centavos que la app no modela: por eso
    // se compara al peso con el reparto y no con ese residuo.)
    const reales = [
      { nombre: 'NETFLIX', monto: 46100, n: 4, M: 3, capitales: [23050, 11525] },
      { nombre: 'APPLE', monto: 2 * 5400, n: 36, M: 3, capitales: [5400, 5100] },
    ];
    for (const r of reales) {
      const p = sembrarPlan(db, T, 'R24 ' + r.nombre, { monto: r.monto, tasa: 0.02, n: r.n, fecha: '2026-07-06', corte: '2026-07-30' });
      const s = await simular(port, p.C, { opciones: [r.M], tasa_mv: 0.02, cobrar_intereses: true, num_cuotas_original: r.n });
      const op = (s.j && s.j.opciones && s.j.opciones[0]) || { filas: [] };
      const caps = op.filas.filter(q => !q.interes_final).map(q => q.capital);
      cifras[r.nombre] = caps.map(f).join(' + ');
      chk(r.nombre + ' simulado', caps.join() === r.capitales.join(), 'el banco imprimio ' + r.capitales.map(f).join(' y ') + ' y se simula ' + caps.map(f).join(' y '));
      chk(r.nombre + ' certeza', op.reparto === 'confirmado', 'un reparto que esta impreso en un extracto sale como "' + op.reparto + '"');
      chk(r.nombre + ' banco', op.cifra_del_banco === Math.round(r.monto / r.M), 'la cifra que ensena el simulador del banco deberia ser ' + Math.round(r.monto / r.M) + ' y es ' + op.cifra_del_banco);
      const a = await aplicar(port, p.C, { num_cuotas_nuevas: r.M, tasa_mv: 0.02, cobrar_intereses: true, num_cuotas_original: r.n });
      chk(r.nombre + ' aplicado', a.s === 200 && (a.j.capital_por_cuota || []).map(Math.round).join() === r.capitales.join(), 'al aplicar queda ' + JSON.stringify(a.j && a.j.capital_por_cuota));
    }

    // La cuota 2 cobra el interes APLAZADO de la cuota 1, calculado sobre el capital ORIGINAL. Cuentas a mano,
    // sin ningun motor: 1.200.000 comprados el 6 de julio, corte el 30, pago de julio el 15 de agosto.
    const p = sembrarPlan(db, T, 'R24 APLAZADO', { monto: 1200000, tasa: 0.02, n: 12, fecha: '2026-07-06', corte: '2026-07-30' });
    const cuerpo = { tasa_mv: 0.02, cobrar_intereses: true, num_cuotas_original: 12 };
    const aplazado = 1200000 * 0.02 * 24 / 30;    // cuota 1: 24 dias sobre todo el capital
    const periodo = 1100000 * 0.02 * 31 / 30;     // 30-jul a 30-ago sobre el saldo
    const facturada = 100000 * 0.02 * 16 / 30;    // la cuota 1 facturada, hasta que se pago
    const s = await simular(port, p.C, Object.assign({ opciones: [3, 4, 6, 18] }, cuerpo));
    const ops = (s.j && s.j.opciones) || [];
    ops.forEach(o => {
      const q = (o.filas || [])[0] || { detalle: {} };
      chk('aplazado a ' + o.cuotas, q.num === 2 && q.interes === Math.round(o.filas[0].total) - q.capital && Math.abs(q.interes - (aplazado + periodo + facturada)) <= 1, 'la cuota 2 deberia cobrar ' + f(aplazado) + ' + ' + f(periodo) + ' + ' + f(facturada) + ' y cobra ' + f(q.interes));
      chk('aplazado a ' + o.cuotas + ' visible', q.detalle.aplazado_cuota1 === Math.round(aplazado) && o.filas.slice(1).every(x => !x.detalle || x.detalle.aplazado_cuota1 === 0), 'el aplazado que se ensena es ' + (q.detalle && q.detalle.aplazado_cuota1) + ' y deberia ser ' + Math.round(aplazado) + ', solo en la cuota 2');
    });
    cifras.cuota2 = f(aplazado) + ' + ' + f(periodo) + ' + ' + f(facturada);
    // El plan de hoy tambien lo cobra en la cuota 2: por eso el ahorro no lo cuenta como ventaja.
    chk('aplazado hoy', s.j && s.j.actual && s.j.actual.filas[0].num === 2 && s.j.actual.filas[0].detalle.aplazado_cuota1 === Math.round(aplazado), 'el plan sin cambiar deberia cobrar el mismo aplazado en su cuota 2');
    const ap = await aplicar(port, p.C, Object.assign({ num_cuotas_nuevas: 3 }, cuerpo));
    const hija = ap.s === 200 ? (await pedir(port, 'GET', '/api/diferidas/' + ap.j.hija_id)).j : { amortizacion: [{}] };
    chk('aplazado aplicado', Math.abs((hija.amortizacion[0].interesTotal || 0) - (aplazado + periodo + facturada)) < 0.02, 'al aplicar, la cuota 2 cobra ' + hija.amortizacion[0].interesTotal);
    // Con 2 cuotas facturadas el aplazado ya se cobro: volver a cobrarlo seria cobrar doble.
    const p2 = sembrarPlan(db, T, 'R24 DOS FACTURADAS', { monto: 1200000, tasa: 0.02, n: 12, fecha: '2026-06-06', corte: '2026-06-30' });
    const s2 = await simular(port, p2.C, Object.assign({ opciones: [4] }, cuerpo));
    const q2 = s2.j.opciones[0].filas[0];
    chk('aplazado ya cobrado', q2.num === 3 && q2.detalle.aplazado_cuota1 === 0, 'con 2 facturadas, la cuota ' + q2.num + ' vuelve a cobrar un aplazado de ' + q2.detalle.aplazado_cuota1);

    // Lo que NO esta confirmado se dice: 6 cuotas (las dos reglas compatibles discrepan), ampliar, y otro banco.
    const de = n => (ops.find(o => o.cuotas === n) || {}).reparto;
    chk('certeza', de(3) === 'confirmado' && de(4) === 'confirmado' && de(6) === 'sin_confirmar' && de(18) === 'iguales', '3=' + de(3) + ' 4=' + de(4) + ' 6=' + de(6) + ' 18=' + de(18));
    const o18 = ops.find(o => o.cuotas === 18);
    chk('ampliar', o18 && o18.filas.filter(q => !q.interes_final).length === 17 && o18.filas.every(q => q.capital >= 0), 'ampliar de 12 a 18 deberia dejar 17 cuotas positivas y deja ' + (o18 && o18.filas.filter(q => !q.interes_final).map(q => q.capital).join(' ')));
    const TO = sembrarTarjeta(db, 'R24 OTRO', 'Banco R24');
    const p3 = sembrarPlan(db, TO, 'R24 OTRO BANCO', { monto: 1200000, tasa: 0.02, n: 12, fecha: '2026-07-06', corte: '2026-07-30' });
    const o3 = (await simular(port, p3.C, Object.assign({ opciones: [3] }, cuerpo))).j.opciones[0];
    chk('otro banco', o3.reparto === 'sin_confirmar' && o3.cifra_del_banco === null && !o3.filas.some(q => q.interes_final), 'fuera de Bancolombia no hay extracto que confirme el reparto, ni simulador, ni interes final: ' + JSON.stringify({ r: o3.reparto, b: o3.cifra_del_banco }));
  });

// ─── R25 ─────────────────────────────────────────────────────────────
const R25 = crear('R25', 'El interes final de un plan lo debe el tercero, sin revivir los planes ya terminados ni perder lo que adelanto',
  'el tercero deja de deber el interes final: el banco se lo cobra al dueno de la tarjeta y nadie se lo pide',
  (raiz) => cambiar(raiz, 'backend/helpers/deudaTercero.js', [['if (!fin || fin.ciclo < INTERES_FINAL_DESDE) return null;', 'return null;']]),
  async ({ port, db, chk, cifras }) => {
    const T = sembrarTarjeta(db, 'R25'), P = persona(db, 'PERSONA R25');
    // Diciembre se paga el 15 de enero y ese dia no cuenta: 100.000 x 2% x 15/30 = 1.000 exactos.
    db.prepare("INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?, '2026-12', '2027-01-15')").run(T);
    const SEIS = { monto: 600000, tasa: 0.02, n: 6, fecha: '2026-07-06', corte: '2026-07-30', persona: P };   // julio a diciembre
    const vivo = sembrarPlan(db, T, 'R25 VIVO', SEIS);
    const deTerceros = async (C, t) => ((await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + (t || T))).j || []).find(c => c.id === C);
    const panel = async (ciclo) => (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + T + '&ciclo=' + ciclo)).j;
    const suma = c => c.cuotas.reduce((s, q) => s + q.total, 0);

    // [1] Terceros: renglon propio, en el mes que lo factura, sin contarse como una cuota mas.
    let t = await deTerceros(vivo.C);
    const fin = (t && t.interes_final) || {};
    cifras.interes_final = JSON.stringify({ num: fin.num, corte: fin.fecha_corte, total: fin.total });
    chk('1 renglon', fin.num === 7 && fin.fecha_corte === '2027-01-30' && fin.total === 1000 && fin.capital === 0, 'deberia ser el renglon 7, del corte 2027-01-30, por 1.000, y es ' + cifras.interes_final);
    chk('1 cuotas', t.cuotas.length === 6, 'el plan sigue siendo de 6 cuotas y trae ' + t.cuotas.length);
    chk('1 deuda', t.valor_pendiente === suma(t) + 1000, 'debe ' + f(t.valor_pendiente) + ' y deberia ser sus cuotas (' + f(suma(t)) + ') + 1.000');
    // [2] El mismo peso en las demas pantallas, y el mismo que cobra el banco.
    const dic = await panel('2026-12'), ene = await panel('2027-01');
    chk('2 me deben', dic.meDeben.total === t.valor_pendiente, '"Me deben" dice ' + f(dic.meDeben.total) + ' y Terceros ' + f(t.valor_pendiente));
    chk('2 corte', dic.meDebenCorte.total === t.cuotas[5].total && ene.meDebenCorte.total === 1000, 'por corte: diciembre ' + f(dic.meDebenCorte.total) + ' (esperado ' + f(t.cuotas[5].total) + '), enero ' + f(ene.meDebenCorte.total) + ' (esperado 1.000)');
    chk('2 banco', Math.round(ene.interesesMesCuotasFinales) === 1000, 'el banco cobra en enero ' + ene.interesesMesCuotasFinales + ' por ese plan');
    // En enero el plan ya no tiene cuotas y queda liquidado: el interes final sigue siendo deuda.
    db.prepare("UPDATE diferidas SET estado='liquidado' WHERE id=?").run(vivo.D);
    chk('2 liquidado', (await panel('2027-01')).meDebenCorte.total === 1000, 'con el plan liquidado, enero deja de cobrarle el interes final');
    apartar(db, vivo.C, t.cuotas.reduce((m, q) => { m[q.num] = q.total; return m; }, {}));
    t = await deTerceros(vivo.C);
    chk('2 solo falta el final', !!t && t.valor_pendiente === 1000, 'con las 6 cuotas reembolsadas deberia seguir visible debiendo 1.000 y ' + (t ? 'debe ' + t.valor_pendiente : 'desaparecio'));

    // [3] Se reembolsa como cualquier cuota: con tope, con saldo a favor y contando en el bolsillo de su mes.
    const cr = await pedir(port, 'POST', '/api/saldos-favor', { persona_id: P, monto: 5000 });
    const pasa = await pedir(port, 'POST', '/api/saldos-favor/' + cr.j.id + '/aplicar', { compra_destino_id: vivo.C, monto: 1500, cuota_num: 7 });
    const cruce = await pedir(port, 'POST', '/api/saldos-favor/' + cr.j.id + '/aplicar', { compra_destino_id: vivo.C, monto: 400, cuota_num: 7 });
    chk('3 cruce', pasa.s === 400 && cruce.s === 200 && (await deTerceros(vivo.C)).valor_pendiente === 600, 'cruzar 1.500 deberia rechazarse y 400 aceptarse (' + pasa.s + '/' + cruce.s + ')');
    const bol = await pedir(port, 'PUT', '/api/compras/' + vivo.C + '/bolsillo', { monto_bolsillo: 9999, cuota_num: 7, desde_terceros: true });
    chk('3 tope', bol.s === 200 && bol.j.capped === true && bol.j.monto_cuota === 1000, 'apartar 9.999 deberia toparse en 1.000: ' + JSON.stringify(bol.j));
    const sbEne = (await panel('2027-01')).saldoBolsillo;
    cifras.bolsillo_enero = JSON.stringify(sbEne);
    chk('3 bolsillo del mes', Math.round(typeof sbEne === 'object' && sbEne ? sbEne.total : sbEne) === 1000, 'el bolsillo de enero deberia tener los 1.000 y tiene ' + JSON.stringify(sbEne));
    chk('3 saldado', !(await deTerceros(vivo.C)), 'pagado todo, el plan liquidado deberia desaparecer de Terceros');

    // [4] Hacia atras NO: lo que ya habia terminado no revive. El borde es el mes que factura el interes.
    const viejo = (nombre, corte, n) => { const p = sembrarPlan(db, T, nombre, { monto: 300000, tasa: 0.02, n, fecha: corte.slice(0, 8) + '02', corte, persona: P, estado: 'liquidado' }); return p; };
    const q3 = viejo('R25 TERMINO EN MAYO', '2026-03-30', 3), q5 = viejo('R25 TERMINA EN NOVIEMBRE', '2026-07-30', 5);
    for (const p of [q3, q5]) { const c = await deTerceros(p.C); chk('4 sin final', !!c && !c.interes_final, 'un plan cuyo interes final factura antes de enero de 2027 lo esta cobrando: ' + JSON.stringify(c && c.interes_final)); apartar(db, p.C, c.cuotas.reduce((m, q) => { m[q.num] = q.total; return m; }, {})); }
    chk('4 no revive', !(await deTerceros(q3.C)) && !(await deTerceros(q5.C)) && (await panel('2026-08')).meDeben.total === 0, 'un plan terminado y ya reembolsado volvio a deber');
    // [5] Otro banco no lo cobra; una compra propia no gana un renglon.
    const TO = sembrarTarjeta(db, 'R25 OTRO', 'Banco R25'), otro = sembrarPlan(db, TO, 'R25 OTRO BANCO', SEIS);
    chk('5 otro banco', !(await deTerceros(otro.C, TO)).interes_final, 'fuera de Bancolombia no existe ese cobro');

    // [6] Reprogramar no pierde lo que el tercero ya habia adelantado, tampoco del interes final.
    const adel = sembrarPlan(db, T, 'R25 ADELANTADO', SEIS);
    apartar(db, adel.C, { 1: 100000, 2: 30000, 7: 1000 });
    const rp = await aplicar(port, adel.C, { num_cuotas_nuevas: 8, tasa_mv: 0.02, cobrar_intereses: true, num_cuotas_original: 6 });
    chk('6 adelanto', rp.s === 200 && rp.j.saldo_favor_creado === 31000, 'adelanto 31.000 de cuotas futuras (30.000 + 1.000 del final) y quedan a su favor ' + (rp.j && rp.j.saldo_favor_creado));
    const nuevo = await deTerceros(adel.C);
    chk('6 plan nuevo', !!nuevo && nuevo.interes_final && nuevo.interes_final.fecha_corte === '2027-03-30' && nuevo.cuotas.length === 7, 'el plan reprogramado deberia cobrar su propio interes final en marzo: ' + JSON.stringify(nuevo && nuevo.interes_final));

    // [7] Pasar a 100% personal una compra dividida: el dinero del renglon 7 no se queda en una cuota invisible.
    const G = 'R25-GRUPO', AGO = { monto: 60000, tasa: 0.02, n: 6, fecha: '2026-08-01', corte: '2026-08-30', grupo: G };
    const yo = sembrarPlan(db, T, 'R25 DIVIDIDA', AGO), el = sembrarPlan(db, T, 'R25 DIVIDIDA', Object.assign({ persona: P }, AGO));
    apartar(db, el.C, { 6: 5000, 7: 150 });
    const mg = await pedir(port, 'POST', '/api/compras/grupo/' + G + '/merge-personal', { force: true });
    const filas = db.prepare('SELECT cuota_num, monto FROM bolsillo_cuotas WHERE compra_id=?').all(yo.C);
    chk('7 personal', mg.s === 200 && filas.length === 1 && filas[0].cuota_num === 6 && filas[0].monto === 5150, 'los 5.150 deberian quedar en la cuota 6 y quedan ' + JSON.stringify(filas) + ' (' + mg.s + ')');
  });

module.exports = [R22, R23, R24, R25];
