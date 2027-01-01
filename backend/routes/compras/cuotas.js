'use strict';
// backend/routes/compras/cuotas.js
//
// Rutas movidas VERBATIM desde compras.js. Se registran sobre el MISMO router que crea el
// archivo padre, no sobre un sub-router montado: asi el stack de Express conserva su
// forma y su ORDEN exactos, y el contrato que se ve desde fuera no cambia ni un apice.
const { hoyLocal } = require('../../helpers/dates');
const { calcularAmortizacionDiferida } = require('../../engine/amortizacion');
const { nuOpts, nuOptsDif, bloqueoCuotasCicloCerrado } = require('../../helpers/banco');
const { compraTerceroConReembolso } = require('../../helpers/bolsillo');
const { tasaDelMesDeCompra } = require('../../helpers/tasas');
const { cicloDeFecha, corteDeCiclo } = require('../../helpers/cortes');
const { simularReprogramacion } = require('../../helpers/simulacionCuotas');
const { planCompleto } = require('../../helpers/planReprogramado');

// Reparte un saldo en `cuotas` conservando la CUOTA BASE del plan original y comprimiendo las
// unidades sobrantes en las PRIMERAS cuotas (las siguientes a facturar). Es el modelo real del
// banco, calibrado con un extracto real (montos cambiados, misma proporcion): 46.100 a 4 cuotas (base 11.525), tras
// facturar la 1 y reprogramar a 3 en total, quedo 23.050 y luego 11.525 -- o sea 2 unidades y 1,
// no dos mitades de 17.287,50. El residuo del redondeo lo absorbe la ULTIMA cuota, para que la
// suma sea EXACTAMENTE el saldo y no se pierda ni se invente un peso.
function repartirComprimido(saldo, base, cuotas) {
  const unidades = Math.max(cuotas, Math.round(saldo / base));
  const porCuota = Math.floor(unidades / cuotas);
  let extra = unidades - porCuota * cuotas;
  const caps = [];
  for (let i = 0; i < cuotas; i++) {
    caps.push((porCuota + (extra > 0 ? 1 : 0)) * base);
    if (extra > 0) extra--;
  }
  const suma = caps.reduce((s, x) => s + x, 0);
  caps[caps.length - 1] = Math.round((caps[caps.length - 1] + (saldo - suma)) * 100) / 100;
  return caps;
}

// Deduce el PLAN ORIGINAL del banco cuando el llamador NO lo declara pero si sabe cuanto capital
// factura el extracto en el ciclo efectivo (la conciliacion IA siempre lo sabe: es el valor de la
// linea). Prueba planes de M..120 cuotas y se queda con el PRIMERO -el mas corto- cuyo reparto
// reproduce EXACTAMENTE esa cifra. Reproducir el papel es el unico criterio verificable con un
// extracto en la mano; si dos planes lo reproducen (46.100 con 23.050 facturados: 2 y 6 cuotas), el
// siguiente extracto desempata, y por eso el resultado se le ENSENA al usuario antes de aplicar.
// Devuelve 0 si ningun plan lo reproduce -> el llamador cae al reparto uniforme de siempre.
function deducirPlanOriginal(tablaDe, monto, M, V, capitalExtracto) {
  for (let n = M; n <= 120; n++) {
    const tabla = tablaDe(n);
    const k = tabla.filter(q => q.fechaCorte.slice(0, 7) < V).length;
    if (M <= k) continue;
    const sumSellado = tabla.slice(0, k).reduce((sm, q) => sm + Math.round(q.cuotaCapital), 0);
    const saldo = Math.round((Math.round(monto * 100) / 100 - sumSellado) * 100) / 100;
    if (!(saldo > 0.01)) continue;
    const base = Math.round((monto / n) * 100) / 100;
    if (!(base > 0)) continue;
    const caps = repartirComprimido(saldo, base, M - k);
    if (Math.round(caps[0]) === Math.round(capitalExtracto)) return n;
  }
  return 0;
}

// Reparto de lo que falta de un plan que YA se habia reprogramado (v7.2.0). La cuota base es la del plan con que nacio
// la compra, no la del saldo. Con el extracto en la mano manda el papel: si la base conocida no da la cuota que
// factura, se busca otro plan de origen que la de, y si ninguno la da, esa cuota va tal cual y el resto en partes
// iguales. Devuelve el capital de cada cuota, o null si va en partes iguales.
function repartirSaldoDeHija(plan, declarado, M, saldo, cuotas, capitalExtracto) {
  const r2 = (n) => Math.round(n * 100) / 100;
  const con = (n) => {
    const base = plan.valor && n > 0 ? r2(plan.valor / n) : 0;
    return base > 0 && Math.round(saldo / base) >= cuotas ? repartirComprimido(saldo, base, cuotas) : null;
  };
  const conocido = con(declarado || plan.original);
  if (!(capitalExtracto > 0)) return declarado ? conocido : null;
  const cuadra = (caps) => Math.abs((caps ? caps[0] : saldo / cuotas) - capitalExtracto) <= 2;
  if (cuadra(conocido)) return conocido;
  if (!declarado) for (let n = M; n <= 120; n++) { const caps = con(n); if (caps && cuadra(caps)) return caps; }
  if (cuadra(null) || cuotas < 2 || capitalExtracto >= saldo) return null;
  const igual = r2((saldo - capitalExtracto) / (cuotas - 1)), caps = [capitalExtracto];
  for (let i = 1; i < cuotas - 1; i++) caps.push(igual);
  return caps.concat(r2(saldo - caps.reduce((s, x) => s + x, 0)));
}

module.exports = function(router, ctx) {
  const { db, logAction, tjNombre, calcCiclo, avisoCifraOficial, esCicloPagado, esCicloCerrado, targetBolsillo } = ctx;

  // ── Convertir compra de 1 cuota → diferida a N cuotas (in-place) ──────────
  // POST /:id/convertir-a-diferida  Body: { num_cuotas, cobrar_intereses }
  // La fila de `compras` NUNCA se borra ni recrea: conserva id, fecha y created_at originales
  // (la prelación de abonos del banco depende del orden cronológico real de las transacciones).
  // La conversión crea la diferida vinculada (mismos campos que el flujo de creación), traslada el
  // bolsillo ya apartado al per-cuota (secuencial desde la cuota 1, sin perder un peso) y muta
  // estado/diferida_id/notas. Transaccional: o todo o nada.
  // Alcance v1: solo compras COP individuales de 1 cuota; quedan fuera (bloqueadas) las partes de
  // grupo, USD, con abono parcial y terceros con reembolsos (mismo guard que reprogramar/dividir).
  router.post('/:id/convertir-a-diferida', (req, res) => {
    const { num_cuotas, cobrar_intereses } = req.body || {};
    const n = parseInt(num_cuotas, 10);
    if (!n || n < 2 || n > 60) return res.status(400).json({ error: 'El número de cuotas debe ser un entero entre 2 y 60.' });
    const c = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Compra no encontrada' });
    // Candado POR BANCO: RappiCard solo deja tocar cuotas mientras su extracto sigue abierto.
    // Ni la conciliacion IA lo exime: no es una politica de la app, es que el banco lo rechaza.
    const _bloqBancoConv = bloqueoCuotasCicloCerrado(db, c.tarjeta_id, c.ciclo);
    if (_bloqBancoConv) return res.status(403).json({ error: _bloqBancoConv });
    if (c.estado === 'diferida' || c.diferida_id) return res.status(400).json({ error: 'La compra ya es diferida; su número de cuotas se cambia con la reprogramación.' });
    if (c.grupo_id) return res.status(403).json({ error: 'Esta compra es parte de una compra dividida; conviértela editando el grupo completo.' });
    if ((c.monto_abonado || 0) > 0) return res.status(400).json({ error: 'La compra tiene un abono parcial registrado; no se puede convertir a cuotas.' });
    // Una compra internacional de Visa (valor_cop>0 + USD informativo) SÍ se difiere: la amortización
    // corre sobre el COP. Solo se rechaza la compra USD PURA (sin valor en pesos, no amortizable en COP)
    // — lo cubre este guard de valor_cop (antes había además un guard de valor_usd>0 que bloqueaba de
    // más las compras internacionales con COP; se eliminó por redundante e incorrecto).
    if (!c.valor_cop || c.valor_cop <= 0) return res.status(400).json({ error: 'La compra no tiene valor en pesos para amortizar.' });
    if (compraTerceroConReembolso(db, c.id)) {
      return res.status(403).json({ error: 'No se puede convertir: esta compra es de un tercero y ya tiene reembolsos registrados. Gestiona o retira esos abonos desde la pestaña Terceros antes de convertir.' });
    }
    const tj = db.prepare('SELECT dia_corte, tasa_mv_diferidas FROM tarjetas WHERE id=?').get(c.tarjeta_id);
    const diaCorte = (tj && tj.dia_corte) || 30;
    // v5.8.0: DEROGADO el candado por TIEMPO (exigía que la compra viviera en el ciclo VIGENTE). Si se
    // puede registrar una compra en un ciclo impago, se puede ponerla a cuotas ahí mismo. El candado de
    // ciclo PAGADO (abajo) es el único cierre.
    const extConv = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(c.tarjeta_id, c.ciclo);
    if (extConv && extConv.estado === 'pagado') {
      return res.status(403).json({ error: 'No se puede convertir: el extracto del ciclo ' + c.ciclo + ' ya está pagado.' });
    }
    // Primer corte = la fecha de corte del CICLO EFECTIVO de la compra (c.ciclo respeta ciclo_manual):
    // la cuota 1 cae exactamente en el ciclo donde hoy cuenta la compra. String directo (sin Date →
    // sin sorpresas de zona horaria). Para el caso normal coincide con primerCorteAvance(c.fecha).
    const [cy, cm] = String(c.ciclo).split('-').map(Number);
    const lastDayConv = new Date(cy, cm, 0).getDate();
    const fechaPrimerCorte = cy + '-' + String(cm).padStart(2, '0') + '-' + String(Math.min(diaCorte, lastDayConv)).padStart(2, '0');
    // Tasa del MES de la compra, no la vigente de la tarjeta (conciliacion de sep-2026: un plan de
    // septiembre nacia con la tasa de octubre ya configurada en la tarjeta, y el banco lo factura con la
    // de septiembre).
    const tasaMv = cobrar_intereses
      ? (tasaDelMesDeCompra(db, c.tarjeta_id, c.ciclo, c.fecha, c.tasa_intl, c.id) || (tj && tj.tasa_mv_diferidas) || 0)
      : 0;

    let difId = null, trasladado = 0;
    const convertir = db.transaction(() => {
      const rDif = db.prepare(`INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado, notas)
                               VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(c.tarjeta_id, c.descripcion, c.valor_cop, tasaMv, n, c.fecha, fechaPrimerCorte, 'activo', 'Convertida desde compra a 1 cuota');
      difId = rDif.lastInsertRowid;
      // Traslado del bolsillo apartado (personal; un tercero con bolsillo no llega aquí por el guard):
      // se reparte secuencialmente desde la cuota 1, cap-eado al total de cada cuota. El cache
      // compras.monto_bolsillo queda igual (= SUM per-cuota): el usuario no pierde lo apartado.
      const mb = Math.round(c.monto_bolsillo || 0);
      db.prepare('DELETE FROM bolsillo_cuotas WHERE compra_id=?').run(c.id); // defensa: sin restos previos
      if (mb > 0) {
        const amort = calcularAmortizacionDiferida(c.valor_cop, tasaMv, n, c.fecha, fechaPrimerCorte, null, nuOpts(db, c.tarjeta_id));
        let restante = mb;
        for (const q of amort.tabla) {
          if (restante <= 0) break;
          const cap = Math.round(q.totalPagar);
          const monto = Math.min(restante, cap);
          if (monto <= 0) continue;
          db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,?,?,'COP') ON CONFLICT(compra_id, cuota_num) DO UPDATE SET monto=excluded.monto")
            .run(c.id, q.numCuota, monto);
          restante -= monto; trasladado += monto;
        }
        // Residuo de redondeo (raro): a la última cuota — no se pierde un peso de lo apartado.
        if (restante > 0 && amort.tabla.length) {
          const ult = amort.tabla[amort.tabla.length - 1].numCuota;
          db.prepare('UPDATE bolsillo_cuotas SET monto = monto + ? WHERE compra_id=? AND cuota_num=?').run(restante, c.id, ult);
          trasladado += restante;
        }
        const sum = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='COP'").get(c.id);
        db.prepare('UPDATE compras SET monto_bolsillo=? WHERE id=?').run(sum.t, c.id);
      }
      const nuevasNotas = (c.notas ? c.notas + ' | ' : '') + 'Diferida a ' + n + ' cuotas';
      db.prepare("UPDATE compras SET estado='diferida', diferida_id=?, notas=? WHERE id=?").run(difId, nuevasNotas, c.id);
    });
    convertir();
    logAction('editar', tjNombre(c.tarjeta_id) + 'Compra convertida a diferida: ' + c.descripcion + ' (1 -> ' + n + ' cuotas)');
    res.json({ ok: true, diferida_id: difId, num_cuotas: n, bolsillo_trasladado: trasladado });
  });

  // ── ANULAR PLAN: el banco cargo y ANULO el movimiento (misma autorizacion, mismo dia) ──
  // POST /:id/anular-plan   (sin body)
  //
  // NO es un reverso. Un REVERSO (devolucion) tiene otra autorizacion o fecha y SI entra a la
  // facturacion: el banco lo cobra y acredita aparte. Una ANULACION nunca entro al extracto — el
  // banco la excluye de la cuota de transacciones—, asi que en la app no debe pesar en ningun lado.
  // Observado en un extracto: una compra de 790.000 cargada y anulada el mismo dia con la
  // MISMA autorizacion quedo fuera de la cuota de transacciones, mientras otra de 75.400
  // (cargo y credito con autorizaciones distintas) si se facturo.
  //
  // Reglas de negocio (dictadas por direccion):
  //   1. RASTRO INACTIVO: nada de borrado fisico. La fila se conserva para auditoria con anulada=1
  //      y se neutraliza -estado 'pagado' + monto_abonado = valor_cop, el mismo mecanismo probado de
  //      `reversar`- para que su deuda sea CERO en toda consulta sin tocar ninguna de ellas. El plan
  //      pasa a diferidas.estado='anulado', que ya queda fuera de los filtros estado='activo' que
  //      usan extracto, dashboard y proyecciones. Y se excluye de la deuda de terceros.
  //   2. FONDOS ADELANTADOS: si el tercero ya habia puesto dinero, NO se evapora — nace como
  //      saldo a favor suyo, para cruzarlo contra otra deuda. Es plata del deudor.
  router.post('/:id/anular-plan', (req, res) => {
    const c = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Compra no encontrada' });
    if (c.anulada) return res.status(409).json({ error: 'Esta compra ya esta anulada.' });
    if (c.reversada) return res.status(409).json({ error: 'Esta compra ya fue reversada; un reverso y una anulacion no se acumulan.' });
    // Un mes ya pagado esta sellado: anular ahi reabriria un extracto cerrado.
    if (esCicloPagado(c.tarjeta_id, c.ciclo)) {
      return res.status(403).json({ error: 'El extracto de ' + c.ciclo + ' ya esta pagado; no se puede anular una compra de un mes cerrado.' });
    }
    const dif = c.diferida_id ? db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id) : null;
    const bolCop = Math.round(c.monto_bolsillo || 0);
    let saldoFavorCreado = 0;

    db.transaction(() => {
      // 1. El dinero que el tercero ya adelanto se transforma en credito a su nombre.
      if (c.persona_id && bolCop > 0) {
        db.prepare(`INSERT INTO saldos_favor_tercero
            (persona_id, monto, monto_aplicado, origen_tipo, origen_compra_id, tarjeta_id, descripcion, fecha, estado, notas)
            VALUES (?,?,0,'anulacion',?,?,?,?, 'activo', ?)`)
          .run(c.persona_id, bolCop, c.id, c.tarjeta_id, 'Anulacion de ' + c.descripcion, hoyLocal(),
               'El banco anulo la compra; lo que ya habias recibido queda a favor de esta persona.');
        saldoFavorCreado = bolCop;
      }
      db.prepare('DELETE FROM bolsillo_cuotas WHERE compra_id=?').run(c.id);
      // 2. El plan deja de proyectar (los consumidores filtran estado='activo').
      if (dif) db.prepare("UPDATE diferidas SET estado='anulado' WHERE id=?").run(dif.id);
      // 3. La compra queda con rastro pero sin peso: deuda = valor - abonado = 0.
      const notas = (c.notas ? c.notas + ' | ' : '') + 'Anulada por el banco (no entro al extracto)';
      db.prepare(`UPDATE compras SET anulada=1, estado='pagado', monto_abonado=valor_cop,
                  monto_bolsillo=0, monto_bolsillo_usd=0, tercero_pagado=0, tercero_monto_abonado=0, notas=?
                  WHERE id=?`).run(notas, c.id);
    })();

    logAction('editar', tjNombre(c.tarjeta_id) + 'Compra ANULADA (no entro al extracto): ' + c.descripcion +
      (saldoFavorCreado ? ' — ' + saldoFavorCreado + ' quedan a favor del tercero' : ''));
    res.json({ ok: true, anulada: true, plan_anulado: !!dif, saldo_favor_creado: saldoFavorCreado });
  });

  // ── Revertir diferida → compra de 1 cuota (camino inverso de la conversión) ──
  // POST /:id/revertir-diferida  (sin body)
  // Destruye el plan de cuotas (fila en `diferidas`) y consolida el bolsillo per-cuota de vuelta en
  // compras.monto_bolsillo (no se pierde un peso; cap al costo real de la compra). La fila de
  // `compras` conserva id/fecha/created_at (prelación de pagos). Mismos candados universales que
  // convertir/reprogramar: grupo, USD, terceros con reembolso y ciclos pagados.
  router.post('/:id/revertir-diferida', (req, res) => {
    const c = db.prepare('SELECT * FROM compras WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Compra no encontrada' });
    // Candado POR BANCO: RappiCard solo deja tocar cuotas mientras su extracto sigue abierto.
    // Ni la conciliacion IA lo exime: no es una politica de la app, es que el banco lo rechaza.
    const _bloqBancoRev = bloqueoCuotasCicloCerrado(db, c.tarjeta_id, c.ciclo);
    if (_bloqBancoRev) return res.status(403).json({ error: _bloqBancoRev });
    if (!(c.estado === 'diferida' || c.diferida_id)) return res.status(400).json({ error: 'La compra no es diferida; no hay plan de cuotas que revertir.' });
    if (!c.diferida_id) return res.status(400).json({ error: 'La compra no tiene un plan de cuotas vinculado.' });
    if (c.grupo_id) return res.status(403).json({ error: 'Esta compra es parte de una compra dividida; gestiónala editando el grupo completo.' });
    // Solo se rechaza la compra USD PURA (sin valor en pesos): su bolsillo es en USD y la consolidación
    // de revertir opera en COP. Una internacional de Visa (valor_cop>0 + USD informativo) sí se revierte.
    if (c.valor_usd && c.valor_usd > 0 && (!c.valor_cop || c.valor_cop <= 0)) return res.status(400).json({ error: 'Revertir compras solo en dólares (sin valor en pesos) no está soportado.' });
    if (compraTerceroConReembolso(db, c.id)) {
      return res.status(403).json({ error: 'No se puede revertir: esta compra es de un tercero y ya tiene reembolsos registrados. Gestiona o retira esos abonos desde la pestaña Terceros antes de revertir.' });
    }
    const d = db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id);
    if (!d) return res.status(404).json({ error: 'No se encontró el plan de cuotas vinculado.' });
    const abonosDif = db.prepare('SELECT COUNT(*) n FROM abonos_diferida WHERE diferida_id=?').get(d.id);
    if (abonosDif && abonosDif.n > 0) return res.status(400).json({ error: 'El plan de cuotas tiene abonos registrados; no se puede revertir.' });
    // v5.8.0: DEROGADO el candado por TIEMPO (solo se revertía en el ciclo VIGENTE). El guard de abajo
    // —ninguna cuota puede haber caído en un ciclo PAGADO— es el que protege de verdad, y es más
    // preciso: mira los ciclos que la amortización realmente tocó, no el calendario.
    // Inmutabilidad: ninguna cuota puede haber caído ya en un ciclo con extracto pagado (revertir
    // reescribiría un cierre real) — mismo criterio que la reprogramación. Incluye el ciclo de la compra.
    const amortRev = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, null, nuOptsDif(db, d));
    const ciclosRev = [...new Set(amortRev.tabla.map(q => q.fechaCorte.slice(0, 7)).concat([c.ciclo]))];
    const cicloPagadoRev = ciclosRev.find(ci => { const e2 = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(c.tarjeta_id, ci); return e2 && e2.estado === 'pagado'; });
    if (cicloPagadoRev) return res.status(403).json({ error: 'No se puede revertir: la diferida ya tiene cuotas facturadas en el ciclo pagado ' + cicloPagadoRev + '.' });

    // Consolidar el bolsillo per-cuota → bolsillo global de 1 cuota, cap-eado al costo real
    // (valor [+ interés intl]), igual que el resto de la app.
    const sumBc = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='COP'").get(c.id);
    const tope = targetBolsillo({ ...c, estado: 'pendiente' }, 'COP', null);
    let mb = Math.round(sumBc.t || 0);
    const capped = (tope != null && mb > tope);
    if (capped) mb = tope;
    const nuevoEstado = (tope != null && tope > 0 && mb >= tope) ? 'bolsillo' : (mb > 0 ? 'bolsillo_parcial' : 'pendiente');
    // Notas: retirar el sufijo informativo de cuotas ("... | Diferida a N cuotas").
    const notasLimpias = String(c.notas || '').replace(/\s*\|\s*Diferida a \d+ cuotas/g, '').replace(/^\s*Diferida a \d+ cuotas\s*(\|\s*)?/, '').trim() || null;

    const revertir = db.transaction(() => {
      db.prepare('DELETE FROM bolsillo_cuotas WHERE compra_id=?').run(c.id);
      // Orden importa: primero DESVINCULAR la compra (diferida_id=NULL) y luego borrar el plan —
      // compras.diferida_id es FOREIGN KEY a diferidas(id) y la BD corre con foreign_keys=ON.
      db.prepare('UPDATE compras SET estado=?, diferida_id=NULL, monto_bolsillo=?, notas=? WHERE id=?').run(nuevoEstado, mb, notasLimpias, c.id);
      db.prepare('DELETE FROM diferidas WHERE id=?').run(d.id);
    });
    revertir();
    logAction('editar', tjNombre(c.tarjeta_id) + 'Diferida revertida a 1 cuota: ' + c.descripcion + ' (' + d.num_cuotas + ' -> 1)');
    res.json({ ok: true, estado: nuevoEstado, bolsillo_consolidado: mb, capped, tope });
  });

  // ── Reprogramación RETROACTIVA de saldo: "Sellar y Renacer" ─────────────────────────────────────
  // POST /:id/reprogramar-saldo  Body: { num_cuotas_nuevas (M = total del banco), tasa_mv?, cobrar_intereses? }
  //
  // Modela que el banco reprogramó el PLAN de una diferida DESPUÉS de facturar algunas cuotas (ej.
  // APPLE 12→2 tras el corte de junio). La amortización es MONOLÍTICA/PURA, así que NO se modifica la
  // diferida en el aire (evaporaría las cuotas pasadas). En su lugar:
  //   1) SELLAR el pasado: cada cuota YA facturada (ciclo < vigente) se congela como una compra de 1
  //      cuota (valor_cop = SU capital, ciclo_manual=1, diferida_id=NULL) — 'pagado' si el extracto de
  //      ese ciclo ya se pagó (la tríada del blindaje ya está: extracto pagado + su abono → syncData
  //      paso 10 la exime), 'pendiente' si el ciclo cerró impago (inmune al paso 10, monto_abonado=0).
  //      Registro histórico intocable que sigue cruzando por capital en la conciliación.
  //   2) RENACER el futuro: el saldo restante (capital puro) nace como diferida HIJA a `remanente`
  //      cuotas (sin_gracia_cuota1=1 → el banco NO re-otorga la gracia de cuota 1 sobre un saldo en
  //      curso). La compra ORIGINAL se re-destina a ese saldo vivo (conserva id/fecha/created_at →
  //      prelación oldest-first) y arranca en el ciclo vigente. Si remanente==1 se reusa la compra
  //      como 1 sola cuota (diferida_id=NULL), patrón exacto de la APPLE reprogramada 36→2.
  //   3) BORRAR la diferida original — tras re-vincular/nulificar la compra (orden FK, foreign_keys=ON).
  //
  // INVARIANTE: Σ(capital sellado) + saldoRestante == monto original (capital puro) → la deuda global
  // NO cambia, solo se re-reparte el calendario futuro. El GUARD DE DESTINO (extracto del ciclo VIGENTE
  // pagado → 403) aplica SIEMPRE; el ciclo ORIGEN cerrado es ESPERADO (por eso no hay candado de cerrado).
  // Alcance v1 (mismos guards que convertir/revertir): sin grupos, USD pura, abono parcial, tercero con
  // reembolso ni abonos_diferida. La calibración FINA del interés del saldo queda pendiente de un
  // extracto real reprogramado → tasa por defecto conservadora (hereda la del plan; editable en la UI).
  // Toda la lógica vive en esta función, que recibe la BD: la ruta la llama con la BD real y la SIMULACIÓN
  // (POST /:id/reprogramar-saldo/simular) con una copia en memoria. Es el mismo código, no una réplica, así
  // que lo que se enseña antes de confirmar es lo que se aplica. Devuelve { status, body } y no toca nada
  // fuera de la `db` que recibe; `registrar` escribe el historial (en la simulación no hace nada).
  function aplicarReprogramacion(db, compraId, body, registrar) {
    const salir = (status, respuesta) => ({ status, body: respuesta });
    const { num_cuotas_nuevas, tasa_mv, cobrar_intereses, num_cuotas_original, ciclo_efectivo, capital_cuota_extracto } = body || {};
    const M = parseInt(num_cuotas_nuevas, 10);
    if (!M || M < 1 || M > 120) return salir(400, { error: 'El número total de cuotas debe ser un entero entre 1 y 120.' });
    const c = db.prepare('SELECT * FROM compras WHERE id=?').get(compraId);
    if (!c) return salir(404, { error: 'Compra no encontrada' });
    // Candado POR BANCO: RappiCard solo deja tocar cuotas mientras su extracto sigue abierto.
    // Ni la conciliacion IA lo exime: no es una politica de la app, es que el banco lo rechaza.
    const _bloqBancoRepro = bloqueoCuotasCicloCerrado(db, c.tarjeta_id, c.ciclo);
    if (_bloqBancoRepro) return salir(403, { error: _bloqBancoRepro });
    if (!(c.estado === 'diferida' || c.diferida_id)) return salir(400, { error: 'La compra no es una diferida; no hay plan de cuotas que reprogramar.' });
    if (!c.diferida_id) return salir(400, { error: 'La compra no tiene un plan de cuotas vinculado.' });
    if (c.grupo_id) return salir(403, { error: 'Esta compra es parte de una compra dividida; reprograma cada parte por separado.' });
    if ((c.monto_abonado || 0) > 0) return salir(400, { error: 'La compra tiene un abono parcial registrado; no se puede reprogramar el saldo.' });
    // Solo se rechaza la compra USD PURA (sin valor en pesos): la amortización de la hija corre sobre el
    // COP. Una internacional de Visa (valor_cop>0 + USD informativo) SÍ se reprograma.
    if (c.valor_usd && c.valor_usd > 0 && (!c.valor_cop || c.valor_cop <= 0)) return salir(400, { error: 'Reprogramar compras solo en dólares (sin valor en pesos) no está soportado.' });
    // Guard de tercero ACOTADO al canal que el sellado SÍ sabe repartir (v1). El guard genérico
    // (compraTerceroConReembolso, que conservan convertir/revertir/merge — endpoints que NO saben sellar)
    // bloqueaba los CUATRO canales de reembolso; aquí solo soportamos el del bolsillo COP per-cuota
    // (bolsillo_cuotas), que el sellado traslada íntegro cuota por cuota + interes_sellado. Los otros dos
    // se bloquean porque NO se sabe repartirlos entre las k selladas y la renacida:
    //   · tercero_pagado / tercero_monto_abonado: el toggle "Recibido" y los abonos directos son de la
    //     compra COMPLETA, no por cuota. Sellar sin propagarlos RESUCITA deuda fantasma (medido: un
    //     tercero en cero volvia a deber la compra entera).
    //   · monto_bolsillo_usd / bolsillo_cuotas USD: el traslado solo mueve COP → el reembolso USD se
    //     perdería sin traza ni saldo a favor (medido: USD $50 evaporados).
    if (c.persona_id) {
      if (c.tercero_pagado || (c.tercero_monto_abonado || 0) > 0) {
        return salir(403, { error: 'Esta compra es de un tercero marcado como "Recibido" (o con abonos directos): ese reembolso es de la compra completa y aún no se sabe repartir entre las cuotas al reprogramar. Gestiónalo desde la pestaña Terceros antes de reprogramar. El reembolso por bolsillo (cuota a cuota) SÍ está soportado.' });
      }
      const bolUsd = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='USD'").get(c.id);
      if ((c.monto_bolsillo_usd || 0) > 0 || (bolUsd && bolUsd.t > 0)) {
        return salir(403, { error: 'Esta compra de tercero tiene reembolso en dólares. Reprogramar solo traslada el reembolso en pesos, así que el de dólares se perdería. Retíralo desde Terceros antes de reprogramar.' });
      }
    }
    const d = db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id);
    if (!d) return salir(404, { error: 'No se encontró el plan de cuotas vinculado.' });
    const abonosDif = db.prepare('SELECT COUNT(*) n FROM abonos_diferida WHERE diferida_id=?').get(d.id);
    if (abonosDif && abonosDif.n > 0) return salir(400, { error: 'El plan de cuotas tiene abonos a capital registrados; no se puede reprogramar el saldo.' });

    const tj = db.prepare('SELECT dia_corte, tasa_mv_diferidas FROM tarjetas WHERE id=?').get(c.tarjeta_id);
    const diaCorte = (tj && tj.dia_corte) || 30;
    // Ciclo VIGENTE (consciente del corte adelantado) = destino del saldo reprogramado.
    // Ciclo de REFERENCIA de la reprogramacion. Por defecto el vigente (el banco acaba de cambiar el
    // plan), pero un extracto SIEMPRE llega despues de su corte: cuando se concilia, la reprogramacion
    // que trae el papel ya fue efectiva en el ciclo FACTURADO, no en el que corre. Sin poder decirlo,
    // el endpoint sella de mas y corre la compresion un mes -medido con NETFLIX: sellaba agosto a
    // 11.525 y mandaba los 23.050 a septiembre, justo al reves que el banco-.
    const Vauto = cicloDeFecha(db, c.tarjeta_id, hoyLocal());
    const V = (typeof ciclo_efectivo === 'string' && /^\d{4}-\d{2}$/.test(ciclo_efectivo)) ? ciclo_efectivo : Vauto;
    if (V > Vauto) return salir(400, { error: 'El ciclo efectivo (' + V + ') no puede ser posterior al ciclo vigente (' + Vauto + ').' });
    // GUARD DE DESTINO (SIEMPRE, ni la IA lo exime): no se inyecta el saldo vivo en un ciclo cuyo
    // extracto ya se cerró como total pagado.
    const extV = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(c.tarjeta_id, V);
    if (extV && extV.estado === 'pagado') {
      return salir(403, { error: 'No se puede reprogramar: el extracto del ciclo vigente ' + V + ' ya está pagado.' });
    }
    // EL PLAN DEL BANCO. Si la compra ya se habia reprogramado, esta diferida solo lleva lo que faltaba: las cuotas
    // selladas antes cuentan en el total que escribe el usuario y en el "N de M" que imprime el banco (v7.2.0; antes
    // M se tomaba como cuotas por pagar y a un plan que el banco dejaba en 4 la app le ponia 5).
    const plan = planCompleto(db, d, c);
    const capitalExtracto = Number(capital_cuota_extracto) > 0 ? Number(capital_cuota_extracto) : 0;
    if (plan.selladas && String(d.fecha_primer_corte).slice(0, 7) > V) {
      return salir(409, { error: 'La app ya dio por facturada la cuota de ' + V + ' de esta compra con el plan anterior, y lo que falta empieza en ' + String(d.fecha_primer_corte).slice(0, 7) + '. Revisa ese plan en Diferidas antes de cambiarlo.' });
    }
    // Idempotencia: si la diferida vinculada YA es un saldo reprogramado anclado al vigente (nació con
    // sin_gracia_cuota1=1 y su primer corte en V), un 2º POST (doble clic/reintento) crearía un "nieto" y
    // reemplazaría en silencio el plan recién creado. Se rechaza. Una reprogramación legítima futura tendrá
    // el vigente avanzado → su primer corte ya no será corte(V) actual → no se bloquea.
    // Con el extracto en la mano si se puede corregir: el plan de la app no es el que imprime el banco.
    const corrige = () => {
      const q = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, null, nuOptsDif(db, d)).tabla[0];
      return capitalExtracto > 0 && (M !== plan.total || !q || Math.abs(q.cuotaCapital - capitalExtracto) > 2);
    };
    if (d.sin_gracia_cuota1 && d.fecha_primer_corte === corteDeCiclo(V, diaCorte) && !corrige()) {
      return salir(409, { error: 'Esta diferida ya es un saldo reprogramado al ciclo vigente ' + V + '. Para cambiarla de nuevo, revierte primero o espera al próximo ciclo.' });
    }

    let capitalPorCuotaAplicado = null;
    // Amortizar la diferida ORIGINAL INTACTA (respeta su propia gracia de cuota 1 vía nuOptsDif).
    // El plan ORIGINAL del banco puede no ser el que la fila tiene hoy: si alguien cambio el numero
    // de cuotas desde el formulario, la diferida quedo re-planificada desde el origen y su cuota ya
    // no es la que el banco facturo. `num_cuotas_original` permite decir cual era, y de ahi sale
    // tanto el sellado (lo YA facturado) como la CUOTA BASE del modelo de compresion.
    const tablaDe = (n) => calcularAmortizacionDiferida(d.monto, d.tasa_mv, n, d.fecha_compra, d.fecha_primer_corte, null, nuOptsDif(db, d)).tabla;
    const nOrigDeclarado = (parseInt(num_cuotas_original, 10) > 0) ? parseInt(num_cuotas_original, 10) : 0;
    // Si no lo declararon, se DEDUCE del capital que el extracto factura este ciclo (ver
    // deducirPlanOriginal). Sin ninguna de las dos cosas se conserva el plan de la fila y el reparto
    // uniforme de siempre: el comportamiento anterior queda intacto.
    // En un plan ya reprogramado las cuotas que faltan por sellar son las de SU calendario, no las de otro plan: el
    // origen solo decide como se reparte lo que queda (repartirSaldoDeHija).
    const nOrigDeducido = (!nOrigDeclarado && !plan.selladas && capitalExtracto > 0)
      ? deducirPlanOriginal(tablaDe, d.monto, M, V, capitalExtracto) : 0;
    const nOrig = (!plan.selladas && (nOrigDeclarado || nOrigDeducido)) || d.num_cuotas;
    const declaraPlan = !!(nOrigDeclarado || nOrigDeducido);
    const amortOrig = calcularAmortizacionDiferida(d.monto, d.tasa_mv, nOrig, d.fecha_compra, d.fecha_primer_corte, null, nuOptsDif(db, d));
    const cuotaBase = Math.round((d.monto / nOrig) * 100) / 100;
    const tabla = amortOrig.tabla;
    // k = cuotas ya FACTURADAS (fechaCorte en un ciclo estrictamente anterior al vigente). El corte del
    // vigente aún no llegó → su cuota NO se sella (es parte del saldo/hija).
    const k = tabla.filter(q => q.fechaCorte.slice(0, 7) < V).length;
    const facturadas = plan.selladas + k;      // las de ahora y las de una reprogramacion anterior
    if (M <= facturadas) return salir(400, { error: 'El nuevo total (' + M + ') debe ser mayor que las ' + facturadas + ' cuota(s) ya facturadas antes del ciclo vigente ' + V + '.' });
    const remanente = M - facturadas;
    // Capital de cada cuota sellada (entero) + saldo restante EXACTO = monto − Σsellado. Así la
    // invariante Σ(sellado) + saldoRestante == monto se cumple AL PESO (sin drift de redondeo).
    const sealCapitals = tabla.slice(0, k).map(q => Math.round(q.cuotaCapital));
    const sumSellado = sealCapitals.reduce((s, x) => s + x, 0);
    const montoR = Math.round(d.monto * 100) / 100;
    const saldoRestante = Math.round((montoR - sumSellado) * 100) / 100;
    if (!(saldoRestante > 0.01)) return salir(400, { error: 'No queda saldo por reprogramar en esta diferida.' });
    // Comprimir es meter las cuotas que sobran en las primeras. Si el plan nuevo tiene MÁS cuotas que las que
    // faltan por facturar no sobra ninguna: conservar la cuota base dejaba la última en NEGATIVO (12 -> 18:
    // 17 cuotas de base suman más que el saldo) y el plan no se alargaba. Ahí el saldo va en partes iguales.
    const comprime = declaraPlan && Math.round(saldoRestante / cuotaBase) >= remanente;
    const reparto = plan.selladas ? repartirSaldoDeHija(plan, nOrigDeclarado, M, saldoRestante, remanente, capitalExtracto)
      : (comprime && remanente > 0 && cuotaBase > 0 ? repartirComprimido(saldoRestante, cuotaBase, remanente) : null);
    // Si al banco solo le queda una cuota y no es el saldo de la app, el plan no es lo unico distinto.
    if (plan.selladas && remanente === 1 && capitalExtracto > 0 && Math.abs(saldoRestante - capitalExtracto) > 100) {
      return salir(409, { error: 'El extracto cobra una última cuota de $' + Math.round(capitalExtracto).toLocaleString('es-CO') + ' y en la app quedan $' + Math.round(saldoRestante).toLocaleString('es-CO') + '. Revisa si falta un abono a capital antes de cambiar las cuotas.' });
    }

    // ARRASTRE del interes diferido de la cuota 1. En una diferida con gracia (Bancolombia) la cuota 1
    // NO cobra su interes: lo cobra la cuota 2. Si solo se facturo la cuota 1 y se reprograma, esa cuota
    // 2 deja de existir y el interes se perdia; un extracto real (sep-2026) demostro que el banco lo
    // cobra igual en la primera cuota del plan nuevo (sin el, el mes no cuadraba por casi un 6%). Con k >= 2 la cuota 2 ya lo cobro y no hay nada que arrastrar; con k = 0 la
    // hija hereda el arrastre que trajera la propia diferida (si era hija de una reprogramacion anterior).
    const optsOrig = nuOptsDif(db, d);
    let interesArrastrado = 0;
    if (k === 1 && optsOrig && optsOrig.esBancolombia && tabla[0]) interesArrastrado = Number(tabla[0].interesPeriodo) || 0;
    else if (k === 0 && Number(d.interes_arrastrado) > 0) interesArrastrado = Number(d.interes_arrastrado);
    interesArrastrado = Math.round(interesArrastrado * 100) / 100;
    // La ULTIMA cuota sellada se facturo en el corte que es la fecha_compra de la hija y devenga hasta que
    // se pague ese extracto (medido en sep-2026). La cobra la cuota 1 de la hija.
    const capitalFacturadoPrevio = k >= 1 ? sealCapitals[k - 1] : (Number(d.capital_facturado_previo) > 0 ? Number(d.capital_facturado_previo) : 0);

    // Tasa de la HIJA: por defecto HEREDA la del plan; cobrar_intereses=false la anula (0%); tasa_mv
    // explícita la sobreescribe (ej. la del extracto reprogramado real).
    let tasaHija;
    if (cobrar_intereses === false) tasaHija = 0;
    else if (tasa_mv != null && tasa_mv !== '') tasaHija = Number(tasa_mv);
    else tasaHija = d.tasa_mv;
    if (!(tasaHija >= 0) || tasaHija >= 1) return salir(400, { error: 'La tasa mensual debe ser un decimal entre 0 y 1 (ej. 0.021285).' });

    // Fechas de la HIJA: fecha_primer_corte = corte del vigente (la cuota 1 cae en V). fecha_compra =
    // ~30 días antes (corte del ciclo ANTERIOR a V) para que la cuota 1 cobre UN mes de interés, NO
    // (k+1) meses: la fecha REAL de la compra queda k+1 ciclos atrás → inflaría el interés de la cuota 1
    // sobre TODO el saldo. syncData paso 11 exime a las hijas (sin_gracia_cuota1=1) de re-alinear su
    // fecha_compra a la de la compra → este anclaje es estable en cada arranque.
    const fechaPrimerCorteHija = corteDeCiclo(V, diaCorte);
    let _vy = Number(V.split('-')[0]), _vm = Number(V.split('-')[1]) - 1;
    if (_vm < 1) { _vm = 12; _vy -= 1; }
    const fechaCompraHija = corteDeCiclo(_vy + '-' + String(_vm).padStart(2, '0'), diaCorte);
    // opts de la hija = SIN gracia de cuota 1 (nace con sin_gracia_cuota1=1).
    const optsHija = nuOptsDif(db, { tarjeta_id: c.tarjeta_id, sin_gracia_cuota1: 1 });
    // Notas base: quitar el sufijo "Diferida a N cuotas" del plan VIEJO. Sin esto, syncData paso 7
    // (marca 'diferida' toda compra con "Diferida a N cuotas" en notas) re-marcaría la compra reusada
    // de 1 cuota como 'diferida' al arrancar → quedaría 'diferida' sin plan y su deuda desaparecería.
    const notasBase = String(c.notas || '').replace(/\s*\|\s*Diferida a \d+ cuotas/g, '').replace(/^\s*Diferida a \d+ cuotas\s*(\|\s*)?/, '').trim();

    // Bolsillo per-cuota original (COP) por número de cuota.
    const bolMap = {};
    db.prepare("SELECT cuota_num, monto FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='COP'").all(c.id)
      .forEach(b => { bolMap[b.cuota_num] = Math.round(b.monto); });

    const cicloPagado = (ci) => { const e = db.prepare("SELECT estado FROM extractos WHERE tarjeta_id=? AND ciclo=?").get(c.tarjeta_id, ci); return !!(e && e.estado === 'pagado'); };
    // Un TERCERO tiene DOS libros y hay que servirlos por separado (ver el bloque de sellado):
    //   BANCO   → valor_cop = capital, estado = estado del extracto. Invariante Σcapital+saldo==monto.
    //   TERCERO → monto_bolsillo = SU reembolso (no es plata mía) + interes_sellado = el interés que
    //             el banco me facturó por esa cuota y que él también me debe.
    const esTercero = !!c.persona_id;
    let hijaId = null, rollForward = 0, bolsilloLiberado = 0, saldoFavorCreado = 0;
    const sellados = [];

    const reprogramar = db.transaction(() => {
      // ── 1) SELLAR EL PASADO: k compras de 1 cuota congeladas (mecánica dividir-cuotas) ──
      for (let i = 0; i < k; i++) {
        const q = tabla[i];
        const ciCuota = q.fechaCorte.slice(0, 7);
        const capital = sealCapitals[i];
        let estadoSello, abonado = 0, bolSello = 0, intSellado = null;
        if (esTercero) {
          // TERCERO — los dos libros, desacoplados:
          //  (a) BANCO: el estado lo decide el EXTRACTO, nunca el bolsillo (convención v4.4.1: en una
          //      compra de tercero el "Estado TC" es el estado con el banco e ignora el bolsillo).
          //  (b) TERCERO: su reembolso se conserva COMPLETO — sin capar y SIN rodar. El excedente sobre
          //      el capital es el INTERÉS que él ya pagó: murió en esta cuota (el banco ya me lo cobró);
          //      rodarlo al saldo nuevo sería un crédito futuro por plata ya consumida (doble crédito).
          //      interes_sellado persiste ese interés para que su deuda por la cuota siga siendo
          //      capital+interés: si reembolsó a medias, sigue debiendo el remanente CON su interés.
          if (cicloPagado(ciCuota)) { estadoSello = 'pagado'; abonado = capital; }
          else { estadoSello = 'pendiente'; }
          bolSello = bolMap[i + 1] || 0;
          // POR RESTA, no Math.round(q.interesTotal): así capital + interes_sellado == round(totalPagar)
          // EXACTO. round(capital)+round(interés) puede diferir en $1 de round(capital+interés), y ese
          // round(totalPagar) es justo el tope con el que targetBolsillo dejó apartar el reembolso →
          // el objetivo quedaría $1 por encima de lo máximo reembolsable = deuda fantasma perpetua.
          intSellado = Math.round(q.totalPagar || 0) - capital;
        } else if (cicloPagado(ciCuota)) {
          // Personal: ese extracto ya se pagó → 'pagado' + monto_abonado=capital (tríada completa; el
          // bolsillo de esa cuota se consumió al pagar). No se roda (la plata fue al banco).
          estadoSello = 'pagado'; abonado = capital;
        } else {
          // Personal + ciclo cerrado IMPAGO → conserva su bolsillo (cap al capital); el exceso (si cubría
          // interés) se roda al saldo futuro para no perder un peso.
          const b = bolMap[i + 1] || 0;
          bolSello = Math.min(b, capital);
          if (b > bolSello) rollForward += (b - bolSello);
          estadoSello = (bolSello >= capital && capital > 0) ? 'bolsillo' : (bolSello > 0 ? 'bolsillo_parcial' : 'pendiente');
        }
        // es_internacional=0 / tasa_intl=NULL en la sellada (antes se heredaban): una cuota de diferida NO
        // lleva recargo intl extra — el banco la factura a puro capital + su tasa_mv (regla confirmada con
        // el extracto de junio). Heredarlos hacía que el recargo se RECALCULARA con la fecha ORIGINAL de la
        // compra contra el corte de la cuota k (dias≈30·k) → interés fantasma inflado ×k; sumado a
        // interes_sellado sería DOBLE COBRO al tercero. El interés real de la cuota vive en interes_sellado.
        // El nombre comercial queda LIMPIO (v7.1.1): antes se le pegaba " (cuota k/M)" y ensuciaba el
        // autocompletado y el cruce con el extracto. El número de la cuota vive en `notas` ("Cuota k/M
        // sellada…"): de ahí lo leen la pestaña Diferidas (diferidas/lectura.js) y el Resumen.
        const r = db.prepare(`INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, notas, nota_personal, es_internacional, ciclo_manual, tasa_intl, monto_abonado, monto_bolsillo, interes_sellado)
                              VALUES (?,?,?,?,?,?,?,?,?,0,1,NULL,?,?,?)`)
          .run(c.tarjeta_id, c.fecha, c.descripcion, capital, c.persona_id || null, estadoSello, ciCuota,
               'Cuota ' + (plan.selladas + i + 1) + '/' + M + ' sellada por reprogramacion de saldo (' + plan.total + '->' + M + ')', c.nota_personal || null, abonado, bolSello, intSellado);
        sellados.push(r.lastInsertRowid);
      }

      // Limpiar el bolsillo per-cuota original de la compra que se reusará para el saldo vivo.
      db.prepare('DELETE FROM bolsillo_cuotas WHERE compra_id=?').run(c.id);

      { // ── 2) RENACER (Opcion A): SIEMPRE una diferida HIJA a `remanente` cuotas — incluso remanente==1
        //     (num_cuotas=1). Antes remanente==1 se reusaba como compra de CONTADO (diferida_id=NULL); ahora
        //     TODA deuda reprogramada vive en Diferidas con su amortizacion. reprog_total=M (total del plan
        //     nuevo del banco) -> el badge muestra la numeracion del plan "(k+1)/M" (ej. 2/2), no la local 1/1.
        const rDif = db.prepare(`INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado, notas, sin_gracia_cuota1, reprog_total, interes_arrastrado, capital_facturado_previo)
                                 VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)`)
          .run(c.tarjeta_id, c.descripcion, saldoRestante, tasaHija, remanente, fechaCompraHija, fechaPrimerCorteHija, 'activo', 'Saldo reprogramado (' + plan.total + '->' + M + ')', M,
               interesArrastrado > 0 ? interesArrastrado : null, capitalFacturadoPrevio > 0 ? capitalFacturadoPrevio : null);
        hijaId = rDif.lastInsertRowid;
        // Re-vincular la compra ORIGINAL al saldo vivo del vigente (conserva id/fecha/created_at).
        // valor_usd/tasa_usd=NULL → el saldo es COP puro; evita que syncData paso 1 lo reviva a
        // ROUND(valor_usd*tasa_usd) en tarjetas no duales. es_internacional/tasa_intl se conservan.
        db.prepare(`UPDATE compras SET estado='diferida', valor_cop=?, valor_usd=NULL, tasa_usd=NULL, ciclo=?, ciclo_manual=1, diferida_id=?, monto_bolsillo=0, monto_bolsillo_usd=0, notas=? WHERE id=?`)
          .run(saldoRestante, V, hijaId, (notasBase ? notasBase + ' | ' : '') + 'Diferida a ' + remanente + ' cuotas | Saldo reprogramado ' + plan.total + '->' + M, c.id);
        // MODELO DEL BANCO (calibrado con el extracto de agosto-2026, NETFLIX 4->3): al reducir el
        // numero de cuotas NO re-amortiza el saldo en partes iguales. Conserva la CUOTA BASE del plan
        // original y mete las unidades sobrantes en la SIGUIENTE cuota a facturar. Observado:
        // 11.525 / 23.050 / 11.525 -- la doble es la 2 de 3, no la ultima.
        // Solo se activa si el llamador declaro el plan original; sin el, reparto uniforme de siempre.
        let optsHijaFinal = optsHija;
        if (interesArrastrado > 0) optsHijaFinal = Object.assign({}, optsHijaFinal || {}, { interesArrastrado });
        if (capitalFacturadoPrevio > 0 && optsHijaFinal && optsHijaFinal.fechaPagoDe) optsHijaFinal = Object.assign({}, optsHijaFinal, { capitalFacturadoPrevio });
        if (reparto) {
          const caps = reparto;
          const insCap = db.prepare('INSERT INTO capital_cuotas (diferida_id, cuota_num, capital) VALUES (?,?,?)');
          const mapa = {};
          caps.forEach((cap, i) => { insCap.run(hijaId, i + 1, cap); mapa[i + 1] = cap; });
          optsHijaFinal = Object.assign({}, optsHijaFinal || {}, { capitalPorCuota: mapa });
          capitalPorCuotaAplicado = caps.slice();
        }
        const amortHija = calcularAmortizacionDiferida(saldoRestante, tasaHija, remanente, fechaCompraHija, fechaPrimerCorteHija, null, optsHijaFinal);
        // Prepago FUTURO del plan viejo (cuotas k+1..N) + el excedente rodado del pasado (personal).
        // De un tercero también cuenta el renglón N+1: el interés final que ya hubiera reembolsado (v7.1.4).
        let prepagoFuturo = rollForward;
        for (let j = k + 1; j <= d.num_cuotas + (esTercero ? 1 : 0); j++) prepagoFuturo += (bolMap[j] || 0);

        let restante;
        if (esTercero) {
          // TERCERO — el prepago de cuotas futuras NO se inyecta al bolsillo de la hija: esa plata es del
          // deudor y es ÉL (vía el usuario) quien decide a qué deuda se aplica, no el sistema. Nace COMPLETO
          // como crédito trazable a su favor y el bolsillo del saldo renacido queda en $0; se cruza a mano
          // desde "Dinero a favor" en Terceros. Antes se auto-inyectaba a la hija; además de decidir por el
          // usuario, dejaba la cuota de la hija con un reembolso PARCIAL — estado que la card "Me Deben"
          // representa TODO-O-NADA e ignora (ver BACKLOG "Reembolso parcial de cuota"), inflando su deuda.
          // Con el crédito aparte, la cuota queda limpia (bolsillo 0) y las dos vistas vuelven a coincidir.
          if (prepagoFuturo > 0) {
            db.prepare(`INSERT INTO saldos_favor_tercero
                (persona_id, monto, origen_tipo, origen_compra_id, tarjeta_id, descripcion, fecha, notas)
                VALUES (?,?, 'reprogramacion', ?,?,?,?,?)`)
              .run(c.persona_id, prepagoFuturo, c.id, c.tarjeta_id,
                   'Prepago de cuotas futuras por reprogramacion de ' + c.descripcion, hoyLocal(),
                   'Reprogramacion de saldo ' + plan.total + '->' + M + ': habia reembolsado cuotas del plan viejo que ya no existen. Ese prepago queda a su favor para aplicarlo a la deuda que elijas.');
            saldoFavorCreado += prepagoFuturo;
          }
          restante = 0;
        } else {
          // PERSONAL — el bolsillo es plata propia: se traslada al saldo vivo (cap por cuota, residuo a la
          // última, sin perder un peso). Tope global: nunca reservar más que el costo total de la hija
          // (convención "bolsillo <= costo"); si se fondearon más cuotas de las que quedan (reprogramación
          // a MENOS cuotas), el excedente se LIBERA como efectivo, no se sobre-reserva ni se descarta.
          restante = prepagoFuturo;
          const capacidadHija = amortHija.tabla.reduce((s, q) => s + Math.round(q.totalPagar), 0);
          if (restante > capacidadHija) {
            bolsilloLiberado += restante - capacidadHija;
            restante = capacidadHija;
          }
        }
        for (const qh of amortHija.tabla) {
          if (restante <= 0) break;
          const cap = Math.round(qh.totalPagar);
          const monto = Math.min(restante, cap);
          if (monto <= 0) continue;
          db.prepare("INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto, moneda) VALUES (?,?,?,'COP') ON CONFLICT(compra_id, cuota_num) DO UPDATE SET monto=excluded.monto").run(c.id, qh.numCuota, monto);
          restante -= monto;
        }
        if (restante > 0 && amortHija.tabla.length) {
          const ult = amortHija.tabla[amortHija.tabla.length - 1].numCuota;
          db.prepare('UPDATE bolsillo_cuotas SET monto = monto + ? WHERE compra_id=? AND cuota_num=?').run(restante, c.id, ult);
        }
        const sum = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM bolsillo_cuotas WHERE compra_id=? AND COALESCE(moneda,'COP')='COP'").get(c.id);
        db.prepare('UPDATE compras SET monto_bolsillo=? WHERE id=?').run(sum.t, c.id);
      }

      // ── 3) Borrar la diferida ORIGINAL (nadie la referencia: la compra se re-vinculó a la hija o se
      //       nulificó; las selladas nacieron con diferida_id=NULL). Orden FK. ──
      db.prepare('DELETE FROM diferidas WHERE id=?').run(d.id);
    });
    reprogramar();

    registrar('Reprogramacion de saldo: ' + c.descripcion + ' (' + plan.total + ' -> ' + M + '; ' + k + ' selladas, saldo ' + Math.round(saldoRestante) + ' a ' + remanente + ')', c.tarjeta_id);
    return salir(200, { ok: true, k, facturadas, remanente, saldo_restante: Math.round(saldoRestante), hija_id: hijaId, sellados, ciclo_vigente: V, tasa_hija: tasaHija, bolsillo_liberado: Math.round(bolsilloLiberado), saldo_favor_creado: Math.round(saldoFavorCreado), num_cuotas_original: nOrig, plan_original_deducido: !!nOrigDeducido, capital_por_cuota: capitalPorCuotaAplicado, interes_arrastrado: interesArrastrado });
  }

  router.post('/:id/reprogramar-saldo', (req, res) => {
    const r = aplicarReprogramacion(db, req.params.id, req.body, (texto, tarjetaId) => logAction('editar', tjNombre(tarjetaId) + texto));
    res.status(r.status).json(r.body);
  });

  // POST /:id/reprogramar-saldo/simular  Body: el mismo de arriba + { opciones: [2, 3, 4] }  (v7.1.4)
  // Qué pagarías con cada número de cuotas, sin escribir en la BD. Ver helpers/simulacionCuotas.js.
  router.post('/:id/reprogramar-saldo/simular', (req, res) => {
    const r = simularReprogramacion(db, req.params.id, req.body, aplicarReprogramacion);
    res.status(r.status).json(r.body);
  });
};
