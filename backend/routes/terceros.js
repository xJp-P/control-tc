// backend/routes/terceros.js — /api/terceros
const { Router } = require('express');
const { hoyLocal } = require('../helpers/dates');
const { calcularAmortizacionDiferida } = require('../engine/amortizacion');
const { nuOptsDif } = require('../helpers/banco');

module.exports = function(db, { logAction, tjNombre }) {
  const router = Router();

  router.get('/', (req, res) => {
    const { tarjeta_id } = req.query;
    // Regla de visibilidad: una compra de tercero se OCULTA solo si cumple AMBAS:
    //   (1) El ciclo/corte ya está pagado al banco (extracto del ciclo en 'pagado' COP,
    //       o estado_usd='pagado' para compras USD puras; para diferidas el equivalente
    //       es diferida.estado='liquidado' — todas sus cuotas billed y pagadas).
    //   (2) La deuda del tercero está cerrada — el usuario interpreta esto como:
    //       a) tercero_pagado=1 (toggle explícito "Recibido"), O
    //       b) monto_bolsillo cubre el total de la compra (apartó todo via bolsillo).
    //       Bolsillo PARCIAL (monto_bolsillo > 0 pero < total) NO cuenta como saldado.
    //
    // Para diferidas solo aceptamos tercero_pagado=1 (rastrear "bolsillo cubre todas
    // las cuotas" via SQL agregado a bolsillo_cuotas sería costoso y poco común).
    let sql = `SELECT c.id, c.fecha, c.descripcion, c.nota_personal, c.tasa_intl, c.valor_cop, c.valor_usd, c.estado, c.ciclo, c.tercero_pagado,
               COALESCE(c.tercero_monto_abonado, 0) as tercero_monto_abonado,
               -- interes_sellado: interés de una cuota SELLADA por reprogramación de saldo. El tercero
               -- me debe capital + este interés (el banco me facturó ambos). El SELECT es lista
               -- EXPLÍCITA: sin esta línea la columna NUNCA llega al frontend y su deuda se queda en
               -- capital pelado (fuga silenciosa: no falla, solo pierde plata).
               COALESCE(c.interes_sellado, 0) as interes_sellado,
               COALESCE(c.monto_bolsillo, 0) as monto_bolsillo,
               -- monto_reversado (v7.1.0): lo que el banco devolvio de la compra; el tercero ya no lo debe.
               COALESCE(c.monto_reversado, 0) as monto_reversado,
               COALESCE(c.monto_bolsillo_usd, 0) as monto_bolsillo_usd,
               COALESCE(c.es_internacional, 0) as es_internacional,
               c.diferida_id, c.tarjeta_id,
               p.nombre as persona_nombre, p.color as persona_color, p.id as persona_id
               FROM compras c JOIN personas p ON c.persona_id = p.id
               WHERE c.persona_id IS NOT NULL AND COALESCE(c.anulada,0)=0
                 AND NOT (
                   -- (a) Compra 1-cuota COP: extracto COP pagado Y (tercero pagó O bolsillo cubre total).
                   -- El objetivo incluye interes_sellado: una cuota sellada cuyo reembolso solo cubre el
                   -- CAPITAL se ocultaría de Terceros aunque el tercero aún deba su interés.
                   (c.estado != 'diferida'
                    AND c.valor_cop > 0
                    AND (c.tercero_pagado = 1 OR COALESCE(c.monto_bolsillo, 0) + COALESCE(c.monto_reversado, 0) >= c.valor_cop + COALESCE(c.interes_sellado, 0))
                    AND EXISTS (SELECT 1 FROM extractos ext
                                 WHERE ext.tarjeta_id = c.tarjeta_id AND ext.ciclo = c.ciclo
                                   AND ext.estado = 'pagado'))
                   OR
                   -- (b) Compra 1-cuota USD pura: extracto USD pagado Y (tercero pagó O bolsillo USD cubre total).
                   (c.estado != 'diferida'
                    AND c.valor_usd > 0 AND (c.valor_cop IS NULL OR c.valor_cop = 0)
                    AND (c.tercero_pagado = 1 OR COALESCE(c.monto_bolsillo_usd, 0) >= c.valor_usd)
                    AND EXISTS (SELECT 1 FROM extractos ext
                                 WHERE ext.tarjeta_id = c.tarjeta_id AND ext.ciclo = c.ciclo
                                   AND ext.estado_usd = 'pagado'))
                   OR
                   -- (c) Diferida (COP o USD): la diferida vinculada quedó liquidada
                   --     (todas sus cuotas billed y pagadas via extractos cerrados, es decir
                   --     la cuota N/N pasó por su extracto y se cerró) Y la deuda del tercero
                   --     se saldó (tercero_pagado=1 O monto_bolsillo total cubre el valor de
                   --     la compra — equivalente a "todas las cuotas tienen bolsillo per-cuota
                   --     suficiente", aproximación al capital total).
                   (c.estado = 'diferida' AND c.diferida_id IS NOT NULL
                    AND (c.tercero_pagado = 1 OR COALESCE(c.monto_bolsillo, 0) >= c.valor_cop)
                    AND EXISTS (SELECT 1 FROM diferidas d
                                 WHERE d.id = c.diferida_id AND d.estado = 'liquidado'))
                 )`;
    const params = [];
    if (tarjeta_id) { sql += ' AND c.tarjeta_id = ?'; params.push(tarjeta_id); }
    sql += ' ORDER BY c.tercero_pagado ASC, c.fecha DESC';
    const compras = db.prepare(sql).all(...params);
    const hoy = hoyLocal();

    const result = compras.map(c => {
      if (c.estado !== 'diferida') return c;
      let dif = c.diferida_id
        ? db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id)
        : db.prepare('SELECT * FROM diferidas WHERE tarjeta_id=? AND etiqueta=? AND fecha_compra=?').get(c.tarjeta_id, c.descripcion, c.fecha);
      if (!dif) return c;
      const amort = calcularAmortizacionDiferida(c.valor_cop, dif.tasa_mv, dif.num_cuotas, dif.fecha_compra, dif.fecha_primer_corte, null, nuOptsDif(db, dif));
      const bolsillo = Math.round(c.monto_bolsillo || 0);
      const cuotasBase = amort.tabla.map(r => {
        // ciclo_pagado: el extracto del ciclo de ESTA cuota ya se pagó al banco (estado real "con el
        // banco" por cuota). NO confundir con `pagada` (solo corte vencido): entre el corte y la fecha
        // límite de pago el corte ya venció pero el extracto aún no está pagado.
        const extCuota = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(c.tarjeta_id, r.fechaCorte.slice(0, 7));
        return {
          num: r.numCuota,
          fecha_corte: r.fechaCorte,
          capital: Math.round(r.cuotaCapital),
          interes: Math.round(r.interesTotal),
          total: Math.round(r.totalPagar),
          pagada: r.fechaCorte < hoy,
          ciclo_pagado: !!(extCuota && extCuota.estado === 'pagado')
        };
      });
      // Per-cuota bolsillo: cada cuota tiene su propio monto apartado
      const bolCuotasRows = db.prepare('SELECT cuota_num, monto FROM bolsillo_cuotas WHERE compra_id=?').all(c.id);
      const bolMap = {};
      bolCuotasRows.forEach(b => { bolMap[b.cuota_num] = Math.round(b.monto); });
      const cuotas = cuotasBase.map(q => ({
        ...q,
        monto_bolsillo_cuota: bolMap[q.num] || 0,
        cubierta_bolsillo: (bolMap[q.num] || 0) >= q.total
      }));
      // Deuda del tercero: una cuota cuenta como pendiente mientras el tercero NO la haya reembolsado
      // (cubierta_bolsillo). NO se excluye por `pagada` (corte vencido): que el banco ya haya facturado
      // la cuota no significa que el deudor te la haya pagado — si se excluyera, las cuotas vencidas e
      // impagas desaparecerían silenciosamente de lo que el tercero debe.
      // PROPORCIONAL (24-ago-2026): antes era TODO-O-NADA -una cuota con reembolso parcial contaba
      // ENTERA como pendiente e ignoraba lo ya recibido-, asi que la deuda del tercero se sobrestimaba
      // y esta vista se contradecia con su propia fila, que si mostraba el abono. Se capa a [0, total]:
      // un reembolso de mas no genera deuda negativa. Para cuotas cubiertas del todo o sin nada, da
      // EXACTAMENTE lo mismo que antes; solo cambia en las parciales. Espejo: dashboard.js Me Deben.
      const pendiente = cuotas.reduce((s, q) => s + Math.max(0, q.total - Math.min(q.monto_bolsillo_cuota, q.total)), 0);
      // USD: prorrateo del valor_usd entre cuotas pendientes (mismo plazo que COP)
      const pendientesCount = cuotas.filter(q => !q.cubierta_bolsillo).length;
      const valor_usd_pendiente = (c.valor_usd && c.valor_usd > 0)
        ? Math.round((c.valor_usd / dif.num_cuotas) * pendientesCount * 100) / 100
        : 0;
      return { ...c, es_diferida: true, cuotas, valor_pendiente: Math.round(pendiente), valor_usd_pendiente, reprog_total: dif.reprog_total || null };
    });

    res.json(result);
  });

  router.put('/:id/toggle', (req, res) => {
    const compra = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!compra) return res.status(404).json({ error: 'Compra no encontrada' });
    if (!compra.persona_id) return res.status(400).json({ error: 'Solo compras de terceros' });
    // Candado de saldo a favor: si la compra recibió un cruce, su estado se gestiona SOLO desde
    // "Dinero a favor" (deshacer el cruce), para no descuadrar el crédito del tercero.
    const cruceSF = db.prepare("SELECT 1 FROM aplicaciones_saldo_favor WHERE compra_destino_id=? AND tipo='cruce' LIMIT 1").get(req.params.id);
    if (cruceSF) return res.status(409).json({ error: 'Esta compra recibió un saldo a favor cruzado. Deshazlo desde "Dinero a favor" antes de cambiar su estado.' });
    const nuevo = compra.tercero_pagado ? 0 : 1;
    // Objetivo = capital + interés de la cuota sellada (si aplica): al marcar "Recibido" el abono debe
    // cubrir lo que el tercero DEBE, no solo el capital, o la aritmética dejaría deuda residual.
    const objToggle = Math.round((compra.valor_cop || 0) + (compra.interes_sellado || 0));
    db.prepare('UPDATE compras SET tercero_pagado=?, tercero_monto_abonado=? WHERE id=?').run(nuevo, nuevo ? objToggle : 0, req.params.id);
    const persona = compra.persona_id ? db.prepare('SELECT nombre FROM personas WHERE id=?').get(compra.persona_id) : null;
    logAction('editar', tjNombre(compra.tarjeta_id) + (nuevo ? 'Tercero pago: ' : 'Tercero marcado como pendiente: ') + compra.descripcion + (persona ? ' (' + persona.nombre + ')' : ''));
    res.json({ ok: true, tercero_pagado: nuevo });
  });

  router.put('/:id/abonar', (req, res) => {
    const { monto } = req.body;
    if (!monto || monto <= 0) return res.status(400).json({ error: 'Monto invalido' });
    const compra = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!compra) return res.status(404).json({ error: 'Compra no encontrada' });
    if (!compra.persona_id) return res.status(400).json({ error: 'Solo compras de terceros' });
    // Objetivo = capital + interés de la cuota sellada (si aplica). Sin sumarlo, el CAP impediría
    // físicamente que el tercero abone el interés que debe (el excedente se descartaba en silencio) y el
    // umbral marcaría tercero_pagado=1 antes de tiempo.
    const objAbono = Math.round((compra.valor_cop || 0) + (compra.interes_sellado || 0));
    const nuevoAbono = Math.min((compra.tercero_monto_abonado || 0) + monto, objAbono);
    const pagado = nuevoAbono >= objAbono ? 1 : 0;
    db.prepare('UPDATE compras SET tercero_monto_abonado=?, tercero_pagado=? WHERE id=?').run(nuevoAbono, pagado, req.params.id);
    const persona = compra.persona_id ? db.prepare('SELECT nombre FROM personas WHERE id=?').get(compra.persona_id) : null;
    logAction('editar', tjNombre(compra.tarjeta_id) + 'Abono tercero: ' + compra.descripcion + (persona ? ' (' + persona.nombre + ')' : '') + ' +' + monto);
    res.json({ ok: true, tercero_monto_abonado: nuevoAbono, tercero_pagado: pagado });
  });

  return router;
};
