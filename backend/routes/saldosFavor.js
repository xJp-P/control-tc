// backend/routes/saldosFavor.js — /api/saldos-favor
// Saldos a Favor de terceros (Fase 2 — reversos). Ledger de dos tablas:
//   saldos_favor_tercero      → los créditos (nacen de un reverso de compra ya reembolsada).
//   aplicaciones_saldo_favor  → a qué deuda del MISMO tercero (o cashout) se adjudicó cada crédito.
// La app NUNCA cruza el crédito de un tercero con deudas de OTRO (regla de negocio v4.7.5).
const { Router } = require('express');
const { hoyLocal } = require('../helpers/dates');
const { objetivoBolsilloCop, cicloYaPagado } = require('../helpers/bolsillo');
// targetBolsillo es la MISMA funcion con la que el boton Bolsillo capa una cuota. Reusarla (en vez
// de recalcular la amortizacion aqui) es lo que evita que el cruce y el cap se separen, que es
// exactamente el defecto que costo v4.8.2.
const crearCompartidoCompras = require('./compras/_compartido');

module.exports = function(db, { logAction }) {
  const router = Router();
  const { targetBolsillo } = crearCompartidoCompras(db, logAction, () => '');
  const fmt = (n) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Math.round(n));
  const r2 = (n) => Math.round((n || 0) * 100) / 100;

  // Aplica a la compra el resultado de un cruce/deshacer respetando los DOS libros (v5.6.1):
  //   BANCO   → `estado`: si el ciclo YA se pagó, se CONGELA (es el invariante de syncData paso 6; el
  //             bolsillo del tercero no puede reabrir un mes cerrado). Si no, se deriva como siempre.
  //   TERCERO → `monto_bolsillo` + `tercero_pagado`: se recalculan SIEMPRE, incluso en un ciclo pagado.
  //             `tercero_pagado` sale del estado DERIVADO (lo que el bolsillo dice de su deuda), nunca
  //             del congelado: si no, retirarle el reembolso a una compra de un mes pagado lo dejaría
  //             marcado como que pagó.
  // Así deshacer un cruce histórico retira el dinero y lo devuelve al crédito sin tocar el cierre del
  // ciclo — que es justo lo que ya se puede hacer con el botón "Bolsillo" normal.
  function aplicarBolsilloATercero(destino, nuevoBolsillo, opts) {
    opts = opts || {};
    const estadoDerivado = derivarEstadoCompra(destino, nuevoBolsillo);
    // El estado con el BANCO se congela si el ciclo ya se pagó O si la compra fue REVERSADA (el banco la
    // devolvió: no se debe nada, y `reversar` la dejó en 'pagado' a propósito). Sin lo segundo, deshacer
    // un cruce sobre una reversada de un ciclo ABIERTO la dejaría 'pendiente' y syncData no la sanaría.
    // v7.1.0: solo un reverso TOTAL deja la compra sin deuda; uno parcial deja al tercero debiendo el resto.
    const reversoTotal = !!destino.reversada && Math.round(destino.monto_reversado || 0) >= Math.round(destino.valor_cop || 0);
    const congelado = cicloYaPagado(db, destino) || reversoTotal;
    const estadoFinal = congelado ? destino.estado : estadoDerivado;
    const saldado = (estadoDerivado === 'bolsillo' || estadoDerivado === 'pagado');
    // `conservarTerceroPagado` (solo al APLICAR): un cruce PARCIAL no borra un "Recibido" que el usuario
    // hubiera marcado a mano (v4.8.2). Al DESHACER no se conserva: retirarle el reembolso debe devolverlo
    // a deudor. EXCEPCIÓN: una compra REVERSADA no le debe nada al tercero (el banco la devolvió) → su
    // `tercero_pagado=1` se conserva siempre, o resucitaría en "Me Deben" una deuda que no existe.
    const terceroPagado = reversoTotal
      ? (destino.tercero_pagado || 0)
      : saldado ? 1 : (opts.conservarTerceroPagado ? (destino.tercero_pagado || 0) : 0);
    db.prepare('UPDATE compras SET monto_bolsillo=?, estado=?, tercero_pagado=? WHERE id=?')
      .run(nuevoBolsillo, estadoFinal, terceroPagado, destino.id);
    return { estadoFinal, estadoDerivado, terceroPagado };
  }

  // Cruce (o su deshacer) sobre UNA cuota de una diferida. Escribe bolsillo_cuotas y RECALCULA el
  // cache monto_bolsillo desde la suma: el cache NUNCA se escribe a mano, porque es un valor
  // derivado y cualquier escritura per-cuota posterior lo recalcularia, evaporando el cambio.
  // No toca `estado` ni `tercero_pagado`, igual que la rama per-cuota del boton Bolsillo: en una
  // diferida el estado es 'diferida' y el toggle 'Recibido' es de la compra COMPLETA, no de una cuota.
  function aplicarBolsilloACuota(destino, cuotaNum, nuevoMontoCuota) {
    if (nuevoMontoCuota > 0) {
      db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,?,?, 'COP') ON CONFLICT(compra_id, cuota_num) DO UPDATE SET monto=?, moneda='COP'")
        .run(destino.id, cuotaNum, nuevoMontoCuota, nuevoMontoCuota);
    } else {
      db.prepare('DELETE FROM bolsillo_cuotas WHERE compra_id=? AND cuota_num=?').run(destino.id, cuotaNum);
    }
    const sumCop = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='COP'").get(destino.id);
    const sumUsd = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND moneda='USD'").get(destino.id);
    db.prepare('UPDATE compras SET monto_bolsillo=?, monto_bolsillo_usd=? WHERE id=?').run(sumCop.t, sumUsd.t, destino.id);
    return sumCop.t;
  }

  // Reembolso que YA tiene una cuota concreta (COP).
  function bolsilloDeCuota(compraId, cuotaNum) {
    const r = db.prepare("SELECT COALESCE(monto,0) m FROM bolsillo_cuotas WHERE compra_id=? AND cuota_num=? AND COALESCE(moneda,'COP')='COP'").get(compraId, cuotaNum);
    return r ? r2(r.m) : 0;
  }

  // Re-deriva el estado de una compra de 1 cuota tras cambiar su monto_bolsillo (reembolso del tercero).
  // Las diferidas conservan 'diferida' (usan bolsillo per-cuota, fuera del alcance de v1).
  function derivarEstadoCompra(c, nuevoBolsillo) {
    if (c.estado === 'diferida') return 'diferida';
    // El tercero no queda saldado hasta cubrir valor + interés (intl, o el de una cuota SELLADA vía
    // interes_sellado) — no solo el capital. Mismo objetivo que el cap de /bolsillo, la tabla principal
    // y la card "Me Deben" del dashboard (v4.8.2).
    // NO se resta monto_abonado en compras de TERCERO: ahí es lo que YO le pagué al banco, no algo que
    // reduzca lo que él me debe. Restarlo hacía que un cruce sobre una cuota sellada de ciclo pagado
    // (monto_abonado=capital) marcara 'pagado'/tercero_pagado=1 y BORRARA su deuda real.
    const saldo = r2(objetivoBolsilloCop(db, c) - (c.persona_id ? 0 : (c.monto_abonado || 0)));
    if (saldo <= 0) return 'pagado';
    return nuevoBolsillo >= saldo ? 'bolsillo' : (nuevoBolsillo > 0 ? 'bolsillo_parcial' : 'pendiente');
  }

  // GET / — créditos (con disponible + persona) + resumen por persona. ?persona_id opcional.
  router.get('/', (req, res) => {
    const { persona_id } = req.query;
    let sql = `SELECT s.*, (s.monto - s.monto_aplicado) as disponible,
                 p.nombre as persona_nombre, p.color as persona_color
               FROM saldos_favor_tercero s JOIN personas p ON s.persona_id = p.id`;
    const params = [];
    if (persona_id) { sql += ' WHERE s.persona_id = ?'; params.push(persona_id); }
    sql += ' ORDER BY s.fecha DESC, s.id DESC';
    const creditos = db.prepare(sql).all(...params);
    // Adjunta las aplicaciones (cruces/liquidaciones) de cada crédito → ledger del modal.
    // `compra_estado`/`compra_ciclo` son informativos (la UI muestra de qué mes es cada movimiento).
    // `ciclo_pagado` = el cruce cayó en un mes ya pagado → la UI no le ofrece "Deshacer" (misma regla de
    // negocio del chip, aplicada por movimiento: no hay razón para deshacer pagos de meses anteriores).
    // Es SOLO display: el DELETE sigue respondiendo 200 y lo hace sin reabrir el mes — no es un candado.
    // Una liquidación (compra_destino_id NULL) nunca se marca: no pertenece a ningún mes.
    const apStmt = db.prepare(`SELECT a.*, c.descripcion as compra_desc, c.estado as compra_estado,
                                      c.ciclo as compra_ciclo,
                                      CASE WHEN a.compra_destino_id IS NOT NULL
                                                AND COALESCE(e.estado, '') = 'pagado' THEN 1 ELSE 0 END AS ciclo_pagado
                               FROM aplicaciones_saldo_favor a
                               LEFT JOIN compras c ON a.compra_destino_id = c.id
                               LEFT JOIN extractos e ON e.tarjeta_id = c.tarjeta_id AND e.ciclo = c.ciclo
                               WHERE a.saldo_favor_id = ? ORDER BY a.fecha, a.id`);
    creditos.forEach(cr => { cr.aplicaciones = apStmt.all(cr.id); });
    // porPersona: total disponible de créditos ACTIVOS (el monto que muestra el chip en verde).
    const porPersona = {};
    db.prepare(`SELECT persona_id, COALESCE(SUM(monto - monto_aplicado), 0) as disponible
                FROM saldos_favor_tercero WHERE estado = 'activo' GROUP BY persona_id`).all()
      .forEach(row => { porPersona[row.persona_id] = Math.round(row.disponible); });
    // gestionables: REGLA DE NEGOCIO del chip "Dinero a favor". Se muestra solo si la persona tiene:
    //   (a) dinero a favor sin repartir (disponible > 0), o
    //   (b) algún CRUCE sobre una compra de un ciclo ABIERTO (extracto no pagado) — ahí sí es válido
    //       equivocarse y querer deshacerlo.
    // Si el saldo es $0 y TODOS sus cruces cayeron en ciclos con el extracto ya PAGADO, ese libro está
    // cerrado: no hay razón de negocio para entrar a deshacer pagos de meses anteriores, y esas compras
    // ni siquiera aparecen ya en la tabla → el chip DESAPARECE para no dejar ruido.
    // OJO — esto NO es un candado: el backend sigue permitiendo el deshacer (no hay 403; y si el ciclo
    // está pagado lo hace sin reabrir el mes). Es solo que la UI no ofrece la entrada a un historial
    // muerto. El punto único de la regla vive aquí; el frontend solo consume el mapa.
    const gestionables = {};
    db.prepare(`SELECT persona_id FROM saldos_favor_tercero
                WHERE estado = 'activo' AND (monto - monto_aplicado) > 0.5`).all()
      .forEach(row => { gestionables[row.persona_id] = true; });
    // JOIN (no LEFT) a compras: una liquidación (cashout, compra_destino_id NULL) o un destino borrado
    // no son "cruces a una compra del ciclo abierto" → no sostienen el chip por sí solos.
    db.prepare(`SELECT DISTINCT s.persona_id
                FROM aplicaciones_saldo_favor a
                JOIN saldos_favor_tercero s ON s.id = a.saldo_favor_id
                JOIN compras c ON c.id = a.compra_destino_id
                LEFT JOIN extractos e ON e.tarjeta_id = c.tarjeta_id AND e.ciclo = c.ciclo
                WHERE a.tipo = 'cruce' AND COALESCE(e.estado, '') <> 'pagado'`).all()
      .forEach(row => { gestionables[row.persona_id] = true; });
    res.json({ creditos, porPersona, gestionables });
  });

  // GET /:id/aplicaciones — ledger de un crédito (detalle + para deshacer). Hoy sin consumidores (el
  // modal usa las `aplicaciones` que ya adjunta GET /); se mantiene alineado con el mismo contrato.
  router.get('/:id/aplicaciones', (req, res) => {
    const aps = db.prepare(`SELECT a.*, c.descripcion as compra_desc, c.estado as compra_estado,
                                   c.ciclo as compra_ciclo
                            FROM aplicaciones_saldo_favor a
                            LEFT JOIN compras c ON a.compra_destino_id = c.id
                            WHERE a.saldo_favor_id = ? ORDER BY a.fecha, a.id`).all(req.params.id);
    res.json(aps);
  });

  // POST / — crear un crédito (reverso manual, script LATAM o, a futuro, la acción IA aplicar_reversion_compra).
  router.post('/', (req, res) => {
    const { persona_id, monto, origen_tipo, origen_compra_id, tarjeta_id, descripcion, fecha, notas } = req.body;
    if (!persona_id || !(Number(monto) > 0)) return res.status(400).json({ error: 'persona_id y monto (>0) son requeridos' });
    const persona = db.prepare('SELECT id, nombre FROM personas WHERE id=?').get(persona_id);
    if (!persona) return res.status(404).json({ error: 'Persona no encontrada' });
    const info = db.prepare(`INSERT INTO saldos_favor_tercero
        (persona_id, monto, origen_tipo, origen_compra_id, tarjeta_id, descripcion, fecha, notas)
        VALUES (?,?,?,?,?,?,?,?)`)
      .run(persona_id, r2(monto), origen_tipo || 'reverso', origen_compra_id || null, tarjeta_id || null, descripcion || null, fecha || hoyLocal(), notas || null);
    logAction('crear', 'Saldo a favor creado: ' + persona.nombre + ' +' + fmt(monto) + (descripcion ? ' (' + descripcion + ')' : ''));
    res.json({ ok: true, id: info.lastInsertRowid });
  });

  // POST /:id/aplicar — CRUCE DE CUENTAS: aplica $monto del crédito a una deuda 1-cuota del MISMO tercero.
  router.post('/:id/aplicar', (req, res) => {
    const { compra_destino_id, monto, fecha, notas, cuota_num } = req.body;
    const credito = db.prepare('SELECT * FROM saldos_favor_tercero WHERE id=?').get(req.params.id);
    if (!credito) return res.status(404).json({ error: 'Credito no encontrado' });
    const disponible = r2(credito.monto - credito.monto_aplicado);
    const m = r2(monto);
    if (!(m > 0)) return res.status(400).json({ error: 'Monto invalido' });
    if (m > disponible + 0.01) return res.status(400).json({ error: 'El credito solo tiene ' + fmt(disponible) + ' disponible.' });
    const destino = db.prepare('SELECT * FROM compras WHERE id=?').get(compra_destino_id);
    if (!destino) return res.status(404).json({ error: 'Compra destino no encontrada' });
    if (destino.persona_id !== credito.persona_id) return res.status(400).json({ error: 'La compra no pertenece al mismo tercero del credito (no se cruza entre personas).' });
    // En una DIFERIDA el reembolso vive por cuota, asi que el cruce apunta a una cuota concreta y la
    // elige el USUARIO: repartirlo solo entre cuotas seria el sistema decidiendo a que deuda va la
    // plata del deudor, que es justo lo que se descarto en v5.6.0. Ademas haria ambiguo el deshacer.
    const esDiferida = destino.estado === 'diferida';
    let cuotaNum = null;
    let yaPuesto = 0;
    let deudaTercero;
    if (esDiferida) {
      cuotaNum = parseInt(cuota_num, 10);
      if (!(cuotaNum > 0)) return res.status(400).json({ error: 'En una compra a cuotas hay que indicar a que cuota se aplica el saldo.' });
      // El tope es el de la CUOTA, con la misma funcion que usa el boton Bolsillo.
      const topeCuota = targetBolsillo(destino, 'COP', cuotaNum);
      if (topeCuota == null) return res.status(400).json({ error: 'No se pudo calcular el valor de esa cuota.' });
      yaPuesto = bolsilloDeCuota(destino.id, cuotaNum);
      deudaTercero = r2(topeCuota - yaPuesto);
      if (deudaTercero <= 0) return res.status(400).json({ error: 'Esa cuota ya esta reembolsada por completo.' });
      if (m > deudaTercero + 0.01) return res.status(400).json({ error: 'La deuda del tercero en esa cuota es ' + fmt(deudaTercero) + '.' });
    } else {
      // 1 cuota: el cruce se topea al CAPITAL a proposito (v5.6.0); el recargo intl se completa con
      // efectivo desde el boton Bolsillo (v4.8.1). No se cambia aqui.
      deudaTercero = r2(destino.valor_cop - (destino.monto_reversado || 0) - (destino.monto_bolsillo || 0));
      if (deudaTercero <= 0) return res.status(400).json({ error: 'Esa compra ya no tiene deuda del tercero.' });
      if (m > deudaTercero + 0.01) return res.status(400).json({ error: 'La deuda del tercero en esa compra es ' + fmt(deudaTercero) + '.' });
    }

    const nuevoBolsillo = r2((destino.monto_bolsillo || 0) + m);   // solo para la rama de 1 cuota
    const nuevoAplicado = r2(credito.monto_aplicado + m);
    const nuevoEstadoCredito = nuevoAplicado >= r2(credito.monto) - 0.01 ? 'consumido' : 'activo';
    db.transaction(() => {
      db.prepare(`INSERT INTO aplicaciones_saldo_favor (saldo_favor_id, compra_destino_id, tipo, monto, fecha, notas, cuota_num)
                  VALUES (?,?,?,?,?,?,?)`).run(credito.id, compra_destino_id, 'cruce', m, fecha || hoyLocal(), notas || null, cuotaNum);
      db.prepare('UPDATE saldos_favor_tercero SET monto_aplicado=?, estado=? WHERE id=?').run(nuevoAplicado, nuevoEstadoCredito, credito.id);
      // Los dos libros por separado (v5.6.1): el estado con el BANCO se congela si el ciclo ya se pagó
      // (antes se pisaba 'pagado' → 'bolsillo'); el reembolso del tercero se aplica siempre.
      if (esDiferida) aplicarBolsilloACuota(destino, cuotaNum, r2(yaPuesto + m));
      else aplicarBolsilloATercero(destino, nuevoBolsillo, { conservarTerceroPagado: true });
    })();

    logAction('editar', 'Saldo a favor aplicado: ' + fmt(m) + ' a "' + destino.descripcion + '"' + (esDiferida ? ' (cuota ' + cuotaNum + ')' : ''));
    res.json({ ok: true, disponible: r2(disponible - m) });
  });

  // POST /:id/liquidar — CASHOUT: consume TODO el saldo restante (devolucion en efectivo/transferencia),
  // sin vincular a una compra. Deja el credito en 'liquidado'.
  router.post('/:id/liquidar', (req, res) => {
    const { notas, fecha } = req.body;
    const credito = db.prepare('SELECT * FROM saldos_favor_tercero WHERE id=?').get(req.params.id);
    if (!credito) return res.status(404).json({ error: 'Credito no encontrado' });
    const disponible = r2(credito.monto - credito.monto_aplicado);
    if (disponible <= 0) return res.status(400).json({ error: 'El credito ya no tiene saldo disponible.' });
    db.transaction(() => {
      db.prepare(`INSERT INTO aplicaciones_saldo_favor (saldo_favor_id, compra_destino_id, tipo, monto, fecha, notas)
                  VALUES (?,?,?,?,?,?)`).run(credito.id, null, 'liquidacion', disponible, fecha || hoyLocal(), notas || 'Devolucion en efectivo/transferencia');
      db.prepare("UPDATE saldos_favor_tercero SET monto_aplicado=monto, estado='liquidado' WHERE id=?").run(credito.id);
    })();
    logAction('editar', 'Saldo a favor liquidado (efectivo): ' + fmt(disponible));
    res.json({ ok: true });
  });

  // DELETE /aplicaciones/:aplId — DESHACER una aplicacion (cruce o liquidacion): revierte los pasos.
  // SIEMPRE permitido, tambien sobre compras de ciclos ya pagados (v5.6.1): es lo mismo que ya se puede
  // hacer con el boton "Bolsillo" normal, y retirar un reembolso mal aplicado no toca el cierre del mes
  // — `aplicarBolsilloATercero` congela el estado con el banco y solo devuelve al tercero a deudor.
  router.delete('/aplicaciones/:aplId', (req, res) => {
    const apl = db.prepare('SELECT * FROM aplicaciones_saldo_favor WHERE id=?').get(req.params.aplId);
    if (!apl) return res.status(404).json({ error: 'Aplicacion no encontrada' });
    // GUARD ANTI-DUPLICACION (v5.6.1): si la compra destino fue REVERSADA, `reversar` ya materializo su
    // monto_bolsillo en un credito NUEVO (por el reembolso que el tercero habia hecho). Ese bolsillo es
    // justo el efecto de este cruce: deshacerlo ahora devolveria al credito origen una plata que YA esta
    // viva en el credito del reverso -> el mismo dinero contado dos veces, y gastable (cruzable o
    // liquidable). No es un candado de conveniencia: la operacion perdio su sentido, porque el efecto que
    // revierte ya no existe (se transformo en el otro credito). El dinero del tercero NO se pierde ni se
    // bloquea: sigue disponible ahi, y el mensaje dice donde.
    if (apl.tipo === 'cruce' && apl.compra_destino_id) {
      const dst = db.prepare('SELECT id, descripcion, reversada FROM compras WHERE id=?').get(apl.compra_destino_id);
      if (dst && dst.reversada) {
        const credRev = db.prepare("SELECT id, descripcion, monto FROM saldos_favor_tercero WHERE origen_tipo='reverso' AND origen_compra_id=?").get(dst.id);
        if (credRev) {
          return res.status(409).json({ error: 'El banco reverso "' + dst.descripcion + '", y ese dinero ya volvio a estar a favor de esta persona como "' + credRev.descripcion + '" (' + fmt(credRev.monto) + '). Deshacer este movimiento contaria la misma plata dos veces. Aplica ese saldo desde ahi.' });
        }
      }
    }
    const credito = db.prepare('SELECT * FROM saldos_favor_tercero WHERE id=?').get(apl.saldo_favor_id);
    db.transaction(() => {
      if (credito) {
        const nuevoAplicado = Math.max(0, r2(credito.monto_aplicado - apl.monto));
        db.prepare("UPDATE saldos_favor_tercero SET monto_aplicado=?, estado='activo' WHERE id=?").run(nuevoAplicado, credito.id);
      }
      if (apl.tipo === 'cruce' && apl.compra_destino_id) {
        const destino = db.prepare('SELECT * FROM compras WHERE id=?').get(apl.compra_destino_id);
        if (destino) {
          if (apl.cuota_num != null) {
            // El cruce fue a una CUOTA concreta: se retira de ESA cuota y el cache se recalcula desde
            // la suma. Restarlo del cache -lo unico que se podia hacer sin cuota_num- no serviria: la
            // siguiente escritura per-cuota lo recalcula y el reembolso resucita, dejando el credito
            // disponible Y el dinero en el bolsillo. Esa es la firma del doble conteo.
            const actual = bolsilloDeCuota(destino.id, apl.cuota_num);
            aplicarBolsilloACuota(destino, apl.cuota_num, Math.max(0, r2(actual - apl.monto)));
          } else {
            const nuevoBolsillo = Math.max(0, r2((destino.monto_bolsillo || 0) - apl.monto));
            aplicarBolsilloATercero(destino, nuevoBolsillo);
          }
        }
      }
      db.prepare('DELETE FROM aplicaciones_saldo_favor WHERE id=?').run(apl.id);
    })();
    logAction('eliminar', 'Aplicacion de saldo a favor revertida: ' + fmt(apl.monto));
    res.json({ ok: true });
  });

  return router;
};
