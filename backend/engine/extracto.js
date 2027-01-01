// backend/engine/extracto.js
// Único punto de verdad del cálculo de extracto por ciclo (pago mínimo, pago total y
// desglose de compras/cuotas/avances/diferidas, con soporte dual COP/USD).
// Extraído de routes/extractos.js (v3.6) para reutilizarlo también en el Asistente de
// Conciliación (services/movimientos.js). Recibe `db` explícitamente.
const { calcularAmortizacionAvance, calcularAmortizacionDiferida } = require('./amortizacion');
const { esNuBank, nuOptsDif, avanceOpts, isDualExtracto } = require('../helpers/banco');
const { fechaPagoProyectada, fechaPagoEstimada } = require('../helpers/fechaPago');
const { interesColaCuotasFinales } = require('./colaCuotaFacturada');
const { interesesIntlDelCiclo, costoIntlDeCompra } = require('../helpers/interesIntl');
const { siguienteCiclo, cortePrevisto, corteDelCiclo } = require('../helpers/cortes');

// Corte y fecha limite de un ciclo, calculados. El corte es el que se espera (RappiCard lo adelanta si cae viernes
// o sabado: helpers/cortes.js); el del extracto, si ya se fijo, lo pone encima quien lo muestra. La fecha limite
// de RappiCard cuenta desde el corte de verdad; las demas, como siempre (helpers/fechaPago.js).
function fechasDelCiclo(db, tj, ciclo) {
  const corte = cortePrevisto(tj, ciclo);
  const desde = fechaPagoEstimada(tj, ciclo) ? corteDelCiclo(db, tj, ciclo) : corte;
  return { corte, pago: fechaPagoProyectada(Object.assign({}, tj, { dia_pago: tj.dia_pago || 16 }), ciclo, desde) };
}

function calcExtracto(db, tarjetaId, cicloStr, incluirPagadas) {
  const tj = db.prepare('SELECT * FROM tarjetas WHERE id=?').get(tarjetaId);
  if (!tj) return null;
  const esNuCalc = esNuBank(db, tj);
  const dualExtracto = !esNuCalc && isDualExtracto(tj.franquicia);

  const { corte: fechaCorte, pago: fechaPago } = fechasDelCiclo(db, tj, cicloStr);

  const comprasIndividuales = db.prepare(`
    SELECT c.id, c.fecha, c.descripcion, c.nota_personal, c.tasa_intl, c.valor_cop, c.valor_usd, c.tasa_usd,
           COALESCE(c.monto_abonado,0) as monto_abonado, c.estado, c.grupo_id, c.persona_id,
           COALESCE(c.es_internacional,0) as es_internacional,
           p.nombre as persona_nombre, p.color as persona_color
    FROM compras c LEFT JOIN personas p ON c.persona_id = p.id
    WHERE c.tarjeta_id=? AND c.ciclo=? AND c.estado NOT IN ('pagado','diferida')
  `).all(tarjetaId, cicloStr);
  const comprasCiclo = { total: comprasIndividuales.reduce((s, c) => s + (c.valor_cop - c.monto_abonado), 0) };
  const comprasPagadasCiclo = incluirPagadas
    ? db.prepare(`
        SELECT c.id, c.fecha, c.descripcion, c.nota_personal, c.tasa_intl, c.valor_cop, c.valor_usd, c.tasa_usd,
               c.valor_cop as monto_abonado, c.estado, c.grupo_id, c.persona_id,
               p.nombre as persona_nombre, p.color as persona_color
        FROM compras c LEFT JOIN personas p ON c.persona_id = p.id
        WHERE c.tarjeta_id=? AND c.ciclo=? AND c.estado='pagado'
      `).all(tarjetaId, cicloStr)
    : [];

  let cuotasCapital = 0, cuotasInteres = 0, cuotasTotal = 0, avancesTotal = 0, diferidasTotal = 0;
  const detalleAvances = [], detalleDiferidas = [];
  let saldoTotalAvances = 0, saldoTotalDiferidas = 0;

  const avancesQuery = incluirPagadas ? "SELECT * FROM avances WHERE tarjeta_id=? AND estado IN ('activo','liquidado')" : "SELECT * FROM avances WHERE tarjeta_id=? AND estado='activo'";
  const avancesActivos = db.prepare(avancesQuery).all(tarjetaId);
  avancesActivos.forEach(av => {
    const abonos = db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id);
    const amort = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte, abonos, av.comision, avanceOpts(db, av.tarjeta_id));
    saldoTotalAvances += amort.resumen.saldoActual;
    const cuota = amort.tabla.find(r => r.fechaCorte.slice(0, 7) === cicloStr);
    if (cuota) {
      cuotasCapital += cuota.cuotaCapital;
      cuotasInteres += cuota.interes;
      cuotasTotal += cuota.totalExtracto;
      avancesTotal += cuota.totalExtracto;
      detalleAvances.push({ etiqueta: av.etiqueta, fecha: av.fecha_desembolso, capital: Math.round(cuota.cuotaCapital), interes: Math.round(cuota.interes), total: Math.round(cuota.totalExtracto) });
    }
  });

  const diferidasQuery = incluirPagadas ? "SELECT * FROM diferidas WHERE tarjeta_id=? AND estado IN ('activo','liquidado')" : "SELECT * FROM diferidas WHERE tarjeta_id=? AND estado='activo'";
  const diferidasActivas = db.prepare(diferidasQuery).all(tarjetaId);
  diferidasActivas.forEach(d => {
    const abonosDif = db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id);
    const amort = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, abonosDif, nuOptsDif(db, d));
    const cuotaIdx = amort.tabla.findIndex(r => r.fechaCorte.slice(0, 7) >= cicloStr);
    if (cuotaIdx !== -1) {
      // El saldo tras la cuota anterior descuenta tambien lo abonado a capital en ese periodo (v7.1.0).
      saldoTotalDiferidas += (cuotaIdx > 0 ? Math.max(0, amort.tabla[cuotaIdx - 1].saldoInicial - amort.tabla[cuotaIdx - 1].cuotaCapital - (amort.tabla[cuotaIdx - 1].abonoCapital || 0)) : d.monto);
    }
    const cuota = amort.tabla.find(r => r.fechaCorte.slice(0, 7) === cicloStr);
    if (cuota) {
      cuotasCapital += cuota.cuotaCapital;
      cuotasInteres += cuota.interesTotal;
      cuotasTotal += cuota.totalPagar;
      diferidasTotal += cuota.totalPagar;
      // Buscar la compra vinculada para enriquecer con grupo_id y persona (puede ser null para diferidas
      // creadas directamente sin compra, ej: RappiCard).
      const compraVinc = db.prepare(`
        SELECT c.id, c.grupo_id, c.persona_id, p.nombre as persona_nombre, p.color as persona_color
        FROM compras c LEFT JOIN personas p ON c.persona_id = p.id
        WHERE c.diferida_id = ? LIMIT 1
      `).get(d.id);
      detalleDiferidas.push({
        etiqueta: d.etiqueta, fecha: d.fecha_compra,
        capital: Math.round(cuota.cuotaCapital), interes: Math.round(cuota.interesTotal), total: Math.round(cuota.totalPagar),
        compra_id: compraVinc ? compraVinc.id : null,
        grupo_id: compraVinc ? compraVinc.grupo_id : null,
        persona_id: compraVinc ? compraVinc.persona_id : null,
        persona_nombre: compraVinc ? compraVinc.persona_nombre : null,
        persona_color: compraVinc ? compraVinc.persona_color : null
      });
    }
  });

  // Cola: interes de la ULTIMA cuota de los planes que terminaron el ciclo anterior (la cuota facturada
  // devenga hasta el pago y el banco lo cobra este mes, cuando el plan ya no tiene filas). Solo
  // Bancolombia; ver engine/colaCuotaFacturada.js.
  const cola = interesColaCuotasFinales(db, tarjetaId, cicloStr);
  cuotasInteres += cola.total;
  cuotasTotal += cola.total;

  const comprasTotalPendientes = db.prepare("SELECT COALESCE(SUM(valor_cop - COALESCE(monto_abonado,0)),0) as total FROM compras WHERE tarjeta_id=? AND estado NOT IN ('pagado','diferida')").get(tarjetaId);
  // Interes de las compras internacionales de una cuota que cobra ESTE extracto (helpers/interesIntl.js, la
  // unica cuenta). En Bancolombia Visa son las del mes ANTERIOR, hasta el dia en que se pagaron; antes de
  // que rigiera esa regla, las de este mismo mes. En duales (MC/Amex) no hay: las compras USD a 1 cuota no
  // devengan interes si se pagan al vencimiento (interesesComprasUsd queda en 0, revolving USD sin modelar).
  const intl = interesesIntlDelCiclo(db, tarjetaId, cicloStr);
  const interesesComprasIntl = intl.total, interesesComprasUsd = 0;
  const interesDe = (lista) => { const m = {}; lista.forEach(d => { m[d.id] = d.interes; }); return m; };
  const delMesAnterior = intl.origen !== cicloStr;
  // interes_intl: lo que una compra de este mes suma a ESTE extracto. interes_intl_siguiente: lo que le
  // sumara al proximo.
  const intlEste = delMesAnterior ? {} : interesDe(intl.detalle);
  if (!delMesAnterior) comprasPagadasCiclo.filter(c => c.valor_usd > 0).forEach(c => {
    intlEste[c.id] = costoIntlDeCompra(db, Object.assign({}, c, { tarjeta_id: tarjetaId, ciclo: cicloStr, es_internacional: 1 })).interes;
  });
  const intlSiguiente = delMesAnterior ? interesDe(interesesIntlDelCiclo(db, tarjetaId, siguienteCiclo(cicloStr)).detalle) : {};

  let comprasUsdTotal = 0, pagoMinimoUsd = 0;
  const detalleComprasUsd = [];
  if (dualExtracto) {
    const comprasUsdCiclo = comprasIndividuales.filter(c => c.valor_usd && c.valor_usd > 0);
    const comprasUsdPagadas = incluirPagadas ? comprasPagadasCiclo.filter(c => c.valor_usd && c.valor_usd > 0) : [];
    const todasUsd = [...comprasUsdPagadas, ...comprasUsdCiclo];
    comprasUsdTotal = Math.round(comprasUsdCiclo.reduce((s, c) => s + c.valor_usd, 0) * 100) / 100;
    todasUsd.forEach(c => {
      detalleComprasUsd.push({ id: c.id, fecha: c.fecha, descripcion: c.descripcion, total_usd: Math.round(c.valor_usd * 100) / 100, tasa_usd: c.tasa_usd || null, persona_id: c.persona_id || null });
    });
    pagoMinimoUsd = Math.round((comprasUsdTotal + interesesComprasUsd) * 100) / 100;
  }

  const pagoMinimo = Math.round(comprasCiclo.total + cuotasTotal + interesesComprasIntl);
  // Pago total incluye intereses corrientes del mes (cuotas de diferidas/avances + USD)
  const pagoTotal = Math.round(comprasTotalPendientes.total + saldoTotalAvances + saldoTotalDiferidas + cuotasInteres + interesesComprasIntl);

  const todasComprasCiclo = incluirPagadas ? [...comprasPagadasCiclo, ...comprasIndividuales] : comprasIndividuales;
  const comprasCopParaDetalle = dualExtracto
    ? todasComprasCiclo.filter(c => !c.valor_usd || c.valor_usd <= 0)
    : todasComprasCiclo;
  const detalleCompras = comprasCopParaDetalle.map(c => {
    const capital = Math.round(incluirPagadas ? c.valor_cop : (c.valor_cop - c.monto_abonado));
    return {
      id: c.id,
      fecha: c.fecha, descripcion: c.descripcion, nota_personal: c.nota_personal || null,
      total: capital,
      interes_intl: intlEste[c.id] || 0,
      interes_intl_siguiente: intlSiguiente[c.id] || 0,
      tasa_intl: c.tasa_intl != null ? c.tasa_intl : null,
      es_internacional: !!(c.es_internacional || (c.valor_usd && c.valor_usd > 0)),
      valor_usd: c.valor_usd || null, tasa_usd: c.tasa_usd || null,
      grupo_id: c.grupo_id || null,
      persona_id: c.persona_id || null,
      persona_nombre: c.persona_nombre || null,
      persona_color: c.persona_color || null
    };
  });

  return {
    fechaCorte, fechaPago, pagoMinimo, pagoTotal,
    compras: Math.round(incluirPagadas ? comprasCopParaDetalle.reduce((s, c) => s + c.valor_cop, 0) : comprasCiclo.total),
    detalleCompras,
    cuotasCapital: Math.round(cuotasCapital), cuotasInteres: Math.round(cuotasInteres + interesesComprasIntl),
    avancesTotal: Math.round(avancesTotal), diferidasTotal: Math.round(diferidasTotal),
    interesesComprasIntl, detalleIntlAnterior: delMesAnterior ? intl.detalle : [],
    detalleAvances, detalleDiferidas,
    interesCuotasFinales: cola.total, detalleInteresCuotasFinales: cola.detalle,
    dualExtracto,
    comprasUsd: comprasUsdTotal,
    interesesComprasUsd,
    pagoMinimoUsd,
    detalleComprasUsd
  };
}

module.exports = { calcExtracto, fechasDelCiclo };
