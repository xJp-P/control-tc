// public/js/ciclos.js — Aritmetica de ciclos de facturacion.
//
// OJO: estas funciones son ESPEJO DELIBERADO de backend/helpers/dates.js y backend/helpers/
// cortes.js. La duplicacion es intencional y esta documentada; NO se unifica. Si una cambia sin
// la otra, el frontend y el backend discrepan sobre a que mes pertenece una compra.


function todayISO() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function calcCicloLocal(fechaStr, diaCorte) { var d = new Date(fechaStr + 'T12:00:00'); var year = d.getFullYear(); var month = d.getMonth(); if (d.getDate() > (diaCorte || 30)) { month += 1; if (month > 11) { month = 0; year += 1; } } return year + '-' + String(month + 1).padStart(2, '0'); }
// Ciclo VIGENTE de una tarjeta según su día de corte: el ciclo que está corriendo hoy.
// Tras pasar el corte, es el del mes siguiente (ej. RappiCard corte 20, hoy 31-may → 2026-06).
function cicloVigente(diaCorte) { return calcCicloLocal(todayISO(), diaCorte); }
// Ciclo siguiente a 'YYYY-MM' (aritmetica directa). Espejo de helpers/cortes.siguienteCiclo (backend).
function cicloSiguiente(ciclo) { var a = String(ciclo).split('-'); var y = Number(a[0]), m = Number(a[1]) + 1; if (m > 12) { m = 1; y += 1; } return y + '-' + String(m).padStart(2, '0'); }
// Ciclo ANTERIOR a 'YYYY-MM' (aritmetica directa, espejo de cicloSiguiente). Lo pide la
// reprogramacion de saldo: un extracto llega despues de su corte, asi que lo que trae el papel
// pudo ser efectivo en el ciclo que factura y no en el que corre.
function cicloAnterior(ciclo) { var a = String(ciclo).split('-'); var y = Number(a[0]), m = Number(a[1]) - 1; if (m < 1) { m = 12; y -= 1; } return y + '-' + String(m).padStart(2, '0'); }
// Ciclo destino de una fecha CONSCIENTE del corte adelantado: espejo de helpers/cortes.cicloConCorte.
// Si hay corte real para el ciclo teorico de la fecha y la compra es POSTERIOR a ese corte, salta al
// siguiente ciclo (solo ADELANTO). cortesMap: { 'YYYY-MM': 'YYYY-MM-DD' } = tarjeta.cortes_custom.
// alSiguienteDesde = tarjeta.corte_al_siguiente_desde: donde el banco lo hace asi (Bancolombia Visa), lo comprado
// el MISMO dia del corte sale en el extracto siguiente. null en las demas tarjetas.
function cicloConCorteFront(fecha, diaCorte, cortesMap, alSiguienteDesde) { var teorico = calcCicloLocal(fecha, diaCorte); var corte = cortesMap && cortesMap[teorico]; if (corte && fecha > corte) return cicloSiguiente(teorico); return (alSiguienteDesde && fecha >= alSiguienteDesde && fecha >= (corte || corteDeCiclo(teorico, diaCorte || 30))) ? cicloSiguiente(teorico) : teorico; }
// Ciclo de una fecha en una tarjeta (GET /tarjetas/:id), con todas sus reglas. Espejo de helpers/cortes.cicloDeFechaTj.
function cicloDeFecha(tarjeta, fecha) { return cicloConCorteFront(fecha, tarjeta.dia_corte, tarjeta.cortes_custom || {}, tarjeta.corte_al_siguiente_desde); }
// Fecha de corte 'YYYY-MM-DD' de un ciclo 'YYYY-MM' dado el dia de corte (capado al ultimo dia del mes,
// ej. feb -> 28/29). Se usa en el spillover de diferidas: la diferida arranca en el corte del ciclo DESTINO.
function corteDeCiclo(ciclo, diaCorte) { var p = String(ciclo).split('-'); var y = Number(p[0]), m = Number(p[1]); var lastDay = new Date(y, m, 0).getDate(); var day = Math.min(diaCorte, lastDay); return new Date(y, m - 1, day).toISOString().slice(0, 10); }
// RappiCard no tiene una regla para la fecha limite (helpers/fechaPago.js): mientras no llegue el extracto, la que se
// muestra es la mas temprana que ha puesto. Explicacion del rotulo "Estimada" en Resumen y Pagos.
const FECHA_ESTIMADA = 'Tu banco no usa un plazo fijo: la app muestra el más corto que ha dado, para que no pagues tarde. Cuando llegue el extracto, fija la fecha que trae.';
