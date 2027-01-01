'use strict';
// backend/helpers/interesIntl.js — interés de las compras internacionales de UNA cuota (Bancolombia Visa).
//
// Lo que hace el banco, medido en 10 extractos (v7.2.0): la compra entra completa en el extracto de su mes,
// sin interés, y el extracto SIGUIENTE cobra los días desde la compra hasta que se pagó. Son dos tramos:
//   1) de la compra a su corte, contando el día de la compra, a la tasa con que nació;
//   2) del corte al pago, sin contar el día del pago, a la menor entre esa tasa y la publicada ese mes
//      (como cualquier cuota ya facturada).
// Hasta noviembre de 2026 la app lo cobraba en el mismo mes y solo hasta el corte. Esos meses ya se pagaron
// con la cifra del extracto y se quedan como estaban: ver REGLAS_DESDE en helpers/reglasInteres.js.
//
// ÚNICA cuenta de este interés: la leen el extracto, el dashboard, el bolsillo, Terceros, la tabla de Compras
// y el asistente. Antes la fórmula estaba repetida en seis sitios.
const { daysBetween, addMonths } = require('./dates');
const { aplicaIntInternacional, fechaPagoDeTarjeta } = require('./banco');
const { corteDeCiclo, siguienteCiclo } = require('./cortes');
const { reglasInteresDe } = require('./reglasInteres');
const { interesCuotaFacturadaHastaPago } = require('../engine/amortizacion');

const TASA_SIN_DATO = 0.01911;
const cicloAnterior = (ciclo) => addMonths(ciclo + '-15', -1).slice(0, 7);

// La tarjeta con lo que necesita la cuenta, o null si no cobra interés por sus compras internacionales.
function tarjetaConIntl(db, tarjetaId) {
  const tj = db.prepare('SELECT id, banco, franquicia, dia_corte, tasa_mv_avances FROM tarjetas WHERE id=?').get(tarjetaId);
  if (!tj || !aplicaIntInternacional(tj.banco, tj.franquicia)) return null;
  return Object.assign(tj, { reglas: reglasInteresDe(db, tj.id) });
}

const tasaDe = (tj, c) => (c.tasa_intl != null ? c.tasa_intl : (tj.tasa_mv_avances || TASA_SIN_DATO));
const corteDe = (tj, ciclo) => corteDeCiclo(ciclo, tj.dia_corte || 30);

// La cuenta de antes: de la compra a su corte, en el mismo mes. En pesos enteros.
function hastaElCorte(tj, c, saldo) {
  const dias = daysBetween(c.fecha, corteDe(tj, c.ciclo));
  return saldo > 0 && dias > 0 ? Math.round(saldo * tasaDe(tj, c) * (dias / 30)) : 0;
}

// Los dos tramos que cobra el extracto siguiente. En pesos enteros.
function hastaElPago(db, tj, c, saldo) {
  if (!(saldo > 0)) return 0;
  const corte = corteDe(tj, c.ciclo), cobra = siguienteCiclo(c.ciclo), tasa = tasaDe(tj, c);
  const dias = Math.max(0, daysBetween(c.fecha, corte) + tj.reglas.diaCompra);
  const facturada = interesCuotaFacturadaHastaPago(fechaPagoDeTarjeta(db, tj.id), 1, saldo, corte,
    daysBetween(corte, corteDe(tj, cobra)), tj.reglas.tasaEn(cobra, tasa), tj.reglas.diaPago);
  return Math.round(saldo * tasa * (dias / 30) + facturada);
}

// Lo que UNA compra le cuesta en intereses a quien la debe, y el ciclo cuyo extracto lo cobra:
// { interes, ciclo }. Sobre la compra completa (menos lo que devolvió el banco), aunque ya esté abonada o
// pagada: quién la pagó no cambia lo que costó. Interés 0 si es nacional o la tarjeta no lo cobra.
function costoIntlDeCompra(db, c) {
  const nada = { interes: 0, ciclo: c.ciclo };
  if (!c.es_internacional || !c.ciclo || !c.fecha) return nada;
  const tj = tarjetaConIntl(db, c.tarjeta_id);
  if (!tj) return nada;
  if (!tj.reglas || c.ciclo < tj.reglas.desde) return { interes: hastaElCorte(tj, c, c.valor_cop || 0), ciclo: c.ciclo };
  return { interes: hastaElPago(db, tj, c, (c.valor_cop || 0) - (c.monto_reversado || 0)), ciclo: siguienteCiclo(c.ciclo) };
}

// Lo que el extracto de `ciclo` COBRA por compras internacionales de una cuota:
//   total      suma de los intereses (pesos enteros)
//   personal   la parte de las compras sin tercero
//   origen     ciclo en que se hicieron esas compras: el mismo, o el anterior con las reglas medidas
//   detalle    [{ id, fecha, descripcion, grupo_id, persona_id, persona_nombre, persona_color, interes }]
function interesesIntlDelCiclo(db, tarjetaId, ciclo) {
  const out = { total: 0, personal: 0, origen: ciclo, detalle: [] };
  const tj = tarjetaConIntl(db, tarjetaId);
  if (!tj) return out;
  const medido = !!tj.reglas && ciclo >= tj.reglas.desde;
  if (medido) out.origen = cicloAnterior(ciclo);
  // Con las reglas medidas cuentan también las ya PAGADAS: que el mes se haya saldado no borra el interés que
  // ese mes dejó para el siguiente. Una anulada nunca lo generó.
  const filas = db.prepare(`SELECT c.*, p.nombre AS persona_nombre, p.color AS persona_color
    FROM compras c LEFT JOIN personas p ON p.id = c.persona_id
    WHERE c.tarjeta_id=? AND c.ciclo=? AND c.estado <> 'diferida' AND COALESCE(c.anulada,0) = 0 AND `
    + (medido ? 'c.es_internacional = 1' : "c.estado <> 'pagado' AND (c.es_internacional = 1 OR c.valor_usd > 0)")
    + ' ORDER BY c.fecha, c.id').all(tarjetaId, out.origen);
  const ext = medido && filas.length ? db.prepare('SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?').get(tarjetaId, out.origen) : null;
  const saldado = !!ext && ext.estado === 'pagado';   // al sellar el mes, lo abonado pasa a ser el valor entero
  filas.forEach(c => {
    const saldo = (c.valor_cop || 0) - (saldado ? 0 : (c.monto_abonado || 0));
    const interes = medido ? hastaElPago(db, tj, c, saldo - (c.monto_reversado || 0)) : hastaElCorte(tj, c, saldo);
    if (!interes) return;
    out.total += interes;
    if (!c.persona_id) out.personal += interes;
    out.detalle.push({
      id: c.id, fecha: c.fecha, descripcion: c.descripcion, grupo_id: c.grupo_id || null, persona_id: c.persona_id || null,
      persona_nombre: c.persona_nombre || null, persona_color: c.persona_color || null, interes,
    });
  });
  return out;
}

module.exports = { costoIntlDeCompra, interesesIntlDelCiclo };
