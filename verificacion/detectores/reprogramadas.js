'use strict';
// verificacion/detectores/reprogramadas.js — R35 (v7.2.0): un plan reprogramado se compara y se corrige como lo cuenta el banco.

const path = require('path');
const { resultado, pedir, conApp } = require('../lib');
const { sembrarTarjeta } = require('./bancolombia');
const { analizarCon } = require('./rappicard').ayudas;
const { arnes, cambiar, conFecha } = require('./motor_bancos').ayudas;
const { montarConEstado, buscarNodo, textoDe } = require('./frontend').ayudas;

// POR QUE EXISTE: al reprogramar, la app parte el plan en dos: las cuotas ya facturadas quedan aparte y el saldo nace
// como un plan nuevo que vuelve a empezar en 1. El banco no parte nada: imprime el valor de la compra y "2 de 4". Por
// eso la IA Asistente no encontraba esos planes en el papel (la app podia tener otras cuotas y nadie lo decia), y su
// boton "Aplicar" tomaba el total del banco como cuotas POR PAGAR: un plan de 4 quedaba en "2 de 5", en partes iguales.
//
// Todo sale de una compra de 1.200.000 a 12 cuotas (100.000 cada una). Con la primera facturada se reprograma a 3: a
// las dos que quedan les tocan 600.000 y 500.000. El banco en realidad la dejo en 4: 400.000, 400.000 y 300.000.
const CICLO = '2029-02', HOY = '2029-06-10';
const pesos = (n) => n.toLocaleString('es-CO', { minimumFractionDigits: 2 });
const linea = (nombre, cuotas, cuota, saldo, x) => '4' + String(nombre.length).padStart(5, '0') + ' ' + ((x && x.fecha) || '12/01/2029') + ' ' + nombre + ' $ ' + pesos((x && x.valor) || 1200000) + ' ' + cuotas + ' $ ' + pesos(cuota) + ' 2,0000 % 26,8242 % $ ' + pesos(saldo);
const papel = (lineas) => ['Movimientos antes de 30 ene 2029', 'Autorizacion Fecha Descripcion Valor original Cuotas Valor cuota Interes mensual Interes anual Saldo pendiente'].concat(lineas).join('\n');

const R35 = {
  id: 'R35',
  nombre: 'Planes reprogramados: el papel se compara con el plan completo y "Aplicar" deja las cuotas del banco',
  defecto: 'el total del banco vuelve a tomarse como cuotas por pagar: un plan que el banco deja en 4 queda en 5',
  mutar(raiz) { cambiar(raiz, 'backend/routes/compras/cuotas.js', 'const facturadas = plan.selladas + k;', 'const facturadas = k;'); },
  async medir(raiz) {
    const { chk, cifras, notas, fin } = arnes();
    try {
      await conFecha(raiz, HOY, () => conApp(raiz, 'R35', async (port, db) => {
        const B = (p) => require(path.join(raiz, 'backend', ...p.split('/')));
        const D = B('routes/ia/_detectores.js'), visa = B('services/extracto/strategies/bancolombiaVisa.js');
        const { calcularAmortizacionDiferida } = B('engine/amortizacion.js'), { nuOptsDif } = B('helpers/banco.js'), { planCompleto } = B('helpers/planReprogramado.js');
        const T = sembrarTarjeta(raiz, db, 'R35 VISA', 'Bancolombia', 'Visa', 1, 0.02);
        const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA R35', '#888888')").run().lastInsertRowid;
        const compra = (nombre, x) => {
          const o = Object.assign({ fecha: '2029-01-12', corte: '2029-01-30', valor: 1200000, n: 12, persona: null, grupo: null }, x);
          const d = db.prepare("INSERT INTO diferidas (tarjeta_id, etiqueta, monto, tasa_mv, num_cuotas, fecha_compra, fecha_primer_corte, estado) VALUES (?,?,?,0.02,?,?,?,'activo')").run(T, nombre, o.valor, o.n, o.fecha, o.corte).lastInsertRowid;
          return db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, diferida_id, persona_id, grupo_id) VALUES (?,?,?,?,'diferida',?,?,?,?)").run(T, o.fecha, nombre, o.valor, o.corte.slice(0, 7), d, o.persona, o.grupo).lastInsertRowid;
        };
        const reprogramar = (id, M, x) => pedir(port, 'POST', '/api/compras/' + id + '/reprogramar-saldo', Object.assign({ num_cuotas_nuevas: M, num_cuotas_original: 12, ciclo_efectivo: CICLO }, x));
        const fila = id => db.prepare('SELECT d.* FROM diferidas d JOIN compras c ON c.diferida_id=d.id WHERE c.id=?').get(id);
        const tabla = id => { const d = fila(id); return calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, null, nuOptsDif(db, d)).tabla; };
        const cuotas = id => { const d = fila(id); return (d.reprog_total - d.num_cuotas + 1) + ' de ' + d.reprog_total + ': ' + tabla(id).map(q => Math.round(q.cuotaCapital)).join(' '); };
        const selladas = nombre => db.prepare("SELECT valor_cop, ciclo, notas, monto_bolsillo FROM compras WHERE descripcion=? AND notas LIKE 'Cuota %sellada%' ORDER BY ciclo").all(nombre);
        // Lo que se debe de la compra entera: lo sellado mas el saldo. Cambiar cuotas no puede moverlo.
        const entero = (id, nombre) => Math.round(selladas(nombre).reduce((s, f) => s + f.valor_cop, 0) + fila(id).monto);
        const comparar = (lineas, ciclo, conPlan) => D.compararSaldosPlanes(db, T, ciclo || CICLO, visa.parsearPlanes(papel(lineas)), conPlan);
        const hija = async (nombre, x) => { const id = compra(nombre, x); const r = await reprogramar(id, 3); if (r.s !== 200) throw new Error('no se pudo sembrar ' + nombre + ': ' + r.s + ' ' + r.b); return id; };

        // [1] El plan completo se arma con las dos mitades, y si hay dudas no se inventa.
        const A = await hija('TIENDA R35');
        const pc = planCompleto(db, fila(A));
        cifras.sembrado = cuotas(A);
        chk('1 sembrado', cifras.sembrado === '2 de 3: 600000 500000', 'el plan de partida quedo en ' + cifras.sembrado);
        chk('1 plan completo', pc.valor === 1200000 && pc.original === 12 && pc.total === 3 && pc.selladas === 1, JSON.stringify(pc));
        const vecina = await hija('OTRA TIENDA R35', { valor: 240000 });      // misma tarjeta, dia y persona
        chk('1 dos el mismo dia', planCompleto(db, fila(A)).valor === 1200000 && planCompleto(db, fila(vecina)).valor === 240000, 'se confunden las cuotas de dos compras del mismo dia');
        const gemela1 = await hija('GEMELA R35', { fecha: '2029-01-08', valor: 120000 }), gemela2 = await hija('GEMELA R35', { fecha: '2029-01-08', valor: 360000 });
        chk('1 sin adivinar', planCompleto(db, fila(gemela1)).valor === null && planCompleto(db, fila(gemela2)).valor === null, 'con dos compras iguales el mismo dia eligio una cuota al azar');
        const normal = compra('NORMAL R35', { fecha: '2029-01-20', valor: 600000, n: 6 }), pn = planCompleto(db, fila(normal));
        chk('1 uno sin reprogramar', pn.valor === 600000 && pn.total === 6 && pn.selladas === 0, JSON.stringify(pn));

        // [2] La comparacion con el papel.
        const igual = comparar([linea('TIENDA R35', '2/3', 600000, 500000)]);
        chk('2 igual', igual.comparados === 1 && igual.discrepancias.length === 0 && igual.iguales.join() === String(A), JSON.stringify(igual));
        const enCuatro = [linea('TIENDA R35', '2/4', 400000, 700000)];
        const r4 = comparar(enCuatro), d4 = r4.discrepancias[0] || { plan: {}, accion_sugerida: { parametros: {} } };
        cifras.aviso = d4.descripcion;
        chk('2 otras cuotas', r4.discrepancias.length === 1 && d4.tipo === 'cuota_reprogramada' && /en la cuota 2 de 4 y la app en la 2 de 3/.test(d4.descripcion || ''), JSON.stringify(r4).slice(0, 300));
        chk('2 con signo', d4.impacto_pago_minimo === 200000 && d4.severidad === 'alta', 'impacto ' + d4.impacto_pago_minimo + ', severidad ' + d4.severidad);
        chk('2 la correccion', d4.accion_sugerida.operacion === 'reprogramar_cuotas' && JSON.stringify(d4.accion_sugerida.parametros) === JSON.stringify({ compra_id: A, num_cuotas: 4, capital_cuota: 400000 }), JSON.stringify(d4.accion_sugerida));
        const saldo = comparar([linea('TIENDA R35', '2/3', 600000, 300000)]).discrepancias;
        chk('2 solo el saldo', saldo.length === 1 && saldo[0].tipo === 'saldo_plan_distinto' && saldo[0].accion_sugerida.operacion === 'ninguna', 'un abono que falta no es otro numero de cuotas: ' + JSON.stringify(saldo.map(x => x.tipo)));
        const corrida = comparar([linea('NORMAL R35', '1/6', 100000, 500000, { valor: 600000, fecha: '20/01/2029' })]).discrepancias;
        chk('2 corrido un mes', corrida.length === 1 && corrida[0].tipo === 'saldo_plan_distinto', 'el mismo plan corrido un mes no es una reprogramacion: ' + JSON.stringify(corrida.map(x => x.tipo)));
        const reinicia = comparar(enCuatro, CICLO, false).discrepancias;
        chk('2 banco que reinicia', reinicia.length === 1 && reinicia[0].tipo === 'saldo_plan_distinto', 'donde el "N de M" no identifica al plan no se puede decir que cambio: ' + JSON.stringify(reinicia.map(x => x.tipo)));
        // Lo que la app no sabe corregir se avisa, sin boton.
        const g1 = compra('DIVIDIDA R35', { fecha: '2029-01-15', valor: 400000, grupo: 'r35' }); compra('DIVIDIDA R35', { fecha: '2029-01-15', valor: 200000, grupo: 'r35' });
        const div = comparar([linea('DIVIDIDA R35', '2/4', 200000, 350000, { valor: 600000, fecha: '15/01/2029' })]).discrepancias[0] || { accion_sugerida: {} };
        chk('2 dividida', div.tipo === 'cuota_reprogramada' && div.compra_ids.includes(g1) && div.accion_sugerida.operacion === 'ninguna' && /dividida/.test(div.descripcion), JSON.stringify(div).slice(0, 250));

        // [3] La ruta de analisis: una sola voz sobre las cuotas, la de la app.
        const dice = (tipo, id, x) => Object.assign({ tipo, compra_id: id, descripcion: 'dice la IA: ' + tipo, severidad: 'media', impacto_pago_minimo: 0, accion_sugerida: { operacion: 'ninguna', parametros: {} } }, x);
        const repro = (id, n) => ({ accion_sugerida: { operacion: 'reprogramar_cuotas', parametros: { compra_id: id, num_cuotas: n } } });
        const texto = papel(enCuatro.concat(linea('NORMAL R35', '2/6', 100000, 400000, { valor: 600000, fecha: '20/01/2029' })));
        const ia = (ds) => analizarCon(raiz, db, T, texto, { discrepancias: ds }, CICLO).then(x => x.r.discrepancias);
        const ds = await ia([
          dice('cuota_reprogramada', A, repro(A, 3)), dice('monto_erroneo', A, { valor_extracto: 400000, valor_app: 600000 }),
          dice('compra_omitida', null, { valor_extracto: 400000, accion_sugerida: { operacion: 'crear_compra', parametros: { valor_cop: 400000 } } }),
          dice('diferida_omitida', null, { accion_sugerida: { operacion: 'crear_diferida_omitida', parametros: { capital: 400000, num_cuotas: 4 } } }),
          dice('cuota_reprogramada', normal, repro(normal, 9)),
          dice('compra_omitida', null, { valor_extracto: 45000, descripcion: 'otra que si falta' }), dice('otro', normal, { descripcion: 'otra cosa de esa compra' })]);
        const suyas = ds.filter(d => !d.determinista && /^(dice la IA|otra)/.test(d.descripcion)).map(d => d.descripcion).join(' | '), nuestras = ds.filter(d => d.tipo === 'cuota_reprogramada');
        cifras.voces = suyas;
        chk('3 una sola voz', nuestras.length === 1 && nuestras[0].determinista && nuestras[0].accion_sugerida.parametros.num_cuotas === 4, 'quedan ' + JSON.stringify(nuestras.map(d => d.descripcion)).slice(0, 300));
        chk('3 lo demas se queda', suyas === 'otra que si falta | otra cosa de esa compra', 'de la IA queda: ' + suyas);

        // [4] El camino real: el boton de la pantalla contra el backend de verdad.
        const aplicar = async (d, ciclo) => {
          const enviados = [];
          const red = async (url, o) => {
            const ruta = String(url).replace(/^.*?(\/api\/)/, '$1'), cuerpo = o && o.body ? JSON.parse(o.body) : null, metodo = (o && o.method) || 'GET';
            const r = await pedir(port, metodo, ruta, cuerpo);
            if (metodo === 'POST') enviados.push({ ruta, cuerpo, s: r.s, j: r.j });
            return { ok: r.s < 400, status: r.s, json: async () => r.j };
          };
          const res = { conciliacion_pago_minimo: {}, discrepancias: [d], pagos_detectados: [] };
          const c = montarConEstado(raiz, [{ d, idx: 0 }], { fetch: red });
          const avisos = []; c.window.__addToast = m => avisos.push(String(m));
          const arbol = c.IaResultado({ resultado: res, tarjetaId: T, ciclo: ciclo || CICLO, onAplicado: () => {}, onRefrescar: () => {} });
          const boton = buscarNodo(arbol, n => n.type === 'button' && /\bia-confirmar-btn\b/.test(n.props.className || ''));
          if (!boton) return { texto: textoDe(arbol), enviados, post: {} };
          await boton.props.onClick();
          return { texto: textoDe(arbol), enviados, post: enviados[0] || {}, avisos: avisos.join(' | ') };
        };
        const arrastre = d => d.interes_arrastrado + ' / ' + d.capital_facturado_previo, antes = { arrastre: arrastre(fila(A)), entero: entero(A, 'TIENDA R35') };
        const ap = await aplicar(nuestras[0] || d4);
        cifras.aplicado = (ap.post.ruta || 'sin POST').replace(String(A), '#') + ' ' + ap.post.s + ' -> ' + cuotas(A);
        chk('4 destino', /\/reprogramar-saldo$/.test(ap.post.ruta || '') && ap.post.s === 200, JSON.stringify(ap.enviados).slice(0, 300));
        chk('4 avisa antes', /cuota 2 de 3/.test(ap.texto) && /cuota 2 de 4/.test(ap.texto) && /TIENDA R35/.test(ap.texto), 'la confirmacion no dice que cambia: ' + ap.texto.slice(0, 300));
        chk('4 las cuotas del banco', cuotas(A) === '2 de 4: 400000 400000 300000', 'quedo en ' + cuotas(A));
        const ahora = { arrastre: arrastre(fila(A)), entero: entero(A, 'TIENDA R35') };
        chk('4 nada se pierde', JSON.stringify(ahora) === JSON.stringify(antes) && /^[1-9]/.test(antes.arrastre) && selladas('TIENDA R35').length === 1, 'antes ' + JSON.stringify(antes) + ', despues ' + JSON.stringify(ahora));
        const otra = comparar(enCuatro);
        chk('4 y ya cuadra', otra.comparados === 1 && otra.discrepancias.length === 0, JSON.stringify(otra.discrepancias).slice(0, 250));
        const doble = await reprogramar(A, 4, { num_cuotas_original: undefined, capital_cuota_extracto: 400000 });
        chk('4 una sola vez', doble.s === 409, 'repetir la misma correccion devolvio ' + doble.s);

        // [5] Otros repartos del banco: todo en una cuota, el plan de origen, y una cuota que ningun plan explica.
        const casos = [['5 en una', 2, 1100000, '2 de 2: 1100000'], ['5 al original', 12, 100000, '2 de 12:' + ' 100000'.repeat(11)], ['5 sin explicar', 4, 250000, '2 de 4: 250000 425000 425000']];
        for (const [que, M, cuota, queda] of casos) {
          const id = await hija('CASO ' + M + ' ' + cuota + ' R35', { fecha: '2029-01-1' + (M % 7), persona: null });
          const r = await reprogramar(id, M, { num_cuotas_original: undefined, capital_cuota_extracto: cuota });
          chk(que, r.s === 200 && cuotas(id) === queda, r.s + ' ' + (r.j && r.j.error || cuotas(id)) + '; deberia ser ' + queda);
        }
        const corto = await hija('CORTO R35', { fecha: '2029-01-05' });
        const falta = await reprogramar(corto, 2, { num_cuotas_original: undefined, capital_cuota_extracto: 700000 }), pocas = await reprogramar(corto, 1, { capital_cuota_extracto: 1100000 });
        chk('5 falta un abono', falta.s === 409 && /abono/.test(falta.j.error) && cuotas(corto) === '2 de 3: 600000 500000', falta.s + ' ' + falta.b);
        chk('5 menos de las facturadas', pocas.s === 400, 'acepto dejar en 1 un plan con una cuota facturada y otra por cobrar: ' + pocas.s);

        // [6] Segunda reprogramacion meses despues, desde el formulario: la pantalla, la simulacion y lo aplicado dicen lo mismo.
        const det = (await pedir(port, 'GET', '/api/diferidas/' + fila(A).id)).j, tj = { id: T, dia_corte: 30, ciclo_vigente: '2029-04' };
        chk('6 el detalle', det.cuotas_selladas === 1 && det.valor_compra === 1200000 && det.plan_original === 12, JSON.stringify({ s: det.cuotas_selladas, v: det.valor_compra, o: det.plan_original }));
        const pantalla = (slots) => { const env = [], s = []; Object.keys(slots).forEach(i => { s[i] = slots[i]; }); const c = montarConEstado(raiz, s);
          const arbol = c.ReprogramarForm({ item: det, tarjeta: tj, onSave: x => env.push(x), onCancel: () => {} }), b = buscarNodo(arbol, n => n.type === 'button' && /Confirmar reprogramaci/.test(textoDe(n)));
          if (b) b.props.onClick(); return { texto: textoDe(arbol), env: env[0], inicio: c.__hooks }; };
        const abre = pantalla({});
        chk('6 cuenta como el banco', abre.inicio[0] === 4 && abre.inicio[4] === '12' && /4 cuotas, 3 ya facturadas/.test(abre.texto) && /pasa de 4 a 5, escribe 5/.test(abre.texto), 'abre en ' + abre.inicio[0] + ' cuotas, origen ' + abre.inicio[4] + ': ' + abre.texto.slice(0, 160));
        const pide = Object.assign({}, pantalla({ 0: 5, 3: true }).env, { ciclo_efectivo: '2029-04' });
        const sim = (await pedir(port, 'POST', '/api/compras/' + A + '/reprogramar-saldo/simular', Object.assign({}, pide, { opciones: [5] }), 20000)).j || {}, op = (sim.opciones || [])[0] || {};
        const deudaAntes = entero(A, 'TIENDA R35'), r5 = await pedir(port, 'POST', '/api/compras/' + A + '/reprogramar-saldo', pide);
        cifras.segunda = cuotas(A);
        chk('6 segunda vez', r5.s === 200 && cifras.segunda === '4 de 5: 200000 100000' && entero(A, 'TIENDA R35') === deudaAntes, r5.s + ' ' + cifras.segunda + ', se debe ' + entero(A, 'TIENDA R35'));
        chk('6 la simulacion', sim.facturadas === 3 && sim.actual && sim.actual.cuotas === 4 && !op.error && (op.filas || []).filter(f => !f.interes_final).map(f => f.capital).join(' ') === '200000 100000' && (op.filas || [])[0].num === 4, JSON.stringify(sim).slice(0, 400));
        const numeros = selladas('TIENDA R35').map(f => f.notas.split(' ')[1] + ' ' + f.valor_cop).join(', ');
        chk('6 numeradas', numeros === '1/3 100000, 2/5 400000, 3/5 400000', 'las cuotas facturadas quedan ' + numeros);
        const tres = comparar([linea('TIENDA R35', '4/5', 200000, 100000)], '2029-04');
        chk('6 y el papel lo sigue', tres.comparados === 1 && tres.discrepancias.length === 0, JSON.stringify(tres).slice(0, 250));

        // [7] La de un tercero: lo que ya reembolso no se borra al corregir el plan.
        const Q = await hija('AJENA R35', { fecha: '2029-01-09', persona: P });
        const bol = await pedir(port, 'PUT', '/api/compras/' + Q + '/bolsillo', { monto_bolsillo: 150000, cuota_num: 1, desde_terceros: true });
        const dt = comparar([linea('AJENA R35', '2/4', 400000, 700000, { fecha: '09/01/2029' })]).discrepancias[0];
        const at = dt ? await aplicar(dt) : { post: {} }, favor = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM saldos_favor_tercero WHERE persona_id=?").get(P).t;
        chk('7 tercero', bol.s === 200 && at.post.s === 200 && cuotas(Q) === '2 de 4: 400000 400000 300000' && favor === 150000, 'bolsillo ' + bol.s + ', aplicar ' + at.post.s + ', quedo ' + cuotas(Q) + ', a su favor ' + favor);
        chk('7 y se avisa', /a su favor/.test(at.avisos || '') && /150\.000/.test(at.avisos || '') && !/a su favor/.test(ap.avisos || 'a su favor'), 'al aplicar dice: ' + at.avisos + ' // y sin adelanto: ' + ap.avisos);
        // [8] Un plan que la app ya dio por facturado ese mes no se corrige hacia atras.
        const tarde = compra('TARDE R35', { fecha: '2029-01-03' }); await reprogramar(tarde, 6, { ciclo_efectivo: '2029-04' });
        const atras = await reprogramar(tarde, 5, { capital_cuota_extracto: 400000 });
        chk('8 hacia atras', atras.s === 409 && /2029-04/.test((atras.j || {}).error || ''), atras.s + ' ' + atras.b.slice(0, 200));
      }));
    } catch (e) { notas.push('FALLO ejecutando: ' + (e.stack || e.message).slice(0, 700)); }
    return fin(34);
  },
};

module.exports = [R35];
