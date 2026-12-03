'use strict';
// verificacion/detectores/abonos.js — R15
//
// POR QUE EXISTE (v7.1.0): un abono a capital a una compra a cuotas se FACTURABA. El motor lo sumaba a
// la cuota del mes en que caia, asi que el minimo calculado y la deuda subian en lo abonado hasta que
// se pagaba ese mes; el banco, en cambio, factura la cuota completa y lo abonado solo baja el saldo y
// acorta el plan (conciliacion de nov-2026: el excedente de los pagos de octubre fue a capital de una
// diferida y el minimo de la app quedo por encima del impreso en exactamente lo abonado). Ademas la
// pestana Diferidas calculaba los planes SIN sus abonos: saldo y cuotas restantes como si no existieran.
//
// R15 siembra dos tarjetas GEMELAS (mismo plan de 12 cuotas) y solo una lleva un abono de 300.000 en el
// periodo de la cuota 7, y compara lo que responde el backend REAL de cada una:
//   [1] el mes del abono factura lo mismo en las dos (el abono no se factura);
//   [2] el mes siguiente cobra menos interes en la del abono (saldo mas bajo);
//   [3] la deuda de la tarjeta baja exactamente en lo abonado;
//   [4] la pestana Diferidas (lista y detalle) muestra el saldo real, las cuotas que quedan y el abono;
//   [5] las proyecciones ya no cuentan cuotas despues de que el plan termina;
//   [6] la lista y el detalle marcan el plan con abonos (su saldo no se reprograma: el endpoint lo rechaza).

const path = require('path');
const fs = require('fs');
const { resultado, leer, pedir, conApp } = require('../lib');

// Reloj congelado en 2026-08-01: el plan arranca en enero, asi que a esa fecha ya facturo 7 cuotas.
const PLAN = { monto: 1200000, tasa: 0.02, cuotas: 12, compra: '2025-12-20', primerCorte: '2026-01-15' };
const ABONO = { fecha: '2026-07-01', monto: 300000 };   // periodo de la cuota 7: 15-jun -> 15-jul

function sembrar(db, nombre, conAbono) {
  const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES (?, 'Banco R15', 15, 5, 'activa', 5000000)").run(nombre).lastInsertRowid;
  const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,?,?,?,?, 'activo')")
    .run(T, 'R15 PLAN', PLAN.monto, PLAN.tasa, PLAN.cuotas, PLAN.compra, PLAN.primerCorte).lastInsertRowid;
  if (conAbono) db.prepare('INSERT INTO abonos_diferida (diferida_id, fecha, monto, notas) VALUES (?,?,?,?)').run(D, ABONO.fecha, ABONO.monto, 'R15');
  return { T, D };
}

const R15 = {
  id: 'R15',
  nombre: 'Abono a capital en una diferida: no se factura, baja el saldo y la pestana Diferidas lo ve',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    try {
      // La cache de banco por id de tarjeta la limpia conApp al abrir la copia: sin eso, la tarjeta de R15
      // heredaba las reglas Bancolombia de la que sembro R11 con el mismo id (lib.js).
      await conApp(raiz, 'R15', async (port, db) => {
        const A = sembrar(db, 'R15 CON ABONO', true), B = sembrar(db, 'R15 SIN ABONO', false);
        const ext = async (t, ciclo) => ((await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + t)).j || []).find(x => x.ciclo === ciclo) || {};
        const minA7 = Number((await ext(A.T, '2026-07')).pago_minimo), minB7 = Number((await ext(B.T, '2026-07')).pago_minimo);
        const minA8 = Number((await ext(A.T, '2026-08')).pago_minimo), minB8 = Number((await ext(B.T, '2026-08')).pago_minimo);
        cifras.julio = minA7 + ' vs ' + minB7;
        cifras.agosto = minA8 + ' vs ' + minB8;
        // [1] El mes del abono: cuota 100.000 + interes de 600.000 x 2% x 30/30 = 112.000, igual en las dos.
        chk('1 el mes del abono NO factura lo abonado', Math.round(minA7) === Math.round(minB7) && Math.round(minB7) === 112000,
          'julio con abono ' + minA7 + ', sin abono ' + minB7 + ' (esperado 112000 las dos)');
        // [2] El mes siguiente: 300.000 menos de saldo x 2% x 31 dias / 30 = 6.200 menos de interes.
        chk('2 el mes siguiente cobra el interes sobre el saldo ya abonado', Math.round(minB8 - minA8) === 6200,
          'agosto con abono ' + minA8 + ', sin abono ' + minB8 + ' (esperado 6.200 menos)');
        // [3] La deuda baja exactamente en lo abonado.
        const deuda = async t => Number(((await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + t)).j || {}).deudaTotal);
        const dA = await deuda(A.T), dB = await deuda(B.T);
        cifras.deuda = dA + ' vs ' + dB;
        chk('3 la deuda baja exactamente en lo abonado', Math.round(dB - dA) === ABONO.monto, 'deuda con abono ' + dA + ', sin abono ' + dB + ' (esperado 300.000 menos)');
        // [4] Pestana Diferidas: lista y detalle.
        const fila = async t => ((await pedir(port, 'GET', '/api/diferidas?tarjeta_id=' + t)).j || [])[0] || {};
        const fA = await fila(A.T), fB = await fila(B.T);
        cifras.lista = 'saldo ' + fA.saldoActual + '/' + fB.saldoActual + ' restantes ' + fA.cuotasRestantes + '/' + fB.cuotasRestantes;
        chk('4 la lista muestra el saldo real (1.200.000 - 7 cuotas - abono = 200.000)', Math.round(fA.saldoActual) === 200000 && Math.round(fB.saldoActual) === 500000,
          'saldo con abono ' + fA.saldoActual + ', sin abono ' + fB.saldoActual);
        chk('4 la lista cuenta las cuotas que de verdad quedan', fA.cuotasRestantes === 2 && fB.cuotasRestantes === 5, 'restantes ' + fA.cuotasRestantes + ' / ' + fB.cuotasRestantes);
        const det = (await pedir(port, 'GET', '/api/diferidas/' + A.D)).j || {};
        const c7 = (det.amortizacion || []).find(r => r.numCuota === 7) || {};
        chk('4 el detalle factura la cuota completa y muestra el abono aparte', Math.round(c7.cuotaCapital) === 100000 && Math.round(c7.abonoCapital) === 300000,
          'cuota 7: ' + JSON.stringify({ capital: c7.cuotaCapital, abono: c7.abonoCapital }));
        chk('4 el plan se acorta: 9 cuotas en vez de 12', (det.amortizacion || []).length === 9 && det.resumen && Math.round(det.resumen.saldoActual) === 200000,
          'filas ' + (det.amortizacion || []).length + ', saldo ' + (det.resumen && det.resumen.saldoActual));
        chk('4 el detalle trae la lista de abonos', Array.isArray(det.abonos) && det.abonos.length === 1 && det.abonos[0].monto === ABONO.monto && det.abonos[0].fecha === ABONO.fecha,
          JSON.stringify(det.abonos));
        const detB = (await pedir(port, 'GET', '/api/diferidas/' + B.D)).j || {};
        chk('4 un plan sin abonos no cambia (sin campo de abono en ninguna fila)', (detB.amortizacion || []).length === 12 && !(detB.amortizacion || []).some(r => 'abonoCapital' in r),
          'filas ' + (detB.amortizacion || []).length);
        // [6] El plan con abonos avisa que su saldo no se puede reprogramar (el endpoint lo rechaza con 400):
        //     el MISMO flag en la lista y en el detalle, que es lo que lee el boton de la fila y el del detalle.
        chk('6 la lista marca el plan con abonos a capital', fA.tiene_abono_capital === true && fB.tiene_abono_capital === false,
          'tiene_abono_capital con abono ' + fA.tiene_abono_capital + ', sin abono ' + fB.tiene_abono_capital);
        chk('6 el detalle lo marca igual que la lista', det.tiene_abono_capital === true && detB.tiene_abono_capital === false,
          'tiene_abono_capital con abono ' + det.tiene_abono_capital + ', sin abono ' + detB.tiene_abono_capital);
        // [5] Proyecciones: el plan con abono termina en septiembre.
        const proy = async t => { const r = (await pedir(port, 'GET', '/api/proyecciones?tarjeta_id=' + t + '&meses=6')).j; return Array.isArray(r) ? r : (r && r.proyeccion) || []; };
        const pA = await proy(A.T), pB = await proy(B.T);
        const mes = (p, m) => (p.find(x => (x.mes || x.ciclo) === m) || {}).totalDiferidas || 0;
        cifras.octubre = mes(pA, '2026-10') + ' vs ' + mes(pB, '2026-10');
        chk('5 las proyecciones no cuentan cuotas despues del final del plan', mes(pA, '2026-10') === 0 && mes(pB, '2026-10') > 0 && mes(pA, '2026-09') > 0,
          'oct con abono ' + mes(pA, '2026-10') + ', sin abono ' + mes(pB, '2026-10') + ', sep con abono ' + mes(pA, '2026-09'));
      });
    } catch (e) { chk('copia', false, 'excepcion: ' + e.message); }
    cifras.asertos = total;
    if (total < 12) notas.push('FALLO: solo se ejecutaron ' + total + ' asertos de 12 -> el detector se quedo corto');
    return resultado(ok === total && total >= 12, cifras, notas);
  },
  defecto: 'el motor vuelve a sumar el abono a capital a la cuota del mes (el mes lo factura y la deuda no baja)',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'engine', 'amortizacion.js');
    let src = leer(p);
    const a1 = 'const cuotaCapital = Math.min(capitalDeEstaCuota, saldoInicial);';
    const a2 = 'const abonoCapital = montoAbonosAntes > 0 ? Math.min(montoAbonosAntes, Math.max(0, saldoInicial - cuotaCapital)) : 0;';
    if (src.indexOf(a1) === -1 || src.indexOf(a2) === -1) throw new Error('no se encontro el reparto cuota/abono de calcularAmortizacionDiferida');
    src = src.replace(a1, 'let cuotaCapital = Math.min(capitalDeEstaCuota, saldoInicial);')
      .replace(a2, 'const abonoCapital = 0; if (montoAbonosAntes > 0) cuotaCapital = Math.min(cuotaCapital + montoAbonosAntes, saldoInicial);');
    fs.writeFileSync(p, src, 'utf8');
  },
};

module.exports = [R15];
