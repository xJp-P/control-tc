'use strict';
// backend/routes/extractos/lectura.js
//
// Rutas movidas VERBATIM desde extractos.js. Se registran sobre el MISMO router que crea el
// archivo padre, no sobre un sub-router montado: asi el stack de Express conserva su
// forma y su ORDEN exactos, y el contrato que se ve desde fuera no cambia ni un apice.
// Margen que el pago de un extracto puede desviarse del mínimo estimado y aun así darse por completo.
// Existe porque el estimado NO puede ser exacto por diseño (el banco cobra interés sobre la cuota ya
// facturada hasta el día del pago). Calibrado con 10 extractos reales: los desfases medidos quedan
// por debajo de los $2.000. Un abono parcial de verdad es de otro orden de magnitud y queda fuera.
const TOLERANCIA_PAGO_COP = 2000;
const { calcularAmortizacionAvance, calcularAmortizacionDiferida } = require('../../engine/amortizacion');
const { nuOptsDif, avanceOpts } = require('../../helpers/banco');
const { calcExtracto, fechasDelCiclo } = require('../../engine/extracto');
const { siguienteCiclo, corteDeCiclo } = require('../../helpers/cortes');
const { fechaPagoEstimada } = require('../../helpers/fechaPago');
const { REGLAS_DESDE } = require('../../helpers/reglasInteres');

module.exports = function(router, ctx) {
  const { db, logAction, tjNombre, pagarExtracto } = ctx;

  router.get('/', (req, res) => {
    const { tarjeta_id } = req.query;
    if (!tarjeta_id) return res.status(400).json({ error: 'tarjeta_id requerido' });

    const extractos = db.prepare('SELECT * FROM extractos WHERE tarjeta_id=? ORDER BY ciclo DESC').all(tarjeta_id);
    const hoy = new Date();
    const ciclosConDeuda = new Set();
    // El mes que solo cobra intereses de lo que terminó en el anterior: una compra internacional o la última
    // cuota de un plan. Sin él, ese pago mínimo no saldría en la lista.
    const soloIntereses = new Set();
    const termina = (tabla) => { if (tabla.length) soloIntereses.add(siguienteCiclo(tabla[tabla.length - 1].fechaCorte.slice(0, 7))); };
    db.prepare('SELECT DISTINCT ciclo FROM compras WHERE tarjeta_id=? AND es_internacional=1 AND ciclo IS NOT NULL').all(tarjeta_id)
      .forEach(c => soloIntereses.add(siguienteCiclo(c.ciclo)));

    const comprasCiclos = db.prepare("SELECT DISTINCT ciclo FROM compras WHERE tarjeta_id=? AND estado NOT IN ('pagado','diferida') AND ciclo IS NOT NULL").all(tarjeta_id);
    comprasCiclos.forEach(c => ciclosConDeuda.add(c.ciclo));

    const avancesAll = db.prepare("SELECT * FROM avances WHERE tarjeta_id=? AND estado='activo'").all(tarjeta_id);
    avancesAll.forEach(av => {
      const abonos = db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id);
      const amort = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte, abonos, av.comision, avanceOpts(db, av.tarjeta_id));
      amort.tabla.forEach(r => ciclosConDeuda.add(r.fechaCorte.slice(0, 7)));
      termina(amort.tabla);
    });

    const diferidasAll = db.prepare("SELECT * FROM diferidas WHERE tarjeta_id=? AND estado='activo'").all(tarjeta_id);
    diferidasAll.forEach(d => {
      const amort = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte,
        db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id), nuOptsDif(db, d));
      amort.tabla.forEach(r => ciclosConDeuda.add(r.fechaCorte.slice(0, 7)));
      termina(amort.tabla);
    });

    ciclosConDeuda.add(hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0'));

    // Los que ya estaban en la lista entran como siempre; los demás, solo si cobran algo.
    ciclosConDeuda.forEach(ciclo => soloIntereses.delete(ciclo));
    soloIntereses.forEach(ciclo => { if (ciclo >= REGLAS_DESDE) ciclosConDeuda.add(ciclo); });

    ciclosConDeuda.forEach(ciclo => {
      const exists = db.prepare('SELECT id FROM extractos WHERE tarjeta_id=? AND ciclo=?').get(tarjeta_id, ciclo);
      if (!exists) {
        const calc = calcExtracto(db, tarjeta_id, ciclo);
        if (calc && (calc.pagoMinimo > 0 || (calc.pagoTotal > 0 && !soloIntereses.has(ciclo)))) {
          db.prepare('INSERT OR IGNORE INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, intereses_intl) VALUES (?,?,?,?,?,?,?)')
            .run(tarjeta_id, ciclo, calc.fechaCorte, calc.fechaPago, calc.pagoMinimo, calc.pagoTotal, calc.interesesComprasIntl || 0);
        }
      }
    });

    const result = db.prepare(`
      SELECT ext.*, fpc.fecha_pago as fecha_pago_custom, cc.fecha_corte as fecha_corte_custom,
             eo.pago_minimo as pago_minimo_oficial, eo.pago_total as pago_total_oficial, eo.fuente as fuente_oficial
      FROM extractos ext
      LEFT JOIN fechas_pago_custom fpc ON fpc.tarjeta_id = ext.tarjeta_id AND fpc.ciclo = ext.ciclo
      LEFT JOIN cortes_custom cc ON cc.tarjeta_id = ext.tarjeta_id AND cc.ciclo = ext.ciclo
      LEFT JOIN extractos_oficiales eo ON eo.tarjeta_id = ext.tarjeta_id AND eo.ciclo = ext.ciclo
      WHERE ext.tarjeta_id = ? ORDER BY ext.ciclo DESC
    `).all(tarjeta_id);
    const tj = db.prepare('SELECT * FROM tarjetas WHERE id=?').get(tarjeta_id);
    result.forEach(ext => {
      // Las de un extracto pendiente se calculan siempre: la fila puede traer las de una regla anterior.
      if (ext.estado === 'pendiente' && tj) { const f = fechasDelCiclo(db, tj, ext.ciclo); ext.fecha_corte = f.corte; ext.fecha_pago = f.pago; }
      // Si hay override manual de fecha de pago, lo aplicamos al campo display.
      // El valor "auto" original sigue intacto en la columna extractos.fecha_pago.
      if (ext.fecha_pago_custom) {
        ext.fecha_pago_auto = ext.fecha_pago;
        ext.fecha_pago = ext.fecha_pago_custom;
        ext.es_fecha_pago_manual = true;
        ext.es_fecha_pago_estimada = false;
      } else {
        ext.es_fecha_pago_manual = false;
        ext.es_fecha_pago_estimada = ext.estado === 'pendiente' && fechaPagoEstimada(tj, ext.ciclo);
      }
      // Corte adelantado (cortes_custom): mismo patrón que la fecha de pago manual — se aplica al
      // campo display y se marca con un flag para que la UI muestre "(ADELANTADO)". El valor teórico
      // original queda en fecha_corte_auto. Solo display: no recalcula intereses ni pago mínimo.
      if (ext.fecha_corte_custom) {
        ext.fecha_corte_auto = ext.fecha_corte;
        ext.fecha_corte = ext.fecha_corte_custom;
        ext.es_corte_adelantado = ext.fecha_corte_custom < corteDeCiclo(ext.ciclo, (tj && tj.dia_corte) || 30);
      } else {
        ext.es_corte_adelantado = false;
      }
      const calc = calcExtracto(db, tarjeta_id, ext.ciclo, ext.estado === 'pagado');
      if (calc) {
        ext.compras = calc.compras;
        ext.detalle_compras = calc.detalleCompras;
        ext.cuotas_capital = calc.cuotasCapital;
        ext.cuotas_interes = calc.cuotasInteres;
        ext.avances_total = calc.avancesTotal;
        ext.diferidas_total = calc.diferidasTotal;
        ext.detalle_avances = calc.detalleAvances;
        ext.detalle_diferidas = calc.detalleDiferidas;
        // Intereses de compras y planes de meses anteriores que este extracto cobra: no son de ninguna fila suya.
        ext.detalle_intl_anterior = calc.detalleIntlAnterior;
        ext.detalle_cuotas_finales = calc.detalleInteresCuotasFinales;
        ext.interes_cuotas_finales = Math.round(calc.interesCuotasFinales || 0);
        ext.dual_extracto = calc.dualExtracto || false;
        ext.compras_usd = calc.comprasUsd || 0;
        ext.intereses_compras_usd = calc.interesesComprasUsd || 0;
        ext.detalle_compras_usd = calc.detalleComprasUsd || [];
        if (ext.estado === 'pendiente') {
          ext.pago_minimo = calc.pagoMinimo;
          ext.pago_total = calc.pagoTotal;
          ext.intereses_intl = calc.interesesComprasIntl || 0;
          ext.pago_minimo_usd = calc.pagoMinimoUsd || 0;
          db.prepare('UPDATE extractos SET pago_minimo=?, pago_total=?, fecha_corte=?, fecha_pago=?, intereses_intl=?, pago_minimo_usd=? WHERE id=?')
            .run(calc.pagoMinimo, calc.pagoTotal, calc.fechaCorte, calc.fechaPago, calc.interesesComprasIntl || 0, calc.pagoMinimoUsd || 0, ext.id);
        }
        // Para extractos PAGADOS conservamos intereses_intl y pago_minimo_usd que
        // se persistieron al cerrar. Ya vienen desde el SELECT inicial y NO se
        // sobreescriben acá.

        // Campo derivado: el ciclo está completamente cerrado cuando ambas porciones
        // (COP y USD) están al día (o USD es 'no_aplica' para tarjetas no-duales).
        ext.cerrado_completo = ext.estado === 'pagado' && (ext.estado_usd === 'pagado' || ext.estado_usd === 'no_aplica');
      }
      // Cifra OFICIAL del extracto del banco (v5.7.0). El cálculo de la app queda intacto en
      // `pago_minimo_calculado` (alimenta deuda, cupo y proyecciones); `pago_minimo` pasa a ser el
      // valor REAL cuando se conoce, que es el que el usuario tiene que pagar. Ver el porqué en
      // docs/bancos/RappiCard_Visa.md §4.3: el modelo NO puede ser exacto por diseño.
      ext.tiene_oficial = ext.pago_minimo_oficial != null;
      // Distingue la cifra LEIDA del PDF de la que se adopto del monto pagado (v5.7.1): el badge no
      // puede decir "DEL EXTRACTO" sobre un numero que salio del teclado del usuario.
      ext.oficial_es_ajuste = ext.tiene_oficial && ext.fuente_oficial === "ajuste por dias de interes";
      if (ext.tiene_oficial) {
        ext.pago_minimo_calculado = ext.pago_minimo;
        ext.pago_total_calculado = ext.pago_total;
        ext.pago_minimo = ext.pago_minimo_oficial;
        if (ext.pago_total_oficial != null) ext.pago_total = ext.pago_total_oficial;
      }
      // Créditos por reverso imputados a ESTE ciclo (v5.9.9). El banco aplica el dinero devuelto a la
      // deuda más vieja exigible, así que un reverso de un mes posterior rebaja este mínimo.
      // OJO: este GET resuelve la cifra oficial por su cuenta (LEFT JOIN de arriba) en vez de llamar a
      // minimoEfectivo, así que el descuento hay que aplicarlo AQUÍ también. Si no, la pestaña Pagos
      // mostraría el mínimo sin rebajar mientras el sellado y el dashboard sí lo rebajan — justo la
      // divergencia entre vistas que el helper existe para evitar.
      // Se exponen con su compra de origen para que la vista explique de dónde sale el descuento: un
      // mínimo más bajo sin razón visible es peor que no rebajarlo.
      try {
        ext.creditos_reverso = db.prepare(
          "SELECT cr.id, cr.monto, cr.fecha, cr.ciclo_origen, cr.descripcion, cr.origen_compra_id, c.fecha AS compra_fecha " +
          "FROM creditos_reverso cr LEFT JOIN compras c ON c.id = cr.origen_compra_id " +
          "WHERE cr.tarjeta_id=? AND cr.ciclo_destino=? AND cr.estado='aplicado' ORDER BY cr.id"
        ).all(ext.tarjeta_id, ext.ciclo);
      } catch (e) { ext.creditos_reverso = []; }
      ext.credito_reverso_total = (ext.creditos_reverso || []).reduce((s, x) => s + Math.round(x.monto || 0), 0);
      if (ext.credito_reverso_total > 0) {
        ext.pago_minimo_antes_credito = Math.round(ext.pago_minimo || 0);
        ext.pago_minimo = Math.max(0, Math.round((ext.pago_minimo || 0) - ext.credito_reverso_total));
      }
    });

    const filtered = result.filter(ext => ext.estado === 'pagado' || ext.pago_minimo > 0 || ext.pago_total > 0);
    result.forEach(ext => {
      if (ext.estado === 'pendiente' && ext.pago_minimo <= 0 && ext.pago_total <= 0) {
        db.prepare('DELETE FROM extractos WHERE id=?').run(ext.id);
      }
    });

    res.json(filtered);
  });
};
