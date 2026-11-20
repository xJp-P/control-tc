'use strict';
// backend/routes/compras/conciliacion.js
//
// Rutas movidas VERBATIM desde compras.js. Se registran sobre el MISMO router que crea el
// archivo padre, no sobre un sub-router montado: asi el stack de Express conserva su
// forma y su ORDEN exactos, y el contrato que se ve desde fuera no cambia ni un apice.
const { hoyLocal } = require('../../helpers/dates');
const { getCortesCustomMap, cicloConCorte } = require('../../helpers/cortes');
const { elegirCicloDestino } = require('../../helpers/creditoReverso');
const { objetivoBolsilloCop } = require('../../helpers/bolsillo');

module.exports = function(router, ctx) {
  const { db, logAction, tjNombre, calcCiclo, avisoCifraOficial, esCicloPagado, esCicloCerrado, targetBolsillo } = ctx;

  // POST /api/compras/aplicar-tasa-intl — acción 1-clic del Asistente de Conciliación IA.
  // Body: { tarjeta_id, ciclo, tasa_intl, compra_ids }
  // Fija el snapshot de tasa internacional (compras.tasa_intl) de un conjunto de compras del
  // ciclo con la tasa REAL leída del extracto, para que el interés intl deje de calcularse con la
  // tasa global. Quirúrgico: SOLO toca tasa_intl (no bolsillo, estado ni nada más). Respeta la
  // inmutabilidad (403 si el extracto del ciclo ya está pagado). La IA solo PROPONE; este UPDATE
  // lo dispara el usuario tras confirmar en el modal — nunca el flujo de análisis.
  router.post('/aplicar-tasa-intl', (req, res) => {
    const { tarjeta_id, ciclo } = req.body || {};
    // Multi-grupo (split del día 1°): { grupos: [{ tasa_intl, compra_ids }] } aplica una tasa distinta
    // por mes. Compatibilidad: el formato viejo { tasa_intl, compra_ids } se trata como un solo grupo.
    let grupos = Array.isArray(req.body && req.body.grupos) ? req.body.grupos : null;
    if (!grupos && req.body && req.body.tasa_intl != null && req.body.tasa_intl !== '' && Array.isArray(req.body.compra_ids)) {
      grupos = [{ tasa_intl: req.body.tasa_intl, compra_ids: req.body.compra_ids }];
    }
    if (!tarjeta_id || !ciclo || !Array.isArray(grupos) || grupos.length === 0) {
      return res.status(400).json({ error: 'Faltan datos: se requieren tarjeta_id, ciclo y al menos un grupo (tasa_intl + compra_ids).' });
    }
    // Normalizar y validar cada grupo: tasa decimal mensual (> 0 y < 1, atrapa el error de mandar 2.0849
    // como porcentaje) + ids enteros válidos.
    const limpios = [];
    for (const g of grupos) {
      const tasa = Number(g && g.tasa_intl);
      if (!(tasa > 0) || tasa >= 1) {
        return res.status(400).json({ error: 'Cada tasa debe ser un decimal mensual válido (ej. 0.020849), no un porcentaje.' });
      }
      const ids = (Array.isArray(g.compra_ids) ? g.compra_ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0);
      if (ids.length) limpios.push({ tasa, ids });
    }
    if (!limpios.length) return res.status(400).json({ error: 'Ningún grupo trae compra_ids válidos.' });
    // Inmutabilidad: un ciclo cerrado/pagado no admite cambios (espejo del resto de endpoints).
    const ext = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(tarjeta_id, ciclo);
    if (ext && ext.estado === 'pagado') {
      return res.status(403).json({ error: 'No se puede aplicar: el extracto del ciclo ' + ciclo + ' ya está pagado.' });
    }
    // Transacción: cada grupo fija SU tasa en sus compras, acotado a esta tarjeta+ciclo (el WHERE evita
    // tocar nada fuera del alcance conciliado).
    let total = 0;
    const aplicar = db.transaction(() => {
      for (const g of limpios) {
        const placeholders = g.ids.map(() => '?').join(',');
        const info = db.prepare(`UPDATE compras SET tasa_intl=? WHERE tarjeta_id=? AND ciclo=? AND id IN (${placeholders})`)
          .run(g.tasa, tarjeta_id, ciclo, ...g.ids);
        total += info.changes;
      }
    });
    aplicar();
    logAction('editar', tjNombre(tarjeta_id) + 'Tasa internacional del ciclo ' + ciclo + ' sincronizada (' + limpios.length + ' tasa(s)) para ' + total + ' compra(s)');
    res.json({ ok: true, actualizadas: total, grupos: limpios.length });
  });

  // POST /api/compras/clasificar-intl — acción 1-clic del Asistente de Conciliación IA (oct-2026).
  // Body: { tarjeta_id, ciclo, compra_ids, es_internacional: 0|1, tasa_intl? }
  // El extracto imprime la tasa de cada compra: 0% es nacional, > 0 es internacional y acumula
  // interés. Cuando la app la clasifica distinto, esto la corrige — en TODAS las partes de una compra
  // dividida (vienen en compra_ids). Quirúrgico: solo es_internacional (y la tasa del extracto al
  // marcarla internacional). Mismo candado que aplicar-tasa-intl: un ciclo pagado no se toca.
  router.post('/clasificar-intl', (req, res) => {
    const { tarjeta_id, ciclo } = req.body || {};
    const intl = Number(req.body && req.body.es_internacional) === 1 ? 1 : 0;
    const ids = (Array.isArray(req.body && req.body.compra_ids) ? req.body.compra_ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (!tarjeta_id || !ciclo || !ids.length) return res.status(400).json({ error: 'Faltan datos: se requieren tarjeta_id, ciclo y compra_ids.' });
    const tasa = req.body && req.body.tasa_intl != null && req.body.tasa_intl !== '' ? Number(req.body.tasa_intl) : null;
    if (intl && tasa != null && (!(tasa > 0) || tasa >= 1)) return res.status(400).json({ error: 'La tasa debe ser un decimal mensual válido (ej. 0.021155).' });
    if (esCicloPagado(tarjeta_id, ciclo)) return res.status(403).json({ error: 'No se puede aplicar: el extracto del ciclo ' + ciclo + ' ya está pagado.' });
    const ph = ids.map(() => '?').join(',');
    const info = (intl && tasa != null)
      ? db.prepare(`UPDATE compras SET es_internacional=1, tasa_intl=? WHERE tarjeta_id=? AND ciclo=? AND id IN (${ph})`).run(tasa, tarjeta_id, ciclo, ...ids)
      : db.prepare(`UPDATE compras SET es_internacional=? WHERE tarjeta_id=? AND ciclo=? AND id IN (${ph})`).run(intl, tarjeta_id, ciclo, ...ids);
    if (!info.changes) return res.status(404).json({ error: 'Ninguna de esas compras es de esta tarjeta y ciclo.' });
    const desc = db.prepare('SELECT descripcion FROM compras WHERE id=?').get(ids[0]);
    logAction('editar', tjNombre(tarjeta_id) + (intl ? 'Marcada como internacional' : 'Marcada como nacional (el banco la cobra al 0%)') + ': '
      + ((desc && desc.descripcion) || ('#' + ids[0])) + (info.changes > 1 ? ' (' + info.changes + ' partes)' : '') + ' · ciclo ' + ciclo);
    res.json({ ok: true, actualizadas: info.changes, es_internacional: intl });
  });

  // ── Aplicar corte ADELANTADO de un ciclo (cortes_custom) ──────────────────────
  // POST /aplicar-corte-ciclo  Body: { tarjeta_id, ciclo, fecha_corte }
  // Persiste la fecha de corte REAL de un ciclo (el banco adelantó el corte) y re-evalúa las compras
  // de la tarjeta para que las hechas DESPUÉS de ese corte salten al ciclo siguiente de inmediato; las
  // futuras se auto-asignarán al crearse (calcCiclo ya consulta cortes_custom). Lo dispara la
  // conciliación IA (discrepancia fecha_corte_movida); NO toca el dia_corte global de la tarjeta.
  router.post('/aplicar-corte-ciclo', (req, res) => {
    const { tarjeta_id, ciclo, fecha_corte } = req.body || {};
    if (!tarjeta_id || !ciclo || !fecha_corte) {
      return res.status(400).json({ error: 'Faltan datos: tarjeta_id, ciclo y fecha_corte son requeridos.' });
    }
    const fc = String(fecha_corte).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fc)) return res.status(400).json({ error: 'fecha_corte debe tener formato YYYY-MM-DD.' });
    // Sanity: el corte real debe caer dentro del mes del ciclo afectado.
    if (fc.slice(0, 7) !== ciclo) return res.status(400).json({ error: 'La fecha de corte (' + fc + ') no pertenece al ciclo ' + ciclo + '.' });
    // Inmutabilidad: un ciclo ya pagado no se reabre.
    const extC = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(tarjeta_id, ciclo);
    if (extC && extC.estado === 'pagado') {
      return res.status(403).json({ error: 'No se puede fijar el corte: el extracto del ciclo ' + ciclo + ' ya está pagado.' });
    }
    let movidas = 0;
    const aplicar = db.transaction(() => {
      // 1. Persistir el corte real (upsert: un registro por tarjeta+ciclo).
      db.prepare('INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?,?,?) ON CONFLICT(tarjeta_id, ciclo) DO UPDATE SET fecha_corte=excluded.fecha_corte')
        .run(tarjeta_id, ciclo, fc);
      // 2. Re-evaluar las compras de la tarjeta (mismo núcleo que syncData paso 5): las de la ventana
      //    saltan al ciclo siguiente; el resto queda igual. ciclo_manual prevalece (no se toca) y no se
      //    mueve nada HACIA un ciclo ya pagado (protege cierres reales).
      const tj = db.prepare('SELECT dia_corte FROM tarjetas WHERE id=?').get(tarjeta_id);
      const diaCorte = (tj && tj.dia_corte) || 30;
      const cortesMap = getCortesCustomMap(db, tarjeta_id);
      const compras = db.prepare("SELECT id, fecha, ciclo, COALESCE(ciclo_manual,0) as ciclo_manual FROM compras WHERE tarjeta_id=?").all(tarjeta_id);
      for (const c of compras) {
        if (!c.fecha || c.ciclo_manual) continue;
        const nuevo = cicloConCorte(c.fecha, diaCorte, cortesMap);
        if (nuevo !== c.ciclo) {
          const extDest = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(tarjeta_id, nuevo);
          if (extDest && extDest.estado === 'pagado') continue;
          db.prepare('UPDATE compras SET ciclo=? WHERE id=?').run(nuevo, c.id);
          movidas++;
        }
      }
    });
    aplicar();
    logAction('editar', tjNombre(tarjeta_id) + 'Corte adelantado fijado para ' + ciclo + ': ' + fc + ' (' + movidas + ' compra(s) reubicada(s))');
    res.json({ ok: true, fecha_corte: fc, movidas });
  });

  // ── Reverso de una compra: el banco DEVOLVIO todo o parte de ella (v7.1.0) ───────────────
  // POST /:id/reversar   body opcional { monto }  (sin monto = reverso TOTAL, como siempre)
  //   • Lado del BANCO, igual para personal y tercero: el cargo SIGUE en su ciclo (el banco lo factura)
  //     y el dinero devuelto es un credito (creditos_reverso) que rebaja el mes que el banco rebajo: el
  //     ciclo anterior si sigue abierto, si no el de la propia compra (elegirCicloDestino).
  //   • Lado de la COMPRA: reversada=1 (badge + idempotencia) y monto_reversado = lo devuelto. Lo que
  //     el banco devolvio ya no hay que apartarlo: el bolsillo PERSONAL se recorta a lo que queda.
  //   • Lado del TERCERO: su deuda baja en lo devuelto. Si ya te habia reembolsado mas de lo que ahora
  //     debe, el excedente queda como SALDO A FAVOR suyo; si no, sigue debiendo la diferencia.
  // Alcance: compras de 1 cuota en COP (diferidas, divididas y USD puras quedan fuera, como en v1).
  router.post('/:id/reversar', (req, res) => {
    const c = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Compra no encontrada' });
    // Idempotencia: por el flag y por un crédito de reverso ya existente (ej. el crédito LATAM
    // sembrado antes de existir la columna reversada).
    const yaCredito = db.prepare("SELECT id FROM saldos_favor_tercero WHERE origen_tipo='reverso' AND origen_compra_id=?").get(c.id);
    if (c.reversada || yaCredito) return res.status(409).json({ error: 'Esta compra ya fue reversada.' });
    // Anulacion y reverso NO se acumulan: son dos caminos distintos para el mismo negativo y la
    // compra ya quedo neutralizada. Espejo del guard que anular-plan tiene contra las reversadas.
    if (c.anulada) return res.status(409).json({ error: 'Esta compra esta anulada; una anulacion y un reverso no se acumulan.' });
    if (c.grupo_id) return res.status(400).json({ error: 'Para reversar una compra dividida, revierte primero la división o reversa cada parte por separado.' });
    if (c.estado === 'diferida' || c.diferida_id) return res.status(400).json({ error: 'El reverso de compras diferidas aún no está soportado (solo compras de 1 cuota).' });
    if ((c.valor_usd || 0) > 0 && !(c.valor_cop > 0)) return res.status(400).json({ error: 'El reverso de compras en dólares aún no está soportado (solo COP).' });

    const valor = Math.round(c.valor_cop || 0);
    const pedido = (req.body && req.body.monto != null && req.body.monto !== '') ? Math.round(Number(req.body.monto)) : valor;
    if (!(pedido > 0)) return res.status(400).json({ error: 'El monto devuelto tiene que ser mayor que cero.' });
    if (pedido > valor) return res.status(400).json({ error: 'El banco no puede devolver más que el valor de la compra (' + valor + ').' });
    const monto = pedido;
    const total = monto >= valor;
    const esTercero = c.persona_id != null;
    const cicloDestino = elegirCicloDestino(db, c.tarjeta_id, c.ciclo);
    // Lo que la compra costaba al tercero (o lo que habia que apartar) y lo que cuesta ahora.
    const objetivoAntes = objetivoBolsilloCop(db, c);
    const objetivoAhora = total ? 0 : Math.max(0, objetivoAntes - monto);
    const reembolso = esTercero ? Math.round(c.monto_bolsillo || 0) : 0;
    const excedente = esTercero ? Math.max(0, reembolso - objetivoAhora) : 0;
    // En un reverso PARCIAL el estado de bolsillo se recalcula contra lo que queda por cubrir (el cargo
    // sigue sin pagar al banco: pendiente/bolsillo/bolsillo_parcial). En uno TOTAL no se toca, como antes.
    const estadoDe = (cubierto) => (total || ['pendiente', 'bolsillo', 'bolsillo_parcial'].indexOf(c.estado) === -1) ? c.estado
      : cubierto <= 0 ? 'pendiente' : (cubierto >= objetivoAhora ? 'bolsillo' : 'bolsillo_parcial');
    let creditoId = null, creditoReversoId = null;
    db.transaction(() => {
      if (esTercero) {
        // El reembolso del tercero se conserva tal cual (es SU dinero, registrado). tercero_pagado=1 si
        // con lo devuelto por el banco ya no debe nada; si no, sigue en "Me deben" por la diferencia.
        const saldado = reembolso >= objetivoAhora;
        db.prepare('UPDATE compras SET reversada=1, monto_reversado=?, tercero_pagado=?, estado=? WHERE id=?')
          .run(monto, saldado ? 1 : (c.tercero_pagado || 0), estadoDe(reembolso), c.id);
      } else {
        // PERSONAL: lo devuelto ya no hay que apartarlo; el bolsillo se recorta a lo que queda por pagar.
        const bolsillo = Math.min(Math.round(c.monto_bolsillo || 0), objetivoAhora);
        db.prepare('UPDATE compras SET reversada=1, monto_reversado=?, monto_bolsillo=?, monto_bolsillo_usd=0, estado=? WHERE id=?')
          .run(monto, bolsillo, estadoDe(bolsillo), c.id);
      }
      const info = db.prepare(`INSERT INTO creditos_reverso
          (tarjeta_id, origen_compra_id, monto, fecha, ciclo_origen, ciclo_destino, estado, descripcion, notas)
          VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(c.tarjeta_id, c.id, monto, hoyLocal(), c.ciclo, cicloDestino,
             cicloDestino ? 'aplicado' : 'activo',
             (total ? 'Reverso de ' : 'Reverso parcial de ') + c.descripcion,
             (total ? 'El banco devolvio esta compra' : 'El banco devolvio ' + monto + ' de ' + valor) +
             (cicloDestino ? ' y aplico el dinero al ciclo ' + cicloDestino + '.' : '. Sin ciclo al que aplicarlo.'));
      creditoReversoId = info.lastInsertRowid;
      if (excedente > 0) {
        const sf = db.prepare(`INSERT INTO saldos_favor_tercero
            (persona_id, monto, origen_tipo, origen_compra_id, tarjeta_id, descripcion, fecha, notas)
            VALUES (?,?, 'reverso', ?,?,?,?,?)`)
          .run(c.persona_id, excedente, c.id, c.tarjeta_id, (total ? 'Reverso de ' : 'Reverso parcial de ') + c.descripcion, hoyLocal(),
               'El banco devolvió ' + monto + ' de esta compra y el tercero ya había reembolsado ' + reembolso + '.');
        creditoId = sf.lastInsertRowid;
      }
    })();
    logAction('editar', tjNombre(c.tarjeta_id) + (total ? 'Compra reversada: ' : 'Reverso parcial (' + Math.round(monto) + ' de ' + valor + '): ') + c.descripcion +
      (cicloDestino ? ' → credito de ' + Math.round(monto) + ' aplicado al ciclo ' + cicloDestino : '') +
      (creditoId ? ' → saldo a favor de ' + excedente : '') +
      (esTercero && !creditoId && objetivoAhora > reembolso ? ' → el tercero sigue debiendo ' + Math.round(objetivoAhora - reembolso) : ''));
    res.json({ ok: true, total, monto_reversado: monto, credito_reverso_id: creditoReversoId, ciclo_destino: cicloDestino,
      monto_credito: monto, credito_creado: creditoId != null, credito_id: creditoId, monto_favor: excedente,
      persona_id: c.persona_id, debe_tercero: esTercero ? Math.max(0, Math.round(objetivoAhora - reembolso)) : 0 });
  });
};
