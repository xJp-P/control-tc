'use strict';
// verificacion/detectores/ia_suma.js — R30 (v7.2.0): las diferencias de intereses se cuentan una sola vez
//
// POR QUE EXISTE: la primera conciliacion real con el lector nuevo salio bien en las cifras y mal en la lista. La IA
// partio la diferencia de intereses en dos renglones y el backend solo sabia quitar el que trajera el total, asi que
// la misma plata salio dos veces. Ademas la app daba una causa equivocada ("usa meses de días fijos") y no le decia
// a la IA que el pago ya estaba registrado ni que la fecha limite ya estaba corregida. Con la Visa habria pasado igual.
//
// Se mide la ruta REAL de analisis con la respuesta de la IA escrita a mano (cifras inventadas).
const path = require('path');
const { conApp } = require('../lib');
const { crear, cambiar, sembrar, disenoNuevo, analizarCon, CICLO } = require('./rappicard').ayudas;
const { sembrarTarjeta, sembrarDiferida } = require('./bancolombia');

const info = (descripcion, impacto, x) => Object.assign({ tipo: 'otro', descripcion, severidad: 'media', impacto_pago_minimo: impacto, accion_sugerida: { operacion: 'ninguna', parametros: {} } }, x);
const suma = r => r.discrepancias.filter(d => !d.dentro_de_intereses).reduce((s, d) => s + (Number(d.impacto_pago_minimo) || 0), 0);
// El papel de prueba trae tres avisos que no son de intereses; las comprobaciones miran el resto.
const AJENOS = ['fecha_pago_movida', 'pago_minimo_oficial', 'reverso_sin_compra'];
const propias = r => r.discrepancias.filter(d => !AJENOS.includes(d.tipo));
const tipos = r => propias(r).map(d => d.tipo).sort().join(',');

const R30 = crear('R30', 'IA: los intereses partidos no se cuentan dos veces, la causa es la real y la IA sabe que ya se pago',
  'los renglones de intereses que la IA manda partidos se quedan en la lista, repetidos',
  (raiz) => cambiar(raiz, 'backend/routes/ia/_detectores.js', "resu.discrepancias = resu.discrepancias.filter(d => !quitados.includes(d));", ''), 35,
  ({ raiz, chk, cifras }) => conApp(raiz, 'R30', async (port, db) => {
    const S = sembrar(db, 'R30');
    const con = (discrepancias, texto, x) => analizarCon(raiz, db, S.T, texto || disenoNuevo(), Object.assign({ discrepancias }, x));
    const pide = (v) => ({ conciliacion_pago_minimo: { pago_minimo_extracto: v, pago_minimo_app: 129995, diferencia: v - 129995, explicacion: [], residual_no_explicado: 0 } });
    // Sin sus renglones de resumen el lector no saca el pago minimo: manda el que leyo la IA, como con cualquier otro cobro.
    const minimo = (v, ds) => con(ds, disenoNuevo().split('$130.144,74').join('$' + v.toLocaleString('es-CO') + ',00'), pide(v));
    const interes = r => r.discrepancias.find(d => d.tipo === 'intereses_corrientes') || {};
    // El papel cobra 3.844,74 de intereses: 3.344,74 de las compras y 500 de la cuota anterior. La app, 3.239 y 456.
    const cuota = info('Interés de la cuota facturada en febrero, desde su corte hasta el pago.', -44, { valor_extracto: 500, valor_app: 456 });
    const periodo = info('Interés del periodo de las dos diferidas: el banco cobra 29 días y la app 28.', -106, { valor_extracto: 3344.74, valor_app: 3239 });

    // [1] El caso real: dos partes que suman el total.
    const a = (await con([cuota, periodo])).r;
    cifras.lista = tipos(a) + ' = ' + suma(a);
    chk('1 una sola vez', tipos(a) === 'intereses_corrientes,tasa_plan_distinta' && suma(a) === -150, 'la lista queda en ' + tipos(a) + ' y suma ' + suma(a) + ' (la diferencia es -150)');
    chk('1 lo cuenta', a.intereses_conciliados.partes_ia === 2, 'partes_ia ' + a.intereses_conciliados.partes_ia);
    // [2] Tres partes, una a favor, sin las cifras del papel y con el tipo escrito de otra forma.
    const b = (await con([info('El banco cuenta un día más de intereses.', -116), info('La tasa de una compra es menor: menos interés.', 10, { tipo: 'intereses' }), info('Quedó corriendo la cuota de febrero.', -44)])).r;
    chk('2 tres partes', suma(b) === -150 && propias(b).length === 2, tipos(b) + ' suma ' + suma(b));
    // [3] Otro cobro de verdad, que ademas menciona los intereses, se queda.
    const manejo = info('Cuota de manejo de $9.000 que la app no tiene. No genera intereses.', -9000, { valor_extracto: 9000, valor_app: 0 });
    const c = (await minimo(139145, [cuota, manejo, periodo])).r;
    chk('3 la cuota de manejo se queda', c.discrepancias.some(d => d.descripcion === manejo.descripcion) && suma(c) === -9150 && propias(c).length === 3, tipos(c) + ' suma ' + suma(c));
    // [4] Una diferencia de capital que solo nombra los intereses: si quitarla descuadra la lista, se queda.
    const capital = info('La cuota de MUEBLES es $5.000 mayor, sin contar intereses.', -5000, { valor_extracto: 45000, valor_app: 40000 });
    const d = (await minimo(135145, [periodo, capital, cuota])).r;
    chk('4 la de capital se queda', d.discrepancias.some(x => x.descripcion === capital.descripcion) && suma(d) === -5150 && propias(d).length === 3, tipos(d) + ' suma ' + suma(d));
    const chica = info('La cuota de MUEBLES es $300 mayor, sin contar intereses.', -300, { valor_extracto: 40300, valor_app: 40000 });
    const d2 = (await minimo(130445, [periodo, chica, cuota])).r;
    chk('4 aunque sea pequeña', d2.discrepancias.some(x => x.descripcion === chica.descripcion) && suma(d2) === -450 && propias(d2).length === 3, tipos(d2) + ' suma ' + suma(d2));
    const d3 = (await con([info('Interés de la cuota facturada; no es mora ni una comisión.', -24), info('Interés del periodo.', -126)])).r;
    chk('4 nombrar la mora no salva a una parte', suma(d3) === -150 && propias(d3).length === 2, tipos(d3) + ' suma ' + suma(d3));
    // [5] Si falta una causa y nada cierra, las partes salen igual, pero un cargo con otro nombre no se esconde.
    const mora = info('Intereses de mora de $275 por pagar tarde.', -275, { valor_extracto: 275, valor_app: 0 });
    const e = (await minimo(137487, [cuota, periodo, mora])).r;
    chk('5 la mora se queda', e.discrepancias.some(x => x.descripcion === mora.descripcion) && propias(e).length === 3, tipos(e));
    const f = (await minimo(141145, [cuota, capital])).r;
    chk('5 lo que pesa mas que los intereses se queda', f.discrepancias.some(x => x.descripcion === capital.descripcion) && propias(f).length === 3, tipos(f));
    // [6] Una accion no se quita nunca, hable de lo que hable.
    const accion = info('El interés de la tienda sale de un valor equivocado.', -106, { tipo: 'otro', compra_id: S.fijo, accion_sugerida: { operacion: 'mover_ciclo', parametros: { compra_id: S.fijo, ciclo: '2029-04' } } });
    chk('6 la accion se queda', (await con([cuota, accion])).r.discrepancias.some(x => x.accion_sugerida.operacion === 'mover_ciclo'), 'quito una propuesta que se podia aplicar');
    chk('6 sin partes no cambia nada', (await con([])).r.intereses_conciliados.partes_ia === 0, 'dice que quito partes que no habia');

    // [7] La causa de la diferencia de dias, dicha como es.
    const t = String(interes(a).descripcion);
    cifras.causa = (/porque (.*?)\. No es/.exec(t) || [])[1];
    chk('7 sin la causa falsa', !/días fijos/.test(t), t);
    chk('7 los dias de cada uno', /porque el banco contó 29 días y la app 28/.test(t), t);
    chk('7 los dos cortes', /corte anterior del banco fue el 19 de febrero y la app cuenta desde el 20 de febrero/.test(t), t);
    chk('7 la cifra una vez', /la app \$3\.695 \(periodo \$3\.239 \+ cuota facturada/.test(t) && t.split('$3.695').length === 2 && t.split('$3.239').length === 2, 'repite la cifra: ' + t);
    chk('7 las dos partes', /\$106 de menos en la primera parte/.test(t) && /\$44 de menos en la segunda, porque no tiene registrado ese pago y lo supone el 2 de marzo/.test(t), t);
    const { conciliarIntereses } = require(path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js'));
    const directo = (o, pc) => { const r = { discrepancias: o.antes || [] }; conciliarIntereses(r, { pago_minimo_app: o.app, desglose_intereses: Object.assign({ total_app: 3000, componentes: { periodo: 3000 }, periodo_app: { desde: '2029-02-20', hasta: '2029-03-20', dias: 28 } }, o.dg) }, o.banco, null, pc); return r; };
    const texto = (o, pc) => interes(directo(o, pc)).descripcion;
    const mismos = texto({ banco: 3500 }, { interes_impreso: 3100, dias: 28, desde: '2029-02-21', corte: '2029-03-20' });
    chk('7 con los mismos dias no culpa a los dias', /La app calcula \$100 de menos en la primera parte y no cuenta la segunda parte\. No es/.test(mismos), mismos);
    const contra = texto({ banco: 3500 }, { interes_impreso: 2900, dias: 29, desde: '2029-02-20', corte: '2029-03-20' });
    chk('7 si los dias dicen lo contrario tampoco', /calcula \$100 de más en la primera parte y no cuenta/.test(contra), contra);
    const enorme = texto({ banco: 9500 }, { interes_impreso: 9000, dias: 29, desde: '2029-02-20', corte: '2029-03-20' });
    chk('7 si los dias no alcanzan tampoco', !/porque el banco contó/.test(enorme), enorme);
    const este = texto({ banco: 3500 }, { interes_impreso: 2893, dias: 27, desde: '2029-02-21', corte: '2029-03-19' });
    chk('7 el corte de este mes', /porque el banco contó 27 días y la app 28 \(este mes el banco cortó el 19 de marzo y la app cuenta hasta el 20 de marzo\)/.test(este), este);
    const sinCuota = texto({ banco: 3107 }, { interes_impreso: 3107, dias: 29, desde: '2029-02-20', corte: '2029-03-20' });
    chk('7 sin cuota anterior no la nombra', !/cuota del mes pasado/.test(sinCuota) && /La app calcula \$107 de menos, porque/.test(sinCuota), sinCuota);
    const conCuota = (banco, impreso, segun) => texto({ banco, dg: { total_app: 3500, componentes: { periodo: 3000, cuota_facturada_hasta_pago: 500 }, cuota_facturada: { devenga_hasta: '2029-03-02', segun } } }, { interes_impreso: impreso, dias: 28, desde: '2029-02-21', corte: '2029-03-20' });
    const pagada = conCuota(3600, 3000, 'dia real del pago del extracto anterior');
    chk('7 con el pago registrado no lo supone', /La app calcula \$100 de menos en la segunda\. No es/.test(pagada), pagada);
    chk('7 unos pesos no son una diferencia', /La diferencia \(\$8\) está dentro del margen/.test(conCuota(3492, 2996, 'dia real')) && !/No es un cobro/.test(conCuota(3492, 2996, 'dia real')), conCuota(3492, 2996, 'dia real'));
    const compensan = conCuota(3500, 2900, 'dia real');
    chk('7 dos diferencias que se compensan si', /\$100 de más en la primera parte y calcula \$100 de menos en la segunda/.test(compensan), compensan);
    chk('7 con dos causas si las reparte', /\(periodo \$3\.000 \+ cuota facturada hasta el pago \$500\)/.test(texto({ banco: 9500, dg: { total_app: 3500, componentes: { periodo: 3000, cuota_facturada_hasta_pago: 500 } } })), 'perdio el reparto por causas');

    // [8] El pago ya registrado: lo sabe la IA y lo comprueba la app.
    db.prepare("INSERT INTO pagos (tarjeta_id, fecha, monto, tipo, ciclo, moneda) VALUES (?, '2029-02-27', 88000, 'abono_extracto', '2029-02', 'COP')").run(S.T);
    db.prepare("INSERT INTO pagos (tarjeta_id, fecha, monto, tipo, ciclo, moneda) VALUES (?, '2029-03-02', 30000, 'abono_extracto', '2029-02', 'COP'), (?, '2029-03-02', 12000, 'abono_extracto', '2029-02', 'COP')").run(S.T, S.T);
    const pago = (monto, fecha, dice) => ({ fecha, monto, etiqueta_extracto: 'PAGOS RAPPIPAY APP', coincide_con_pago_app: dice });
    const p = await con([], null, { pagos_detectados: [pago(88000, '2029-02-28', false), pago(42000, '2029-03-02', false), pago(88000, '2029-03-15', true), pago(77000, '2029-02-28', true)] });
    chk('8 coincide', p.r.pagos_detectados.map(x => x.coincide_con_pago_app).join() === 'true,true,false,false', 'el mismo valor, dos que suman, otra fecha y otro valor dan ' + p.r.pagos_detectados.map(x => x.coincide_con_pago_app).join());
    chk('8 la IA lo recibe', /"pago_extracto_anterior": \{\s*"ciclo": "2029-02",\s*"registrado": true/.test(p.prompt) && /"monto": 88000/.test(p.prompt), 'el pago registrado no viaja en el prompt');
    chk('8 y sabe que hacer', /marca coincide_con_pago_app=true/.test(p.prompt), 'la regla 1 no explica pago_extracto_anterior');
    const sin = sembrar(db, 'R30B');
    chk('8 sin pago lo dice', /"registrado": false/.test((await analizarCon(raiz, db, sin.T, disenoNuevo())).prompt), 'sin pago registrado no lo aclara');

    db.prepare("INSERT INTO extractos (tarjeta_id, ciclo, fecha_corte, fecha_pago, pago_minimo, pago_total, estado, monto_pagado, fecha_pagado) VALUES (?, '2029-02', '2029-02-20', '2029-03-04', 65000, 65000, 'pagado', 65000, '2029-03-01')").run(sin.T);
    const viejo = await analizarCon(raiz, db, sin.T, disenoNuevo(), { discrepancias: [], pagos_detectados: [pago(65000, '2029-03-01', false)] });
    chk('8 pagado sin fila de pago', viejo.r.pagos_detectados[0].coincide_con_pago_app === true && /"registrado": true/.test(viejo.prompt), 'un extracto pagado sin su pago suelto no cuenta');

    // [9] La fecha limite: la que muestra la app, corregida o no.
    const limite = async (f) => {
      db.prepare('DELETE FROM fechas_pago_custom WHERE tarjeta_id=?').run(S.T);
      if (f) db.prepare('INSERT INTO fechas_pago_custom (tarjeta_id, ciclo, fecha_pago) VALUES (?,?,?)').run(S.T, CICLO, f);
      const x = await con([]);
      return { aviso: x.r.discrepancias.find(q => q.tipo === 'fecha_pago_movida'), manda: (/"fecha_pago": "([\d-]+)"/.exec(x.prompt) || [])[1], corregida: /"fecha_pago_corregida": true,\n/.test(x.prompt) };
    };
    const igual = await limite('2029-04-02'), otra = await limite('2029-04-04'), calculada = await limite(null);
    cifras.limite = [igual.manda, otra.manda, calculada.manda].join(' ');
    chk('9 corregida', igual.manda === '2029-04-02' && igual.corregida && !igual.aviso, 'manda ' + igual.manda + ' y ' + (igual.aviso ? 'avisa' : 'no avisa'));
    chk('9 corregida a otra', otra.manda === '2029-04-04' && otra.aviso && otra.aviso.fecha_app === '2029-04-04', 'no avisa que la fecha que muestra la app no es la del papel');
    chk('9 sin corregir', !calculada.corregida && calculada.manda && calculada.manda !== '2029-04-02' && calculada.aviso && calculada.aviso.impacto_pago_minimo === 0, 'manda ' + calculada.manda);

    // [10] Las dos cifras de arriba salen del papel y de la app.
    const m = (await con([], null, { conciliacion_pago_minimo: { pago_minimo_extracto: 999, pago_minimo_app: 1, diferencia: 0, explicacion: [], residual_no_explicado: 0 } })).r.conciliacion_pago_minimo;
    chk('10 las cifras no son de la IA', m.pago_minimo_extracto === 130144.74 && m.pago_minimo_app === 129995, JSON.stringify(m));
    // [11] El banco corto antes y una compra queda fuera: ese renglon dice cuanto pesa y la lista cierra.
    db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo) VALUES (?, '2029-03-20', 'COMPRA DEL BORDE', 15000, 'pendiente', ?)").run(S.T, CICLO);
    const k = (await con([], disenoNuevo().replace('02 abr 2029 20 mar 2029', '02 abr 2029 19 mar 2029'))).r;
    chk('11 corte corrido', (k.discrepancias.find(q => q.tipo === 'corte_desfasado') || {}).impacto_pago_minimo === 15000 && Math.abs(suma(k) - (144995 - 130144.74)) <= 2, tipos(k) + ' suma ' + suma(k));

    // [12] La Visa: su papel no reparte los intereses. Los cuenta el renglon de la app y nadie mas: la explicacion de
    // la IA conserva lo demas (y la mora, que es otro cargo), sin intereses ni un "sin explicar" que lo contradiga.
    const V = sembrarTarjeta(raiz, db, 'R30 VISA', 'Bancolombia', 'Visa', 1, 0.02);
    sembrarDiferida(db, V, 'R30 PLAN', 300000, 0.02, 3, '2029-01-15', '2029-01-30');
    const { construirMovimientos } = require(path.join(raiz, 'backend', 'services', 'movimientos.js'));
    const mv = construirMovimientos(db, V, '2029-03'), cobra = mv.desglose_intereses.total_app + 5000;
    const partes = [info('Interés de la cuota facturada: ocho días más.', -3000), info('Interés del periodo: un día más.', -2000)];
    const dijo = ['El banco pide más que la app.', 'Intereses: el banco cobra $3.800 más. Se debe a ocho días de la cuota.', 'Falta la compra de MUEBLES ($900). Los intereses suman $3.800 más.',
      'Los INTERESES CORRIENTES explican casi todo; quedan $1.200.', 'Residual sin explicar: $1.200.', 'Hay $275 de intereses de mora.', null];
    const v = (await analizarCon(raiz, db, V, 'EXTRACTO DE PRUEBA\n+ Intereses corrientes $ ' + cobra.toLocaleString('es-CO') + ',00',
      { discrepancias: partes, conciliacion_pago_minimo: { pago_minimo_extracto: mv.pago_minimo_app + 5000, pago_minimo_app: mv.pago_minimo_app, diferencia: 5000, explicacion: dijo, residual_no_explicado: 1200 } }, '2029-03')).r;
    const iv = interes(v);
    cifras.visa = suma(v);
    chk('12 la Visa tampoco repite', suma(v) === -5000 && !v.discrepancias.some(q => q.tipo === 'otro'), tipos(v) + ' suma ' + suma(v));
    chk('12 una sola voz', !iv.detalle_ia && v.conciliacion_pago_minimo.explicacion.join(' | ') === 'El banco pide más que la app. | Falta la compra de MUEBLES ($900). | Hay $275 de intereses de mora.'
      && v.intereses_conciliados.explicaciones_ia === 4, JSON.stringify([iv.detalle_ia, v.conciliacion_pago_minimo.explicacion, v.intereses_conciliados.explicaciones_ia]));
    const libre = { conciliacion_pago_minimo: { explicacion: dijo.slice(0, 3) }, discrepancias: [] };
    conciliarIntereses(libre, { desglose_intereses: null }, 5000);
    chk('12 sin renglon de la app habla la IA', libre.conciliacion_pago_minimo.explicacion.length === 3 && /ocho días/.test(libre.conciliacion_pago_minimo.explicacion[1]), JSON.stringify(libre));
    chk('12 el prompt lo pide', /NUNCA en \\?"explicacion\\?" ni como discrepancias aparte/.test(p.prompt), 'la regla 2i no lo dice');
    const { marcarDentroDeIntereses } = require(path.join(raiz, 'backend', 'routes', 'ia', '_detectores.js'));
    const mal = { discrepancias: [{ tipo: 'clasificacion_incorrecta', impacto_pago_minimo: 300 }, { tipo: 'compra_omitida', impacto_pago_minimo: -9 }] };
    chk('12 una mal clasificada ya va en los intereses', marcarDentroDeIntereses(mal) === 1 && mal.discrepancias[0].dentro_de_intereses === true && !mal.discrepancias[1].dentro_de_intereses, JSON.stringify(mal));
  }));

module.exports = [R30];
