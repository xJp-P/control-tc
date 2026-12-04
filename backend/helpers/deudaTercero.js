// backend/helpers/deudaTercero.js — lo que un tercero debe por una compra DIFERIDA, cuota por cuota.
//
// ÚNICA fuente para las dos pantallas que lo muestran: la tarjeta "Me deben" del Resumen
// (routes/dashboard.js) y la pestaña Terceros (routes/terceros.js). Antes cada una tenía su copia, y
// Terceros además escondía en SQL los planes liquidados comparando el bolsillo total contra el CAPITAL
// de la compra: un plan cuyo reembolso cubría el capital pero no todo el interés salía en "Me deben" y
// desaparecía de Terceros (descuadre corregido en v7.1.1). Ahora las dos leen esta cuenta
// y Terceros solo oculta un plan liquidado cuando esta deuda es cero o el tercero está marcado "Recibido".
//
// Regla (sin cambios respecto de las dos copias): cada cuota vale su total de la amortización (capital
// + interés) y lo que el tercero ya puso en el bolsillo de ESA cuota deja de contar como deuda, capado a
// [0, total]. No se excluye una cuota por estar vencida: que el banco ya la facturara no significa que
// el deudor la haya pagado. USD: el valor en dólares se prorratea entre las cuotas no cubiertas.
const { calcularAmortizacionDiferida } = require('../engine/amortizacion');
const { nuOptsDif } = require('./banco');

// Diferida vinculada a la compra: por diferida_id, o por (tarjeta, etiqueta, fecha) en las viejas.
function diferidaDeCompra(db, c) {
  return c.diferida_id
    ? db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id)
    : db.prepare('SELECT * FROM diferidas WHERE tarjeta_id=? AND etiqueta=? AND fecha_compra=?').get(c.tarjeta_id, c.descripcion, c.fecha);
}

// c: fila de `compras` (id, tarjeta_id, valor_cop, valor_usd, diferida_id, descripcion, fecha).
// opts.hoy: 'YYYY-MM-DD' para marcar `pagada` (corte vencido). opts.conCicloPagado: además consulta si
// el extracto del ciclo de cada cuota ya se pagó al banco (lo usa la fila de Terceros).
// Devuelve null si la compra no tiene diferida; si no { dif, cuotas, pendiente, pendienteUsd }.
function deudaDiferidaTercero(db, c, opts) {
  const o = opts || {};
  const dif = diferidaDeCompra(db, c);
  if (!dif) return null;
  const amort = calcularAmortizacionDiferida(c.valor_cop, dif.tasa_mv, dif.num_cuotas, dif.fecha_compra, dif.fecha_primer_corte, null, nuOptsDif(db, dif));
  const bolMap = {};
  db.prepare('SELECT cuota_num, monto FROM bolsillo_cuotas WHERE compra_id=?').all(c.id)
    .forEach(b => { bolMap[b.cuota_num] = Math.round(b.monto); });
  const extCiclo = o.conCicloPagado ? db.prepare('SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?') : null;
  const cuotas = amort.tabla.map(r => {
    const total = Math.round(r.totalPagar);
    const bolsillo = bolMap[r.numCuota] || 0;
    const q = {
      num: r.numCuota,
      fecha_corte: r.fechaCorte,
      capital: Math.round(r.cuotaCapital),
      interes: Math.round(r.interesTotal),
      total,
      pagada: o.hoy ? r.fechaCorte < o.hoy : undefined,
    };
    // ciclo_pagado: el extracto del ciclo de ESTA cuota ya se pagó al banco. NO confundir con `pagada`
    // (solo corte vencido): entre el corte y la fecha límite el corte venció pero el extracto no se pagó.
    if (extCiclo) {
      const ext = extCiclo.get(c.tarjeta_id, String(r.fechaCorte).slice(0, 7));
      q.ciclo_pagado = !!(ext && ext.estado === 'pagado');
    }
    q.monto_bolsillo_cuota = bolsillo;
    q.cubierta_bolsillo = bolsillo >= total;
    return q;
  });
  const pendiente = cuotas.reduce((s, q) => s + Math.max(0, q.total - Math.min(q.monto_bolsillo_cuota, q.total)), 0);
  const pendientesCount = cuotas.filter(q => !q.cubierta_bolsillo).length;
  const pendienteUsd = (c.valor_usd && c.valor_usd > 0) ? (c.valor_usd / dif.num_cuotas) * pendientesCount : 0;
  return { dif, cuotas, pendiente, pendienteUsd };
}

module.exports = { deudaDiferidaTercero, diferidaDeCompra };
