'use strict';
// verificacion/detectores/terceros.js — R19
//
// POR QUE EXISTE (v7.1.1): la tarjeta "Me deben" del Resumen y la pestana Terceros calculaban por
// separado lo que un tercero debe por una compra a cuotas, y no coincidian. Terceros escondia en SQL un
// plan ya liquidado con el banco cuando el bolsillo TOTAL del tercero cubria el CAPITAL de la compra;
// "Me deben", en cambio, contaba cuota por cuota (capital + interes - lo reembolsado de cada cuota). Un
// plan cuyo reembolso cubria el capital pero no todo el interes salia en el Resumen y desaparecia de
// Terceros (dic-2026: el interes que el motor recalculo despues de los reembolsos). Ahora las dos
// leen helpers/deudaTercero y Terceros solo oculta un plan liquidado si esa deuda es cero o si esta
// marcado "Recibido".
//
// R19 siembra una tarjeta con cuatro planes GEMELOS ya liquidados (mismo monto, tasa y fechas), cada uno
// con un reembolso distinto, y compara lo que responde el backend REAL:
//   A  bolsillo que cubre el capital de cada cuota pero no el interes de la 2  -> debe aparecer en las dos
//   B  bolsillo que cubre cada cuota entera                                     -> oculto en las dos
//   C  sin reembolso (de otra persona)                                          -> visible en las dos
//   D  como A pero marcado "Recibido"                                           -> oculto en las dos

const path = require('path');
const fs = require('fs');
const { resultado, leer, pedir, conApp } = require('../lib');

// Reloj congelado en 2026-08-01: las tres cuotas (cortes 15-feb, 15-mar, 15-abr) ya se facturaron.
const PLAN = { monto: 300000, tasa: 0.02, cuotas: 3, compra: '2026-01-20', primerCorte: '2026-02-15', capitalCuota: 100000 };
const CUBRE = 150000;   // mas que el total de cualquier cuota del plan (capital 100.000 + interes)

function sembrar(db) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('R19 TARJETA', 'Banco R19', 15, 5, 'activa', 5000000)").run().lastInsertRowid;
  const P1 = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA R19 UNO', '#123456')").run().lastInsertRowid;
  const P2 = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA R19 DOS', '#654321')").run().lastInsertRowid;
  const plan = (etiqueta, persona, bolsillos, terceroPagado) => {
    const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,?,?,?,?, 'liquidado')")
      .run(T, etiqueta, PLAN.monto, PLAN.tasa, PLAN.cuotas, PLAN.compra, PLAN.primerCorte).lastInsertRowid;
    const total = bolsillos.reduce((s, x) => s + x, 0);
    const C = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, persona_id, estado, ciclo, diferida_id, monto_bolsillo, tercero_pagado) VALUES (?,?,?,?,?, 'diferida', '2026-02', ?, ?, ?)")
      .run(T, PLAN.compra, etiqueta, PLAN.monto, persona, D, total, terceroPagado ? 1 : 0).lastInsertRowid;
    bolsillos.forEach((m, i) => { if (m > 0) db.prepare('INSERT INTO bolsillo_cuotas (compra_id, cuota_num, monto) VALUES (?,?,?)').run(C, i + 1, m); });
    return C;
  };
  return {
    T, P1, P2,
    A: plan('R19 INTERES SIN CUBRIR', P1, [CUBRE, PLAN.capitalCuota, CUBRE], false),
    B: plan('R19 TODO CUBIERTO', P1, [CUBRE, CUBRE, CUBRE], false),
    C: plan('R19 SIN REEMBOLSO', P2, [0, 0, 0], false),
    D: plan('R19 RECIBIDO', P1, [CUBRE, PLAN.capitalCuota, CUBRE], true),
  };
}

const R19 = {
  id: 'R19',
  nombre: 'Me deben y Terceros cuentan igual la deuda de un plan liquidado (el interes sin reembolsar no se esconde)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    try {
      await conApp(raiz, 'R19', async (port, db) => {
        const S = sembrar(db);
        const filas = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + S.T)).j || [];
        const md = ((await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + S.T)).j || {}).meDeben || {};
        const meDeben = Array.isArray(md.detalle) ? md.detalle : [];
        const fila = id => filas.find(r => r.id === id);
        const debe = nombre => { const r = meDeben.find(x => x.nombre === nombre); return r ? r.total : 0; };
        const fA = fila(S.A);
        cifras.terceros = filas.map(r => r.descripcion + '=' + r.valor_pendiente).join(', ');
        cifras.me_deben = meDeben.map(r => r.nombre + '=' + r.total).join(', ');
        // Sanidad del escenario: el interes de la cuota 2 existe (si no, A no probaria nada).
        const cuota2 = fA && (fA.cuotas || []).find(q => q.num === 2);
        const interes2 = cuota2 ? cuota2.total - PLAN.capitalCuota : null;
        cifras.interes_cuota2 = interes2;
        chk('0 sanidad: Me deben ve el interes sin reembolsar del plan A', debe('PERSONA R19 UNO') > 0,
          'Me deben de la persona uno = ' + debe('PERSONA R19 UNO') + ' (el escenario no genero deuda)');
        // [1] A: liquidado, el bolsillo cubre el capital pero no el interes de la cuota 2 -> visible.
        chk('1 Terceros muestra el plan liquidado con interes pendiente', !!fA,
          'el plan A no aparece en Terceros; Me deben le cobra ' + debe('PERSONA R19 UNO'));
        chk('1 su deuda es el interes de la cuota 2', !!fA && interes2 > 0 && fA.valor_pendiente === interes2,
          'valor_pendiente ' + (fA && fA.valor_pendiente) + ', interes de la cuota 2 ' + interes2);
        chk('1 la cuota 2 queda parcial y las otras saldadas', !!fA && (fA.cuotas || []).map(q => q.cubierta_bolsillo).join() === 'true,false,true',
          'cubiertas ' + (fA && (fA.cuotas || []).map(q => q.cubierta_bolsillo).join()));
        // [2] Las dos pantallas dicen lo mismo, persona por persona.
        const sumaTerceros = pid => filas.filter(r => r.persona_id === pid && !r.tercero_pagado).reduce((s, r) => s + (r.valor_pendiente || 0), 0);
        chk('2 Me deben = Terceros (persona uno)', debe('PERSONA R19 UNO') === sumaTerceros(S.P1),
          'Me deben ' + debe('PERSONA R19 UNO') + ' vs Terceros ' + sumaTerceros(S.P1));
        chk('2 Me deben = Terceros (persona dos)', debe('PERSONA R19 DOS') === sumaTerceros(S.P2) && sumaTerceros(S.P2) > 0,
          'Me deben ' + debe('PERSONA R19 DOS') + ' vs Terceros ' + sumaTerceros(S.P2));
        // [3] B: todo cubierto -> oculto en Terceros (nada que cobrar).
        chk('3 un plan liquidado sin deuda se sigue ocultando', !fila(S.B), 'el plan B (todo reembolsado) aparece en Terceros');
        // [4] C: sin reembolso -> visible con todo el plan.
        const fC = fila(S.C);
        const totalC = fC ? (fC.cuotas || []).reduce((s, q) => s + q.total, 0) : null;
        chk('4 un plan sin reembolso se ve con todas sus cuotas', !!fC && fC.valor_pendiente === totalC && totalC > PLAN.monto,
          'valor_pendiente ' + (fC && fC.valor_pendiente) + ', suma de cuotas ' + totalC);
        // [5] D: "Recibido" manda aunque quede interes por cubrir.
        chk('5 un plan liquidado marcado Recibido se oculta', !fila(S.D), 'el plan D (Recibido) aparece en Terceros');
        // [6] Me deben no cuenta B ni D: la persona uno debe solo el interes de A.
        chk('6 Me deben de la persona uno es solo el interes de A', interes2 > 0 && debe('PERSONA R19 UNO') === interes2,
          'Me deben ' + debe('PERSONA R19 UNO') + ', interes de A ' + interes2);
        chk('6 el total de Me deben es la suma de Terceros', md.total === sumaTerceros(S.P1) + sumaTerceros(S.P2),
          'total Me deben ' + md.total + ' vs Terceros ' + (sumaTerceros(S.P1) + sumaTerceros(S.P2)));
      });
    } catch (e) { chk('copia', false, 'excepcion: ' + e.message); }
    cifras.asertos = total;
    if (total < 11) notas.push('FALLO: solo se ejecutaron ' + total + ' asertos de 11 -> el detector se quedo corto');
    return resultado(ok === total && total >= 11, cifras, notas);
  },
  defecto: 'Terceros vuelve a ocultar el plan liquidado cuando el bolsillo total cubre solo el CAPITAL',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'terceros.js');
    const src = leer(p);
    const aguja = "!c.tercero_pagado && deuda.pendiente <= 0 && deuda.pendienteUsd <= 0";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el filtro de planes liquidados en routes/terceros.js');
    fs.writeFileSync(p, src.replace(aguja, '!c.tercero_pagado && (c.monto_bolsillo || 0) >= c.valor_cop'), 'utf8');
  },
};

module.exports = [R19];
