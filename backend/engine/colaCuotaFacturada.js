// backend/engine/colaCuotaFacturada.js — Interes de la ULTIMA cuota de un plan, cobrado un mes despues.
//
// La cuota que se factura en un corte devenga interes hasta el dia en que se paga (Bancolombia, ver
// interesCuotaFacturadaHastaPago en engine/amortizacion.js), y ese interes lo cobra el extracto
// SIGUIENTE. Mientras el plan sigue vivo lo cobra su proxima cuota; pero la ULTIMA cuota no tiene
// "proxima": el banco igual cobra ese interes el mes siguiente, cuando en el motor el plan ya no tiene
// filas. Sin esta cola, la proyeccion del mes siguiente al fin de varios planes quedaba corta en un
// orden del 4% del interes del mes (medido en oct-2026, con cinco planes que terminaban en septiembre).
//
// Es el UNICO sitio que la calcula: lo usan calcExtracto (pago minimo y total), la card de intereses del
// dashboard, lo que debe un tercero (helpers/deudaTercero, v7.1.4) y la simulacion de una reprogramacion
// (helpers/simulacionCuotas), para que ninguna vista pueda contarla distinto.
'use strict';
const { calcularAmortizacionDiferida, calcularAmortizacionAvance, interesCuotaFacturadaHastaPago, reglasDe, fechaPagoPara } = require('./amortizacion');
const { addMonths, primerCorteAvance } = require('../helpers/dates');
const { nuOptsDif, avanceOpts } = require('../helpers/banco');

const cicloAnterior = (c) => {
  const [y, m] = String(c).split('-').map(Number);
  return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
};

// Interes final de UN plan, a partir de su tabla de amortizacion: lo que devenga la ultima cuota desde su
// corte hasta que se paga, y que cobra el corte siguiente. null si no hay (otro banco, tasa 0, pago el dia
// del corte). { capital, fechaCorte (el corte que lo cobra), corteReal (solo donde se sabe cual es: RappiCard), ciclo, interes } con `interes` SIN redondear.
// opts: los mismos con que se amortizo el plan (fecha de pago y reglas del banco).
function interesFinalDeTabla(tabla, tasaMV, opts) {
  const ultima = tabla && tabla[tabla.length - 1];
  if (!ultima || !opts) return null;
  const delDia = addMonths(ultima.fechaCorte, 1), ciclo = delDia.slice(0, 7);
  const reglas = reglasDe(opts, ciclo), fechaPagoDe = fechaPagoPara(opts, ciclo);
  if (!fechaPagoDe) return null;
  const corteDe = (reglas && reglas.corteDe) || null, previo = ultima.fechaCorte.slice(0, 7);
  const corteSiguiente = corteDe ? corteDe(ciclo) : delDia, corteUltima = corteDe ? corteDe(previo) : ultima.fechaCorte;
  const diasPeriodo = Math.round((new Date(corteSiguiente + 'T12:00:00') - new Date(corteUltima + 'T12:00:00')) / 86400000);
  const interes = interesCuotaFacturadaHastaPago(fechaPagoDe, 1, ultima.cuotaCapital, corteUltima, diasPeriodo,
    reglas ? reglas.tasaEn(reglas.tasaDelMesFacturado ? previo : ciclo, tasaMV) : tasaMV, reglas && reglas.diaPago);
  if (!(interes > 0)) return null;
  return { capital: ultima.cuotaCapital, fechaCorte: corteSiguiente, corteReal: corteDe ? corteSiguiente : null, ciclo, interes };
}

// { total, detalle: [{ tipo, etiqueta, fecha, capital, interes }] } del ciclo `cicloStr` para una tarjeta.
// Solo hay cola donde se sabe que la cuota facturada devenga hasta el pago (Bancolombia, y RappiCard desde que
// rigen sus reglas): para el resto devuelve 0 siempre.
function interesColaCuotasFinales(db, tarjetaId, cicloStr) {
  const out = { total: 0, detalle: [] };
  const previo = cicloAnterior(cicloStr);
  const agregar = (tipo, etiqueta, fecha, tabla, tasa, opts) => {
    const fin = interesFinalDeTabla(tabla, tasa, opts);
    if (!fin) return;
    out.total += fin.interes;
    out.detalle.push({ tipo, etiqueta, fecha, capital: Math.round(fin.capital), interes: Math.round(fin.interes * 100) / 100 });
  };

  // Filtro barato ANTES de amortizar: solo los planes cuya ultima cuota cae, por calendario, en el ciclo
  // anterior. Incluye los ya liquidados, que es justo el estado en que quedan al terminar.
  db.prepare("SELECT * FROM diferidas WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(tarjetaId).forEach(d => {
    if (!d.fecha_primer_corte || !(d.num_cuotas > 0)) return;
    if (addMonths(d.fecha_primer_corte, d.num_cuotas - 1).slice(0, 7) !== previo) return;
    const opts = nuOptsDif(db, d);
    if (!fechaPagoPara(opts, cicloStr)) return;
    const abonos = db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id);
    const tabla = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, abonos, opts).tabla;
    const ultima = tabla[tabla.length - 1];
    if (ultima && ultima.fechaCorte.slice(0, 7) === previo) agregar('diferida', d.etiqueta, d.fecha_compra, tabla, d.tasa_mv, opts);
  });

  db.prepare("SELECT * FROM avances WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(tarjetaId).forEach(av => {
    if (!av.fecha_desembolso || !(av.plazo > 0)) return;
    if (addMonths(primerCorteAvance(av.fecha_desembolso, av.dia_corte), av.plazo - 1).slice(0, 7) !== previo) return;
    const opts = avanceOpts(db, av.tarjeta_id);
    if (!fechaPagoPara(opts, cicloStr)) return;
    const abonos = db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id);
    const tabla = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte, abonos, av.comision, opts).tabla;
    const ultima = tabla[tabla.length - 1];
    if (ultima && ultima.fechaCorte.slice(0, 7) === previo) agregar('avance', av.etiqueta, av.fecha_desembolso, tabla, av.tasa_mv, opts);
  });

  out.total = Math.round(out.total * 100) / 100;
  return out;
}

module.exports = { interesColaCuotasFinales, interesFinalDeTabla };
