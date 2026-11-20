'use strict';
// verificacion/detectores/reversos.js — R14
//
// POR QUE EXISTE (v7.1.0): el banco devolvio PARTE de una compra de un tercero (caso real de nov-2026, casi
// toda la compra) y lo aplico al minimo del mes anterior. La app solo sabia reversar compras ENTERAS, y
// en las de un tercero anulaba el cargo en SU propio mes en vez de rebajar el mes que el banco rebajo.
// Ademas, el credito de un reverso se seguia restando de la deuda despues de saldar su mes destino
// (cuando ya se habia usado), y la deuda de la Visa quedaba por debajo de la real desde agosto.
// R14 ejecuta el endpoint REAL sobre copias, con una tarjeta y un tercero propios sembrados en 2029:
//   [1] reverso PARCIAL personal: credito al mes anterior abierto, bolsillo recortado, deuda y minimo.
//   [2] reverso PARCIAL de un tercero que NO habia pagado: sigue debiendo la diferencia.
//   [3] reverso PARCIAL de un tercero que YA habia pagado: el excedente es saldo a favor suyo.
//   [4] validaciones (dos veces, de mas, cero).
//   [5] al saldar el mes destino, sus creditos dejan de restarse de la deuda (sin doble conteo).
//   [6] reverso TOTAL con el mes anterior ya pagado: el credito se queda en el mes de la compra.

const path = require('path');
const fs = require('fs');
const { resultado, leer, pedir, conApp } = require('../lib');
const B = require('../linea_base');

const A = '2029-05', CB = '2029-06';
// El backend de la suite tiene el reloj CONGELADO en B.FECHA_CONGELADA: para poder saldar un mes de 2029
// (el candado de v7.0.1 no deja saldar un mes sin cortar) se siembra su corte adelantado a esa fecha.
const SEMBRAR_CORTE = "INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?,?,?) ON CONFLICT(tarjeta_id, ciclo) DO UPDATE SET fecha_corte=excluded.fecha_corte";

function sembrar(db, previoPagado) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('R14 TARJETA','Banco R14',30,15,'activa',5000000)").run().lastInsertRowid;
  const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('R14 TERCERO', '#777777')").run().lastInsertRowid;
  const compra = (desc, valor, ciclo, persona, bolsillo, estado) => db.prepare(
    "INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, persona_id, monto_bolsillo) VALUES (?,?,?,?,?,?,?,?)")
    .run(T, ciclo + '-10', desc, valor, estado || 'pendiente', ciclo, persona, bolsillo || 0).lastInsertRowid;
  const base = compra('R14 BASE DEL MES ANTERIOR', 1000000, A, null, 0, previoPagado ? 'pagado' : 'pendiente');
  if (previoPagado) db.prepare('UPDATE compras SET monto_abonado=valor_cop WHERE id=?').run(base);
  db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado) VALUES (?,?,?,?,1000000,1000000,?,?)")
    .run(T, A, A + '-30', CB + '-15', previoPagado ? 'pagado' : 'pendiente', previoPagado ? 1000000 : 0);
  db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado) VALUES (?,?,?,?,0,0,'pendiente',0)")
    .run(T, CB, CB + '-30', '2029-07-15');
  return { T, P, compra };
}

const R14 = {
  id: 'R14',
  nombre: 'Reversos: parciales, de terceros y su credito en el mes correcto',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    const extracto = async (port, T, ciclo) => ((await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + T)).j || []).find(x => x.ciclo === ciclo) || {};
    const dash = async (port, T) => (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + T)).j || {};
    const meDebe = (d, nombre) => (((d.meDeben || {}).detalle || []).find(x => x.nombre === nombre) || { total: 0 }).total;

    // ── Copia 1: mes anterior ABIERTO ──
    try {
      await conApp(raiz, 'R14a', async (port, db) => {
        const { T, P, compra } = sembrar(db, false);
        const X = compra('R14 PERSONAL', 200000, CB, null, 200000, 'bolsillo');
        const Y = compra('R14 TERCERO SIN PAGAR', 300000, CB, P, 0, 'pendiente');
        const Z = compra('R14 TERCERO YA PAGO', 50000, CB, P, 50000, 'bolsillo');
        const minA0 = Number((await extracto(port, T, A)).pago_minimo);
        const minB0 = Number((await extracto(port, T, CB)).pago_minimo);
        const d0 = await dash(port, T);
        const deuda0 = Number(d0.deudaTotal), debe0 = meDebe(d0, 'R14 TERCERO');
        cifras.antes = 'minA=' + minA0 + ' minB=' + minB0 + ' deuda=' + deuda0 + ' meDebe=' + debe0;

        // [1] parcial personal
        const r1 = await pedir(port, 'POST', '/api/compras/' + X + '/reversar', { monto: 150000 });
        chk('1 responde 200 parcial', r1.s === 200 && r1.j && r1.j.total === false && r1.j.monto_reversado === 150000, 'status=' + r1.s + ' ' + String(r1.b).slice(0, 140));
        chk('1 el credito va al mes ANTERIOR abierto', r1.j && r1.j.ciclo_destino === A, 'ciclo_destino=' + (r1.j && r1.j.ciclo_destino));
        const cx = db.prepare('SELECT reversada, monto_reversado, monto_bolsillo, estado FROM compras WHERE id=?').get(X);
        chk('1 la compra queda marcada con lo devuelto', cx.reversada === 1 && cx.monto_reversado === 150000, JSON.stringify(cx));
        chk('1 el bolsillo personal se recorta a lo que queda (50.000) y queda cubierto', cx.monto_bolsillo === 50000 && cx.estado === 'bolsillo', JSON.stringify(cx));
        chk('1 el minimo del mes anterior baja en lo devuelto', Math.round(Number((await extracto(port, T, A)).pago_minimo)) === Math.round(minA0 - 150000), 'minA=' + (await extracto(port, T, A)).pago_minimo + ' esperado ' + (minA0 - 150000));
        chk('1 el cargo SIGUE en su mes (el minimo de la compra no cambia)', Math.round(Number((await extracto(port, T, CB)).pago_minimo)) === Math.round(minB0), 'minB=' + (await extracto(port, T, CB)).pago_minimo + ' antes ' + minB0);

        // [2] parcial de un tercero que no habia pagado
        const r2 = await pedir(port, 'POST', '/api/compras/' + Y + '/reversar', { monto: 285000 });
        chk('2 tercero sin pagar: sigue debiendo la diferencia', r2.j && r2.j.debe_tercero === 15000 && !r2.j.credito_creado, String(r2.b).slice(0, 160));
        chk('2 su credito tambien rebaja el mes anterior', r2.j && r2.j.ciclo_destino === A, 'ciclo_destino=' + (r2.j && r2.j.ciclo_destino));
        const cy = db.prepare('SELECT tercero_pagado, estado, monto_reversado FROM compras WHERE id=?').get(Y);
        chk('2 el cargo no se anula en su mes (antes quedaba "pagado")', cy.estado === 'pendiente' && cy.tercero_pagado === 0 && cy.monto_reversado === 285000, JSON.stringify(cy));
        const lista = (await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + T)).j || [];
        const enLista = (Array.isArray(lista) ? lista : (lista.compras || [])).find(x => x.id === Y);
        chk('2 Terceros recibe lo devuelto para calcular su deuda', !!enLista && Number(enLista.monto_reversado) === 285000, enLista ? JSON.stringify({ monto_reversado: enLista.monto_reversado }) : 'la compra no esta en la lista');

        // [3] parcial de un tercero que ya habia pagado
        const r3 = await pedir(port, 'POST', '/api/compras/' + Z + '/reversar', { monto: 40000 });
        chk('3 tercero que ya pago: el excedente queda a favor suyo', r3.j && r3.j.credito_creado && r3.j.monto_favor === 40000, String(r3.b).slice(0, 160));
        const sf = db.prepare("SELECT monto, persona_id FROM saldos_favor_tercero WHERE origen_compra_id=?").get(Z);
        chk('3 el saldo a favor queda a nombre del tercero', !!sf && sf.monto === 40000 && sf.persona_id === P, JSON.stringify(sf));
        chk('3 queda saldado (no vuelve a Me deben)', db.prepare('SELECT tercero_pagado t FROM compras WHERE id=?').get(Z).t === 1, 'tercero_pagado distinto de 1');

        // Deuda de la tarjeta y "Me deben" despues de los tres
        const d1 = await dash(port, T);
        cifras.despues = 'deuda=' + d1.deudaTotal + ' meDebe=' + meDebe(d1, 'R14 TERCERO');
        chk('deuda: baja exactamente en lo devuelto (150.000 + 285.000 + 40.000)', Math.round(Number(d1.deudaTotal)) === Math.round(deuda0 - 475000), 'deuda=' + d1.deudaTotal + ' esperado ' + (deuda0 - 475000));
        chk('Me deben: el tercero pasa de deber 300.000 a deber 15.000', meDebe(d1, 'R14 TERCERO') === debe0 - 285000 && meDebe(d1, 'R14 TERCERO') === 15000, 'meDebe=' + meDebe(d1, 'R14 TERCERO') + ' antes ' + debe0);

        // [4] validaciones
        const r4a = await pedir(port, 'POST', '/api/compras/' + X + '/reversar', { monto: 1000 });
        chk('4 una compra ya reversada no se reversa otra vez', r4a.s === 409, 'status=' + r4a.s);
        const W = compra('R14 VALIDACION', 10000, CB, null, 0, 'pendiente');
        const r4b = await pedir(port, 'POST', '/api/compras/' + W + '/reversar', { monto: 10001 });
        chk('4 no se devuelve mas que el valor de la compra', r4b.s === 400, 'status=' + r4b.s);
        const r4c = await pedir(port, 'POST', '/api/compras/' + W + '/reversar', { monto: 0 });
        chk('4 un monto cero se rechaza', r4c.s === 400, 'status=' + r4c.s);

        // [5] al saldar el mes destino, sus creditos dejan de restarse de la deuda
        db.prepare(SEMBRAR_CORTE).run(T, A, B.FECHA_CONGELADA);
        const eA = await extracto(port, T, A);
        const dAntes = Math.round(Number((await dash(port, T)).deudaTotal));
        const pagado = Math.ceil(Number(eA.pago_minimo));
        const rp = await pedir(port, 'PUT', '/api/extractos/' + eA.id + '/pagar', { monto_pagado: pagado, fecha_pagado: B.FECHA_CONGELADA, moneda: 'COP' });
        chk('5 el mes anterior se salda con su minimo ya rebajado (1.000.000 - 475.000)', rp.s === 200 && rp.j && rp.j.pagadoCompleto && pagado === 525000, 'pagado=' + pagado + ' status=' + rp.s + ' ' + String(rp.b).slice(0, 140));
        const dDespues = Math.round(Number((await dash(port, T)).deudaTotal));
        cifras.saldar = 'deuda ' + dAntes + ' -> ' + dDespues + ' (pago ' + pagado + ')';
        // Saldar un mes baja la deuda EXACTAMENTE en la plata que salio del bolsillo. Si los creditos ya
        // usados siguieran restando, bajaria ademas en los 475.000 devueltos (el doble conteo de agosto).
        chk('5 saldar baja la deuda solo en lo pagado: los creditos usados no se restan otra vez', dAntes - dDespues === pagado,
          'la deuda paso de ' + dAntes + ' a ' + dDespues + ' (bajo ' + (dAntes - dDespues) + ', se pagaron ' + pagado + ')');
      });
    } catch (e) { chk('copia 1', false, 'excepcion: ' + e.message); }

    // ── Copia 2: mes anterior YA PAGADO -> el credito se queda en el mes de la compra ──
    try {
      await conApp(raiz, 'R14b', async (port, db) => {
        const { T, P, compra } = sembrar(db, true);
        const X = compra('R14 PERSONAL TOTAL', 120000, CB, null, 0, 'pendiente');
        const Z = compra('R14 TERCERO TOTAL', 80000, CB, P, 80000, 'bolsillo');
        const minB0 = Number((await extracto(port, T, CB)).pago_minimo);
        const r = await pedir(port, 'POST', '/api/compras/' + X + '/reversar', {});
        chk('6 sin monto es un reverso total', r.j && r.j.total === true && r.j.monto_reversado === 120000, String(r.b).slice(0, 140));
        chk('6 con el mes anterior pagado, el credito se queda en el mes de la compra', r.j && r.j.ciclo_destino === CB, 'ciclo_destino=' + (r.j && r.j.ciclo_destino));
        chk('6 el minimo del mes de la compra baja en lo devuelto', Math.round(Number((await extracto(port, T, CB)).pago_minimo)) === Math.round(minB0 - 120000), 'minB=' + (await extracto(port, T, CB)).pago_minimo + ' esperado ' + (minB0 - 120000));
        const rz = await pedir(port, 'POST', '/api/compras/' + Z + '/reversar', {});
        chk('6 total de un tercero que ya pago: todo su reembolso queda a favor suyo', rz.j && rz.j.credito_creado && rz.j.monto_favor === 80000, String(rz.b).slice(0, 140));
        const cz = db.prepare('SELECT estado, tercero_pagado FROM compras WHERE id=?').get(Z);
        chk('6 y su cargo sigue en su mes (no se anula como "pagado")', cz.estado === 'bolsillo' && cz.tercero_pagado === 1, JSON.stringify(cz));
      });
    } catch (e) { chk('copia 2', false, 'excepcion: ' + e.message); }

    cifras.asertos = total;
    if (total < 25) notas.push('FALLO: solo se ejecutaron ' + total + ' asertos de 25 -> el detector se quedo corto');
    return resultado(ok === total && total >= 25, cifras, notas);
  },
  defecto: 'el credito de un reverso se sigue restando de la deuda despues de saldar su mes destino (doble conteo)',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'helpers', 'creditoReverso.js');
    const src = leer(p);
    const aguja = "\"WHERE (cr.estado = 'activo' OR (cr.estado = 'aplicado' AND COALESCE(e.estado, '') != 'pagado'))\"";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el filtro de creditosDeTarjeta');
    fs.writeFileSync(p, src.replace(aguja, "\"WHERE cr.estado IN ('activo','aplicado')\""), 'utf8');
  },
};

module.exports = [R14];
