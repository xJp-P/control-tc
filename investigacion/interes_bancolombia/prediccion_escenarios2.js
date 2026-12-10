// investigacion/interes_bancolombia/prediccion_escenarios2.js
// PRE-REGISTRO (version 2) de un cargo INTERESES CORRIENTES bajo ESCENARIOS. Misma formula que
// prediccion_escenarios.js (sellada el 1-nov-2026, que se deja INTACTA para que siga reproduciendo su
// sello) con las preguntas que dejo abiertas el veredicto de noviembre (Fase D):
//
//   corte_actual  el dia en que corta ESTE ciclo: el que supone la app o uno alternativo (oct-2026 corto el
//                 31, nov-2026 el 30: ultimo dia del mes?). Escala el periodo de todos los planes y avances.
//   corte_prev    el corte del ciclo anterior: el de la app o el que imprimio el banco (si coinciden, una sola).
//   tasa          que tasa cobra el banco a una DIFERIDA en este ciclo, dada la serie de tasas del mes:
//                   propia                       la de origen del plan (lo que hace hoy la app)
//                   min(origen, vigente del mes)
//                   vigente del mes               la del mes aunque sea MAYOR que la de origen
//                   minima historica              la menor tasa de cualquier mes desde el origen del plan
//                 Mientras la vigente bajaba (oct y nov) las cuatro coincidian salvo la propia; un mes con la
//                 vigente al alza las separa. Los avances y los planes al 0% conservan su tasa (oct-2026 imprimio
//                 los avances con su tasa de origen aunque la vigente era mayor).
//   intl          el interes internacional de las compras 1/1 del ciclo ANTERIOR que el banco cobra en este:
//                 hasta el corte anterior con las fechas que imprimio el banco, hasta el corte anterior con las
//                 fechas de la app, hasta el pago del extracto anterior, o ninguno.
//   abono         si el plan con un abono a capital en el ciclo anterior devenga sobre el saldo YA rebajado
//                 (lo que hace la app) o sobre el saldo sin el abono.
//   pago          el dia del pago UNICO del extracto anterior (columnas). Con abonos parciales, el veredicto
//                 usa los ordenes de aplicacion de veredicto_interes.js, como en noviembre.
//
// Chequeo de consistencia antes de predecir: con TODOS los supuestos de la app (sus cortes, tasa propia,
// el dia de pago que supone el motor, el intl del propio ciclo y el abono aplicado) el modelo tiene que
// reproducir al peso el interes que la app proyecta. Si no, aborta.
//
// Solo lectura; parametros y salida en docs/temp/ (ignorado). Al repo va solo el SHA-256 de la salida.
//   { "tarjeta": "...", "ciclo": "AAAA-MM",
//     "corte_anterior_banco": "AAAA-MM-DD", "corte_actual_alternativo": "AAAA-MM-DD",
//     "tasas_por_mes": { "AAAA-MM": 0.0, ... },              // desde el origen del plan mas viejo hasta el ciclo
//     "intl_banco": [["AAAA-MM-DD", valor, tasa, "etiqueta"], ...],   // compras 1/1 intl del ciclo anterior, como las imprimio el banco
//     "plan_con_abono": { "descripcion": "...", "fecha_app": "AAAA-MM-DD" },
//     "pago_desde": "AAAA-MM-DD", "pago_hasta": "AAAA-MM-DD", "pago_referencia": "AAAA-MM-DD",
//     "nombre_salida": "..." }
//
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe \
//     investigacion/interes_bancolombia/prediccion_escenarios2.js <copia de data.db> <docs/temp/escenarios_AAAA-MM.json>
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
const { calcExtracto } = require(path.join(ROOT, 'backend/engine/extracto.js'));
const { calcularAmortizacionDiferida, calcularAmortizacionAvance } = require(path.join(ROOT, 'backend/engine/amortizacion.js'));
const { nuOptsDif, avanceOpts } = require(path.join(ROOT, 'backend/helpers/banco.js'));
const { desgloseIntereses } = require(path.join(ROOT, 'backend/services/movimientos.js'));
const { daysBetween, addDays } = require(path.join(ROOT, 'backend/helpers/dates.js'));

const [dbPath, rutaJson] = process.argv.slice(2);
if (!dbPath || !rutaJson) { console.error('Uso: prediccion_escenarios2.js <data.db> <parametros.json>'); process.exit(2); }
const J = JSON.parse(fs.readFileSync(rutaJson, 'utf8'));
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const r2 = n => Math.round(n * 100) / 100;
const cicloAnterior = c => { const [y, m] = c.split('-').map(Number); return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0'); };
const cicloSiguiente = c => { const [y, m] = c.split('-').map(Number); return m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0'); };
const mesDe = f => String(f).slice(0, 7);

const tjs = db.prepare('SELECT * FROM tarjetas WHERE nombre=?').all(J.tarjeta);
if (tjs.length !== 1) { console.error('La tarjeta "' + J.tarjeta + '" no es unica o no existe.'); process.exit(1); }
const T = tjs[0].id;
const C = J.ciclo, P = cicloAnterior(C);
const calc = calcExtracto(db, T, C, false);
const corteApp = calc.fechaCorte;
const cortePrevApp = calcExtracto(db, T, P, true).fechaCorte;
const diasPeriodoApp = daysBetween(cortePrevApp, corteApp);
const CORTES_PREV = { app: cortePrevApp };
if (J.corte_anterior_banco && J.corte_anterior_banco !== cortePrevApp) CORTES_PREV.banco = J.corte_anterior_banco;
const CORTES_ACT = { app: corteApp };
if (J.corte_actual_alternativo && J.corte_actual_alternativo !== corteApp) CORTES_ACT.alternativo = J.corte_actual_alternativo;
const dg = desgloseIntereses(db, T, C, calc);

// Tasas por variante (solo diferidas con tasa > 0).
const SERIE = J.tasas_por_mes || {};
const tasaMes = m => { if (!(Number(SERIE[m]) > 0)) throw new Error('Falta la tasa del mes ' + m + ' en tasas_por_mes'); return Number(SERIE[m]); };
const minimaDesde = (desde, hasta) => { let t = Infinity; for (let m = desde; m <= hasta; m = cicloSiguiente(m)) t = Math.min(t, tasaMes(m)); return t; };
const TASAS = {
  'propia': (t) => t,
  'min(origen, vigente del mes)': (t, orig, mes) => Math.min(t, tasaMes(mes)),
  'vigente del mes': (t, orig, mes) => tasaMes(mes),
  'minima historica': (t, orig, mes) => Math.min(t, minimaDesde(orig, mes)),
};
const factor = (variante, x) => (!x.esDif || !(x.tasa > 0)) ? 1 : TASAS[variante](x.tasa, x.mesOrigen, C) / x.tasa;
const origenDe = d => { const c = db.prepare('SELECT fecha FROM compras WHERE diferida_id=? ORDER BY fecha LIMIT 1').get(d.id); return c ? c.fecha : d.fecha_compra; };

// Plan con abono a capital (por descripcion + fecha de la app, NUNCA por id).
let idAbono = null;
if (J.plan_con_abono) {
  const fs_ = db.prepare("SELECT id FROM diferidas WHERE tarjeta_id=? AND etiqueta=? AND fecha_compra=? AND estado='activo'").all(T, J.plan_con_abono.descripcion, J.plan_con_abono.fecha_app);
  if (fs_.length !== 1) throw new Error('El plan con abono no es unico o no existe (' + fs_.length + ')');
  idAbono = fs_[0].id;
}

// 1. Periodo, diferido de cuota 1 y arrastre por plan del ciclo (de las amortizaciones, igual que el desglose).
const filasCiclo = [];
db.prepare("SELECT * FROM diferidas WHERE tarjeta_id=? AND estado='activo'").all(T).forEach(d => {
  const o = nuOptsDif(db, d);
  const abonos = db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id);
  const fila = tabla => tabla.find(r => r.fechaCorte.slice(0, 7) === C);
  const f = fila(calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, abonos, o).tabla);
  if (!f) return;
  const gracia = !!(o && o.esBancolombia);
  const partes = r => {
    const cuotaFact = (gracia && r.numCuota === 1) ? 0 : (r.interesCuotaFacturada || 0);
    return (gracia && r.numCuota === 1) ? 0 : r.interesPeriodo - cuotaFact;
  };
  const x = {
    id: d.id, etiqueta: d.etiqueta, esDif: true, tasa: d.tasa_mv, mesOrigen: mesDe(origenDe(d)), numCuota: f.numCuota,
    periodo: partes(f),
    diferido1: (gracia && f.numCuota === 2) ? f.interesTotal - f.interesPeriodo : 0,
    arrastre: (f.numCuota === 1 && o && Number(o.interesArrastrado) > 0) ? Number(o.interesArrastrado) : 0,
  };
  if (d.id === idAbono) {
    const sin = fila(calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, [], o).tabla);
    x.conAbono = true; x.periodoSinAbono = partes(sin); x.saldoCon = f.saldoInicial; x.saldoSin = sin.saldoInicial;
  }
  filasCiclo.push(x);
});
db.prepare("SELECT * FROM avances WHERE tarjeta_id=? AND estado='activo'").all(T).forEach(av => {
  const t = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte,
    db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id), av.comision, avanceOpts(db, T)).tabla;
  const f = t.find(r => r.fechaCorte.slice(0, 7) === C);
  if (f) filasCiclo.push({ id: 'av' + av.id, etiqueta: 'avance', esDif: false, tasa: av.tasa_mv, periodo: f.interes - (f.interesCuotaFacturada || 0), diferido1: 0, arrastre: 0 });
});

// 2. Lo facturado en el ciclo anterior, que devenga desde ESE corte hasta el pago (cuotas, ultimas cuotas, avances).
const items = [];
db.prepare("SELECT * FROM diferidas WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(T).forEach(d => {
  const o = nuOptsDif(db, d);
  if (!o || !o.fechaPagoDe) return;
  const t = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte,
    db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id), o).tabla;
  const f = t.find(r => r.fechaCorte.slice(0, 7) === P);
  const base = { esDif: true, tasa: d.tasa_mv, mesOrigen: mesDe(origenDe(d)) };
  if (f) items.push(Object.assign({ cap: f.cuotaCapital }, base));
  if (!f && d.fecha_primer_corte && d.fecha_primer_corte.slice(0, 7) === C && o.capitalFacturadoPrevio > 0) items.push(Object.assign({ cap: o.capitalFacturadoPrevio }, base));
});
db.prepare("SELECT * FROM avances WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(T).forEach(av => {
  const o = avanceOpts(db, T);
  if (!o || !o.fechaPagoDe) return;
  const t = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte,
    db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id), av.comision, o).tabla;
  const f = t.find(r => r.fechaCorte.slice(0, 7) === P);
  if (f) items.push({ cap: f.cuotaCapital, esDif: false, tasa: av.tasa_mv });
});
const termino = (cortePrev, corteAct, pago, tasa) => {
  const tope = daysBetween(cortePrev, corteAct);
  const dias = Math.max(0, Math.min(tope, daysBetween(cortePrev, pago)));
  return items.reduce((s, it) => s + it.cap * it.tasa * factor(tasa, it) * dias / 30, 0);
};

// 3. Intl de las compras 1/1 del ciclo anterior (lo que el banco cobra en este) y el del propio ciclo segun la app.
const intlQ = "SELECT fecha, valor_cop, tasa_intl, descripcion FROM compras WHERE tarjeta_id=? AND ciclo=? AND es_internacional=1 AND estado<>'diferida' AND COALESCE(anulada,0)=0 AND COALESCE(reversada,0)=0 ORDER BY fecha";
const intlApp = db.prepare(intlQ).all(T, P).map(c => ({ fecha: c.fecha, valor: c.valor_cop, tasa: c.tasa_intl || tasaMes(mesDe(c.fecha)), etiqueta: c.descripcion }));
const intlBanco = (J.intl_banco || []).map(([fecha, valor, tasa, etiqueta]) => ({ fecha, valor, tasa: tasa || tasaMes(mesDe(fecha)), etiqueta: etiqueta || '' }));
const intlDe = (filas, hasta) => filas.reduce((s, c) => s + c.valor * c.tasa * Math.max(0, daysBetween(c.fecha, hasta)) / 30, 0);
const INTL = {
  'anterior hasta su corte, fechas del banco': (cp) => intlDe(intlBanco, cp),
  'anterior hasta su corte, fechas de la app': (cp) => intlDe(intlApp, cp),
  'anterior hasta el pago, fechas del banco': (cp, pago) => intlDe(intlBanco, pago),
  'ninguno': () => 0,
};
const intlCiclo = calc.interesesComprasIntl || 0;

// 4. Modelo por escenario.
function modelo({ cortePrev, corteAct, tasa, pago, intl, abono }) {
  const escala = daysBetween(cortePrev, corteAct) / diasPeriodoApp;
  let periodo = 0, dif1 = 0, arr = 0, planAbono = 0;
  filasCiclo.forEach(f => {
    const v = ((f.conAbono && abono === 'sin') ? f.periodoSinAbono : f.periodo) * factor(tasa, f) * escala;
    periodo += v;
    if (f.conAbono) planAbono = v;
    dif1 += f.diferido1 * factor(tasa, f);
    arr += f.arrastre;
  });
  const t = termino(cortePrev, corteAct, pago, tasa);
  const i = typeof intl === 'number' ? intl : INTL[intl](cortePrev, pago);
  return { total: periodo + dif1 + arr + t + i, periodo, planAbono, diferido1: dif1, arrastre: arr, termino: t, intl: i };
}

// Consistencia: todos los supuestos de la app -> el interes que la app proyecta, al peso.
const ePrev = calcExtracto(db, T, P, true);
const optsTj = avanceOpts(db, T);
const pagoApp = optsTj && optsTj.fechaPagoDe ? optsTj.fechaPagoDe(P, ePrev.fechaCorte) : ePrev.fechaPago;
const comoApp = modelo({ cortePrev: cortePrevApp, corteAct: corteApp, tasa: 'propia', pago: pagoApp, intl: intlCiclo, abono: 'con' });
const consistencia = { modelo_con_supuestos_app: r2(comoApp.total), app: dg.total_app, diferencia: r2(comoApp.total - dg.total_app), pago_supuesto: pagoApp };
if (Math.abs(comoApp.total - dg.total_app) > 1) { console.error('INCONSISTENCIA: el modelo no reproduce la proyeccion de la app', consistencia); process.exit(1); }
const sumaBanco = r2(intlBanco.reduce((s, c) => s + c.valor, 0)), sumaApp = r2(intlApp.reduce((s, c) => s + c.valor, 0));
if (intlBanco.length && Math.abs(sumaBanco - sumaApp) > 1) { console.error('Las compras intl del banco (' + sumaBanco + ') no cuadran con las de la app (' + sumaApp + ')'); process.exit(1); }

// 5. Tabla: corte anterior x corte actual x tasa x intl x abono, por dia de pago.
const fechas = [];
for (let f = J.pago_desde; f <= J.pago_hasta; f = addDays(f, 1)) fechas.push(f);
const ABONO = idAbono ? ['con', 'sin'] : ['con'];
const escenarios = [];
for (const [ncp, cp] of Object.entries(CORTES_PREV)) for (const [nca, ca] of Object.entries(CORTES_ACT))
  for (const tasa of Object.keys(TASAS)) for (const intl of Object.keys(INTL)) for (const abono of ABONO) {
    const fila = { corte_anterior: ncp + ' (' + cp + ')', corte: nca + ' (' + ca + ')', tasa, intl, abono_plan: abono, por_fecha_de_pago: {} };
    fechas.forEach(x => { fila.por_fecha_de_pago[x] = Math.round(modelo({ cortePrev: cp, corteAct: ca, tasa, pago: x, intl, abono }).total); });
    escenarios.push(fila);
  }

// 6. Cuanto mueve cada pregunta, una a la vez, desde una base (el dia de pago de referencia).
const ref = J.pago_referencia || fechas[fechas.length - 1];
const BASE = { cortePrev: cortePrevApp, corteAct: corteApp, tasa: 'propia', pago: ref, intl: Object.keys(INTL)[0], abono: 'con' };
const mBase = modelo(BASE);
const mueve = (nombre, cambio) => { const m = modelo(Object.assign({}, BASE, cambio)); return { pregunta: nombre, total: Math.round(m.total), mueve: Math.round(m.total - mBase.total) }; };
const separaciones = [];
Object.entries(CORTES_PREV).filter(([n]) => n !== 'app').forEach(([n, cp]) => separaciones.push(mueve('corte anterior ' + n + ' (' + cp + ')', { cortePrev: cp })));
Object.entries(CORTES_ACT).filter(([n]) => n !== 'app').forEach(([n, ca]) => separaciones.push(mueve('corte ' + n + ' (' + ca + ')', { corteAct: ca })));
Object.keys(TASAS).filter(t => t !== 'propia').forEach(t => separaciones.push(mueve('tasa: ' + t, { tasa: t })));
Object.keys(INTL).slice(1).forEach(i => separaciones.push(mueve('intl: ' + i, { intl: i })));
if (idAbono) separaciones.push(mueve('plan con abono: devenga sobre el saldo SIN el abono', { abono: 'sin' }));
fechas.filter(f => f !== ref).slice(0, 1).concat(fechas.length > 1 ? [fechas[0]] : []).filter((v, i, a) => a.indexOf(v) === i)
  .forEach(f => separaciones.push(mueve('pago el ' + f + ' en vez del ' + ref, { pago: f })));

const tasasPorPlan = filasCiclo.filter(f => f.esDif && f.tasa > 0).map(f => ({ plan: f.etiqueta, origen: f.mesOrigen, cuota: f.numCuota,
  tasas: Object.fromEntries(Object.keys(TASAS).map(t => [t, r2(TASAS[t](f.tasa, f.mesOrigen, C) * 100 * 10000) / 10000])) }));
const fAbono = filasCiclo.find(f => f.conAbono);
const piezaAbono = fAbono ? { saldo_con_abono: r2(fAbono.saldoCon), saldo_sin_abono: r2(fAbono.saldoSin),
  interes_del_periodo: Object.fromEntries(Object.entries(CORTES_ACT).map(([n, ca]) => [n, Object.fromEntries(Object.keys(TASAS).map(t => [t, {
    con: r2(modelo(Object.assign({}, BASE, { corteAct: ca, tasa: t })).planAbono), sin: r2(modelo(Object.assign({}, BASE, { corteAct: ca, tasa: t, abono: 'sin' })).planAbono) }]))])) } : null;
const piezaIntl = Object.fromEntries(Object.keys(INTL).filter(k => k !== 'ninguno').map(k => {
  const filas = k.includes('app') ? intlApp : intlBanco;
  const hasta = k.includes('pago') ? ref : cortePrevApp;
  return [k + (k.includes('pago') ? ' (pago ' + ref + ')' : ''), filas.map(c => ({ etiqueta: c.etiqueta, fecha: c.fecha, valor: c.valor, tasa: c.tasa, interes: r2(c.valor * c.tasa * Math.max(0, daysBetween(c.fecha, hasta)) / 30) }))];
}));

const salida = { generado: new Date().toISOString(), parametros: J, ciclo: C, corte_app: corteApp, corte_anterior_app: cortePrevApp, consistencia,
  componentes_base: { supuestos: BASE, total: r2(mBase.total), periodo: r2(mBase.periodo), plan_con_abono: r2(mBase.planAbono), diferido_cuota1: r2(mBase.diferido1), arrastre: r2(mBase.arrastre), termino_cuota_facturada: r2(mBase.termino), intl: r2(mBase.intl) },
  separaciones, tasas_por_plan: tasasPorPlan, pieza_plan_con_abono: piezaAbono, pieza_intl: piezaIntl,
  intl_del_ciclo_segun_app: r2(intlCiclo),
  nota: 'Un solo pago del extracto anterior, el dia de la columna. El intl incluido es el de las compras 1/1 del ciclo anterior; si el banco cobra tambien el del propio ciclo, sumar el de las compras internacionales de este ciclo a su cierre. Con abonos parciales, leer con los ordenes de aplicacion (veredicto). Tolerancia del modelo medida en nov-2026: +-1.500.',
  escenarios };
const destino = path.join(ROOT, 'docs', 'temp', (J.nombre_salida || ('prediccion_escenarios_' + C)) + '.json');
const texto = JSON.stringify(salida, null, 2) + '\n';
fs.writeFileSync(destino, texto, 'utf8');
const sha = crypto.createHash('sha256').update(texto, 'utf8').digest('hex');

console.log('Pre-registro de ' + C + ': consistencia ' + JSON.stringify(consistencia));
console.log('Base (pago ' + ref + '): ' + JSON.stringify(salida.componentes_base));
console.log('Cuanto mueve cada pregunta:');
separaciones.forEach(s => console.log('  ' + String(s.total).padStart(9) + '  ' + ((s.mueve > 0 ? '+' : '') + s.mueve).padStart(8) + '  ' + s.pregunta));
console.log('  -> ' + path.relative(ROOT, destino));
console.log('  SHA-256 ' + sha);
