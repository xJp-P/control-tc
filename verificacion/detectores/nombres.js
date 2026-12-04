'use strict';
// verificacion/detectores/nombres.js — R20
//
// POR QUE EXISTE (v7.1.1): al "Sellar y Renacer" (reprogramar el saldo de un plan) y al dividir una
// compra en cuotas, el backend le pegaba " (cuota k/n)" al NOMBRE de cada cuota. Ese nombre sucio
// llenaba el autocompletado de "(cuota 1/12)" y dejaba de parecerse a la linea del extracto. El 11-nov
// se limpiaron a mano los nombres de la BD, pero la causa seguia viva: la siguiente reprogramacion los
// volvia a ensuciar. Ahora el nombre comercial queda intacto y el numero vive en `notas`
// ("Cuota k/n sellada..." o "Cuota k/n de una compra dividida en cuotas"), de donde lo leen la pestana
// Diferidas y el Resumen.
//
// R20 corre el backend REAL sobre una copia sembrada:
//   [1] reprogramar el saldo: la cuota sellada conserva el nombre y lleva su numero en las notas;
//   [2] la pestana Diferidas sigue sabiendo que cuota es (lo lee de las notas);
//   [3] dividir en cuotas: todas las partes conservan el nombre; cada una lleva "Cuota k/n" en las notas
//       y las notas que ya tenia la compra no se pierden;
//   [4] dividir de nuevo una parte reemplaza la marca en vez de acumularla.

const path = require('path');
const fs = require('fs');
const { resultado, leer, pedir, conApp } = require('../lib');

const SUFIJO = /\(cuota\s+\d+\/\d+\)/i;

const R20 = {
  id: 'R20',
  nombre: 'Reprogramar y dividir en cuotas no ensucian el nombre: el numero de cuota va en las notas',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    try {
      await conApp(raiz, 'R20', async (port, db) => {
        const T = db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES ('R20 TARJETA', 'Banco R20', 30, 15, 'activa', 5000000)").run().lastInsertRowid;

        // ── [1][2] Sellar y Renacer: plan de 4 cuotas que ya facturo la de julio; el saldo pasa a 3 en total.
        const D = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,?,?,?,?, 'activo')")
          .run(T, 'R20 REPROGRAMABLE', 60000, 0.02, 4, '2026-07-06', '2026-07-30').lastInsertRowid;
        const C = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, diferida_id) VALUES (?,?,?,?,'diferida','2026-07',?)")
          .run(T, '2026-07-06', 'R20 REPROGRAMABLE', 60000, D).lastInsertRowid;
        const rr = await pedir(port, 'POST', '/api/compras/' + C + '/reprogramar-saldo', { num_cuotas_nuevas: 3, ciclo_efectivo: '2026-08', num_cuotas_original: 4 });
        chk('1 sanidad: la reprogramacion se aplica', rr.s === 200 && rr.j && rr.j.ok, 'respuesta ' + rr.s + ' ' + JSON.stringify(rr.j));
        const selladas = db.prepare("SELECT id, descripcion, notas FROM compras WHERE tarjeta_id=? AND notas LIKE '%sellada por reprogramacion%'").all(T);
        cifras.selladas = selladas.map(s => s.descripcion + ' | ' + s.notas).join(' ; ');
        chk('1 hay una cuota sellada', selladas.length === 1, 'selladas: ' + selladas.length);
        const s1 = selladas[0] || {};
        chk('1 la cuota sellada conserva el nombre comercial', s1.descripcion === 'R20 REPROGRAMABLE', 'nombre "' + s1.descripcion + '"');
        chk('1 su numero va en las notas', /^Cuota 1\/3 sellada por reprogramacion/.test(s1.notas || ''), 'notas "' + s1.notas + '"');
        const difs = (await pedir(port, 'GET', '/api/diferidas?tarjeta_id=' + T + '&ciclo=2026-07')).j || [];
        const fila = difs.find(x => x.id === 'sellada-' + s1.id) || {};
        chk('2 la pestana Diferidas sabe que cuota es', fila.cuota_num_sellada === 1 && fila.reprog_total_sellada === 3 && fila.etiqueta === 'R20 REPROGRAMABLE',
          JSON.stringify({ cuota: fila.cuota_num_sellada, de: fila.reprog_total_sellada, etiqueta: fila.etiqueta }));

        // ── [3] Dividir una compra de contado en 3 cuotas irregulares.
        const V = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, notas) VALUES (?,?,?,?,'pendiente','2026-08',?)")
          .run(T, '2026-08-10', 'R20 DIVIDIBLE', 90000, 'nota previa R20').lastInsertRowid;
        const rd = await pedir(port, 'POST', '/api/compras/' + V + '/dividir-cuotas', { cuotas: [{ ciclo: '2026-08', monto: 30000 }, { ciclo: '2026-09', monto: 30000 }, { ciclo: '2026-10', monto: 30000 }] });
        chk('3 sanidad: la division se aplica', rd.s === 200 && rd.j && Array.isArray(rd.j.ids) && rd.j.ids.length === 3, 'respuesta ' + rd.s + ' ' + JSON.stringify(rd.j));
        const partes = ((rd.j && rd.j.ids) || []).map(id => db.prepare('SELECT id, descripcion, notas FROM compras WHERE id=?').get(id) || {});
        cifras.partes = partes.map(p => p.descripcion + ' | ' + p.notas).join(' ; ');
        chk('3 las partes conservan el nombre comercial', partes.length === 3 && partes.every(p => p.descripcion === 'R20 DIVIDIBLE'),
          'nombres ' + JSON.stringify(partes.map(p => p.descripcion)));
        chk('3 cada parte lleva su numero en las notas, sin perder las que ya tenia', partes.length === 3
          && partes.every((p, i) => p.notas === 'Cuota ' + (i + 1) + '/3 de una compra dividida en cuotas · nota previa R20'),
          'notas ' + JSON.stringify(partes.map(p => p.notas)));

        // ── [4] Dividir de nuevo la primera parte en 2: la marca se reemplaza, no se acumula.
        const r2 = partes[0] && partes[0].id ? await pedir(port, 'POST', '/api/compras/' + partes[0].id + '/dividir-cuotas', { cuotas: [{ ciclo: '2026-08', monto: 15000 }, { ciclo: '2026-09', monto: 15000 }] }) : { s: 0 };
        const otra = ((r2.j && r2.j.ids) || []).map(id => db.prepare('SELECT descripcion, notas FROM compras WHERE id=?').get(id) || {});
        chk('4 dividir de nuevo reemplaza la marca', otra.length === 2 && otra.every((p, i) => p.descripcion === 'R20 DIVIDIBLE' && p.notas === 'Cuota ' + (i + 1) + '/2 de una compra dividida en cuotas · nota previa R20'),
          JSON.stringify(otra));
        // Ninguna compra de la tarjeta quedo con el sufijo en el nombre.
        const sucias = db.prepare('SELECT descripcion FROM compras WHERE tarjeta_id=?').all(T).filter(r => SUFIJO.test(r.descripcion || ''));
        chk('5 ningun nombre lleva "(cuota k/n)"', sucias.length === 0, JSON.stringify(sucias.map(r => r.descripcion)));
      });
    } catch (e) { chk('copia', false, 'excepcion: ' + e.message); }
    cifras.asertos = total;
    if (total < 10) notas.push('FALLO: solo se ejecutaron ' + total + ' asertos de 10 -> el detector se quedo corto');
    return resultado(ok === total && total >= 10, cifras, notas);
  },
  defecto: 'el backend vuelve a pegar " (cuota k/n)" al nombre al sellar y al dividir en cuotas',
  mutar(raiz) {
    const pc = path.join(raiz, 'backend', 'routes', 'compras', 'cuotas.js');
    const pd = path.join(raiz, 'backend', 'routes', 'compras', 'division.js');
    const sc = leer(pc), sd = leer(pd);
    const ac = '.run(c.tarjeta_id, c.fecha, c.descripcion, capital,';
    const ad = ".run(c.tarjeta_id, q.fecha || c.fecha, c.descripcion, Math.round(q.monto),";
    if (sc.indexOf(ac) === -1) throw new Error('no se encontro el INSERT de la cuota sellada en compras/cuotas.js');
    if (sd.indexOf(ad) === -1) throw new Error('no se encontro el INSERT de las cuotas divididas en compras/division.js');
    fs.writeFileSync(pc, sc.replace(ac, ".run(c.tarjeta_id, c.fecha, c.descripcion + ' (cuota ' + (i + 1) + '/' + M + ')', capital,"), 'utf8');
    fs.writeFileSync(pd, sd.replace(ad, ".run(c.tarjeta_id, q.fecha || c.fecha, c.descripcion + ' (cuota ' + (i + 1) + '/' + n + ')', Math.round(q.monto),"), 'utf8');
  },
};

module.exports = [R20];
