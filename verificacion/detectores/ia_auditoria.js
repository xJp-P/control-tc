'use strict';
// verificacion/detectores/ia_auditoria.js — R16, R17 y R18
//
// POR QUE EXISTEN (v7.1.0): la auditoria de la conciliacion de nov-2026 encontro tres cosas que el
// Asistente IA no vio y que el extracto dejaba a la vista:
//   R16 — el dia del pago el banco cobro un debito automatico y lo REVERSO ese mismo dia. La IA sumo
//         los dos abonos, cuadro con el pago que la app tenia registrado (inflado justo en lo reversado)
//         y dijo "coincide".
//   R17 — el banco devolvio PARTE de una compra (credito menor que el cargo, con la misma autorizacion)
//         y la linea se perdio en silencio: el cruce de reversos solo conocia el monto exacto.
//   R18 — el excedente de un pago se fue como abono a capital a una compra a cuotas: el saldo pendiente
//         de ese plan en el extracto bajo en lo abonado, y nadie comparaba saldos de planes.
// Cada uno siembra su escenario (datos inventados) en una COPIA de la BD y mide los detectores
// deterministas del backend y su huella en POST /api/ia/analizar (proveedor mock, sin red).

const path = require('path');
const fs = require('fs');
const { resultado, leer, pedir, conApp } = require('../lib');
const { sembrarTarjeta, sembrarDiferida } = require('./bancolombia');

const detectores = raiz => require(path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js'));
const pesos = n => Math.round(n).toLocaleString('es-CO') + ',00';
const casi = (a, b, tol) => Math.abs(Number(a) - Number(b)) <= (tol == null ? 0.5 : tol);

function medidor(piso) {
  const notas = [];
  let total = 0, ok = 0;
  const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
  const cerrar = (cifras) => {
    cifras.asertos = total;
    if (total < piso) notas.push('FALLO: solo se ejecutaron ' + total + ' asertos de ' + piso + ' -> el detector se quedo corto');
    return resultado(ok === total && total >= piso, cifras, notas);
  };
  return { chk, cerrar };
}

// Analiza un ciclo por la ruta real con el proveedor mock y devuelve el `resultado` del handler.
async function analizar(port, tj, ciclo, texto) {
  const rm = await pedir(port, 'GET', '/api/ia/movimientos?tarjeta_id=' + tj + '&ciclo=' + ciclo, null, 20000);
  if (rm.s !== 200 || !rm.j) return { error: 'GET /movimientos -> ' + rm.s };
  const r = await pedir(port, 'POST', '/api/ia/analizar', { provider: 'mock', movimientos: rm.j, texto_redactado: texto }, 30000);
  return (r.j && r.j.resultado) || { error: 'POST /analizar -> ' + r.s + ' ' + String(r.b).slice(0, 120) };
}

// ─── R16 ────────────────────────────────────────────────────────────────────────────────────────
// Dia 17: abono de 600.000 + debito automatico de 300.000 que el banco reversa ese mismo dia. Dos dias
// antes, otro abono de 250.000: es la trampa de la ventana (no es del dia y no se puede sumar).
const R16_REVERSO = 300000, R16_EFECTIVO = 600000, R16_PREVIO = 250000;
const textoR16 = (efectivo, conReversion) => [
  '701001 17/04/2029 ABONO DEBITO AUTOMATICO $ -' + pesos(R16_REVERSO) + ' $ -' + pesos(R16_REVERSO) + ' $ 0,00',
  '701002 17/04/2029 ABONO SUCURSAL VIRTUAL $ -' + pesos(efectivo) + ' $ -' + pesos(efectivo) + ' $ 0,00',
  conReversion ? '000000 17/04/2029 REVERSION DE ABONO $ ' + pesos(R16_REVERSO) + ' 1/12 $ 25.000,00 0,0000 % 00,0000 % $ 275.000,00' : '',
].filter(Boolean).join('\n');

const R16 = {
  id: 'R16',
  nombre: 'IA: un abono que el banco reverso el mismo dia no cuenta como pago',
  async medir(raiz) {
    const { chk, cerrar } = medidor(12);
    const cifras = {};
    try {
      await conApp(raiz, 'R16', async (port, db) => {
        const D = detectores(raiz);
        const pago = db.prepare("INSERT INTO pagos (tarjeta_id, fecha, monto, tipo, ciclo, moneda) VALUES (?,?,?, 'abono_extracto', '2029-03', 'COP')");
        // Tarjeta A: la app registro el pago del dia CON el debito reversado (el error de noviembre).
        const A = sembrarTarjeta(raiz, db, 'R16 PAGO INFLADO', 'Bancolombia', 'Visa', 1, 0.02);
        const inflado = pago.run(A, '2029-04-17', R16_EFECTIVO + R16_REVERSO).lastInsertRowid;
        pago.run(A, '2029-04-15', R16_PREVIO);
        // Tarjeta B: la app tiene el pago efectivo, bien.
        const B = sembrarTarjeta(raiz, db, 'R16 PAGO BIEN', 'Bancolombia', 'Visa', 1, 0.02);
        pago.run(B, '2029-04-17', R16_EFECTIVO);
        pago.run(B, '2029-04-15', R16_PREVIO);
        const texto = textoR16(R16_EFECTIVO, true) + '\n701003 15/04/2029 ABONO SUCURSAL VIRTUAL $ -' + pesos(R16_PREVIO) + ' $ -' + pesos(R16_PREVIO) + ' $ 0,00';

        // [1] El par abono/reversion y lo efectivo del dia (sin el abono de dos dias antes).
        const rA = D.detectarAbonosReversados(db, texto, A);
        const par = rA.pares[0] || {};
        cifras.par = par.monto + ' efectivo ' + par.efectivo_dia;
        chk('1 empareja el debito con su reversion', rA.pares.length === 1 && casi(par.monto, R16_REVERSO) && par.fecha === '2029-04-17', JSON.stringify(rA.pares));
        chk('1 lo efectivo del dia no suma el abono de otro dia', casi(par.efectivo_dia, R16_EFECTIVO), 'efectivo del dia ' + par.efectivo_dia + ' (esperado ' + R16_EFECTIVO + ')');
        // [2] La app registro lo reversado: se avisa, con el pago que hay que corregir.
        const dA = rA.discrepancias[0] || {};
        chk('2 avisa que el pago de la app incluye lo reversado', rA.discrepancias.length === 1 && dA.tipo === 'abono_reversado'
          && casi(dA.valor_app, R16_EFECTIVO + R16_REVERSO) && casi(dA.valor_extracto, R16_EFECTIVO), JSON.stringify(rA.discrepancias).slice(0, 300));
        chk('2 apunta al pago inflado y no a otro', JSON.stringify(dA.pago_ids) === JSON.stringify([inflado]) && dA.severidad === 'alta', 'pago_ids ' + JSON.stringify(dA.pago_ids) + ' severidad ' + dA.severidad);
        // [3] Con el pago bien registrado no hay nada que avisar (el par se sigue viendo).
        const rB = D.detectarAbonosReversados(db, texto, B);
        chk('3 un pago bien registrado no se marca', rB.pares.length === 1 && rB.discrepancias.length === 0, 'pares ' + rB.pares.length + ', discrepancias ' + rB.discrepancias.length);
        // [4] Lo que la IA diga que "coincide" sumando lo reversado deja de coincidir; lo demas no se toca.
        const resu = { pagos_detectados: [
          { fecha: '2029-04-17', monto: R16_EFECTIVO + R16_REVERSO, coincide_con_pago_app: true },
          { fecha: '2029-04-17', monto: R16_EFECTIVO, coincide_con_pago_app: true },
          { fecha: '2029-04-15', monto: R16_PREVIO, coincide_con_pago_app: true }] };
        const marcados = D.marcarPagosReversados(resu, rA.pares);
        const [p0, p1, p2] = resu.pagos_detectados;
        chk('4 la suma con lo reversado deja de coincidir', marcados === 1 && p0.coincide_con_pago_app === false && p0.reversado === true && p0.monto_efectivo === R16_EFECTIVO,
          JSON.stringify(p0));
        chk('4 los pagos de verdad siguen coincidiendo', p1.coincide_con_pago_app === true && !p1.reversado && p2.coincide_con_pago_app === true && !p2.reversado, JSON.stringify([p1, p2]));

        // [5] Pagos omitidos: el abono reversado no entra en la suma de abonos fraccionados. Escenario con el
        //     mes anterior SIN pago en la app y un minimo que solo se alcanza sumando lo reversado.
        const C = sembrarTarjeta(raiz, db, 'R16 MES IMPAGO', 'Bancolombia', 'Visa', 1, 0.02);
        db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?, '2029-03-10', 'R16 COMPRA', 900000, 'pendiente', '2029-03')").run(C);
        const { calcExtracto } = require(path.join(raiz, 'backend', 'engine', 'extracto.js'));
        const minimo = Math.round(calcExtracto(db, C, '2029-03', false).pagoMinimo);
        cifras.minimo = minimo;
        const sinRev = D.detectarPagosOmitidos(db, textoR16(minimo - R16_REVERSO, false), C, '2029-04');
        const conRev = D.detectarPagosOmitidos(db, textoR16(minimo - R16_REVERSO, true), C, '2029-04');
        chk('5 (control) sin reversion la suma de los dos abonos salda el minimo', sinRev.length === 1 && casi((sinRev[0].pago || {}).monto, minimo, 2),
          'sin la linea de reversion: ' + JSON.stringify(sinRev).slice(0, 200));
        chk('5 con la reversion ya no propone registrar un pago inflado', conRev.length === 0, 'propuso: ' + JSON.stringify(conRev).slice(0, 200));

        // [6] La ruta real: la huella del bloque y la discrepancia en la respuesta.
        const R = await analizar(port, A, '2029-04', texto);
        cifras.ruta = R.error || ('pares ' + (R.abonos_reversados || []).length);
        chk('6 POST /analizar expone los abonos reversados', !R.error && Array.isArray(R.abonos_reversados) && R.abonos_reversados.length === 1, R.error || JSON.stringify(R.abonos_reversados));
        chk('6 y la discrepancia del pago inflado', !R.error && (R.discrepancias || []).some(d => d.tipo === 'abono_reversado' && casi(d.valor_app, R16_EFECTIVO + R16_REVERSO)),
          'tipos ' + JSON.stringify((R.discrepancias || []).map(d => d.tipo)));
        // [7] Un abono sin reversion no se toca: ni par ni aviso.
        const rN = D.detectarAbonosReversados(db, textoR16(R16_EFECTIVO, false), A);
        chk('7 sin linea de reversion no hay par', rN.pares.length === 0 && rN.discrepancias.length === 0, JSON.stringify(rN).slice(0, 200));
      });
    } catch (e) { cifras.excepcion = e.message; return resultado(false, cifras, ['FALLO ejecutando el escenario: ' + e.message]); }
    return cerrar(cifras);
  },
  defecto: 'el emparejamiento abono/reversion deja de reconocer el par (el debito reversado vuelve a contar como pago)',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js');
    const src = leer(p);
    const aguja = 'if (dif > 1) return;';
    if (src.split(aguja).length !== 2) throw new Error('no se encontro (una sola vez) la tolerancia del par abono/reversion');
    fs.writeFileSync(p, src.replace(aguja, 'if (dif >= 0) return;'), 'utf8');
  },
};

// ─── R17 ────────────────────────────────────────────────────────────────────────────────────────
const textoR17 = [
  '123456 30/04/2029 PASARELA*TIENDA R17 $ -241.000,00 $ -241.000,00 $ 0,00',
  '123456 30/04/2029 PASARELA*TIENDA R17 $ 268.000,00 1/1 $ 268.000,00 0,0000 % 00,0000 % $ 0,00',
  '222222 12/04/2029 COMERCIO EXACTO R17 $ -51.300,00 $ -51.300,00 $ 0,00',
  '333333 20/04/2029 LIBRERIA CENTRAL R17 $ -20.000,00 $ -20.000,00 $ 0,00',
  '444444 21/04/2029 FERRETERIA NORTE R17 $ -30.000,00 $ -30.000,00 $ 0,00',
  '555555 10/04/2029 ZAPATERIA R17 $ -20.000,00 $ -20.000,00 $ 0,00',
  '666666 22/04/2029 AJUSTE BANCARIO R17 $ -12.345,00 $ -12.345,00 $ 0,00',
].join('\n');

const R17 = {
  id: 'R17',
  nombre: 'IA: un reverso PARCIAL se reconoce y un credito sin compra se reporta',
  async medir(raiz) {
    const { chk, cerrar } = medidor(13);
    const cifras = {};
    try {
      await conApp(raiz, 'R17', async (port, db) => {
        const D = detectores(raiz);
        const T = sembrarTarjeta(raiz, db, 'R17 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const ins = db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?,?,?,?, 'pendiente', '2029-04')");
        const cParcial = ins.run(T, '2029-04-04', 'PASARELA*TIENDA R17', 268000).lastInsertRowid;
        const cExacta = ins.run(T, '2029-04-05', 'COMERCIO EXACTO R17', 51300).lastInsertRowid;
        const cNombre = ins.run(T, '2029-04-06', 'LIBRERIA CENTRAL R17', 120000).lastInsertRowid;
        ins.run(T, '2029-04-07', 'FERRETERIA NORTE R17', 80000);
        ins.run(T, '2029-04-08', 'FERRETERIA NORTE R17', 95000);
        ins.run(T, '2029-04-25', 'ZAPATERIA R17', 70000);          // POSTERIOR a su credito: no puede ser su reverso

        const out = D.detectarReversos(db, textoR17, T);
        const de = concepto => out.find(x => (x.reverso && x.reverso.concepto_extracto === concepto) || (x.descripcion || '').indexOf('"' + concepto + '"') !== -1) || {};
        cifras.lineas = out.length + ' (' + out.map(x => x.tipo === 'reverso_detectado' ? (x.reverso.parcial ? 'P' : 'T') : 'S').join('') + ')';
        // [1] Ninguna linea negativa de comercio se pierde en silencio.
        chk('1 cada credito de comercio queda reportado', out.length === 6, out.length + ' de 6: ' + out.map(x => x.tipo).join(', '));
        // [2] El parcial con la misma autorizacion que su cargo.
        const p = de('PASARELA*TIENDA R17'), pr = p.reverso || {};
        chk('2 reconoce el reverso parcial', p.tipo === 'reverso_detectado' && p.compra_id === cParcial && pr.parcial === true && pr.monto === 241000 && pr.queda === 27000, JSON.stringify(p).slice(0, 300));
        chk('2 con la misma autorizacion es alta y propone el reverso por lo devuelto', pr.misma_autorizacion === true && p.severidad === 'alta'
          && p.accion_sugerida && p.accion_sugerida.operacion === 'reversar_compra' && p.accion_sugerida.parametros.monto === 241000 && p.accion_sugerida.parametros.compra_id === cParcial,
          JSON.stringify({ sev: p.severidad, acc: p.accion_sugerida, aut: pr.misma_autorizacion }));
        // [3] El total sigue igual que antes.
        const t = de('COMERCIO EXACTO R17');
        chk('3 el reverso total no cambia', t.tipo === 'reverso_detectado' && t.compra_id === cExacta && t.reverso && t.reverso.parcial === false, JSON.stringify(t).slice(0, 200));
        // [4] Parcial sin autorizacion gemela: una sola compra posible -> se propone, pero en media.
        const n = de('LIBRERIA CENTRAL R17');
        chk('4 un parcial cruzado por nombre se propone en media', n.tipo === 'reverso_detectado' && n.compra_id === cNombre && n.reverso.misma_autorizacion === false && n.severidad === 'media',
          JSON.stringify(n).slice(0, 200));
        // [5] Dos compras posibles: la app no elige, lo reporta con las candidatas.
        const f = de('FERRETERIA NORTE R17');
        chk('5 con dos compras posibles no elige', f.tipo === 'reverso_sin_compra' && Array.isArray(f.candidatas) && f.candidatas.length === 2 && f.accion_sugerida.operacion === 'ninguna',
          JSON.stringify(f).slice(0, 200));
        // [6] Una compra POSTERIOR al credito no puede ser su reverso; y un ajuste sin compra se reporta.
        const z = de('ZAPATERIA R17'), a = de('AJUSTE BANCARIO R17');
        chk('6 una compra posterior al credito no es su reverso', z.tipo === 'reverso_sin_compra' && (z.candidatas || []).length === 0, JSON.stringify(z).slice(0, 200));
        chk('6 un credito sin compra se reporta, no se pierde', a.tipo === 'reverso_sin_compra' && a.compra_id === null && a.valor_extracto === -12345, JSON.stringify(a).slice(0, 200));
        // [7] La misma deteccion por la via de lineas ya aplanadas (RappiCard): sin autorizacion, por nombre.
        const viaLineas = D.detectarReversos(db, '-', T, [{ fecha: '2029-04-20', concepto: 'LIBRERIA CENTRAL R17', monto: 20000 }]);
        chk('7 tambien con las lineas aplanadas de otro banco', viaLineas.length === 1 && viaLineas[0].compra_id === cNombre && viaLineas[0].reverso.parcial === true, JSON.stringify(viaLineas).slice(0, 200));

        // [8] La ruta real, antes de aplicar nada.
        const R = await analizar(port, T, '2029-04', textoR17);
        cifras.ruta = R.error || ('reversos ' + R.reversos_detectados + ', sin compra ' + R.creditos_sin_compra);
        chk('8 POST /analizar cuenta reversos y creditos sin compra por separado', !R.error && R.reversos_detectados === 3 && R.creditos_sin_compra === 3, cifras.ruta);
        chk('8 y trae el parcial', !R.error && (R.discrepancias || []).some(d => d.tipo === 'reverso_detectado' && d.compra_id === cParcial && d.reverso && d.reverso.parcial),
          'tipos ' + JSON.stringify((R.discrepancias || []).map(d => d.tipo)));
        // [9] Aplicar la accion tal cual la propone y volver a analizar: ya esta hecho.
        const ap = await pedir(port, 'POST', '/api/compras/' + cParcial + '/reversar', p.accion_sugerida.parametros);
        const fila = db.prepare('SELECT reversada, monto_reversado FROM compras WHERE id=?').get(cParcial);
        chk('9 la accion propuesta reversa por lo devuelto', ap.s === 200 && fila.reversada === 1 && fila.monto_reversado === 241000, 'HTTP ' + ap.s + ' ' + JSON.stringify(fila));
        const otraVez = D.detectarReversos(db, textoR17, T).find(x => x.compra_id === cParcial) || {};
        chk('9 ya aplicado no se vuelve a proponer', otraVez.ya_aplicado === true && otraVez.severidad === 'baja' && otraVez.accion_sugerida.operacion === 'ninguna', JSON.stringify(otraVez).slice(0, 200));
      });
    } catch (e) { cifras.excepcion = e.message; return resultado(false, cifras, ['FALLO ejecutando el escenario: ' + e.message]); }
    return cerrar(cifras);
  },
  defecto: 'el cruce de reversos vuelve a conocer solo el monto exacto (el reverso parcial cae a "credito sin compra")',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js');
    const src = leer(p);
    const aguja = 'if (!(Math.round(c.valor_cop) > Math.round(cand.monto) + 2)) return;';
    if (src.split(aguja).length !== 2) throw new Error('no se encontro (una sola vez) la condicion del reverso parcial');
    fs.writeFileSync(p, src.replace(aguja, 'return;'), 'utf8');
  },
};

// ─── R18 ────────────────────────────────────────────────────────────────────────────────────────
// Ciclo 2029-06 (corte 30-jun). Lineas con el layout de Bancolombia; los saldos los calcula el banco.
const textoR18 = (saldoDividido, saldoAvance = 400000) => [
  '30/06/2029 INTERESES CORRIENTES $ 12.345,67 $ 12.345,67 $ 0,00',
  '111111 15/06/2029 CAFE R18 $ 45.000,00 1/1 $ 45.000,00 0,0000 % 00,0000 % $ 0,00',
  '222222 20/06/2029 ABONO SUCURSAL VIRTUAL $ -500.000,00 $ -500.000,00 $ 0,00',
  // Plan 1: el banco tiene 300.000 MENOS que la app (un abono a capital que la app no tiene).
  '333333 10/01/2029 TIENDA PLAN R18 $ 1.200.000,00 6/12 $ 100.000,00 2,0000 % 26,8242 % $ 300.000,00',
  // Plan 2: el mismo abono, pero la app SI lo tiene registrado -> cuadra.
  '444444 12/01/2029 OTRA TIENDA R18 $ 1.500.000,00 6/12 $ 125.000,00 2,0000 % 26,8242 % $ 450.000,00',
  // Plan dividido entre dos personas: el banco imprime UNA linea por la suma.
  '555555 05/03/2029 PLAN DIVIDIDO R18 $ 600.000,00 4/6 $ 100.000,00 2,0000 % 26,8242 % $ ' + pesos(saldoDividido),
  '666666 05/01/2029 AVANCE SUCURSAL VIRTUAL $ 1.000.000,00 6/10 $ 100.000,00 2,0000 % 26,8242 % $ ' + pesos(saldoAvance),
  '777777 01/02/2029 PLAN QUE LA APP NO TIENE $ 900.000,00 5/9 $ 100.000,00 2,0000 % 26,8242 % $ 400.000,00',
].join('\n');

const R18 = {
  id: 'R18',
  nombre: 'IA: el saldo pendiente de cada plan se compara con el que imprime el banco',
  async medir(raiz) {
    const { chk, cerrar } = medidor(12);
    const cifras = {};
    try {
      await conApp(raiz, 'R18', async (port, db) => {
        const D = detectores(raiz);
        const est = require(path.join(raiz, 'backend', 'services', 'extracto', 'strategies', 'bancolombiaVisa.js'));
        const T = sembrarTarjeta(raiz, db, 'R18 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const compraDe = (d, desc, valor, grupo) => db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, diferida_id, grupo_id, notas) VALUES (?,?,?,?, 'diferida', ?, ?, ?, 'R18')")
          .run(T, db.prepare('SELECT fecha_compra FROM diferidas WHERE id=?').get(d).fecha_compra, desc, valor, '2029-01', d, grupo || null).lastInsertRowid;
        const p1 = sembrarDiferida(db, T, 'TIENDA PLAN R18', 1200000, 0.02, 12, '2029-01-10', '2029-01-30');
        const c1 = compraDe(p1, 'TIENDA PLAN R18', 1200000);
        const p2 = sembrarDiferida(db, T, 'OTRA TIENDA R18', 1500000, 0.02, 12, '2029-01-12', '2029-01-30');   // sin compra vinculada
        db.prepare("INSERT INTO abonos_diferida (diferida_id, fecha, monto, notas) VALUES (?, '2029-06-15', 300000, 'R18')").run(p2);
        const pa = sembrarDiferida(db, T, 'PLAN DIVIDIDO R18', 400000, 0.02, 6, '2029-03-05', '2029-03-30');
        const pb = sembrarDiferida(db, T, 'PLAN DIVIDIDO R18', 200000, 0.02, 6, '2029-03-05', '2029-03-30');
        const ca = compraDe(pa, 'PLAN DIVIDIDO R18', 400000, 'r18-grupo'), cb = compraDe(pb, 'PLAN DIVIDIDO R18', 200000, 'r18-grupo');
        db.prepare("INSERT INTO avances (tarjeta_id, etiqueta, monto, tasa_mv, plazo, fecha_desembolso, dia_corte, estado) VALUES (?, 'R18 AVANCE', 1000000, 0.02, 10, '2029-01-05', 30, 'activo')").run(T);

        // [1] El parser lee solo los planes, con su saldo pendiente.
        const planes = est.parsearPlanes(textoR18(200000));
        const l1 = planes.find(x => x.descripcion === 'TIENDA PLAN R18') || {};
        cifras.planes = planes.length;
        chk('1 lee los cinco planes y nada mas', planes.length === 5, planes.map(x => x.descripcion).join(' | '));
        chk('1 cada columna en su sitio', l1.fecha === '2029-01-10' && l1.valor === 1200000 && l1.cuota_n === 6 && l1.cuota_m === 12 && l1.cuota === 100000 && l1.saldo === 300000, JSON.stringify(l1));

        // [2] La comparacion: cuatro planes con pareja, uno sin ella, y solo el plan 1 distinto.
        const r = D.compararSaldosPlanes(db, T, '2029-06', planes);
        const d1 = r.discrepancias[0] || {};
        cifras.comparacion = 'comparados ' + r.comparados + ', sin pareja ' + r.sin_pareja + ', distintos ' + r.discrepancias.length;
        chk('2 empareja los planes de la app (dividido y avance incluidos)', r.comparados === 4 && r.sin_pareja === 1, cifras.comparacion);
        chk('2 solo el plan sin el abono queda distinto', r.discrepancias.length === 1 && d1.compra_id === c1, JSON.stringify(r.discrepancias.map(x => x.plan)));
        chk('3 con la cifra de cada lado y la diferencia', d1.tipo === 'saldo_plan_distinto' && casi(d1.valor_extracto, 300000) && casi(d1.valor_app, 600000) && casi(d1.diferencia, -300000),
          JSON.stringify({ ext: d1.valor_extracto, app: d1.valor_app, dif: d1.diferencia }));
        chk('3 severidad por monto y el interes de mas del mes siguiente', d1.severidad === 'alta' && d1.efecto_mes_siguiente === 6000 && /abono a capital/.test(d1.descripcion || ''),
          JSON.stringify({ sev: d1.severidad, efecto: d1.efecto_mes_siguiente }));
        chk('3 informativo: no cambia el minimo de este mes ni propone accion', d1.impacto_pago_minimo === 0 && d1.accion_sugerida && d1.accion_sugerida.operacion === 'ninguna', JSON.stringify(d1.accion_sugerida));
        // [4] Si el banco tiene MAS en el plan dividido, se reporta sobre la SUMA de sus partes.
        const r2 = D.compararSaldosPlanes(db, T, '2029-06', est.parsearPlanes(textoR18(260000)));
        const dd = r2.discrepancias.find(x => (x.compra_ids || []).length === 2) || {};
        chk('4 el dividido se compara por la suma de sus partes', casi(dd.diferencia, 60000, 1) && JSON.stringify((dd.compra_ids || []).slice().sort()) === JSON.stringify([ca, cb].sort()) && /MÁS/.test(dd.descripcion || ''),
          JSON.stringify(r2.discrepancias.map(x => ({ ids: x.compra_ids, dif: x.diferencia }))));
        // El avance se compara con SU saldo (no solo cuenta como emparejado): si el banco tiene 50.000 menos, sale.
        const r3 = D.compararSaldosPlanes(db, T, '2029-06', est.parsearPlanes(textoR18(200000, 350000)));
        const da = r3.discrepancias.find(x => x.plan && x.plan.tipo === 'avance') || {};
        chk('4 el avance se compara por su propio saldo', r3.discrepancias.length === 2 && casi(da.diferencia, -50000, 1) && casi(da.valor_app, 400000, 1) && (da.plan.avance_ids || []).length === 1,
          JSON.stringify(r3.discrepancias.map(x => ({ plan: x.plan && x.plan.tipo, app: x.valor_app, dif: x.diferencia }))));
        // [5] Otro ciclo, otra cuota: en mayo el plan 1 aun no tenia abono que comparar y todo cuadra.
        const mayo = D.compararSaldosPlanes(db, T, '2029-05', [{ fecha: '2029-01-10', descripcion: 'TIENDA PLAN R18', valor: 1200000, cuota_n: 5, cuota_m: 12, cuota: 100000, saldo: 700000 }]);
        chk('5 la cuota de OTRO ciclo tiene su propio saldo', mayo.comparados === 1 && mayo.discrepancias.length === 0, JSON.stringify(mayo).slice(0, 200));

        // [6] La ruta real.
        const R = await analizar(port, T, '2029-06', textoR18(200000));
        const sp = R.saldos_planes || {};
        cifras.ruta = R.error || JSON.stringify(sp);
        chk('6 POST /analizar compara los saldos de los planes', !R.error && sp.comparados === 4 && sp.distintos === 1, cifras.ruta);
        chk('6 y trae la discrepancia del plan 1', !R.error && (R.discrepancias || []).some(d => d.tipo === 'saldo_plan_distinto' && d.compra_id === c1), 'tipos ' + JSON.stringify((R.discrepancias || []).map(d => d.tipo)));
      });
    } catch (e) { cifras.excepcion = e.message; return resultado(false, cifras, ['FALLO ejecutando el escenario: ' + e.message]); }
    return cerrar(cifras);
  },
  defecto: 'la comparacion olvida los abonos a capital que la app ya tiene (un plan bien registrado sale como distinto)',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js');
    const src = leer(p);
    const aguja = 'saldo: Math.max(0, f.saldoInicial - f.cuotaCapital - (f.abonoCapital || 0))';
    if (src.split(aguja).length !== 2) throw new Error('no se encontro (una sola vez) el saldo de la app en compararSaldosPlanes');
    fs.writeFileSync(p, src.replace(aguja, 'saldo: Math.max(0, f.saldoInicial - f.cuotaCapital)'), 'utf8');
  },
};

module.exports = [R16, R17, R18];
