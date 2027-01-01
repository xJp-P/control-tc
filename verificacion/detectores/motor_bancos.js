'use strict';
// verificacion/detectores/motor_bancos.js — R31 a R34: el calendario y el interes de cada banco, contra lo que imprimen sus extractos.

const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { resultado, leer, pedir, conApp } = require('../lib');
const { sembrarTarjeta, sembrarDiferida } = require('./bancolombia');
const { disenoNuevo, analizarCon } = require('./rappicard').ayudas;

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

// Lo que no esta en la BD del usuario se fija aqui: la fecha de hoy y la tasa que "publico" el banco cada mes.
const congelar = (raiz, hoy) => { const d = require(path.join(raiz, 'backend', 'helpers', 'dates.js')); d.hoyLocal = () => hoy; d.cicloActualStr = () => hoy.slice(0, 7); };
// Lo mismo con una fecha distinta de la que congela la suite: hay modulos que se quedan con la funcion al cargarse, asi
// que se cargan aparte y al final vuelven los que habia (si no, los detectores siguientes correrian en otra fecha).
const conFecha = async (raiz, hoy, fn) => {
  const base = fs.realpathSync.native(path.join(raiz, 'backend')).toLowerCase() + path.sep;
  const suyos = () => Object.keys(require.cache).filter(k => k.toLowerCase().startsWith(base)), antes = suyos().map(k => [k, require.cache[k]]);
  const soltar = () => suyos().forEach(k => { delete require.cache[k]; });
  soltar(); congelar(raiz, hoy);
  try { await fn(); } finally { soltar(); antes.forEach(([k, m]) => { require.cache[k] = m; }); }
};
const publicar = (db, nombre, mes, pct, dia) => db.prepare('INSERT INTO historial (accion, descripcion, detalles, fecha) VALUES (?,?,?,?)')
  .run('actualizar', 'Tasas actualizadas desde la web: ' + nombre, 'Compras MV: ' + pct + '% | Avances MV: ' + pct + '%', mes + '-' + (dia || '03') + ' 08:00:00');
const pagado = (db, tj, ciclo, corte, dia) => db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado, fecha_pagado) VALUES (?,?,?,?,1,1,'pagado',1,?)").run(tj, ciclo, corte, dia, dia);
const limite = (db, tj, ciclo, dia) => db.prepare('INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?,?,?)').run(tj, ciclo, dia);
const pesos = (n) => Math.round(Number(n) * 100) / 100;
const igual = (a, b) => Math.abs(Number(a) - b) < 0.011;

// ─── R32: el interes de la Visa de Bancolombia, plan por plan ────────────────────────────────────
// POR QUE EXISTE: las reglas salieron de cuadrar diez extractos seguidos y el banco imprime el interes como UNA
// sola linea: si una se pierde, nada se ve raro, solo que el pago minimo vuelve a salir corrido unos miles de
// pesos. Cada cifra de aqui esta hecha a mano sobre planes de 300.000 al 2%. Van con su par: otra tarjeta del
// mismo banco, y los meses de antes, que ya se pagaron con la cuenta vieja y no pueden moverse.
const R32 = {
  id: 'R32',
  nombre: 'Visa Bancolombia: la menor de las dos tasas, el dia de la compra cuenta y el del pago no, desde diciembre de 2026',
  defecto: 'la tasa vuelve a ser siempre la de origen, aunque la publicada haya bajado',
  mutar(raiz) { cambiar(raiz, 'backend/helpers/reglasInteres.js', 'return vigente > 0 ? Math.min(propia, vigente) : propia;', 'return propia;'); },
  async medir(raiz) {
    const { chk, cifras, notas, fin } = arnes();
    try {
      congelar(raiz, '2026-08-01');
      await conApp(raiz, 'R32', async (port, db) => {
        const A = require(path.join(raiz, 'backend', 'engine', 'amortizacion.js')), B = require(path.join(raiz, 'backend', 'helpers', 'banco.js'));
        const { calcExtracto } = require(path.join(raiz, 'backend', 'engine', 'extracto.js'));
        const visa = sembrarTarjeta(raiz, db, 'R32 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const master = sembrarTarjeta(raiz, db, 'R32 MASTER', 'Bancolombia', 'Mastercard', 1, 0.02);
        ['R32 VISA', 'R32 MASTER'].forEach(n => { publicar(db, n, '2026-11', '1.5'); publicar(db, n, '2029-02', '1.8'); publicar(db, n, '2029-03', '2.5'); });
        const plan = (tj, compra, corte, n) => sembrarDiferida(db, tj, 'R32 PLAN ' + compra, 300000, 0.02, n || 3, compra, corte);
        const tabla = id => { const d = db.prepare('SELECT * FROM diferidas WHERE id=?').get(id);
          return A.calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, null, B.nuOptsDif(db, d)).tabla; };
        for (const tj of [visa, master]) { pagado(db, tj, '2029-01', '2029-01-30', '2029-02-11'); limite(db, tj, '2029-02', '2029-03-20'); limite(db, tj, '2029-03', '2029-04-16'); limite(db, tj, '2026-10', '2026-11-15'); limite(db, tj, '2026-11', '2026-12-15'); }

        // [1] Comprado el 15-ene, corte 30-ene. Febrero publica 1,8 (menos que el 2 de origen) y marzo 2,5 (mas).
        const t = tabla(plan(visa, '2029-01-15', '2029-01-30'));
        // Febrero: 200.000 x 1,8% x 29/30 + cuota de enero 100.000 x 1,8% x 11/30 (pagada el 11-feb, a 12 dias) + lo aplazado 300.000 x 2% x 16/30.
        cifras.febrero = t[1].interesTotal; cifras.marzo = t[2].interesTotal;
        chk('1 periodo', igual(t[1].interesPeriodo - t[1].interesCuotaFacturada, 3480), 'febrero cobra ' + pesos(t[1].interesPeriodo - t[1].interesCuotaFacturada) + ' por el saldo y deberia ser 3.480 (a la tasa publicada, que bajo)');
        chk('1 cuota facturada', igual(t[1].interesCuotaFacturada, 660), 'la cuota de enero cuesta ' + t[1].interesCuotaFacturada + ' hasta su pago y deberia ser 660 (11 dias: el del pago no cuenta)');
        chk('1 aplazado', igual(t[1].interesTotal - t[1].interesPeriodo, 3200), 'el interes de la cuota 1 llega como ' + pesos(t[1].interesTotal - t[1].interesPeriodo) + ' y deberia ser 3.200 (16 dias contando el de la compra, a la tasa de origen)');
        // Marzo: la publicada sube a 2,5 y el plan no pasa de su 2. 100.000 x 2% x 30/30 + 100.000 x 2% x 19/30.
        chk('1 nunca sobre la de origen', igual(t[2].interesTotal, 3266.67), 'marzo cobra ' + t[2].interesTotal + ' y deberia ser 3.266,67');
        // Abril: la ultima cuota sigue hasta el 16-abr. 100.000 x 2% x 16/30.
        const abril = calcExtracto(db, visa, '2029-04', false);
        chk('1 ultima cuota', igual(abril.interesCuotasFinales, 1066.67), 'abril cobra ' + abril.interesCuotasFinales + ' por la ultima cuota y deberia ser 1.066,67');

        // [2] Un avance cobra desde el primer extracto, tambien contando el dia en que salio el dinero.
        const av = A.calcularAmortizacionAvance(120000, 0.02, 12, '2029-01-20', 30, null, 0, B.avanceOpts(db, visa)).tabla;
        cifras.avance = av[0].interes + ' ' + av[1].interes;
        chk('2 avance', igual(av[0].interes, 880) && igual(av[1].interes, 1980), 'el avance cobra ' + av[0].interes + ' y ' + av[1].interes + '; deberian ser 880 (11 dias) y 1.980 (110.000 por 29 dias y 10.000 por 11, al 1,8%)');

        // [2b] Febrero corta el 28 y marzo el 30: el plan que nace en febrero no se queda cortando el 28.
        const f = tabla(plan(visa, '2029-02-10', '2029-02-28')), af = A.calcularAmortizacionAvance(120000, 0.02, 12, '2029-02-10', 30, null, 0, B.avanceOpts(db, visa)).tabla;
        cifras.desdeFebrero = f.map(q => q.fechaCorte.slice(5)).join(' ') + ' / ' + af[1].fechaCorte.slice(5) + ' ' + af[2].fechaCorte.slice(5);
        chk('2 nacido en febrero', cifras.desdeFebrero === '02-28 03-30 04-30 / 03-30 04-30' && f[1].dias === 30 && af[1].dias === 30 && f[2].dias === 31, cifras.desdeFebrero + ', marzo con ' + f[1].dias + ' y ' + af[1].dias + ' dias');

        // [3] Otra tarjeta del mismo banco: la cuenta de siempre.
        const m = tabla(plan(master, '2029-01-15', '2029-01-30'));
        chk('3 otra tarjeta', igual(m[1].interesTotal, 7666.67), 'la Mastercard cobra ' + m[1].interesTotal + ' y deberia seguir en 7.666,67 (no hay extracto suyo que diga otra cosa)');

        // [4] Hacia atras no. El mismo plan, a caballo: noviembre de 2026 con la cuenta vieja (y sin la tasa publicada, 1,5) y diciembre con la nueva.
        const v = tabla(plan(visa, '2026-10-15', '2026-10-30'));
        cifras.noviembre = v[1].interesTotal; cifras.diciembre = v[2].interesTotal;
        chk('4 noviembre', igual(v[1].interesTotal, 8200), 'noviembre de 2026 ya se pago con 8.200 y ahora dice ' + v[1].interesTotal);
        chk('4 diciembre', igual(v[2].interesTotal, 2933.33), 'diciembre de 2026 cobra ' + v[2].interesTotal + ' y deberia ser 2.933,33 (30 dias de 100.000 y 14 de la cuota de noviembre)');

        // [5] De un mes sin tasa guardada: si ya paso manda la del plan; si no ha llegado, se proyecta con la de hoy.
        const r = require(path.join(raiz, 'backend', 'helpers', 'reglasInteres.js')).reglasInteresDe(db, visa);
        chk('5 sin lectura', r.tasaEn('2026-07', 0.03) === 0.03 && r.tasaEn('2026-08', 0.03) === 0.02 && r.tasaEn('2031-01', 0.03) === 0.02, 'julio ' + r.tasaEn('2026-07', 0.03) + ', agosto ' + r.tasaEn('2026-08', 0.03) + ', 2031 ' + r.tasaEn('2031-01', 0.03));
        publicar(db, 'R32 VISA', '2029-02', '1.7', '20');
        chk('5 la ultima lectura', igual(tabla(db.prepare("SELECT id FROM diferidas WHERE tarjeta_id=? AND fecha_compra='2029-01-15'").get(visa).id)[1].interesCuotaFacturada, 623.33), 'una lectura nueva del mes no cambia la cuenta');

        // [6] La hija de una reprogramacion no es una compra: su primer dia ya lo cobro el plan anterior.
        const h = plan(visa, '2029-01-30', '2029-02-28');
        db.prepare('UPDATE diferidas SET sin_gracia_cuota1=1, reprog_total=4 WHERE id=?').run(h);
        chk('6 hija', igual(tabla(h)[0].interesTotal, 4930), 'la primera cuota del plan reprogramado cobra ' + tabla(h)[0].interesTotal + ' y deberia ser 4.930 (29 dias al 1,7%)');

        // [7] Resumen y Pagos piden lo mismo, tambien el mes que solo cobra la ultima cuota de los planes.
        const ext = (await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + visa)).j || [];
        const filas = Array.isArray(ext) ? ext : (ext.extractos || []);
        for (const ciclo of ['2029-02', '2029-03', '2029-04']) {
          const e = filas.find(x => x.ciclo === ciclo), d = (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + visa + '&ciclo=' + ciclo)).j || {};
          cifras['m' + ciclo.slice(5)] = Math.round(d.pagoMinimoBruto);
          chk('7 ' + ciclo, !!e && d.pagoMinimoBruto > 0 && Math.abs(e.pago_minimo - d.pagoMinimoBruto) <= 1, 'Pagos dice ' + (e && e.pago_minimo) + ' y Resumen ' + d.pagoMinimoBruto);
        }
      });
    } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
    return fin(16);
  },
};

// ─── R33: las compras internacionales de una cuota ───────────────────────────────────────────────
// POR QUE EXISTE: el banco cobra ese interes en el extracto SIGUIENTE al de la compra, desde el dia de la compra
// hasta el del pago. La app lo sumaba en el mismo mes y solo hasta el corte. Seis sitios repetian la formula;
// ahora es una sola cuenta y este detector exige que todos digan lo mismo, al peso.
const R33 = {
  id: 'R33',
  nombre: 'Compras internacionales: su interes lo cobra el extracto siguiente, hasta el pago, igual en todas las pantallas',
  defecto: 'una compra ya pagada deja de generar el interes que el banco cobra al mes siguiente',
  mutar(raiz) { cambiar(raiz, 'backend/helpers/interesIntl.js', "(medido ? 'c.es_internacional = 1' :", "(medido ? \"c.es_internacional = 1 AND c.estado <> 'pagado'\" :"); },
  async medir(raiz) {
    const { chk, cifras, notas, fin } = arnes();
    try {
      congelar(raiz, '2026-08-01');
      await conApp(raiz, 'R33', async (port, db) => {
        const { calcExtracto } = require(path.join(raiz, 'backend', 'engine', 'extracto.js'));
        const visa = sembrarTarjeta(raiz, db, 'R33 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const master = sembrarTarjeta(raiz, db, 'R33 MASTER', 'Bancolombia', 'Mastercard', 1, 0.02);
        const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA R33', '#557777')").run().lastInsertRowid;
        publicar(db, 'R33 VISA', '2029-02', '1.8');
        pagado(db, visa, '2029-01', '2029-01-30', '2029-02-14');
        limite(db, visa, '2026-10', '2026-11-15'); limite(db, visa, '2026-11', '2026-12-15');
        const compra = (tj, fecha, x) => { const c = Object.assign({ tarjeta_id: tj, fecha, descripcion: 'R33 ' + fecha, valor_cop: 300000, estado: 'pendiente', ciclo: fecha.slice(0, 7), es_internacional: 1, tasa_intl: 0.02 }, x), k = Object.keys(c);
          return db.prepare('INSERT INTO compras (' + k.join(',') + ') VALUES (' + k.map(() => '?').join(',') + ')').run(...k.map(n => c[n])).lastInsertRowid; };
        compra(master, '2029-01-21');
        const interes = (tj, ciclo) => { const e = calcExtracto(db, tj, ciclo, false); return e ? e.interesesComprasIntl : 0; };

        // [1] 21-ene, corte 30-ene, pagada el 14-feb: 300.000 x 2% x 10/30 + 300.000 x 1,8% x 14/30 = 2.000 + 2.520.
        const pag = { estado: 'pagado', monto_abonado: 300000 };
        const a = compra(visa, '2029-01-21', pag);
        compra(visa, '2029-01-21', Object.assign({ es_internacional: 0, tasa_intl: null }, pag));          // nacional
        compra(visa, '2029-01-21', Object.assign({ anulada: 1 }, pag));                                    // el banco nunca la cobro
        compra(visa, '2029-01-21', Object.assign({ monto_reversado: 200000 }, pag));           // le devolvieron 200.000: un tercio
        cifras.enero = interes(visa, '2029-01'); cifras.febrero = interes(visa, '2029-02');
        chk('1 no en su mes', cifras.enero === 0, 'enero cobra ' + cifras.enero + ' por compras de enero: eso va en febrero');
        chk('1 en el siguiente', cifras.febrero === 4520 + 1507, 'febrero cobra ' + cifras.febrero + ' y deberia ser 6.027 (4.520 de una compra ya pagada + 1.507 de la que devolvieron en parte; ni la nacional ni la anulada)');
        chk('1 una sola vez', interes(visa, '2029-03') === 0, 'marzo lo vuelve a cobrar: ' + interes(visa, '2029-03'));

        // [2] Hacia atras no: octubre de 2026 se queda en su mes. Las de noviembre: su deuda sigue siendo la de antes y diciembre las cobra con la cuenta nueva.
        compra(visa, '2026-10-21'); compra(visa, '2026-11-20');
        cifras.oct = interes(visa, '2026-10'); cifras.nov = interes(visa, '2026-11'); cifras.dic = interes(visa, '2026-12');
        chk('2 octubre', cifras.oct === 1800, 'octubre de 2026 cobraba 1.800 (9 dias) y dice ' + cifras.oct);
        chk('2 noviembre', cifras.nov === 2000, 'noviembre de 2026 cobraba 2.000 (10 dias) y dice ' + cifras.nov);
        chk('2 diciembre', cifras.dic === 5000, 'diciembre de 2026 deberia cobrar 5.000 por la de noviembre (11 dias y 14 hasta el pago) y dice ' + cifras.dic);

        // [3] Cada pantalla, el mismo peso: la tabla de compras, el panel, Pagos.
        const filaDe = async (id, ciclo) => ((await pedir(port, 'GET', '/api/compras?tarjeta_id=' + visa + '&ciclo=' + ciclo)).j || []).find(c => c.id === id) || {};
        const yaPagada = await filaDe(a, '2029-01');
        chk('3 compra pagada', yaPagada.interes_intl === 0 && yaPagada.interes_intl_ciclo === null, 'la fila de una compra pagada solo dice lo que se pago, y trae ' + yaPagada.interes_intl);
        const feb = (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + visa + '&ciclo=2029-02')).j || {};
        chk('3 panel', feb.interesesComprasIntl === 6027 && feb.interesesComprasIntlDe === '2029-01', 'el panel dice ' + feb.interesesComprasIntl + ' de ' + feb.interesesComprasIntlDe);
        const ext = ((await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + visa)).j || []).find(x => x.ciclo === '2029-02') || {};
        chk('3 pagos', ext.intereses_intl === 6027 && (ext.detalle_intl_anterior || []).reduce((s, d) => s + d.interes, 0) === 6027, 'Pagos dice ' + ext.intereses_intl + ' y su detalle ' + JSON.stringify((ext.detalle_intl_anterior || []).map(d => d.interes)));

        // Febrero no tiene ni una compra: solo existe en la lista por ese interes. Y un mes que no cobra nada no se inventa.
        const meses = ((await pedir(port, 'GET', '/api/extractos?tarjeta_id=' + master)).j || []).map(x => x.ciclo);
        cifras.meses_otra = meses.join(' ');
        chk('3 sin inventar meses', meses.indexOf('2029-02') === -1, 'otra tarjeta gana un mes vacio: ' + meses.join(' '));

        // [4] De otra persona: debe el valor y los dos tramos, en el mes de su compra. Lo propio se aparta con el mes que lo cobra.
        // Junio de 2029: 21-jun, corte 30-jun, limite 17-jul. 300.000 x 2% x 10/30 + 300.000 x 2% x 16/30 = 2.000 + 3.200.
        const ajena = compra(visa, '2029-06-21', { persona_id: P }), mia = compra(visa, '2029-06-21');
        const tope = async id => (await pedir(port, 'PUT', '/api/compras/' + id + '/bolsillo', { monto_bolsillo: 9999999, desde_terceros: true })).j || {};
        const ter = ((await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + visa)).j || []).find(c => c.id === ajena) || {};
        const jun = (await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + visa + '&ciclo=2029-06')).j || {};
        cifras.tercero = ter.interes_intl;
        const fm = await filaDe(mia, '2029-06');
        chk('3 compras', fm.interes_intl === 5200 && fm.interes_intl_ciclo === '2029-07', 'la tabla dice ' + fm.interes_intl + ' en ' + fm.interes_intl_ciclo + ' y deberia ser 5.200 en julio');
        chk('4 terceros', ter.interes_intl === 5200, 'Terceros le suma ' + ter.interes_intl + ' y deberia ser 5.200');
        chk('4 me deben', jun.meDeben && jun.meDeben.total === 305200 && jun.meDebenCorte.total === 305200, 'me deben dice ' + JSON.stringify([jun.meDeben && jun.meDeben.total, jun.meDebenCorte && jun.meDebenCorte.total]) + ' y Terceros 305.200');
        await tope(ajena); await tope(mia);
        const bol = id => db.prepare('SELECT monto_bolsillo b, estado e FROM compras WHERE id=?').get(id);
        chk('4 reembolso', bol(ajena).b === 305200 && bol(ajena).e === 'bolsillo', 'el reembolso se topa en ' + JSON.stringify(bol(ajena)) + ' y deberia llegar a 305.200');
        chk('4 lo propio', bol(mia).b === 300000 && bol(mia).e === 'bolsillo', 'apartar una compra propia se topa en ' + JSON.stringify(bol(mia)) + ' y deberia ser su valor: el interes se aparta con el mes que lo cobra');
        chk('4 saldado', !((await pedir(port, 'GET', '/api/terceros?tarjeta_id=' + visa)).j || []).some(c => c.id === ajena && c.valor_pendiente > 0) && ((await pedir(port, 'GET', '/api/dashboard?tarjeta_id=' + visa + '&ciclo=2029-06')).j.meDeben || {}).total === 0, 'con todo reembolsado sigue debiendo');

        // [5] La otra tarjeta del banco lleva los dolares en un extracto aparte: en pesos no cobra nada.
        compra(master, '2029-01-21', pag);
        chk('5 otra tarjeta', interes(master, '2029-01') === 0 && interes(master, '2029-02') === 0, 'la Mastercard cobra interes internacional en pesos');
      });
    } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
    return fin(16);
  },
};

// ─── R34: RappiCard, el corte de verdad, la fecha limite y el interes ────────────────────────────
// POR QUE EXISTE: la app contaba siempre de dia 20 a dia 20 y no cobraba la cuota del mes anterior hasta su pago: el
// pago minimo salia corrido entre unos pesos y mas de mil todos los meses. Y daba catorce dias para pagar cuando el
// banco ha llegado a dar diez. Cada cifra de aqui esta hecha a mano sobre un plan de 300.000 al 2%. Va con sus pares:
// otra tarjeta con el mismo dia de corte, y los meses de antes, que ya se pagaron y no pueden moverse.
const R34 = {
  id: 'R34',
  nombre: 'RappiCard: los dias de corte a corte, la cuota anterior hasta su pago y una fecha limite que no se pasa',
  defecto: 'los dias vuelven a contarse de un 20 al siguiente aunque el banco corte antes',
  mutar(raiz) { cambiar(raiz, 'backend/helpers/cortes.js', 'return dia === 5 ? addDays(teorico, -1) : dia === 6 ? addDays(teorico, -2) : teorico;', 'return teorico;'); },
  async medir(raiz) {
    const { chk, cifras, notas, fin } = arnes();
    try {
      await conFecha(raiz, '2029-04-20', () => conApp(raiz, 'R34', async (port, db) => {
        const A = require(path.join(raiz, 'backend', 'engine', 'amortizacion.js')), B = require(path.join(raiz, 'backend', 'helpers', 'banco.js'));
        const { calcExtracto } = require(path.join(raiz, 'backend', 'engine', 'extracto.js')), K = require(path.join(raiz, 'backend', 'helpers', 'cortes.js'));
        const tarjeta = (nombre, banco) => { const id = sembrarTarjeta(raiz, db, nombre, banco, 'Visa', null, 0.02); db.prepare('UPDATE tarjetas SET dia_corte=20, dia_pago=4 WHERE id=?').run(id); return id; };
        const T = tarjeta('R34 RAPPI', 'RappiCard'), O = tarjeta('R34 OTRA', 'Otro banco');
        publicar(db, 'R34 RAPPI', '2029-03', '2.5'); publicar(db, 'R34 RAPPI', '2029-04', '1.8'); publicar(db, 'R34 RAPPI', '2029-05', '2.5'); publicar(db, 'R34 RAPPI', '2029-06', '1.5'); publicar(db, 'R34 OTRA', '2029-04', '1.8');
        const ver = async (ruta) => (await pedir(port, 'GET', ruta)).j || {};
        const tj = id => db.prepare('SELECT * FROM tarjetas WHERE id=?').get(id);
        const plan = (t, compra, corte, monto, n) => sembrarDiferida(db, t, 'R34 PLAN ' + compra, monto || 300000, 0.02, n || 3, compra, corte);
        const tabla = id => { const d = db.prepare('SELECT * FROM diferidas WHERE id=?').get(id);
          return A.calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, null, B.nuOptsDif(db, d)).tabla; };

        // [1] El corte que se espera: viernes, el jueves; sabado, el jueves tambien; domingo y entre semana, el 20.
        const c = (t, m) => K.corteDelCiclo(db, tj(t), m).slice(8);
        cifras.cortes = ['2029-01', '2029-03', '2029-04', '2029-05'].map(m => c(T, m)).join(' ');
        chk('1 previstos', cifras.cortes === '18 20 19 20', 'sabado, martes, viernes y domingo cortan el ' + cifras.cortes + ' y deberian ser 18 20 19 20');
        chk('1 hacia atras no', c(T, '2026-11') === '20', 'noviembre de 2026 (viernes) ya se cerro con el 20 y ahora dice ' + c(T, '2026-11'));
        chk('1 otra tarjeta', c(O, '2029-04') === '20', 'otra tarjeta que corta el 20 pasa a cortar el ' + c(O, '2029-04'));

        // [2] Lo comprado despues de ese corte va al extracto siguiente, y la pantalla lo sabe antes de guardar.
        const comprar = async (t, fecha) => { const r = await pedir(port, 'POST', '/api/compras', { tarjeta_id: t, fecha, descripcion: 'R34 ' + fecha, valor_cop: 15000 }); return db.prepare('SELECT id, ciclo FROM compras WHERE id=?').get(r.j && r.j.id) || {}; };
        const borde = await comprar(T, '2029-04-20');
        chk('2 despues del corte', borde.ciclo === '2029-05' && (await comprar(T, '2029-04-19')).ciclo === '2029-04' && (await comprar(O, '2029-04-20')).ciclo === '2029-04', 'la del 20 de abril queda en ' + borde.ciclo);
        const detalle = await ver('/api/tarjetas/' + T);
        chk('2 la pantalla', detalle.cortes_custom && detalle.cortes_custom['2029-04'] === '2029-04-19' && !('2029-05' in detalle.cortes_custom) && detalle.ciclo_vigente === '2029-05', JSON.stringify([detalle.ciclo_vigente, detalle.cortes_custom]).slice(0, 200));

        // [3] El interes, mes a mes. Comprado el 10-mar; marzo se pago el 27-mar; abril sigue sin pagar. La publicada: 2,5 en marzo, 1,8 en abril, 2,5 en mayo.
        pagado(db, T, '2029-03', '2029-03-20', '2029-03-27');
        const p = plan(T, '2029-03-10', '2029-03-20'), t = tabla(p), suelto = f => f.interesPeriodo - f.interesCuotaFacturada;
        cifras.meses = t.map(f => pesos(f.interesTotal)).join(' ');
        chk('3 marzo', igual(t[0].interesTotal, 2200), 'marzo cobra ' + t[0].interesTotal + ' y deberia ser 2.200 (11 dias contando el de la compra)');
        chk('3 abril', igual(suelto(t[1]), 3600), 'abril cobra ' + pesos(suelto(t[1])) + ' por el saldo y deberia ser 3.600 (30 dias, del 20-mar al 19-abr, al 1,8%)');
        chk('3 cuota de marzo', igual(t[1].interesCuotaFacturada, 466.67), 'la cuota de marzo cuesta ' + t[1].interesCuotaFacturada + ' hasta su pago y deberia ser 466,67 (7 dias con el del pago, a la tasa de marzo)');
        chk('3 mayo', igual(suelto(t[2]), 2066.67), 'mayo cobra ' + pesos(suelto(t[2])) + ' y deberia ser 2.066,67 (31 dias desde el 19-abr; la publicada subio y el plan no pasa de su 2)');
        chk('3 cuota de abril', igual(t[2].interesCuotaFacturada, 600), 'la cuota de abril, sin pagar, cuesta ' + t[2].interesCuotaFacturada + ' y deberia ser 600 (10 dias, hasta la fecha limite, al 1,8% de abril)');
        chk('3 ultima cuota', igual(calcExtracto(db, T, '2029-06', false).interesCuotasFinales, 666.67), 'junio cobra ' + calcExtracto(db, T, '2029-06', false).interesCuotasFinales + ' por la cuota de mayo y deberia ser 666,67');
        // De otra persona, ese ultimo cargo lleva la fecha del corte de verdad (el plan termina en junio y julio de 2029 corta un viernes).
        const pj = plan(T, '2029-04-25', '2029-05-20', 200000, 2), q = db.prepare('SELECT * FROM diferidas WHERE id=?').get(pj);
        const cargo = require(path.join(raiz, 'backend', 'helpers', 'deudaTercero.js')).interesFinalTercero(db, q, tabla(pj)) || {};
        chk('3 el ultimo cargo', cargo.fecha_corte === '2029-07-19' && cargo.total > 0, 'el cargo final cae el ' + cargo.fecha_corte + ' y deberia ser el 19 de julio');
        db.prepare('DELETE FROM diferidas WHERE id=?').run(pj);
        // La que sigue de una reprogramacion cuenta desde el mismo corte, y arrastra la cuota que ya se facturo.
        const h = plan(T, '2029-03-20', '2029-04-20', 200000, 2);
        db.prepare('UPDATE diferidas SET sin_gracia_cuota1=1, reprog_total=3, capital_facturado_previo=100000 WHERE id=?').run(h);
        chk('3 reprogramada', igual(tabla(h)[0].interesTotal, 4066.67) && igual(tabla(h)[1].interesTotal, 2666.67), 'el plan reprogramado cobra ' + tabla(h).map(f => f.interesTotal).join(' y ') + ' y deberian ser 4.066,67 y 2.666,67, como el original');
        db.prepare('DELETE FROM diferidas WHERE id=?').run(h);
        const o = tabla(plan(O, '2029-03-10', '2029-03-20'));
        chk('3 otra tarjeta', igual(o[1].interesTotal, 4133.33), 'otra tarjeta cobra ' + o[1].interesTotal + ' en abril y deberia seguir en 4.133,33 (31 dias al 2%, sin mas)');

        // [4] Hacia atras no: noviembre de 2026 como se pago; diciembre ya con el corte que imprimio el extracto (19-nov) y la cuota hasta su pago.
        db.prepare("INSERT INTO cortes_custom (tarjeta_id, ciclo, fecha_corte) VALUES (?, '2026-11', '2026-11-19')").run(T);
        pagado(db, T, '2026-11', '2026-11-19', '2026-11-27');
        const v = tabla(plan(T, '2026-10-10', '2026-10-20'));
        cifras.caballo = v.map(f => pesos(f.interesTotal)).join(' ');
        chk('4 noviembre', igual(v[1].interesTotal, 4133.33), 'noviembre de 2026 ya se pago con 4.133,33 y ahora dice ' + v[1].interesTotal);
        chk('4 diciembre', igual(v[2].interesTotal, 2600), 'diciembre de 2026 cobra ' + v[2].interesTotal + ' y deberia ser 2.600 (31 dias de 100.000 y 8 de la cuota de noviembre)');

        // [5] La fecha limite: diez dias, dicho como estimacion, hasta que se fija la del extracto. La fila guardada con la cuenta vieja no manda.
        db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado) VALUES (?, '2029-04', '2029-04-20', '2029-05-04', 1, 1, 'pendiente')").run(T);
        const limites = async (t, ciclo) => { const d = await ver('/api/dashboard?tarjeta_id=' + t + '&ciclo=' + ciclo), e = (await ver('/api/extractos?tarjeta_id=' + t)).find(x => x.ciclo === ciclo) || {}, q = (d.extractosVencidos || []).find(x => x.ciclo === ciclo) || {};
          return [d.fechaPago.fecha, d.fechaPago.esEstimada, e.fecha_corte, e.fecha_pago, e.es_fecha_pago_estimada, q.fechaPago, q.esFechaEstimada].join(' '); };
        const abril = await limites(T, '2029-04');
        cifras.limite = abril;
        chk('5 estimada en las tres', abril === '2029-04-29 true 2029-04-19 2029-04-29 true 2029-04-29 true', 'Resumen, Pagos e Inicio dicen ' + abril);
        limite(db, T, '2029-04', '2029-05-02');
        const fijada = await limites(T, '2029-04');
        chk('5 la del extracto manda', fijada === '2029-05-02 false 2029-04-19 2029-05-02 false 2029-05-02 false', 'con la fecha del extracto dicen ' + fijada);
        const F = require(path.join(raiz, 'backend', 'helpers', 'fechaPago.js'));
        chk('5 hacia atras no', F.fechaPagoProyectada(tj(T), '2026-11', '2026-11-19') === '2026-12-03' && !F.fechaPagoEstimada(tj(T), '2026-11') && !F.fechaPagoEstimada(tj(O), '2029-04'), 'un mes viejo, u otra tarjeta, cambia de fecha limite');
        const ui = (f, re) => re.test(leer(path.join(raiz, 'public', 'js', f)));
        chk('5 se ve', ui('resumen.js', /fp\.esEstimada && e\('span'.{0,60}FECHA_ESTIMADA.{0,12}'Estimada'/) && ui('pagos.js', /es_fecha_pago_estimada\) lineas\.push/) && ui('dashboard.js', /esFechaEstimada \? ' · estimada'/), 'alguna pantalla no avisa que la fecha es una estimacion');

        // [6] Si el banco corta el dia de siempre y la app esperaba antes, se fija ese corte y todo vuelve a su sitio.
        const papel = (corte) => disenoNuevo({ extra: ['2029-04-20 TIENDA DEL BORDE $15.000,00 $15.000,00 1 de 1 $0,00 0,00% M.V. $0,00', '0,00% E.A.'] }).replace('20 feb 2029', '21 mar 2029').replace('02 abr 2029 20 mar 2029', '02 may 2029 ' + corte + ' abr 2029');
        db.prepare("UPDATE compras SET descripcion='TIENDA DEL BORDE' WHERE id=?").run(borde.id);
        const ia = async (corte) => { const r = (await analizarCon(raiz, db, T, papel(corte), null, '2029-04')).r, d = r.discrepancias.find(x => x.tipo === 'corte_desfasado') || { accion_sugerida: {} }; return { d, mover: r.discrepancias.filter(x => x.tipo === 'mover_ciclo').length }; };
        const k = await ia('20'), lejos = await ia('21');
        chk('6 se puede fijar', k.d.sentido === 'inverso' && k.d.accion_sugerida.operacion === 'fecha_corte_movida' && k.d.impacto_pago_minimo === -15000 && k.mover === 0, JSON.stringify([k.d.sentido, k.d.accion_sugerida.operacion, k.d.impacto_pago_minimo, k.mover]));
        chk('6 mas alla del dia de siempre no', lejos.d.sentido === 'inverso' && lejos.d.accion_sugerida.operacion === 'ninguna' && lejos.mover === 1, JSON.stringify([lejos.d.sentido, lejos.d.accion_sugerida.operacion, lejos.mover]));
        await pedir(port, 'POST', '/api/compras/aplicar-corte-ciclo', k.d.accion_sugerida.parametros);
        chk('6 aplicado', db.prepare('SELECT ciclo FROM compras WHERE id=?').get(borde.id).ciclo === '2029-04' && igual(suelto(tabla(p)[1]), 3720), 'la compra queda en ' + db.prepare('SELECT ciclo FROM compras WHERE id=?').get(borde.id).ciclo + ' y abril cobra ' + pesos(suelto(tabla(p)[1])) + ' (31 dias: 3.720)');
      }));
    } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
    return fin(23);
  },
};

module.exports = [R31, R32, R33, R34];
module.exports.ayudas = { arnes, cambiar, conFecha };      // las comparte reprogramadas.js
