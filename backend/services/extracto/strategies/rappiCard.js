// backend/services/extracto/strategies/rappiCard.js
// Estrategia de extracto para RappiCard (emisor Davivienda, franquicia Visa). El layout difiere de
// Bancolombia en dos cosas clave:
//   1) NO existe el sub-renglón "VR MONEDA ORIG ..." — RappiCard convierte todo a COP y no separa
//      compras internacionales (todas se muestran como compras COP normales). Por eso NO se limpia
//      nada extra y la tasa de interés internacional no aplica (tasa_intl_extracto = null).
//   2) La fecha de la transacción puede venir en formato Davivienda: DD/MM numérico o "DD MMM"
//      (mes en español abreviado, ej. "19 SEP"). Se ancla al INICIO de la línea para no confundir
//      la fecha con el bloque de cuotas "N/M" (que en RappiCard va después del monto, ej. "1/1").
//
// NOTA (calibración): el doc del banco describe el comportamiento financiero pero no el texto crudo
// exacto de cada línea (los ejemplos de §3.1 aparecen sin la fecha). El parser asume el formato
// estándar "fecha al inicio". Como el motor de cruce es conservador, si el layout real difiere las
// líneas simplemente no se cruzan y la IA concilia igual (sin regresión) — se afina con un PDF real.

const { parsearTabular, parseMontoCol } = require('../motorCruce');

// --- Layout REAL del PDF (calibrado con el extracto de julio-2026) ---------------------------------
// El "Detalle de transacciones" de RappiCard NO es tabular: al extraer el texto, cada celda cae en su
// PROPIA línea, en bloques de 9 campos por movimiento:
//     Virtual | 2026-07-15 | RAPPI | $23.180,00 | $23.180,00 | 1 de 1 | $0,00 | 0,0000% | 0,00%
//     canal   | fecha ISO  | desc  | valor tx   | capital fac | cuotas | pendiente | tasa MV | tasa EA
// Por eso `parsearTabular` (que exige fecha + monto en la MISMA línea) no cruzaba NADA en esta tarjeta:
// toda la conciliación caía sobre el LLM, sin la red determinista. Este parser reconstruye los bloques.
//
// Se emite el CAPITAL FACTURADO (2º monto), no el valor de la transacción: es lo que el banco cobra en
// ESTE ciclo y es lo que el motor compara — las cuotas de diferida se cruzan por `campo_monto:'capital'`
// (v4.3.2) y en una compra de contado ambos valores coinciden, así que sirve para los dos casos.
const RE_FECHA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
// El monto DEBE traer "$" o separador de miles. Sin esa exigencia, un entero pelado ("12345678", un
// numero de referencia) contaba como monto: la descripcion del comercio SI se parte en varias lineas
// (por ejemplo "COMERCIO DEMO" / "TECHNOLO"), asi que un fragmento numerico se colaria ANTES de los
// montos reales y desplazaria montos[1] del capital facturado al valor de la transaccion. Es la misma
// clase de bug que se corrigio en el parser tabular en v4.3.0 (caso "PAYPAL *TIENDA 12345678").
const RE_MONTO_SOLO = /^(?:\$\s*(-)?\s*\d[\d.]*(?:,\d{1,2})?|(-)?\s*\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/;
const RE_PCT_SOLO = /^\d{1,2}[.,]?\d{0,4}\s*%$/;
const RE_CUOTAS = /^(\d{1,3})\s*(?:de|\/)\s*(\d{1,3})$/i;

function parsearVertical(texto, opts) {
  const incluirNegativos = !!(opts && opts.incluirNegativos);
  const crudas = String(texto || '').split(/\r?\n/);
  const lineas = crudas.map(l => l.trim());
  const out = [];
  for (let i = 0; i < lineas.length; i++) {
    const mf = lineas[i].match(RE_FECHA_ISO);
    if (!mf) continue;
    const mes = parseInt(mf[2], 10), dia = parseInt(mf[3], 10);
    if (!(dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12)) continue;
    // Ventana hasta el siguiente movimiento (máx. 10 campos) — tolera bloques incompletos.
    const campos = [];
    for (let j = i + 1; j < lineas.length && campos.length < 10; j++) {
      if (RE_FECHA_ISO.test(lineas[j])) break;
      // `sep` = el PDF traía un espacio al final de este trozo, así que la palabra NO venía cortada
      // ("COMERCIO DEMO " + "TECHNOLO"). Sin espacio final es un corte a mitad de palabra y hay que
      // pegar los trozos directos ("Topper*Phantom-" + "Walle").
      if (lineas[j]) campos.push({ v: lineas[j], sep: /\s$/.test(crudas[j]) });
    }
    // La descripción del comercio SE PARTE en varias líneas cuando no cabe en la celda (confirmado en
    // los PDF reales, por ejemplo "Juego*Fantasma-" + "Verde" y "COMERCIO DEMO " + "TECHNOLO"). Se concatenan TODAS
    // las líneas de texto que preceden al primer campo numérico; quedarse con la primera truncaba el
    // nombre y debilitaba el cruce por descripción (Dice) contra la compra de la app.
    const partesDesc = [];
    let tasa = null, negativo = false, vistoNumero = false;
    const montos = [];
    campos.forEach(campo => {
      const c = campo.v;
      if (RE_CUOTAS.test(c)) { vistoNumero = true; return; }
      const mm = c.match(RE_MONTO_SOLO);
      if (mm) {
        vistoNumero = true;
        if (mm[1] || mm[2]) negativo = true;     // "$-90.000,00" → pago/reverso, no es una compra
        const v = parseMontoCol(c.replace('-', ''));
        if (v != null) montos.push(v);
        return;
      }
      if (RE_PCT_SOLO.test(c)) {
        vistoNumero = true;
        const v = parseFloat(c.replace('%', '').replace(',', '.')) / 100;
        if (v > 0 && tasa == null) tasa = Math.round(v * 1e6) / 1e6;
        return;
      }
      if (/^N\/A$/i.test(c)) { vistoNumero = true; return; }
      if (!vistoNumero) partesDesc.push(campo);
    });
    // Une los fragmentos respetando el espacio que el propio PDF ya traía al final de cada trozo.
    let descripcion = partesDesc.reduce((acc, p, k) => acc + (k && partesDesc[k - 1].sep ? ' ' : '') + p.v, '')
      .replace(/\s{2,}/g, ' ').trim() || null;
    if (descripcion && !/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3,}/.test(descripcion)) descripcion = null;
    // Los movimientos NEGATIVOS (pagos, reversos) se descartan del pool del matcher: no son compras.
    // Con `incluirNegativos` se emiten aparte para los detectores deterministas (ver parsearNegativos).
    // En un pago el capital facturado viene como "N/A", así que solo hay UN monto: el de la transacción.
    if (negativo) {
      if (incluirNegativos && descripcion != null && montos.length && montos[0] > 0) {
        out.push({ dia, mes, fecha: mf[1] + '-' + mf[2] + '-' + mf[3], descripcion,
          monto: montos[0], tasa, negativo: true, raw: [lineas[i]].concat(campos.map(x => x.v)).join(' | ') });
      }
      continue;
    }
    if (descripcion == null || !montos.length) continue;
    // 2º monto = capital facturado del periodo; si el bloque viene corto, cae al único disponible.
    // Si el capital es $0,00 (una compra que el extracto lista pero NO cobra en este periodo: ya venía
    // saldada) se cae al VALOR de la transacción, para que la compra igual cruce contra la de la app.
    // Descartarla la dejaría "sin cruce" y podría inducir un falso `compra_no_facturada`, que hoy es
    // una acción DESTRUCTIVA.
    let monto = montos.length >= 2 ? montos[1] : montos[0];
    if (!(monto > 0)) monto = montos[0];
    if (!(monto > 0)) continue;
    out.push({ dia, mes, descripcion, monto, tasa, raw: [lineas[i]].concat(campos.map(x => x.v)).join(' | ') });
  }
  return out;
}

// --- LECTOR de los dos diseños del extracto (dic-2026) ---------------------------------------------
// Calibrado con 15 extractos seguidos (oct-2025 a dic-2026) tal como los entrega services/pdfExtract.js.
// Hasta entonces esta estrategia leía el mínimo y los pagos pero NINGUNA compra: el texto llega con el
// movimiento entero en UNA línea y con la fecha en ISO, y ni `parsearVertical` (un campo por línea) ni el
// parser tabular (fecha DD/MM) lo reconocían. En esta tarjeta el cruce determinista nunca había corrido.
//
//   DISEÑO VIEJO (hasta nov-2026). La primera columna es el canal; los pagos van en NEGATIVO entre las compras:
//     Virtual 2026-03-14 RAPPI $23.180,00 $23.180,00 1 de 1 $0,00 0,0000% 0,00%
//     - 2026-03-20 PAGOS RAPPIPAY APP $-90.000,00 N/A N/A N/A 0% 0,00%
//   Una descripción larga se parte ARRIBA y ABAJO de su fila, que entonces llega sin nombre.
//   DISEÑO NUEVO (desde dic-2026). Sin canal, con el interés de CADA compra y la E.A. en la línea siguiente
//   (con el resto de la descripción). Los pagos y las devoluciones van en secciones propias y en POSITIVO:
//     2026-03-14 COMPRAS RAPPI $23.180,00 $23.180,00 1 de 1 $0,00 0,00% M.V. $0,00
//     APP 0,00% E.A.
//     Abonos / 2026-03-20 PAGOS RAPPIPAY APP $90.000,00          <- un pago, NO una compra
const IMPORTE = '\\d{1,3}(?:\\.\\d{3})*,\\d{2}';
const RE_FILA = /^(?:(Virtual|F[ií]sica|-)\s+)?(\d{4})-(\d{2})-(\d{2})(?:\s+|$)(.*)$/i;
const RE_CARGO = new RegExp('^(.*?)\\s*\\$\\s*(-)?\\s*(' + IMPORTE + ')\\s+(?:\\$\\s*(' + IMPORTE + ')|N/A)\\s+(?:(\\d{1,3})\\s+de\\s+(\\d{1,3})|N/A)'
  + '\\s+(?:\\$\\s*(' + IMPORTE + ')|N/A)\\s+(\\d{1,2}(?:,\\d{1,4})?)\\s*%\\s*(?:M\\.?\\s?V\\.?)?\\s*(?:\\$\\s*(' + IMPORTE + ')|(\\d{1,3}(?:,\\d{1,2})?)\\s*%)?$', 'i');
const RE_SOLO_VALOR = new RegExp('^(.+?)\\s*\\$\\s*-?\\s*(' + IMPORTE + ')$');
const RE_CONTINUA_EA = /^(.*?)\s*(\d{1,3}(?:,\d{1,2})?)\s*%\s*E\.?\s?A\.?$/i;
const RE_ENCABEZADO = /^(capital|valor|tarjeta\s+fecha|fecha|transacci[oó]n|del\s+periodo|periodo|facturado|cuotas|detalle\s+de|total|p[aá]gina)\b/i;
const esTextoSuelto = (l) => !!l && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(l) && !/[$%]/.test(l) && !RE_FILA.test(l) && !RE_ENCABEZADO.test(l) && !/\(titular\)$/i.test(l) && l.length <= 40;
const unir = (a, b) => (!a ? b : !b ? a : /[-*]$/.test(a) ? a + b : a + ' ' + b);
const pct = (s) => (s == null ? null : parseFloat(String(s).replace(',', '.')) / 100);

// La tasa mensual con la mayor precisión que da el papel. El diseño nuevo imprime la M.V. con dos decimales
// ("2,11%"), pero la E.A. trae más: (1 + E.A.)^(1/12) - 1. Solo se usa si las dos dicen lo mismo.
function tasaMensual(mvTexto, eaTexto) {
  const mv = pct(mvTexto), ea = pct(eaTexto);
  if (mv == null || !(mv > 0)) return null;
  const decimales = (String(mvTexto).split(',')[1] || '').length;
  if (decimales >= 4 || !(ea > 0)) return Math.round(mv * 1e6) / 1e6;
  const deEa = Math.pow(1 + ea, 1 / 12) - 1;
  return Math.round((Math.abs(deEa - mv) <= 0.00006 ? deEa : mv) * 1e6) / 1e6;
}

// { cargos: [{ fecha, dia, mes, descripcion, valor, capital, n, de, pendiente, tasa, interes }], pagos, devoluciones }
// con pagos y devoluciones como { fecha, concepto, monto }. Listas vacías si el texto no es de ninguno de los dos.
function leerMovimientos(texto) {
  const lineas = String(texto || '').split(/\r?\n/).map(l => l.replace(/\u00a0/g, ' ').trim()).filter(Boolean);
  const cargos = [], pagos = [], devoluciones = [];
  const usadas = new Set(), filas = [];
  let seccion = null;
  lineas.forEach((l, i) => {
    if (/^abonos$/i.test(l)) { seccion = 'abonos'; return; }
    if (/^devoluciones$/i.test(l)) { seccion = 'devoluciones'; return; }
    if (/^gastos de cobranza/i.test(l)) { seccion = 'fin'; return; }
    if (seccion === 'fin') return;
    const f = l.match(RE_FILA);
    if (!f) return;
    const mes = parseInt(f[3], 10), dia = parseInt(f[4], 10);
    if (!(dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12)) return;
    const fecha = f[2] + '-' + f[3] + '-' + f[4], resto = f[5].trim();
    if (seccion) {                                   // sección propia: el signo ya no dice nada
      const s = resto.match(RE_SOLO_VALOR);
      if (s) (seccion === 'abonos' ? pagos : devoluciones).push({ fecha, concepto: s[1].trim(), monto: parseMontoCol(s[2]) });
      return;
    }
    const m = resto.match(RE_CARGO);
    if (m) filas.push({ i, fecha, dia, mes, desc: m[1].trim(), m });
  });
  // La E.A. y el resto del nombre en la línea de abajo (diseño nuevo).
  filas.forEach(f => {
    const sig = lineas[f.i + 1], c = sig && f.m[10] == null ? sig.match(RE_CONTINUA_EA) : null;
    if (!c) return;
    f.ea = c[2]; f.desc = unir(f.desc, c[1].trim()); usadas.add(f.i + 1);
  });
  // El nombre partido alrededor de la fila (diseño viejo). Primero las filas SIN nombre, que son las que con
  // seguridad lo tienen fuera; después las de tres renglones, que solo se unen si sobran las dos vecinas.
  const libre = (j) => !usadas.has(j) && esTextoSuelto(lineas[j]);
  filas.filter(f => !f.desc).forEach(f => {
    if (libre(f.i - 1)) { f.desc = lineas[f.i - 1]; usadas.add(f.i - 1); }
    if (libre(f.i + 1)) { f.desc = unir(f.desc, lineas[f.i + 1]); usadas.add(f.i + 1); }
  });
  filas.filter(f => f.desc && f.ea == null).forEach(f => {
    if (!libre(f.i - 1) || !libre(f.i + 1)) return;
    f.desc = unir(unir(lineas[f.i - 1], f.desc), lineas[f.i + 1]); usadas.add(f.i - 1); usadas.add(f.i + 1);
  });
  filas.forEach(f => {
    const m = f.m, valor = parseMontoCol(m[3]);
    if (m[2]) {                                      // en negativo: un pago o el reverso de un comercio
      pagos.push({ fecha: f.fecha, concepto: f.desc, monto: valor });
      return;
    }
    cargos.push({
      fecha: f.fecha, dia: f.dia, mes: f.mes, descripcion: f.desc, valor,
      capital: m[4] != null ? parseMontoCol(m[4]) : null, n: m[5] ? parseInt(m[5], 10) : null, de: m[6] ? parseInt(m[6], 10) : null,
      pendiente: m[7] != null ? parseMontoCol(m[7]) : null, tasa: tasaMensual(m[8], f.ea != null ? f.ea : m[10]),
      interes: m[9] != null ? parseMontoCol(m[9]) : null,
    });
  });
  return { cargos, pagos, devoluciones };
}

// Los pedidos de Rappi salen impresos de varias formas ("RAPPI", "COMPRAS RAPPI APP", "DLO*RAPPI", "RAPPI
// COLOMBIA*DL") y en la app se registran como "Rappi": el parecido del nombre no alcanzaba para cruzarlos.
// Es una clave ADICIONAL para el cruce; la descripción impresa se conserva y también compite.
const RE_RAPPI = /^(?:COMPRAS\s+)?(?:DLO\*)?RAPPI(?:\s+(?:APP|COLOMBIA(?:\*DL)?))?$/i;

// Una compra a cuotas aunque diga "1 de 1": RappiCard REINICIA la numeración cuando cambia la tasa ("2 de 3"
// pasa a "1 de 2"), así que lo que delata al plan es que este mes no factura todo su valor.
const esPlan = (c) => c.de >= 2 || (c.capital > 0 && c.valor - c.capital > 1);

const MESES_LARGOS = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12 };
// El periodo facturado y la fecha límite. Los dos diseños los imprimen en columnas entrelazadas, pero en los
// dos el encabezado trae exactamente tres fechas y en el tiempo solo caben en un orden: desde < hasta < límite.
function leerPeriodo(texto) {
  const cabeza = String(texto || '').split(/\n\s*(?:Detalle de transacciones|Transacciones)\b/i)[0];
  const RE = /\b(\d{1,2})\s+(ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic)\.?\s+(\d{4})\b/gi;
  const vistas = new Set();
  let m;
  while ((m = RE.exec(cabeza)) !== null) {
    vistas.add(m[3] + '-' + String(MESES_LARGOS[m[2].toLowerCase().slice(0, 3)]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0'));
  }
  const f = [...vistas].sort();
  if (f.length !== 3) return null;
  const dias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  // Un ciclo dura cerca de un mes y el plazo, de una a tres semanas: con otra cosa se leyó mal.
  if (dias(f[0], f[1]) < 24 || dias(f[0], f[1]) > 36 || dias(f[1], f[2]) < 5 || dias(f[1], f[2]) > 25) return null;
  return { desde: f[0], corte: f[1], limite: f[2] };
}

// --- Movimientos NEGATIVOS (pagos de factura, reversos) -------------------------------------------
// Los detectores deterministas de la conciliacion los buscaban por su cuenta en el texto crudo, con
// una regex que exige la fecha en formato DD/MM/YYYY. RappiCard la imprime en ISO, asi que esa regex
// no casaba NUNCA: los pagos de esta tarjeta se quedaban sin cruce determinista y el comentario de
// arriba delegaba en alguien que estructuralmente no podia verlos. Aqui se emiten ya aplanados y con
// la fecha normalizada, que es lo que el detector necesita.
//
// Cubre los DOS layouts observados en PDF reales — cual sale depende de como el documento alinee sus
// celdas al extraer el texto, asi que hay que soportar ambos:
//   HORIZONTAL: "- 2025-09-26 PAGOS RAPPIPAY APP $-90.000,00 N/A N/A N/A 0% 0,00%"
//   VERTICAL:   un campo por linea, con la fecha ISO en su propio renglon (ver doc del banco, 1.1)
// Lo COMUN a los dos, y el ancla de este parser, es que la fecha va en ISO.
//
// Esa fecha es ademas lo que separa un MOVIMIENTO de la linea de RESUMEN que el extracto imprime unas
// lineas antes ("- Pagos (incluye abonos y cancelaciones) $-90.000,00"): el resumen NO lleva fecha, y
// contarlo sumaria el mismo pago dos veces.
const RE_NEG_ISO = /(\d{4})-(\d{2})-(\d{2})\s+(.+?)\s+\$\s*-\s*([\d][\d.]*(?:,\d{1,2})?)/;

function parsearNegativos(texto) {
  const leido = leerMovimientos(texto);
  if (leido.cargos.length || leido.pagos.length || leido.devoluciones.length) {
    return leido.pagos.concat(leido.devoluciones).map(p => ({ fecha: p.fecha, concepto: p.concepto, monto: Math.round(p.monto) })).filter(p => p.monto > 0 && p.concepto);
  }
  const out = [];
  const vistos = Object.create(null);
  const agregar = (fecha, concepto, monto) => {
    const c = String(concepto || '').replace(/\s{2,}/g, ' ').trim();
    const m = Math.round(Number(monto) || 0);
    // Debe haber texto de comercio/concepto, no solo numeros: evita tomar un renglon de cifras sueltas.
    if (!c || !/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3,}/.test(c) || !(m > 0)) return;
    const k = fecha + '|' + m;
    if (vistos[k]) return;                       // el mismo pago puede caer por los dos layouts
    vistos[k] = 1;
    out.push({ fecha: fecha || null, concepto: c, monto: m });
  };
  String(texto || '').split(/\r?\n/).forEach(raw => {
    const m = raw.trim().match(RE_NEG_ISO);
    if (m) agregar(m[1] + '-' + m[2] + '-' + m[3], m[4], parseMontoCol(m[5]));
  });
  parsearVertical(texto, { incluirNegativos: true }).forEach(b => {
    if (b.negativo) agregar(b.fecha, b.descripcion, b.monto);
  });
  return out;
}

const MESES = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, OCT: 10, NOV: 11, DIC: 12 };

// Extractor de fecha de RappiCard: DD/MM (o DD-MM) o "DD MMM", SIEMPRE anclado al inicio de la línea.
function parsearFechaRappi(linea) {
  const s = String(linea);
  // DD/MM | DD-MM (año opcional) al inicio.
  let m = s.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-]\d{2,4})?\b/);
  if (m) {
    const dia = parseInt(m[1], 10), mes = parseInt(m[2], 10);
    if (dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) return { dia, mes, raw: m[0] };
  }
  // "DD MMM" con mes en español abreviado al inicio (ej. "19 SEP", "20 OCT"). Se exige que el mes
  // sea EXACTAMENTE una de las 12 abreviaturas + límite de palabra, para no confundir una
  // descripción que empiece con número + palabra (ej. "20 MARMOLES") con una fecha "20 MAR".
  m = s.match(/^(\d{1,2})\s+(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|OCT|NOV|DIC)\b/i);
  if (m) {
    const dia = parseInt(m[1], 10);
    const mes = MESES[m[2].toUpperCase()];
    if (dia >= 1 && dia <= 31 && mes) return { dia, mes, raw: m[0] };
  }
  return null;
}

module.exports = {
  id: 'rappi_card',

  // RappiCard se identifica por el emisor Davivienda (mismo criterio que esRappiCard en el motor).
  aplica(banco /*, franquicia */) {
    const b = String(banco || '').toLowerCase();
    return b.includes('rappi') || b.includes('davivienda');
  },

  parsearLineas(texto) {
    // El cashback (~0,1% del consumo) aparece como línea propia pero NO es una compra: se descarta
    // antes de parsear. Sin limpiezaExtra (no hay VR MONEDA ORIG) y con el extractor de fecha propio.
    const limpio = String(texto || '')
      .split(/\r?\n/)
      .filter(l => !/cashback/i.test(l))
      .join('\n');
    // Los dos diseños reales primero. Se emite el CAPITAL facturado (lo que el banco cobra este mes y lo que
    // el motor compara); una compra que el extracto lista en $0 porque ya venía pagada va por su valor, para
    // que igual cruce y no parezca "no facturada".
    const cargos = leerMovimientos(limpio).cargos;
    if (cargos.length) {
      return cargos.filter(c => c.descripcion).map(c => ({
        dia: c.dia, mes: c.mes, descripcion: c.descripcion, clave: RE_RAPPI.test(c.descripcion) ? 'RAPPI' : undefined,
        monto: c.capital > 0 ? c.capital : c.valor, tasa: c.tasa,
        raw: c.fecha + ' ' + c.descripcion + ' ' + c.valor + ' ' + (c.de ? c.n + ' de ' + c.de : 'N/A'),
      }));
    }
    // Layout VERTICAL después (un campo por línea, visto con otra extracción del texto); si no reconoce nada
    // cae al tabular de siempre → un layout distinto no rompe nada (se comporta como antes del cambio).
    const vertical = parsearVertical(limpio);
    if (vertical.length) return vertical;
    return parsearTabular(limpio, { parsearFecha: parsearFechaRappi });
  },

  // Movimientos NEGATIVOS ya aplanados y con la fecha en ISO, para los detectores deterministas de la
  // conciliacion (routes/ia/_detectores.js). Metodo OPCIONAL del contrato: quien no lo implemente deja
  // al detector con su parseo del texto crudo, que es lo que siempre hizo.
  parsearNegativos,

  // Cada compra a cuotas con lo que el banco imprime de ella: saldo, tasa y (diseño nuevo) su interés del mes.
  parsearPlanes(texto) {
    return leerMovimientos(texto).cargos.filter(c => c.descripcion && esPlan(c) && c.capital > 0 && c.pendiente != null).map(c => ({
      fecha: c.fecha, descripcion: c.descripcion, valor: c.valor, cuota_n: c.n, cuota_m: c.de, cuota: c.capital, saldo: c.pendiente,
      tasa: c.tasa, interes: c.interes,
    }));
  },
  // El número de la cuota ("1 de 2") NO identifica al plan: RappiCard lo reinicia al cambiarle la tasa.
  reiniciaNumeracion: true,

  // Periodo facturado y fecha límite impresos: { desde, corte, limite } en ISO, o null.
  parsearPeriodo(texto) { return leerPeriodo(texto); },

  // Los intereses corrientes del mes. Aparecen en los dos desgloses del encabezado: si no dicen lo mismo, no
  // se devuelve nada (mejor no conciliar que conciliar contra una cifra mal leída).
  parsearIntereses(texto) {
    const RE = /intereses\s+corrientes(?:\s+del\s+mes)?\s*\+?\s*\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?)/gi;
    const vistos = new Set();
    let m;
    while ((m = RE.exec(String(texto || ''))) !== null) { const v = parseMontoCol(m[1]); if (v != null) vistos.add(v); }
    return vistos.size === 1 ? [...vistos][0] : null;
  },

  // Lee las cifras OFICIALES del encabezado del extracto (v5.7.0). Determinista: NO pasa por el LLM.
  // El layout vertical pone la etiqueta en una línea y el valor en la siguiente, así que se busca la
  // etiqueta y se toma el primer monto de las líneas siguientes. Se ignoran las líneas del "Detalle
  // pago mínimo" (que repiten la etiqueta) tomando la PRIMERA aparición, que es la del encabezado.
  parsearResumen(texto) {
    const ls = String(texto || '').split(/\r?\n/).map(l => l.trim());
    // Normaliza la etiqueta antes de comparar: espacio duro (U+00A0), dos puntos y el asterisco de
    // "Pago alternativo*" no deben impedir el match por una diferencia tipográfica.
    const norm = (s) => String(s).toLowerCase().replace(/ /g, ' ').replace(/[\s:*]+$/, '').replace(/\s+/g, ' ').trim();
    // El monto DEBE venir en formato colombiano estricto (miles de 3 en 3). Sin esa exigencia,
    // "$300.450.14" (el PDF imprime algunos ceros como "$0.00", con punto decimal) se leería como
    // 30.045.014 — cien veces el valor — porque parseMontoCol trata todos los puntos como miles.
    const RE_IMPORTE = /^\$\s*(-)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?)$/;
    // Otra etiqueta del encabezado corta la búsqueda. CRÍTICO: "Pago alternativo" está a solo 3 líneas
    // de "Pago mínimo" y vale 3,3 veces menos ($90.135 vs $300.450); si el importe propio no
    // matcheara por cualquier variación de render, la ventana caería sobre ÉL y se guardaría como
    // mínimo oficial un número plausible pero peligrosamente bajo. Al cortar, se cae a la segunda
    // aparición de la etiqueta (el bloque "Detalle pago mínimo"), que trae el MISMO valor correcto.
    const esOtraEtiqueta = (s) => /^(pago|saldo|cupo|periodo|fecha|total)\b/i.test(String(s).trim());
    const buscar = (etiquetas, ventana) => {
      for (let i = 0; i < ls.length; i++) {
        if (!etiquetas.includes(norm(ls[i]))) continue;
        for (let j = i + 1; j < Math.min(i + 1 + (ventana || 4), ls.length); j++) {
          if (!ls[j]) continue;
          const m = ls[j].match(RE_IMPORTE);
          if (m) { const v = parseMontoCol(ls[j].replace('-', '')); if (v != null) return m[1] ? -v : v; }
          if (esOtraEtiqueta(ls[j])) break;   // no invadir el importe de la etiqueta vecina
        }
      }
      return null;
    };
    // NIVEL 1 (el fiable): la etiqueta y su importe en la MISMA línea, como los imprime el bloque
    // "Detalle pago mínimo / Detalle pago total": `Pago mínimo $100.000,00`.
    //
    // Hace falta porque el encabezado entrelaza columnas y NO se puede deducir a qué columna
    // pertenece un importe suelto. Medido en marzo-2026: tras `Pago mínimo` viene `Cupo utilizado $`
    // y solo después `100.000,00` — la ventana del NIVEL 2 se corta en esa etiqueta ajena (y hace
    // bien: quitar esa guarda es lo que dejaría entrar el "Pago alternativo", que vale 3,3x menos).
    // Con la etiqueta pegada a su cifra no hay nada que adivinar.
    //
    // Se exige que TODO lo que precede al importe sea EXACTAMENTE la etiqueta. Comparar la línea
    // entera —y no un `startsWith`— es lo que descarta `Saldo pendiente de pago mínimo $0.00`, que
    // contiene la etiqueta y un importe, y que un ancla más laxa tomaría como el pago mínimo (con el
    // efecto de fijar $0 como cifra oficial del banco).
    const RE_ETIQUETA_IMPORTE = /^(.+?)\s+\$\s*(-)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?)$/;
    const buscarEnLinea = (etiquetas) => {
      for (const l of ls) {
        const m = l.match(RE_ETIQUETA_IMPORTE);
        if (!m || !etiquetas.includes(norm(m[1]))) continue;
        const v = parseMontoCol(m[3]);
        if (v != null) return m[2] ? -v : v;
      }
      return null;
    };

    // NIVEL 0 (diseño de dic-2026): las tres opciones de pago en una línea de rótulos y otra de importes:
    //     Pago alternativo* Pago mínimo Pago deuda total
    //     $30.000,00 $100.000,00 $450.000,00
    // Cada importe se toma por la POSICIÓN de su rótulo, y el mínimo solo vale si es el 30% que dice el pago
    // alternativo: con las columnas en otro orden no se devuelve nada en vez de fijar la cifra de al lado.
    const rotulos = ls.findIndex(l => /pago\s+alternativo\*?\s+pago\s+m[ií]nimo\s+pago\s+(?:deuda\s+)?total/i.test(l));
    if (rotulos !== -1) {
      const importes = (ls[rotulos + 1] || '').match(/\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?/g) || [];
      const [alt, min, tot] = importes.map(parseMontoCol);
      if (importes.length === 3 && min > 0 && tot >= min && Math.abs(alt - min * 0.3) <= 1) return { pago_minimo: min, pago_total: tot };
    }

    const out = {};
    // El NIVEL 2 se conserva como respaldo para el layout que sí resolvía (PDF de julio-2026).
    const pm = buscarEnLinea(['pago mínimo', 'pago minimo']) ?? buscar(['pago mínimo', 'pago minimo']);
    const pt = buscarEnLinea(['pago total']) ?? buscar(['pago total']);
    if (pm != null) out.pago_minimo = pm;
    if (pt != null) out.pago_total = pt;
    return out;
  },

  // Reglas específicas de RappiCard para el system prompt de la IA.
  reglasPrompt() {
    return [
      'R1. RappiCard (emisor Davivienda) usa un extracto UNICO en COP: NO existe seccion USD ni "compra internacional" con interes especial. Las compras hechas en el exterior ya vienen convertidas a COP y se muestran como compras normales. Por eso "tasas_intl_extracto" debe ser {} (vacio) y NUNCA reportes discrepancias de clasificacion internacional ni cobros de interes intl.',
      'R2. Las compras a 1 cuota aparecen con tasa 0,0000% (no generan interes si se pagan en el ciclo). Las compras diferidas (2 o mas cuotas) usan la tasa MV vigente y SI cobran interes desde la cuota 1 (a diferencia de Bancolombia, RappiCard no difiere el interes de la primera cuota).',
      'R3. El cashback (~0,1% del consumo, suele aparecer como "Cashback") NO es una compra ni un abono accionable: ignoralo por completo, nunca lo reportes como discrepancia.',
      'R4. "PAGOS RAPPIPAY APP" es SIEMPRE el PAGO que hizo el usuario de la factura anterior, NUNCA una compra, una cuota ni un desembolso. El signo NO lo decide: hasta nov-2026 se imprime en negativo entre las compras; desde dic-2026 va en POSITIVO dentro de la seccion "Abonos". Reportalo en "pagos_detectados" y NUNCA como compra_omitida ni diferida_omitida. La seccion "Devoluciones" (tambien en positivo) son reversos de compras: aplicales la regla 1b.',
      'R6. NUMERO DE CUOTA: cuando RappiCard cambia la tasa de una compra a cuotas REINICIA su numeracion (una compra a 3 cuotas que iba en "2 de 3" pasa a imprimirse "1 de 2") sin cambiar lo que falta por pagar. Si la cuota de este mes y el capital pendiente coinciden con los de la app, es el MISMO plan: NO lo reportes como cuota_reprogramada ni sugieras cambiar el numero de cuotas.',
      'R7. INTERES POR COMPRA: desde dic-2026 la ultima columna de cada compra trae su interes del mes y el total impreso de esa columna es MENOR que los "Intereses corrientes" del encabezado: lo que falta es el interes de la cuota del mes anterior entre su corte y el dia en que se pago. No es un error ni un cobro sin explicar. El backend compara tasa, interes y saldo de cada compra a cuotas; no dupliques esas diferencias.',
      'R5. COMPOSICION DEL PAGO MINIMO EN RAPPICARD (usala para cuantificar el impacto de cada discrepancia): pago minimo = capital facturado consumos del mes + intereses corrientes + intereses de mora + cuota de avances + otros cargos - saldo a favor. El "capital facturado consumos del mes" incluye las compras de 1 cuota por su valor COMPLETO (al 100%, NO un porcentaje) mas el capital de la cuota de cada diferida. Por lo tanto, una compra de contado de $X que sobra o falta en la app desplaza el pago minimo en $X exactos. NUNCA apliques un porcentaje (10%, 5%, etc.) que no aparezca impreso en el bloque "Detalle pago minimo" del extracto: ese bloque es la fuente de verdad y viene desglosado en el propio PDF.'
    ];
  }
};
