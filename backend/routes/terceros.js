// backend/routes/terceros.js — /api/terceros
const { Router } = require('express');
const { hoyLocal } = require('../helpers/dates');
const { deudaDiferidaTercero } = require('../helpers/deudaTercero');
const { costoIntlDeCompra } = require('../helpers/interesIntl');
const { objetivoBolsilloCop } = require('../helpers/bolsillo');
const { REGLAS_DESDE } = require('../helpers/reglasInteres');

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
    // Para diferidas liquidadas el SQL solo oculta las marcadas "Recibido" (tercero_pagado=1); el
    // resto se decide abajo con la deuda REAL cuota por cuota (helpers/deudaTercero, la misma de
    // "Me deben"): se ocultan solo si esa deuda es cero. Antes el SQL las ocultaba cuando el bolsillo
    // total cubría el CAPITAL, y un plan con interés aún sin reembolsar desaparecía de esta pestaña
    // mientras el Resumen seguía cobrándolo (v7.1.1).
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
               -- Lugar de la compra en su día (v7.1.3), para que Terceros la ordene igual que Compras. Una
               -- parte de una DIVIDIDA usa el de su GRUPO, que es como Compras la ordena: el orden manual y
               -- el registro de su parte más vieja (una parte agregada después no cambia de lugar al resto).
               CASE WHEN c.grupo_id IS NULL THEN c.orden_dia ELSE (SELECT MIN(g.orden_dia) FROM compras g WHERE g.grupo_id = c.grupo_id) END as lugar_orden,
               CASE WHEN c.grupo_id IS NULL THEN c.created_at ELSE (SELECT MIN(g.created_at) FROM compras g WHERE g.grupo_id = c.grupo_id) END as lugar_registro,
               CASE WHEN c.grupo_id IS NULL THEN c.id ELSE (SELECT MIN(g.id) FROM compras g WHERE g.grupo_id = c.grupo_id) END as lugar_id,
               p.nombre as persona_nombre, p.color as persona_color, p.id as persona_id
               FROM compras c JOIN personas p ON c.persona_id = p.id
               WHERE c.persona_id IS NOT NULL AND COALESCE(c.anulada,0)=0
                 AND NOT (
                   -- (a) Compra 1-cuota COP: extracto COP pagado Y (tercero pagó O bolsillo cubre total).
                   -- El objetivo incluye interes_sellado: una cuota sellada cuyo reembolso solo cubre el
                   -- CAPITAL se ocultaría de Terceros aunque el tercero aún deba su interés.
                   (c.estado != 'diferida'
                    AND c.valor_cop > 0
                    -- Una internacional cuyo interés cobra el mes siguiente puede tener cubierto el valor y
                    -- no el interés: se decide después del SQL, con lo que de verdad debe.
                    AND NOT (c.tercero_pagado = 0 AND c.es_internacional = 1 AND c.ciclo >= '${REGLAS_DESDE}')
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
                   -- (c) Diferida (COP o USD) marcada "Recibido" cuya diferida vinculada quedó
                   --     liquidada (la cuota N/N pasó por su extracto y se cerró). Las liquidadas
                   --     SIN marcar se filtran después del SQL, por su deuda real (ver arriba).
                   (c.estado = 'diferida' AND c.diferida_id IS NOT NULL
                    AND c.tercero_pagado = 1
                    AND EXISTS (SELECT 1 FROM diferidas d
                                 WHERE d.id = c.diferida_id AND d.estado = 'liquidado'))
                 )`;
    const params = [];
    if (tarjeta_id) { sql += ' AND c.tarjeta_id = ?'; params.push(tarjeta_id); }
    // Las marcadas "Recibido" al final; luego fecha DESC y, dentro del día, el criterio de GET /compras:
    // orden manual (sin número = 0 = arriba), registro DESC, id DESC. Antes no había desempate y SQLite
    // devolvía la más vieja primero, al revés que Compras. terceros.js aplica este mismo criterio por mes.
    sql += ' ORDER BY c.tercero_pagado ASC, c.fecha DESC, COALESCE(lugar_orden, 0) ASC, lugar_registro DESC, lugar_id DESC, c.id DESC';
    const compras = db.prepare(sql).all(...params);
    const hoy = hoyLocal();

    const cicloPagado = (c) => !!db.prepare("SELECT 1 FROM extractos WHERE tarjeta_id=? AND ciclo=? AND estado='pagado'").get(c.tarjeta_id, c.ciclo);
    const result = [];
    compras.forEach(c => {
      if (c.estado !== 'diferida') {
        const intl = costoIntlDeCompra(db, c);
        if (!c.tercero_pagado && c.es_internacional && c.ciclo >= REGLAS_DESDE && c.valor_cop > 0
          && c.monto_bolsillo >= objetivoBolsilloCop(db, c) && cicloPagado(c)) return;
        result.push({ ...c, interes_intl: intl.interes, interes_intl_ciclo: intl.interes > 0 ? intl.ciclo : null });
        return;
      }
      const deuda = deudaDiferidaTercero(db, c, { hoy, conCicloPagado: true });
      if (!deuda) { result.push(c); return; }
      // Plan liquidado con el banco y sin deuda del tercero (ni en pesos ni en dólares): ya no hay
      // nada que cobrar, se oculta. Con deuda (p. ej. el interés que el reembolso no cubrió) se queda.
      if (c.diferida_id && deuda.dif.estado === 'liquidado' && !c.tercero_pagado && deuda.pendiente <= 0 && deuda.pendienteUsd <= 0) return;
      const valor_usd_pendiente = deuda.pendienteUsd > 0 ? Math.round(deuda.pendienteUsd * 100) / 100 : 0;
      result.push({ ...c, es_diferida: true, cuotas: deuda.cuotas, ...(deuda.interesFinal ? { interes_final: deuda.interesFinal } : {}), valor_pendiente: Math.round(deuda.pendiente), valor_usd_pendiente, reprog_total: deuda.dif.reprog_total || null });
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
