'use strict';
// backend/helpers/simulacionCuotas.js — "¿Cuánto pagaría si cambio las cuotas?", antes de cambiarlas (v7.1.4).
//
// POR QUÉ EXISTE: el modal de reprogramación resumía el plan nuevo en una frase calculada en el frontend, y
// la frase no coincidía con lo que después se aplicaba: decía "el resto comprimido en la primera" cuando el
// reparto real era 6 y 5 cuotas base, y estimaba el interés sin el aplazado de la cuota 1. Aquí no hay
// ninguna fórmula de reparto ni de interés: se EJECUTA la reprogramación de verdad (la misma función que usa
// la ruta que la aplica) y se lee el resultado con los mismos motores que leen todas las pantallas.
//
// NO ESCRIBE EN LA BD, por construcción: todo ocurre en una COPIA EN MEMORIA que se descarta al terminar.
// No es una transacción sobre la BD real que después se deshace: esa conexión solo se usa para leer.
const { calcularAmortizacionDiferida } = require('../engine/amortizacion');
const { interesFinalDeTabla } = require('../engine/colaCuotaFacturada');
const { calcExtracto } = require('../engine/extracto');
const { nuOptsDif, esBancolombiaBank, fechaPagoDeTarjeta } = require('./banco');
const { minimoEfectivo } = require('./extractoOficial');
const { addMonths } = require('./dates');
const { SQL_TASAS_DEL_MES } = require('./reglasInteres');
const { planCompleto } = require('./planReprogramado');

const MAX_OPCIONES = 8;

// Copia de la BD en memoria: esquema y filas, leídos con SELECT por la conexión que ya está abierta (así
// incluye lo que siga en el WAL). NO usar db.serialize(): devuelve memoria externa, que el sandbox de V8 de
// Electron prohíbe, y tumba el PROCESO entero, sin excepción que capturar (medido, dic-2026, Electron 33).
// `db.constructor` es la clase Database de better-sqlite3 que ya abrió la BD real. Del historial, la tabla más
// larga, solo van las últimas tasas publicadas de cada mes: son las únicas filas que lee un cálculo.
const SOLO_FILAS = { historial: 'id IN (' + SQL_TASAS_DEL_MES + ')' };
function copiaEnMemoria(db) {
  const mem = new db.constructor(':memory:');
  try {
    mem.pragma('foreign_keys = OFF');   // las filas entran en el orden de las tablas, no en el de sus claves
    const objetos = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
    mem.transaction(() => {
      objetos.filter(o => o.type === 'table').forEach(o => {
        mem.exec(o.sql);
        const nombre = '"' + o.name.replace(/"/g, '""') + '"';
        const filas = db.prepare('SELECT * FROM ' + nombre + (SOLO_FILAS[o.name] ? ' WHERE ' + SOLO_FILAS[o.name] : '')).raw().all();
        if (!filas.length) return;
        const insertar = mem.prepare('INSERT INTO ' + nombre + ' VALUES (' + filas[0].map(() => '?').join(',') + ')');
        filas.forEach(f => insertar.run(f));
      });
      objetos.filter(o => o.type !== 'table').forEach(o => mem.exec(o.sql));
    })();
    mem.pragma('foreign_keys = ON');
    return mem;
  } catch (e) { mem.close(); throw e; }
}

// Las cuotas de un plan desde el ciclo `desde`, más su interés final. `corrido` = cuántas cuotas del plan
// del banco van antes de la primera de esta tabla (las selladas), para numerar "2 de 3" como el banco.
function filasDelPlan(db, dif, desde, corrido, totalPlan) {
  const abonos = db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(dif.id);
  const opts = nuOptsDif(db, dif);
  const tabla = calcularAmortizacionDiferida(dif.monto, dif.tasa_mv, dif.num_cuotas, dif.fecha_compra, dif.fecha_primer_corte, abonos, opts).tabla;
  const limiteDe = fechaPagoDeTarjeta(db, dif.tarjeta_id);
  const limite = (corte) => (limiteDe ? limiteDe(String(corte).slice(0, 7), corte) : null);
  const filas = tabla.filter(q => q.fechaCorte.slice(0, 7) >= desde).map(q => {
    // El total es el redondeo de la cuota y el interés sale por resta: así capital + interés = total SIEMPRE.
    const capital = Math.round(q.cuotaCapital), total = Math.round(q.totalPagar);
    return {
      num: q.numCuota + corrido, de: totalPlan, ciclo: q.fechaCorte.slice(0, 7), corte: q.fechaCorte, limite: limite(q.fechaCorte),
      capital, interes: total - capital, total,
      // De qué está hecho el interés: lo que cobra por encima de su período es el de la cuota 1, que el banco
      // aplaza a la cuota 2 (o a la primera del plan nuevo, si se reprograma con solo la 1 facturada).
      detalle: {
        aplazado_cuota1: Math.round(q.interesTotal - q.interesPeriodo),
        cuota_facturada: Math.round(q.interesCuotaFacturada || 0),
      },
    };
  });
  const fin = interesFinalDeTabla(tabla, dif.tasa_mv, opts);
  if (fin && Math.round(fin.interes) > 0) {
    const corte = fin.corteReal || addMonths(dif.fecha_primer_corte, tabla.length), total = Math.round(fin.interes);
    filas.push({ interes_final: true, ciclo: fin.ciclo, corte, limite: limite(corte), capital: 0, interes: total, total });
  }
  return filas;
}

const resumen = (filas) => ({
  filas,
  interes: filas.reduce((s, f) => s + f.interes, 0),
  total: filas.reduce((s, f) => s + f.total, 0),
});

// ¿Qué tan seguro es el REPARTO del capital? La app conserva la cuota del plan original y mete las que sobran
// en las primeras. Con lo impreso en los extractos (NETFLIX 4->3 y APPLE 36->3) encaja igual otra regla:
// valor de la compra / cuotas que faltan. Donde las dos dan lo mismo, el reparto está confirmado; donde no,
// se avisa. Fuera de Bancolombia no hay ningún extracto reprogramado que lo respalde.
function certezaDelReparto(esBancolombia, monto, capitales) {
  if (!capitales) return 'iguales';
  if (!esBancolombia) return 'sin_confirmar';
  const n = capitales.length;
  let saldo = capitales.reduce((s, x) => s + x, 0);
  return capitales.every((cap, i) => {
    const alterno = i < n - 1 ? Math.min(monto / n, saldo) : saldo;
    saldo -= alterno;
    return Math.abs(alterno - cap) < 1;
  }) ? 'confirmado' : 'sin_confirmar';
}

// aplicar(db, compraId, body, registrar) -> { status, body }: la MISMA función que ejecuta la ruta real.
// Devuelve { status, body }. Una opción que el backend rechazaría sale con su `error`, sin tumbar las demás.
function simularReprogramacion(db, compraId, body, aplicar) {
  const b = Object.assign({}, body || {});
  const pedidas = Array.isArray(b.opciones) ? b.opciones : [b.num_cuotas_nuevas];
  delete b.opciones;
  const opciones = [...new Set(pedidas.map(n => parseInt(n, 10)))].filter(n => n >= 1 && n <= 120).slice(0, MAX_OPCIONES);
  if (!opciones.length) return { status: 400, body: { error: 'Indica al menos un número de cuotas entre 1 y 120.' } };
  const compra = db.prepare('SELECT c.*, p.nombre AS persona_nombre FROM compras c LEFT JOIN personas p ON p.id = c.persona_id WHERE c.id=?').get(compraId);
  if (!compra) return { status: 404, body: { error: 'Compra no encontrada' } };
  const plan = compra.diferida_id ? db.prepare('SELECT * FROM diferidas WHERE id=?').get(compra.diferida_id) : null;
  if (!plan) return { status: 400, body: { error: 'La compra no tiene un plan de cuotas vinculado.' } };

  // Una compra que ya se habia reprogramado trae aqui solo su saldo: el valor de la compra y el total del banco salen
  // del plan completo (helpers/planReprogramado.js).
  const completo = planCompleto(db, plan, compra), valorCompra = completo.valor || plan.monto;

  const T = compra.tarjeta_id;
  const esBancolombia = esBancolombiaBank(db, T);
  const minimo = (base, ciclo) => { const e = calcExtracto(base, T, ciclo); return e ? e.pagoMinimo : 0; };
  // Mínimo del mes con el plan de HOY: el calculado y el que muestra la app (cifra oficial y reversos).
  const hoyDe = {};
  const minimoHoy = (ciclo) => (hoyDe[ciclo] || (hoyDe[ciclo] = (() => {
    const calculado = minimo(db, ciclo);
    return { calculado, visible: Math.round(minimoEfectivo(db, T, ciclo, calculado) || 0) };
  })()));

  let vigente = null, facturadas = null, saldo = null, resultado;
  const mem = copiaEnMemoria(db);
  // Cada opción se aplica y se deshace DENTRO de la copia, para no copiar la BD una vez por opción.
  const conOpcion = (M) => {
    mem.exec('SAVEPOINT opcion');
    try {
      const r = aplicar(mem, compraId, Object.assign({}, b, { num_cuotas_nuevas: M }), () => {});
      if (r.status !== 200) return { cuotas: M, error: (r.body && r.body.error) || 'No se puede reprogramar a ' + M + ' cuotas.' };
      vigente = r.body.ciclo_vigente; facturadas = r.body.facturadas; saldo = r.body.saldo_restante;
      const hija = mem.prepare('SELECT * FROM diferidas WHERE id=?').get(r.body.hija_id);
      const filas = filasDelPlan(mem, hija, vigente, r.body.facturadas, M);
      filas.forEach(f => {
        // Lo que cambia es la diferencia entre los dos cálculos; se le suma a la cifra que la app muestra hoy.
        const antes = minimoHoy(f.ciclo);
        f.minimo_antes = antes.visible;
        f.minimo_despues = Math.max(0, Math.round(antes.visible + minimo(mem, f.ciclo) - antes.calculado));
      });
      return Object.assign({ cuotas: M }, resumen(filas), {
        reparto: certezaDelReparto(esBancolombia, valorCompra, r.body.capital_por_cuota),
        // Lo que enseña el simulador de Bancolombia: valor de la compra / cuotas, sin intereses.
        cifra_del_banco: esBancolombia ? Math.round(valorCompra / M) : null,
        bolsillo_liberado: r.body.bolsillo_liberado, saldo_favor_creado: r.body.saldo_favor_creado,
      });
    } finally { mem.exec('ROLLBACK TO opcion'); mem.exec('RELEASE opcion'); }
  };
  try { resultado = opciones.map(conOpcion); } finally { mem.close(); }

  // El plan de hoy, desde el mismo mes que las opciones, para medir el ahorro.
  let actual = null;
  if (vigente) {
    actual = Object.assign({ cuotas: completo.total }, resumen(filasDelPlan(db, plan, vigente, completo.selladas, completo.total)));
    resultado.forEach(o => { if (!o.error) o.ahorro = actual.interes - o.interes; });
  }
  return { status: 200, body: { ciclo: vigente, facturadas, saldo, tercero: compra.persona_nombre || null, actual, opciones: resultado } };
}

module.exports = { simularReprogramacion };
