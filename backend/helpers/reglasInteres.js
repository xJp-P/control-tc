'use strict';
// backend/helpers/reglasInteres.js — cómo liquida el interés cada banco, medido contra sus extractos (v7.2.0).
//
// Bancolombia Visa (10 extractos seguidos, marzo a diciembre de 2026, todos a menos de $25):
//   · Cada plan paga la MENOR entre su tasa de origen y la que el banco publica el mes del corte. Si la
//     publicada vuelve a subir, sube con ella, pero nunca por encima de la de origen.
//   · El día de la compra ya genera interés. El día en que se paga, no.
//   · El interés desde la compra hasta su primer corte lo cobra el extracto SIGUIENTE: en un plan es lo que
//     trae la cuota 2; en una internacional de una cuota, ver helpers/interesIntl.js.
//   · La cuota ya facturada sigue generando interés hasta que se paga (eso ya lo hacía el motor).
//
// Rige por el mes que COBRA el interés y no hacia atrás: los meses anteriores ya se pagaron con la cifra
// del extracto, y recalcularlos movería lo que un tercero ya reembolsó.
const REGLAS_DESDE = '2026-12';

const { hoyLocal } = require('./dates');
const { esBancolombiaVisa } = require('./fechaPago');
const { parseDetallesTasa, PREFIJO_SCRAPE } = require('./tasas');

// Tasa publicada cada mes: la última lectura del mes que guardó el historial. Se recuerda por conexión
// mientras el historial no crezca: cada consumidor amortiza muchos planes y todos preguntan lo mismo.
// Ids de esas lecturas (la copia en memoria de una simulación se lleva solo estas filas del historial).
const SQL_TASAS_DEL_MES = "SELECT MAX(id) FROM historial WHERE descripcion LIKE '" + PREFIJO_SCRAPE + "%' GROUP BY descripcion, strftime('%Y-%m', fecha)";
const _memo = new WeakMap();
function tasasPublicadas(db, nombre) {
  let m = _memo.get(db);
  if (!m) {
    m = {
      ultimo: db.prepare('SELECT MAX(id) AS id FROM historial'),
      // Con MAX() SQLite devuelve la fila de ese máximo: una por mes, la última lectura.
      porMes: db.prepare("SELECT strftime('%Y-%m', fecha) AS mes, detalles, MAX(fecha) AS fecha FROM historial WHERE descripcion = ? GROUP BY mes"),
      hasta: undefined, mapas: {},
    };
    _memo.set(db, m);
  }
  const id = m.ultimo.get().id;
  if (id !== m.hasta) { m.hasta = id; m.mapas = {}; }
  if (!m.mapas[nombre]) {
    const mapa = {};
    m.porMes.all(PREFIJO_SCRAPE + nombre).forEach(f => { const t = parseDetallesTasa(f.detalles); if (t) mapa[f.mes] = t; });
    m.mapas[nombre] = mapa;
  }
  return m.mapas[nombre];
}

// Las reglas de una tarjeta, o null si su banco no las tiene medidas (el motor cuenta entonces como siempre).
//   desde     primer ciclo que cobra con ellas
//   tasaEn    (ciclo que cobra, tasa propia) -> la que aplica ese mes
//   diaCompra días que se suman a los que van de la compra al corte
//   diaPago   días que se suman a los que van del corte al pago
function reglasInteresDe(db, tarjetaId) {
  const tj = db.prepare('SELECT nombre, banco, franquicia, dia_pago, tasa_mv_avances FROM tarjetas WHERE id=?').get(tarjetaId);
  if (!esBancolombiaVisa(tj)) return null;
  const publicadas = tasasPublicadas(db, tj.nombre);
  const mesActual = hoyLocal().slice(0, 7);
  return {
    desde: REGLAS_DESDE,
    tasaEn: (ciclo, propia) => {
      // Un mes que no ha llegado se proyecta con la tasa de hoy. De uno pasado sin lectura no se sabe cuál
      // regía: manda la del plan.
      const vigente = publicadas[ciclo] || (ciclo >= mesActual ? Number(tj.tasa_mv_avances) : 0);
      return vigente > 0 ? Math.min(propia, vigente) : propia;
    },
    diaCompra: 1,
    diaPago: -1,
  };
}

module.exports = { reglasInteresDe, REGLAS_DESDE, SQL_TASAS_DEL_MES };
