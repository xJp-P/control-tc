// backend/services/extracto/estrategiaBase.js
// CONTRATO de una estrategia de extracto + estrategia GENÉRICA de fallback.
//
// Una estrategia es un objeto con esta forma:
//   {
//     id: string,                                  // identificador legible
//     aplica(banco, franquicia) -> boolean,        // ¿esta estrategia maneja esta tarjeta?
//     parsearLineas(texto) -> [{ dia, mes, descripcion, monto, clave? }],  // parseo del layout del banco
//     reglasPrompt() -> string[]                   // reglas ESPECÍFICAS para el system prompt de la IA
//   }
//
// Métodos OPCIONALES que algunas estrategias añaden (quien no los implemente conserva el
// comportamiento por defecto; se invocan siempre con `typeof x === 'function'`):
//   parsearResumen(texto)    -> { pago_minimo, pago_total }   // cifras oficiales del encabezado
//   parsearNegativos(texto)  -> [{ fecha (ISO), concepto, monto }]
//        Movimientos negativos (pagos, reversos) ya aplanados y con la fecha normalizada, para los
//        detectores deterministas de la conciliación. Solo hace falta cuando el layout del banco no
//        cabe en la regex del detector, que espera fecha DD/MM/YYYY, concepto y monto en la MISMA
//        línea: RappiCard imprime la fecha en ISO y parte el movimiento en varios renglones.
//   parsearIntereses(texto)  -> number | null   // el cargo INTERESES CORRIENTES del extracto (Fase C,
//        oct-2026). Con él la conciliación compara el interés del banco contra el desglose de la app
//        de forma determinista; sin él esa comparación se le deja a la IA, como antes.
//   parsearPlanes(texto)     -> [{ fecha (ISO), descripcion, valor, cuota_n, cuota_m, cuota, saldo }]
//        Cada plan (compra a cuotas o avance) con el SALDO PENDIENTE que imprime el banco (v7.1.0). Con
//        él la conciliación compara el saldo de cada plan contra el de la app; sin él no se compara.
//        Si además trae `tasa` (mensual, decimal) o `interes` (el del mes), también se comparan (v7.2.0).
//   parsearPeriodo(texto)    -> { desde, corte, limite } | null   // fechas ISO impresas (v7.2.0). Con él las
//        fechas del extracto salen del papel y no de lo que lea la IA.
//   reiniciaNumeracion: true   // el banco reinicia el "N de M" de un plan al cambiarle la tasa: ese número no
//        sirve para decidir si un plan se reprogramó.
//
// El motor de cruce (motorCruce.cruzar) solo necesita parsearLineas; ia.js usa además reglasPrompt.
//
// La estrategia BASE es el fallback final del dispatcher: aplica a cualquier banco que no tenga una
// estrategia propia. Usa el parser tabular genérico (sin limpieza específica de ningún banco) y NO
// aporta reglas de prompt (solo las universales del system prompt). Es conservadora: si el layout no
// es tabular, parsearTabular simplemente no extrae líneas y el cruce queda vacío → la IA concilia sola.

const { parsearTabular } = require('./motorCruce');

const estrategiaBase = {
  id: 'generica',
  aplica() { return true; },                       // fallback: siempre aplica (se evalúa de último)
  parsearLineas(texto) { return parsearTabular(texto, {}); },
  reglasPrompt() { return []; }
};

module.exports = estrategiaBase;
