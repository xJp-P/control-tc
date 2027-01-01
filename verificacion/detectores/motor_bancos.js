'use strict';
// verificacion/detectores/motor_bancos.js — R31: el calendario y el interes de cada banco, contra lo que imprimen sus extractos.

const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { resultado, leer, pedir, conApp } = require('../lib');
const { sembrarTarjeta } = require('./bancolombia');

const arnes = () => {
  const r = { notas: [], cifras: {}, total: 0, ok: 0 };
  r.chk = (n, cond, detalle) => { r.total++; if (cond) r.ok++; else r.notas.push('FALLO [' + n + ']: ' + detalle); };
  r.fin = (minimo) => {
    r.cifras.comprobaciones = r.ok + '/' + r.total;
    if (r.total < minimo) r.notas.push('FALLO: solo corrieron ' + r.total + ' comprobaciones de ' + minimo);
    return resultado(r.notas.length === 0, r.cifras, r.notas);
  };
  return r;
};
const cambiar = (raiz, archivo, a, b) => {
  const p = path.join(raiz, ...archivo.split('/')), s = leer(p);
  if (s.split(a).length !== 2) throw new Error('aguja no unica en ' + archivo + ': ' + a);
  fs.writeFileSync(p, s.replace(a, () => b), 'utf8');
};

// ─── R31: lo comprado el dia del corte ───────────────────────────────────────────────────────────
// POR QUE EXISTE: la Visa de Bancolombia cobra en el extracto SIGUIENTE lo que se compra el mismo dia del corte
// (5 de 5), y la app lo dejaba en el mes que cierra: habia que mover cada compra a mano o el pago minimo salia
// inflado. La regla tiene tres filos: es de una sola tarjeta, no puede tocar lo de antes (moveria meses pagados)
// y vive en dos sitios, backend y pantalla, que tienen que decir lo mismo.
const R31 = {
  id: 'R31',
  nombre: 'Visa Bancolombia: lo comprado el dia del corte va al extracto siguiente, solo ahi y sin tocar lo viejo',
  defecto: 'lo comprado el dia del corte vuelve a quedarse en el mes que cierra',
  mutar(raiz) { cambiar(raiz, 'backend/helpers/cortes.js', 'fecha >= (corte || corteDeCiclo(cicloTeorico, diaCorte))', 'fecha > (corte || corteDeCiclo(cicloTeorico, diaCorte))'); },
  async medir(raiz) {
    const { chk, cifras, notas, fin } = arnes();
    try {
      await conApp(raiz, 'R31', async (port, db) => {
        const visa = sembrarTarjeta(raiz, db, 'R31 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const master = sembrarTarjeta(raiz, db, 'R31 MASTER', 'Bancolombia', 'Mastercard', 1, 0.02);
        const rappi = sembrarTarjeta(raiz, db, 'R31 RAPPI', 'RappiCard', 'Visa', null, 0.02);
        db.prepare('UPDATE tarjetas SET dia_corte=20 WHERE id=?').run(rappi);
        db.prepare("INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?, '2029-08', '2029-08-27')").run(visa);
        const comprar = async (tj, fecha, x) => {
          const r = await pedir(port, 'POST', '/api/compras', Object.assign({ tarjeta_id: tj, fecha, descripcion: 'R31 ' + fecha, valor_cop: 50000 }, x));
          return db.prepare('SELECT id, ciclo, fecha, tarjeta_id FROM compras WHERE id=?').get(r.j && r.j.id) || { ciclo: 'HTTP ' + r.s + ' ' + JSON.stringify(r.j) };
        };
        const casos = [
          [visa, '2029-06-29', '2029-06', 'la vispera del corte es del mes que cierra'],
          [visa, '2029-06-30', '2029-07', 'el dia del corte pasa al siguiente'],
          [visa, '2029-07-01', '2029-07', 'el dia despues, igual que siempre'],
          [visa, '2029-07-31', '2029-08', 'un 31 con corte 30 es del siguiente'],
          [visa, '2029-02-28', '2029-03', 'en febrero el corte es el ultimo dia'],
          [visa, '2029-12-30', '2030-01', 'cruce de ano'],
          [visa, '2029-08-26', '2029-08', 'antes de un corte adelantado'],
          [visa, '2029-08-27', '2029-09', 'el dia de un corte adelantado'],
          [master, '2029-06-30', '2029-06', 'otra tarjeta del mismo banco: sin extracto que lo diga, no cambia'],
          [rappi, '2029-06-20', '2029-06', 'otro banco: el dia del corte es del mes que cierra'],
        ];
        const hechas = [];
        for (const [tj, fecha, ciclo, que] of casos) {
          const c = await comprar(tj, fecha);
          hechas.push(Object.assign({}, c, { esperado: ciclo }));
          chk('A ' + fecha, c.ciclo === ciclo, que + ': la compra del ' + fecha + ' queda en ' + c.ciclo + ' y deberia ir a ' + ciclo);
        }
        cifras.ciclos = hechas.map(h => h.fecha.slice(5) + '>' + h.ciclo.slice(5)).join(' ');

        // Lo de antes no se mueve, ni aunque su mes siga abierto; y lo movido a mano manda.
        const vieja = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?, '2026-11-30', 'R31 VIEJA', 7000, 'pendiente', '2026-11')").run(visa).lastInsertRowid;
        const mano = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, ciclo_manual) VALUES (?, '2029-06-30', 'R31 A MANO', 7000, 'pendiente', '2029-06', 1)").run(visa).lastInsertRowid;
        const mal = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?, '2029-06-30', 'R31 MAL PUESTA', 7000, 'pendiente', '2029-06')").run(visa).lastInsertRowid;
        require(path.join(raiz, 'backend', 'config', 'db', 'syncData.js')).syncData(db);
        const ciclo = id => db.prepare('SELECT ciclo FROM compras WHERE id=?').get(id).ciclo;
        chk('B viejas', ciclo(vieja) === '2026-11', 'al arrancar mueve una compra de noviembre de 2026 a ' + ciclo(vieja));
        chk('B a mano', ciclo(mano) === '2029-06', 'al arrancar pisa el mes que eligio el usuario: ' + ciclo(mano));
        chk('B corrige', ciclo(mal) === '2029-07', 'al arrancar no aplica la misma regla: ' + ciclo(mal));
        chk('B estables', hechas.every(h => ciclo(h.id) === h.esperado), 'al arrancar cambia de mes compras que ya estaban bien');

        // Un plan empieza a facturarse en el extracto de su compra, tambien al cambiarle la fecha.
        const plan = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?, 'R31 PLAN', 90000, 0.02, 3, '2029-06-12', '2029-06-30', 'activo')").run(visa).lastInsertRowid;
        const cp = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, diferida_id) VALUES (?, '2029-06-12', 'R31 PLAN', 90000, 'diferida', '2029-06', ?)").run(visa, plan).lastInsertRowid;
        const ed = await pedir(port, 'PUT', '/api/compras/' + cp, { tarjeta_id: visa, fecha: '2029-06-30', descripcion: 'R31 PLAN', valor_cop: 90000 });
        const primer = () => db.prepare('SELECT fecha_primer_corte f FROM diferidas WHERE id=?').get(plan).f;
        chk('C plan', ed.s === 200 && ciclo(cp) === '2029-07' && primer() === '2029-07-30', 'compra en ' + ciclo(cp) + ' y su plan arranca el ' + primer());
        db.prepare("UPDATE diferidas SET fecha_compra='2029-06-12', fecha_primer_corte='2029-06-30' WHERE id=?").run(plan);
        require(path.join(raiz, 'backend', 'config', 'db', 'syncData.js')).syncData(db);
        chk('C plan al arrancar', primer() === '2029-07-30', 'al arrancar el plan queda en ' + primer() + ' y su compra en ' + ciclo(cp));

        // La pantalla reparte igual que el backend, con lo que el backend le cuenta de cada tarjeta.
        const front = vm.runInNewContext(leer(path.join(raiz, 'public', 'js', 'ciclos.js')) + ';({ cicloDeFecha })');
        const cortes = require(path.join(raiz, 'backend', 'helpers', 'cortes.js'));
        const distintas = []; let comparadas = 0;
        for (const tj of [visa, master, rappi]) {
          const t = (await pedir(port, 'GET', '/api/tarjetas/' + tj)).j;
          if (tj === visa) chk('D aviso', t.corte_al_siguiente_desde === '2026-12-30', 'la tarjeta no dice desde cuando rige: ' + t.corte_al_siguiente_desde);
          else chk('D sin aviso ' + t.franquicia, t.corte_al_siguiente_desde === null, 'otra tarjeta trae la regla: ' + t.corte_al_siguiente_desde);
          for (let m = 1; m <= 12; m++) for (const d of [1, 19, 20, 21, 26, 27, 28, 29, 30, 31]) for (const y of [2026, 2029]) {
            const f = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
            if (new Date(f + 'T12:00:00').getDate() !== d) continue;
            comparadas++;
            const a = front.cicloDeFecha(t, f), b = cortes.cicloDeFecha(db, tj, f);
            if (a !== b) distintas.push(t.nombre + ' ' + f + ': pantalla ' + a + ', backend ' + b);
          }
        }
        cifras.fechas = comparadas;
        chk('D espejo', comparadas > 600 && !distintas.length, distintas.length + ' de ' + comparadas + ' fechas caen en meses distintos: ' + distintas.slice(0, 3).join(' | '));
      });
    } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
    return fin(20);
  },
};

module.exports = [R31];
