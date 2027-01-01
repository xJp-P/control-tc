'use strict';
// backend/helpers/planReprogramado.js — El plan COMPLETO de una compra a cuotas, como lo imprime el banco (v7.2.0).
//
// POR QUE EXISTE: al reprogramar un saldo ("Sellar y Renacer", routes/compras/cuotas.js) la app parte el plan en
// dos. Las cuotas ya facturadas quedan como compras de una cuota y lo que falta nace como una diferida nueva, cuyo
// monto es el SALDO y cuyas cuotas vuelven a empezar en 1. El banco no parte nada: sigue imprimiendo el valor de la
// compra y "2 de 3". Quien compare con el papel, o cambie las cuotas otra vez, necesita las dos mitades juntas.
//
// planCompleto(db, dif, compra) -> {
//   selladas   cuotas ya facturadas antes de este plan (0 en un plan que nunca se reprogramo)
//   total      el "de M" que imprime el banco
//   valor      valor de la compra: el saldo de la fila mas lo ya facturado. null si no se encuentran las cuotas
//   original   cuotas del plan con que nacio la compra, deducidas de su primera cuota; null si no se sabe
// }
function planCompleto(db, dif, compra) {
  const total = Number(dif.reprog_total) || Number(dif.num_cuotas);
  const selladas = Math.max(0, total - Number(dif.num_cuotas));
  const monto = Number(dif.monto) || 0;
  if (!selladas) return { selladas: 0, total, valor: monto, original: null };
  const sinSaber = { selladas, total, valor: null, original: null };
  const c = compra || db.prepare('SELECT * FROM compras WHERE diferida_id=? ORDER BY id LIMIT 1').get(dif.id);
  if (!c) return sinSaber;
  // Conservan la tarjeta, la fecha y la persona de la compra, y su numero esta en las notas ("Cuota 1/3 sellada…").
  // Si ese dia hubo otra compra reprogramada, se prefiere la del mismo nombre; si aun asi hay dos, no se adivina.
  const filas = db.prepare("SELECT descripcion, valor_cop, notas FROM compras WHERE tarjeta_id=? AND fecha=? AND persona_id IS ? AND diferida_id IS NULL AND notas LIKE 'Cuota %sellada por reprogramacion%'")
    .all(c.tarjeta_id, c.fecha, c.persona_id);
  const capitales = [];
  for (let i = 1; i <= selladas; i++) {
    const conEseNumero = filas.filter(f => Number((/^Cuota (\d+)\//.exec(f.notas) || [])[1]) === i);
    const mias = conEseNumero.length > 1 ? conEseNumero.filter(f => f.descripcion === c.descripcion) : conEseNumero;
    if (mias.length !== 1) return sinSaber;
    capitales.push(Number(mias[0].valor_cop) || 0);
  }
  const valor = Math.round((monto + capitales.reduce((s, x) => s + x, 0)) * 100) / 100;
  return { selladas, total, valor, original: capitales[0] > 0 ? Math.max(1, Math.round(valor / capitales[0])) : null };
}

module.exports = { planCompleto };
