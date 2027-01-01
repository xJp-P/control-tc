'use strict';
// backend/routes/ia/_planes.js — Cada compra a cuotas contra lo que el banco IMPRIME de ella (v7.2.0).
//
// POR QUE EXISTE: la conciliacion comparaba el saldo de cada plan (compararSaldosPlanes) pero nunca su TASA
// ni su INTERES, y una diferencia ahi solo se veia como unos pesos sin dueño en el total de intereses.
// RappiCard imprime la tasa de cada compra y, desde dic-2026, tambien su interes del mes: con eso cada
// compra se comprueba sola, sin modelar nada y sin esperar a que el total no cuadre.
//
// Lo que NO se mira es el "N de M": RappiCard reinicia ese conteo cuando cambia la tasa ("2 de 3" pasa a
// "1 de 2") y el plan sigue siendo el mismo. Lo que identifica al plan es su valor, y lo que dice si
// cambio es la cuota del mes y el saldo que queda.
const { planesDeLaApp, emparejarPlanes, severidadPorMonto, esConceptoDePago } = require('./_detectores');

const TOL_TASA = 0.00002;      // decimal mensual: 0,002 puntos. Mas fino que eso es redondeo de la E.A. impresa
const TOL_INTERES = 5;         // pesos: un cambio de tasa a mitad de periodo ya mueve un par
const TOL_CUOTA = 2, TOL_SALDO = 100;
const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
const pct = (t) => (t * 100).toLocaleString('es-CO', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) + '%';
const r2 = (n) => Math.round(n * 100) / 100;
const dias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);

// { comparados, sin_pareja, discrepancias, detalle, interes_impreso, dias, desde, corte }
// `periodo` = { desde, corte } impresos; sin el no se comprueba el interes, solo la tasa.
function compararInteresPlanes(db, tarjetaId, ciclo, planesBanco, periodo) {
  const out = { comparados: 0, sin_pareja: 0, discrepancias: [], detalle: [], interes_impreso: null, dias: null, desde: null, corte: null };
  if (!Array.isArray(planesBanco) || !planesBanco.length || !tarjetaId || !ciclo) return out;
  const conInteres = planesBanco.filter(b => b.interes != null);
  if (conInteres.length === planesBanco.length) out.interes_impreso = r2(conInteres.reduce((s, b) => s + b.interes, 0));
  if (periodo && periodo.desde && periodo.corte) { out.dias = dias(periodo.desde, periodo.corte) + 1; out.desde = periodo.desde; out.corte = periodo.corte; }
  const app = planesDeLaApp(db, tarjetaId, ciclo);
  const pares = emparejarPlanes(planesBanco, app);
  out.sin_pareja = planesBanco.length - pares.length;
  pares.forEach(({ banco: b, app: p }) => {
    out.comparados++;
    // Saldo sobre el que corre el interes de ESTE mes: lo que quedaba antes de facturar la cuota.
    const base = r2((Number(b.saldo) || 0) + (Number(b.cuota) || 0));
    // La primera vez el interes corre desde el dia de la compra, incluido; despues, el periodo completo.
    const nueva = !!(out.dias && b.fecha && b.fecha >= periodo.desde);
    const d = out.dias ? (nueva ? dias(b.fecha, periodo.corte) + 1 : out.dias) : null;
    const tBanco = Number(b.tasa) > 0 ? Number(b.tasa) : null, tApp = Number(p.tasa) || 0;
    const nombre = '"' + p.etiqueta + '" (' + fmt(b.valor) + ' del ' + b.fecha + ')';
    const esperado = (tBanco && d) ? r2(base * tBanco * d / 30) : null;
    const fila = { etiqueta: p.etiqueta, valor: b.valor, tasa_banco: tBanco, tasa_app: tApp, interes_banco: b.interes != null ? b.interes : null, interes_esperado: esperado, dias: d };
    out.detalle.push(fila);
    const comun = {
      compra_id: p.compra_ids[0] != null ? p.compra_ids[0] : null, compra_ids: p.compra_ids,
      plan: { etiqueta: p.etiqueta, valor: b.valor, diferida_ids: p.diferida_ids || [], base, dias: d },
      // En 0 a proposito: el total de intereses ya trae el impacto, y sumarlo otra vez lo contaria doble.
      impacto_pago_minimo: 0, dentro_de_intereses: true, determinista: true, accion_sugerida: { operacion: 'ninguna', parametros: {} },
    };
    if (tBanco && Math.abs(tBanco - tApp) > TOL_TASA) {
      const efecto = r2(base * (tApp - tBanco) * (d || 30) / 30);      // + la app cobra de MAS
      out.discrepancias.push(Object.assign({
        tipo: 'tasa_plan_distinta',
        descripcion: 'El banco cobra ' + nombre + ' al ' + pct(tBanco) + ' mensual y la app al ' + pct(tApp) + '. Sobre lo que quedaba por pagar (' + fmt(base)
          + ') son ' + fmt(Math.abs(efecto)) + (efecto > 0 ? ' de más' : ' de menos') + ' en la app este mes'
          + (b.interes != null ? '; el banco cobró ' + fmt(b.interes) + ' de interés por esta compra' : '') + '. No cambia lo que falta por pagar de capital.',
        valor_extracto: tBanco, valor_app: tApp, efecto_interes: efecto, severidad: severidadPorMonto(efecto),
      }, comun));
    }
    if (b.interes != null && esperado != null && Math.abs(b.interes - esperado) > Math.max(TOL_INTERES, esperado * 0.01)) {
      const dif = r2(b.interes - esperado);
      out.discrepancias.push(Object.assign({
        tipo: 'interes_plan_distinto',
        descripcion: 'El banco cobra ' + fmt(b.interes) + ' de interés por ' + nombre + ', pero con el saldo (' + fmt(base) + '), la tasa (' + pct(tBanco) + ') y los días (' + d
          + ') que él mismo imprime serían ' + fmt(esperado) + ': ' + (dif > 0 ? 'cobra ' + fmt(dif) + ' de más' : 'cobra ' + fmt(-dif) + ' de menos')
          + '. Puede ser un cambio de tasa a mitad del periodo o un cargo que no aparece explicado: pregúntale al banco.',
        valor_extracto: b.interes, valor_app: esperado, diferencia: dif, severidad: severidadPorMonto(dif),
      }, comun));
    }
  });
  return out;
}

// Una "reprogramacion" que solo es la numeracion reiniciada: la IA lee "1 de 2", ve "2/3" en la app y propone
// cambiar las cuotas. Si la cuota de este mes y el saldo son los mismos, el plan no cambio y la propuesta se
// descarta. Devuelve cuantas quito.
function descartarReprogramacionAparente(resu, db, tarjetaId, ciclo, planesBanco) {
  if (!resu || !Array.isArray(resu.discrepancias) || !Array.isArray(planesBanco) || !planesBanco.length) return 0;
  const iguales = new Set();
  emparejarPlanes(planesBanco, planesDeLaApp(db, tarjetaId, ciclo)).forEach(({ banco: b, app: p }) => {
    if (Math.abs(Number(b.cuota) - p.capital) <= TOL_CUOTA && Math.abs(Number(b.saldo) - p.saldo) <= TOL_SALDO) p.compra_ids.forEach(id => iguales.add(Number(id)));
  });
  const antes = resu.discrepancias.length;
  resu.discrepancias = resu.discrepancias.filter(d => {
    const acc = (d && d.accion_sugerida) || {}, op = acc.operacion;
    if (!d || !(d.tipo === 'cuota_reprogramada' || op === 'reprogramar_cuotas')) return true;
    const id = d.compra_id != null ? d.compra_id : (acc.parametros || {}).compra_id;
    return !(id != null && iguales.has(Number(id)));
  });
  return antes - resu.discrepancias.length;
}

// Donde la app ya comparo cada plan con el papel (cuota N de M, lo que cobra este mes y lo que queda), esa comparacion
// es la unica voz sobre las cuotas de la compra: sobra lo que la IA diga de ellas, este el plan igual o distinto, y
// tambien la misma cuota repetida como compra que falta o con otro monto. Devuelve cuantas quito.
const DEL_PLAN = { cuota_reprogramada: 1, monto_erroneo: 1 };
function descartarLoDichoDelPlan(resu, saldos) {
  if (!resu || !Array.isArray(resu.discrepancias) || !saldos) return 0;
  const cambiados = saldos.discrepancias.filter(d => d.tipo === 'cuota_reprogramada');
  const iguales = new Set((saldos.iguales || []).map(Number)), distintos = new Set(cambiados.flatMap(d => d.compra_ids).map(Number));
  const cerca = (a, b) => Math.abs(Number(a) - Number(b)) <= TOL_CUOTA;
  const antes = resu.discrepancias.length;
  resu.discrepancias = resu.discrepancias.filter(d => {
    if (!d || d.determinista) return true;
    const acc = d.accion_sugerida || {}, par = acc.parametros || {}, id = Number(d.compra_id != null ? d.compra_id : par.compra_id);
    const cuotas = d.tipo === 'cuota_reprogramada' || acc.operacion === 'reprogramar_cuotas';
    if (iguales.has(id)) return !cuotas;
    if (distintos.has(id)) return !(cuotas || DEL_PLAN[d.tipo]);
    if (!(OMITIDAS[d.tipo] || acc.operacion === 'crear_compra' || acc.operacion === 'crear_diferida_omitida')) return true;
    const montos = [d.valor_extracto, par.valor_cop, par.valor, par.monto, par.capital].filter(v => Number(v) > 0);
    return !cambiados.some(x => montos.some(v => cerca(v, x.valor_extracto) || cerca(v, x.plan.valor)));
  });
  return antes - resu.discrepancias.length;
}

// Un PAGO que la IA tomo por compra. El diseño nuevo de RappiCard lo imprime en positivo: "crear compra" ahi
// registraria como gasto la plata con que se pago el mes anterior. Se quita si su monto es el de un pago leido
// del extracto y ninguna compra del papel vale lo mismo. Devuelve cuantas quito.
const OMITIDAS = { compra_omitida: 1, diferida_omitida: 1 };
function descartarPagosComoCompra(resu, negativos, lineas) {
  if (!resu || !Array.isArray(resu.discrepancias)) return 0;
  const pagos = (negativos || []).filter(p => p && esConceptoDePago(p.concepto)).map(p => Number(p.monto));
  if (!pagos.length) return 0;
  const cerca = (a, b) => Math.abs(Number(a) - Number(b)) <= 2;
  const antes = resu.discrepancias.length;
  resu.discrepancias = resu.discrepancias.filter(d => {
    const acc = (d && d.accion_sugerida) || {}, par = acc.parametros || {};
    if (!d || !(OMITIDAS[d.tipo] || acc.operacion === 'crear_compra' || acc.operacion === 'crear_diferida_omitida')) return true;
    const montos = [d.valor_extracto, par.valor_cop, par.valor, par.monto, par.capital].filter(v => Number(v) > 0);
    if (!montos.some(v => pagos.some(p => cerca(v, p)))) return true;
    return (lineas || []).some(l => montos.some(v => cerca(v, l.monto)));
  });
  return antes - resu.discrepancias.length;
}

module.exports = { compararInteresPlanes, descartarLoDichoDelPlan, descartarReprogramacionAparente, descartarPagosComoCompra };
