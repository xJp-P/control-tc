// backend/routes/ia/_detectores.js
//
// Los bloques DETERMINISTAS de la conciliacion que no dependen del router ni del ctx: los dos
// detectores movidos VERBATIM desde ia.js (reversos y pagos omitidos) y, desde la Fase C (oct-2026),
// lo que el codigo sabe y no se le deja a la IA: la severidad por monto, el cargo de intereses contra
// el desglose de la app y las fechas corridas junto al corte. El factory de ia.js vuelve a colgar los
// dos detectores de module.exports porque son exports del backend pensados para pruebas.
const { parseMontoCol, dice, normalizarDesc, cruzar } = require('../../services/extracto/motorCruce');
const { calcExtracto } = require('../../engine/extracto');
const { calcularAmortizacionDiferida, calcularAmortizacionAvance, tasaQueCobra } = require('../../engine/amortizacion');
const { nuOptsDif, avanceOpts } = require('../../helpers/banco');
const { addMonths, addDays } = require('../../helpers/dates');
const { planCompleto } = require('../../helpers/planReprogramado');

// Fecha de una linea del extracto en ISO: "17/11/2026" (Bancolombia) o "2026-11-17" (RappiCard).
function fechaISO(s) {
  const iso = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[0];
  const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  let y = m[3]; if (y.length === 2) y = '20' + y;
  return y + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
}
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
// Linea NEGATIVA en pesos: [aut] DD/MM/YYYY  CONCEPTO  $ -NNN.NNN,NN
const RE_NEG = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+\$\s*-\s*([\d][\d.]*(?:,\d{1,2})?)/;

// ── Detección determinista de REVERSOS (devoluciones/refunds) ──────────────────
// Un reverso aparece en el extracto como un movimiento de valor NEGATIVO cuyo concepto es un
// COMERCIO (no "ABONO"/"PAGO"), con el nombre ACORTADO por el banco (ej. "LATAM AIR" por
// "LATAM AIRLINES COLOM"). Se cruza contra el HISTORIAL de la tarjeta por monto (valor absoluto,
// ±$2) + descripción difusa (Dice ≥ 0.4). Devuelve discrepancias tipo 'reverso_detectado' con
// accion_sugerida.operacion='reversar_compra' (o 'ninguna' + ya_aplicado si la compra ya está
// reversada -> idempotencia). Alcance v1: compras de 1 cuota en COP (las que el endpoint reversa).
// `lineasBanco` (OPCIONAL): mismos movimientos negativos aplanados por la estrategia del banco que
// consume detectarPagosOmitidos. Sin ese argumento se parsea el texto crudo, como siempre. Los dos
// detectores REPARTEN esas líneas a partir de UNA sola definición de pago (esConceptoDePago), así que
// cada línea la procesa uno solo: aquí se descartan las de PAGO/ABONO y allí se descartan las demás.

// Concepto de una línea NEGATIVA que es un PAGO del usuario (o un ajuste a su favor), no el reverso de
// un comercio. Las etiquetas reales de pago EMPIEZAN por ABONO o PAGO ("ABONO SUCURSAL VIRTUAL",
// "PAGO PSE", "PAGO ATH", "PAGOS RAPPIPAY APP") o dicen "SU PAGO" / "A FAVOR". Antes bastaba con que
// PAGO apareciera EN CUALQUIER PARTE, y el reverso de un comercio de Mercado Pago ("MERCADO
// PAGO*<comercio>") se descartaba en silencio como si fuera un pago (conciliación de sep-2026;
// "MERCADOPAGO" junto sí pasaba). La comparten los DOS detectores: es lo que sostiene el reparto.
// v7.1.0: la etiqueta de pago va seguida de un ESPACIO o termina ahi ("PAGO PSE", "ABONO SUCURSAL
// VIRTUAL"). "PAGO*<comercio>" es un COMERCIO que cobra por pasarela (el asterisco separa pasarela y
// comercio, igual que en "MERCADO PAGO*..."): su linea negativa es un reverso, no un pago tuyo. Con
// \b se leia como pago y, sumado a los abonos de octubre, cuadraba justo con el minimo.
function esConceptoDePago(c) {
  const t = String(c || '').trim();
  return /^(ABONOS?|PAGOS?)(?=\s|$)/i.test(t) || /\b(SU PAGO|SALDO A FAVOR|A FAVOR)\b/i.test(t);
}

// v7.1.0 (conciliacion de nov-2026): el banco devolvio PARTE de una compra -un credito menor que el
// cargo, con la MISMA autorizacion y la misma fecha- y la linea se perdia en silencio: no cuadraba con
// ninguna compra al peso y tampoco era un pago. Ahora, lo que no cruza al monto exacto se busca como
// reverso PARCIAL: una compra de contado MAYOR que el credito, del mismo comercio y anterior a el. La
// prueba fuerte es el cargo del propio extracto con la misma autorizacion y el valor de la compra; sin
// ella (otro layout, o un cargo de otro mes) se acepta solo si una compra destaca sobre las demas. Y lo
// que tampoco cruza en parte se REPORTA como credito sin compra: nunca vuelve a desaparecer.
const DICE_REVERSO_PARCIAL = 0.55;      // mas exigente que el total: aqui el monto ya no discrimina
const DIAS_REVERSO_PARCIAL = 120;       // una devolucion llega semanas despues de la compra, no antes
// Cargo POSITIVO con su numero de autorizacion: "123456 15/03/2029 COMERCIO $ 250.000,00 1/1 ..."
const RE_CARGO_AUT = /^(\d{4,8})\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+.+?\s+\$\s*(\d[\d.]*(?:,\d{1,2})?)/;

function detectarReversos(db, texto, tarjetaId, lineasBanco) {
  if (!texto || !tarjetaId) return [];
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  // + "NU": las líneas de Nu no son reversos de comercio (el detector de pagos no las toma).
  const esPago = (c) => esConceptoDePago(c) || /\bNU\b/i.test(c);
  const candidatos = [];
  const admitir = (concepto, monto, fecha, aut) => {
    const c = String(concepto || '').replace(/\s{2,}/g, ' ').trim();
    if (!c || c.length < 3 || esPago(c)) return;
    if (!/[A-Za-zÁÉÍÓÚÑ]{3,}/.test(c)) return;  // debe tener texto de comercio, no solo números
    const m = Number(monto);
    if (!(m > 0)) return;
    candidatos.push({ concepto: c, monto: m, fecha: fecha || null, aut: aut || null });
  };
  // Los CARGOS del extracto por numero de autorizacion (el '000000' de las lineas del sistema no cuenta).
  const cargosPorAut = {};
  if (Array.isArray(lineasBanco) && lineasBanco.length) {
    lineasBanco.forEach(l => admitir(l && l.concepto, l && l.monto, l && fechaISO(l.fecha)));
  } else {
    String(texto).split(/\r?\n/).forEach(raw => {
      const linea = raw.trim();
      const m = linea.match(RE_NEG);
      if (m) {
        const aut = (linea.match(/^(\d{4,8})\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s/) || [])[1] || null;
        admitir(m[2], parseMontoCol(m[3]), fechaISO(m[1]), aut);
        return;
      }
      const p = linea.match(RE_CARGO_AUT);
      if (p && !/^0+$/.test(p[1])) (cargosPorAut[p[1]] = cargosPorAut[p[1]] || []).push(parseMontoCol(p[3]));
    });
  }
  if (!candidatos.length) return [];
  // Historial de compras EJECUTABLES por el endpoint de reverso (1 cuota, COP, sin grupo/diferida).
  const compras = db.prepare(
    "SELECT id, descripcion, valor_cop, fecha, ciclo, persona_id, COALESCE(monto_bolsillo,0) AS monto_bolsillo, COALESCE(reversada,0) AS reversada " +
    "FROM compras WHERE tarjeta_id=? AND grupo_id IS NULL AND diferida_id IS NULL AND estado != 'diferida' AND COALESCE(valor_cop,0) > 0"
  ).all(tarjetaId);
  const item = (cand, c, score, parcial) => {
    const esTercero = c.persona_id != null;
    const valor = Math.round(c.valor_cop), monto = Math.round(cand.monto);
    return {
      tipo: 'reverso_detectado',
      descripcion: parcial
        ? 'El banco devolvió ' + fmt(monto) + ' de "' + cand.concepto + '": es un reverso PARCIAL de la compra #' + c.id + ' "' + c.descripcion + '" (' + fmt(valor) + ') y quedan '
          + fmt(valor - monto) + ' a cargo' + (parcial.gemelo ? ' (lleva la misma autorización que el cargo)' : ' (cruzado por nombre y fecha: confírmalo)')
          + (esTercero ? '. Es de un tercero: tras el reverso solo te debe lo que el banco no devolvió' : '') + '.'
        : 'El banco reversó "' + cand.concepto + '" por ' + fmt(cand.monto) + '. Coincide con la compra #' + c.id + ' "' + c.descripcion + '"' + (esTercero ? ' (de un tercero que ya reembolsó)' : '') + '.',
      valor_extracto: -monto,
      valor_app: valor,
      compra_id: c.id,
      // Ya aplicado no hay nada que hacer: es un aviso, no una alarma (en oct-2026 salia ALTA). Un parcial
      // cruzado solo por nombre baja a media: la accion es la misma, pero pide mirarlo antes.
      severidad: c.reversada ? 'baja' : (parcial && !parcial.gemelo ? 'media' : 'alta'),
      ya_aplicado: !!c.reversada,
      reverso: {
        concepto_extracto: cand.concepto, monto,
        compra_descripcion: c.descripcion, es_tercero: esTercero,
        reembolso: esTercero ? Math.round(c.monto_bolsillo) : 0, score: Math.round(score * 100) / 100,
        parcial: !!parcial, misma_autorizacion: !!(parcial && parcial.gemelo), queda: parcial ? valor - monto : 0
      },
      accion_sugerida: c.reversada
        ? { operacion: 'ninguna', parametros: {} }
        : { operacion: 'reversar_compra', parametros: { compra_id: c.id, monto } }
    };
  };
  const usados = {}, out = [], sinPareja = [];
  // Pasada 1: reverso TOTAL, monto exacto (±$2) + descripcion difusa (el banco acorta el nombre).
  candidatos.forEach(cand => {
    let best = null;
    compras.forEach(c => {
      if (usados[c.id]) return;
      if (Math.abs(Math.round(c.valor_cop) - Math.round(cand.monto)) > 2) return;
      const score = dice(normalizarDesc(cand.concepto), normalizarDesc(c.descripcion));
      if (score < 0.4) return;
      if (!best || score > best.score) best = { c, score };
    });
    if (!best) { sinPareja.push(cand); return; }
    usados[best.c.id] = 1;
    out.push(item(cand, best.c, best.score, null));
  });
  // Pasada 2: reverso PARCIAL, despues de la total para no quitarle a otra linea su compra exacta.
  sinPareja.forEach(cand => {
    const cands = [];
    compras.forEach(c => {
      if (usados[c.id]) return;
      if (!(Math.round(c.valor_cop) > Math.round(cand.monto) + 2)) return;          // devolvio MENOS que la compra
      if (cand.fecha && c.fecha) {
        const d = diasEntre(String(c.fecha).slice(0, 10), cand.fecha);
        if (d < -1 || d > DIAS_REVERSO_PARCIAL) return;
      }
      const score = dice(normalizarDesc(cand.concepto), normalizarDesc(c.descripcion));
      if (score < DICE_REVERSO_PARCIAL) return;
      const gemelo = !!(cand.aut && (cargosPorAut[cand.aut] || []).some(v => Math.abs(v - c.valor_cop) <= 2));
      cands.push({ c, score, gemelo });
    });
    cands.sort((a, b) => (b.gemelo - a.gemelo) || (b.score - a.score));
    const best = cands[0], segundo = cands[1];
    const claro = !!best && (best.gemelo ? !(segundo && segundo.gemelo) : (!segundo || segundo.score <= best.score - 0.1));
    if (claro) {
      usados[best.c.id] = 1;
      out.push(item(cand, best.c, best.score, { gemelo: best.gemelo }));
      return;
    }
    out.push({
      tipo: 'reverso_sin_compra',
      descripcion: 'El extracto trae un crédito de ' + fmt(cand.monto) + ' por "' + cand.concepto + '" que no corresponde '
        + (cands.length ? 'a una sola compra: hay ' + cands.length + ' posibles y la app no elige por ti' : 'a ninguna compra de contado de la app, ni completa ni en parte')
        + '. Puede ser el reverso de una compra a cuotas o de una que no registraste, o un ajuste del banco: revísalo.',
      valor_extracto: -Math.round(cand.monto), valor_app: null, compra_id: null,
      severidad: severidadPorMonto(cand.monto),
      candidatas: cands.slice(0, 4).map(x => ({ id: x.c.id, descripcion: x.c.descripcion, valor_cop: Math.round(x.c.valor_cop), fecha: x.c.fecha })),
      accion_sugerida: { operacion: 'ninguna', parametros: {} }
    });
  });
  return out;
}

// ── Un ABONO que el banco REVERSO el mismo dia no es un pago ─────────────────────────────────────────
// Conciliacion de nov-2026: el dia del pago el extracto traia un "ABONO SUCURSAL VIRTUAL", un "ABONO
// DEBITO AUTOMATICO" y, ese mismo dia, una "REVERSION DE ABONO" positiva por el valor exacto del debito.
// La IA sumo los dos abonos, vio que cuadraban con el pago que la app tenia registrado (que justamente
// incluia el debito) y dijo "coincide": el pago de la app estaba inflado en lo reversado. Aqui se
// empareja cada reversion con el abono que deshace (mismo monto, a un dia o menos), y ese abono deja de
// contar como pago en los dos sitios que lo sumaban: el cruce de pagos omitidos y lo que la IA reporta.

// Las lineas NEGATIVAS de PAGO/ABONO, con su monto exacto (centavos) y la fecha en ISO.
function lineasDePago(texto, lineasBanco) {
  const out = [];
  if (Array.isArray(lineasBanco) && lineasBanco.length) {
    // Se aplica el MISMO filtro esConceptoDePago que a las líneas crudas: es lo que sostiene el reparto
    // con detectarReversos (cada línea la procesa uno solo de los dos). Un reverso de comercio que llegue
    // por aquí no lleva ABONO/PAGO en el concepto y queda fuera, igual que en la rama cruda.
    lineasBanco.forEach(l => {
      const concepto = String((l && l.concepto) || '').replace(/\s{2,}/g, ' ').trim();
      const monto = Number(l && l.monto) || 0;
      if (!concepto || !esConceptoDePago(concepto) || !(monto > 0)) return;
      out.push({ concepto, monto, fecha: fechaISO(l && l.fecha) });
    });
  } else {
    String(texto || '').split(/\r?\n/).forEach(raw => {
      const m = raw.trim().match(RE_NEG);
      if (!m) return;
      const concepto = m[2].replace(/\s{2,}/g, ' ').trim();
      if (!concepto || !esConceptoDePago(concepto)) return;
      const monto = parseMontoCol(m[3]);
      if (!(monto > 0)) return;
      out.push({ concepto, monto, fecha: fechaISO(m[1]) });
    });
  }
  return out;
}

// Lineas POSITIVAS que deshacen un pago: "REVERSION DE ABONO", "REVERSO DE PAGO", "ANULACION ABONO".
const RE_REVERSION_PAGO = /(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\s+((?:REVERSI[OÓ]N|REVERSO|ANULACI[OÓ]N)\s+(?:DEL?\s+)?(?:ABONO|PAGO)S?\b[^$]*?)\s*\$\s*(\d[\d.]*(?:,\d{1,2})?)/i;
function reversionesDePago(texto) {
  const out = [];
  String(texto || '').split(/\r?\n/).forEach(raw => {
    const m = raw.trim().match(RE_REVERSION_PAGO);
    if (!m) return;
    const monto = parseMontoCol(m[3]);
    if (monto > 0) out.push({ concepto: m[2].replace(/\s{2,}/g, ' ').trim(), monto, fecha: fechaISO(m[1]) });
  });
  return out;
}

// Cada reversion se queda con UN abono: el de su mismo monto (±$1), a un dia o menos, el mas cercano.
// Devuelve los pares y los abonos que SI fueron pago (`efectivos`).
function emparejarReversiones(pagos, reversiones) {
  const usados = new Set(), pares = [];
  reversiones.forEach(r => {
    let best = -1, bestDias = 0, bestDif = 0;
    pagos.forEach((p, i) => {
      if (usados.has(i)) return;
      const dif = Math.abs(p.monto - r.monto);
      if (dif > 1) return;
      const d = (p.fecha && r.fecha) ? Math.abs(diasEntre(p.fecha, r.fecha)) : 0;
      if (d > 1) return;
      if (best === -1 || d < bestDias || (d === bestDias && dif < bestDif)) { best = i; bestDias = d; bestDif = dif; }
    });
    if (best !== -1) { usados.add(best); pares.push({ pago: pagos[best], reversion: r }); }
  });
  return { pares, efectivos: pagos.filter((_, i) => !usados.has(i)) };
}

// Los pares abono/reversion del extracto y, si la app registro como pago lo que el banco reverso, la
// discrepancia. Comparacion contra los pagos de la app de esos dias (±3: el usuario registra el pago el
// dia que lo ve): un pago igual a lo efectivo MAS lo reversado, o igual a lo reversado, esta inflado.
function detectarAbonosReversados(db, texto, tarjetaId, lineasBanco) {
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  const vacio = { pares: [], discrepancias: [] };
  if (!texto) return vacio;
  const { pares, efectivos } = emparejarReversiones(lineasDePago(texto, lineasBanco), reversionesDePago(texto));
  if (!pares.length) return vacio;
  const pagosApp = tarjetaId
    ? db.prepare("SELECT id, fecha, monto, ciclo FROM pagos WHERE tarjeta_id=? AND COALESCE(moneda,'COP')='COP'").all(tarjetaId)
    : [];
  const out = { pares: [], discrepancias: [] };
  pares.forEach(par => {
    const f = par.pago.fecha, r = par.pago.monto;
    const cerca = (x, dias) => !f || (x && Math.abs(diasEntre(String(x).slice(0, 10), f)) <= dias);
    const efectivoDia = efectivos.filter(p => cerca(p.fecha, 1)).reduce((s, p) => s + p.monto, 0);
    out.pares.push({ fecha: f, concepto: par.pago.concepto, concepto_reversion: par.reversion.concepto, monto: Math.round(r * 100) / 100, efectivo_dia: Math.round(efectivoDia * 100) / 100 });
    const enVentana = pagosApp.filter(p => cerca(p.fecha, 3));
    const sumaDia = pagosApp.filter(p => cerca(p.fecha, 1)).reduce((s, p) => s + Number(p.monto || 0), 0);
    const inflado = enVentana.filter(p => Math.abs(Number(p.monto) - (efectivoDia + r)) <= 2 || Math.abs(Number(p.monto) - r) <= 2);
    const sumaInflada = !inflado.length && sumaDia > 0 && Math.abs(sumaDia - (efectivoDia + r)) <= 2;
    if (!inflado.length && !sumaInflada) return;
    const valorApp = inflado.length ? Number(inflado[0].monto) : sumaDia;
    out.discrepancias.push({
      tipo: 'abono_reversado',
      descripcion: 'El "' + par.pago.concepto + '" de ' + fmt(r) + (f ? ' del ' + f : '') + ' lo reversó el banco ("' + par.reversion.concepto + '"): no pagó nada. '
        + 'Ese día el pago efectivo fue ' + fmt(efectivoDia) + ' y la app tiene ' + fmt(valorApp) + ', que incluye lo reversado. Corrige el pago en la pestaña Pagos.',
      valor_extracto: Math.round(efectivoDia), valor_app: Math.round(valorApp), compra_id: null,
      pago_ids: inflado.length ? inflado.map(p => p.id) : pagosApp.filter(p => cerca(p.fecha, 1)).map(p => p.id),
      reversado: Math.round(r * 100) / 100, fecha: f,
      severidad: severidadPorMonto(r),
      accion_sugerida: { operacion: 'ninguna', parametros: {} },
    });
  });
  return out;
}

// Lo que la IA lista en "pagos_detectados" sumando un abono reversado: deja de "coincidir" y lo dice.
// Devuelve cuantos marco.
function marcarPagosReversados(resu, pares) {
  if (!resu || !Array.isArray(resu.pagos_detectados) || !pares || !pares.length) return 0;
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  let n = 0;
  resu.pagos_detectados.forEach(pd => {
    if (!pd) return;
    const monto = Number(pd.monto) || 0;
    const fd = /^\d{4}-\d{2}-\d{2}/.test(String(pd.fecha || '')) ? String(pd.fecha).slice(0, 10) : null;
    const par = pares.find(p => (!p.fecha || !fd || Math.abs(diasEntre(p.fecha, fd)) <= 1)
      && (Math.abs(monto - p.monto) <= 2 || Math.abs(monto - (p.efectivo_dia + p.monto)) <= 2));
    if (!par) return;
    pd.coincide_con_pago_app = false;
    pd.reversado = true;
    pd.monto_efectivo = Math.round(par.efectivo_dia);
    pd.nota = 'Incluye ' + fmt(par.monto) + ' de un abono que el banco reversó: el pago efectivo de ese día fue ' + fmt(par.efectivo_dia) + '.';
    n++;
  });
  return n;
}

// "Coincide con un pago tuyo" lo dice la BD, no la IA: un pago del extracto coincide si la app tiene uno del mismo
// valor (o varios del mismo dia que lo suman) a no mas de 3 dias. Devuelve cuantos coinciden.
function cruzarPagosDetectados(db, resu, tarjetaId, desde, hasta) {
  if (!resu || !Array.isArray(resu.pagos_detectados) || !tarjetaId || !desde || !hasta) return 0;
  const mios = db.prepare("SELECT substr(fecha,1,10) fecha, SUM(monto) total, GROUP_CONCAT(monto) montos FROM pagos WHERE tarjeta_id=? AND COALESCE(moneda,'COP')='COP' AND substr(fecha,1,10) BETWEEN ? AND ? GROUP BY substr(fecha,1,10)")
    .all(tarjetaId, addDays(desde, -5), addDays(hasta, 5))
    // Un extracto marcado como pagado sin su fila en pagos (los hay antiguos) tambien cuenta.
    .concat(db.prepare("SELECT substr(fecha_pagado,1,10) fecha, monto_pagado total, monto_pagado montos FROM extractos WHERE tarjeta_id=? AND COALESCE(monto_pagado,0)>0 AND substr(fecha_pagado,1,10) BETWEEN ? AND ?")
      .all(tarjetaId, addDays(desde, -5), addDays(hasta, 5)));
  let n = 0;
  resu.pagos_detectados.forEach(pd => {
    if (!pd) return;
    const monto = Math.abs(Number(pd.monto) || 0);
    const fd = /^\d{4}-\d{2}-\d{2}/.test(String(pd.fecha || '')) ? String(pd.fecha).slice(0, 10) : null;
    pd.coincide_con_pago_app = monto > 0 && mios.some(p => (!fd || Math.abs(diasEntre(p.fecha, fd)) <= 3)
      && [p.total].concat(String(p.montos).split(',').map(Number)).some(v => Math.abs(v - monto) <= 2));
    if (pd.coincide_con_pago_app) n++;
  });
  return n;
}

// ── Detección determinista de PAGOS-DE-FACTURA omitidos ────────────────────────
// Un "ABONO SUCURSAL VIRTUAL" (negativo) suele ser el pago que saldó el extracto ANTERIOR (regla 1).
// Este detector reconoce esas líneas (mismo parser que reversos, pero quedándose con los conceptos de
// PAGO/ABONO en vez de excluirlos) y las clasifica de forma DETERMINISTA: si el monto de una línea —o
// la suma de varias líneas fraccionadas— cuadra (~1%) con el pago mínimo o el pago total que la app
// calcula para el ciclo anterior, es un PAGO-DE-FACTURA; si ese extracto aún NO está registrado en la
// app, propone la acción registrar_pago (marca ese ciclo como pagado vía POST /extractos/registrar-pago).
// La tolerancia es ~1% (no ±$2) porque el mínimo/total que calcula la app diverge del real del banco por
// el interés revolvente no modelado (ver "Limitaciones Conocidas"): 1% cubre esa divergencia (~0,7%
// observada) y aún separa limpiamente un abono-a-capital, que es un orden de magnitud menor. Los pagos
// que NO cuadran (abonos a capital, remanentes, parciales) NO se auto-registran: quedan informativos en
// "pagos_detectados" por la ambigüedad de "liquidación dirigida" (documentada). Alcance v1: COP.
// `lineasBanco` (OPCIONAL) son los movimientos negativos que la estrategia del banco ya aplanó, con la
// fecha normalizada a ISO — hoy solo RappiCard, vía estrategia.parsearNegativos. Sin ese argumento el
// detector parsea el texto crudo, que es lo que siempre hizo (Bancolombia y el resto, sin cambio).
// Hacía falta porque `reNeg` exige la fecha en DD/MM/YYYY y RappiCard la imprime en ISO: ahí la regex
// no casaba NUNCA y los pagos de esa tarjeta no tenían cruce determinista.
function detectarPagosOmitidos(db, texto, tarjetaId, ciclo, lineasBanco) {
  if (!texto || !tarjetaId || !ciclo) return [];
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  // Conceptos de PAGO/ABONO (subconjunto del esPago de reversos, SIN "NU"): las líneas que toma este
  // detector son justo las que reversos excluye → ninguna línea la procesan ambos.
  // PLURALES: el `\b` de cierre hacía que "\bPAGO\b" NO matcheara "PAGOS RAPPIPAY APP" (el concepto real
  // de RappiCard/Davivienda), así que esa línea se caía de los DOS detectores y rompía el invariante de
  // arriba (el de reversos sí la matchea: su regex no lleva `\b` final, así que casa por prefijo).
  // La MISMA definición que usa detectarReversos (esConceptoDePago, dentro de lineasDePago): antes cada
  // uno tenía su regex y el reparto dependía de mantenerlas sincronizadas a mano.
  // v7.1.0: un abono que el banco REVERSO el mismo dia no fue un pago y no entra en la suma de abonos
  // fraccionados (con el, la suma podia cuadrar con el minimo y proponer registrar un pago inflado).
  const { efectivos } = emparejarReversiones(lineasDePago(texto, lineasBanco), reversionesDePago(texto));
  const lineas = efectivos.map(l => ({ concepto: l.concepto, monto: Math.round(l.monto), fecha: l.fecha })).filter(l => l.monto > 0);
  if (!lineas.length) return [];

  // Ciclo anterior: el pago del extracto se aplica al mes previo (regla 1).
  const cicloPrev = addMonths(ciclo + '-01', -1).slice(0, 7);
  const extPrev = db.prepare('SELECT id, estado, COALESCE(monto_pagado,0) mp FROM extractos WHERE tarjeta_id=? AND ciclo=?').get(tarjetaId, cicloPrev);
  // Si el extracto anterior ya está pagado o tiene algún abono registrado, el pago YA está reflejado en
  // la app → nada que proponer (evita duplicar el pago del usuario). Belt-and-suspenders con el endpoint.
  if (extPrev && (extPrev.estado === 'pagado' || extPrev.mp > 0)) return [];
  const pagosReg = db.prepare("SELECT 1 FROM pagos WHERE tarjeta_id=? AND ciclo=? AND tipo='abono_extracto' AND (moneda='COP' OR moneda IS NULL) LIMIT 1").get(tarjetaId, cicloPrev);
  if (pagosReg) return []; // ya hay un pago de factura registrado para ese ciclo

  let pmPrev = 0, ptPrev = 0;
  try { const calc = calcExtracto(db, tarjetaId, cicloPrev, false); if (calc) { pmPrev = Math.round(calc.pagoMinimo || 0); ptPrev = Math.round(calc.pagoTotal || 0); } } catch (e) { return []; }
  if (!(pmPrev > 0) && !(ptPrev > 0)) return [];

  const cuadra = (monto, ancla) => ancla > 0 && Math.abs(monto - ancla) <= Math.max(5, Math.round(ancla * 0.01));
  const clasif = (monto) => cuadra(monto, ptPrev) ? 'total' : (cuadra(monto, pmPrev) ? 'minimo' : null);
  const mkDisc = (monto, fecha, tipoPago, descripcion) => ({
    tipo: 'pago_omitido',
    descripcion,
    severidad: 'media',
    pago: { ciclo: cicloPrev, monto, tipo_pago: tipoPago, fecha: fecha || null },
    accion_sugerida: { operacion: 'registrar_pago', parametros: { tarjeta_id: tarjetaId, ciclo: cicloPrev, monto, fecha: fecha || null, moneda: 'COP' } }
  });
  const txt = (monto, tipoPago, concepto) => 'El extracto muestra un pago de ' + fmt(monto) + ' ("' + concepto + '") que salda el extracto del ciclo ' + cicloPrev + ' (' + (tipoPago === 'total' ? 'pago total' : 'pago minimo') + '). La app aun no lo tiene registrado.';

  // Caso 1: una línea individual cuadra con el mínimo o el total.
  const matched = lineas.map(l => ({ l, tp: clasif(l.monto) })).filter(x => x.tp);
  if (matched.length) {
    return matched.map(x => mkDisc(x.l.monto, x.l.fecha, x.tp, txt(x.l.monto, x.tp, x.l.concepto)));
  }
  // Caso 2: pago fraccionado — ninguna línea cuadra sola, pero la SUMA sí (ej. mínimo pagado en varios abonos).
  if (lineas.length >= 2) {
    const suma = lineas.reduce((s, l) => s + l.monto, 0);
    const tp = clasif(suma);
    if (tp) {
      const fecha = lineas[lineas.length - 1].fecha;
      return [mkDisc(suma, fecha, tp, 'El extracto muestra ' + lineas.length + ' abonos que suman ' + fmt(suma) + ' y saldan el extracto del ciclo ' + cicloPrev + ' (' + (tp === 'total' ? 'pago total' : 'pago minimo') + '). La app aun no lo tiene registrado.')];
    }
  }
  return [];
}

// ── SEVERIDAD por monto (escala del director, oct-2026) ─────────────────────────────────────────────
// La IA calificaba a ojo: en la conciliacion de septiembre-2026 una diferencia de intereses de decenas de
// miles de pesos salio como BAJA. La severidad de una discrepancia que mueve plata la decide su impacto en el pago
// minimo, no el modelo: mas de ALTA -> alta; desde MEDIA hasta ALTA -> media; por debajo -> baja.
const UMBRAL_SEVERIDAD_ALTA = 20000;
const UMBRAL_SEVERIDAD_MEDIA = 2000;
function severidadPorMonto(monto) {
  const a = Math.abs(Number(monto) || 0);
  if (a > UMBRAL_SEVERIDAD_ALTA) return 'alta';
  if (a >= UMBRAL_SEVERIDAD_MEDIA) return 'media';
  return 'baja';
}
// Recalcula la severidad de toda discrepancia con impacto en dinero y deja la de la IA en `severidad_ia`
// cuando no coincide. Las que no mueven el pago minimo (fechas, cifra oficial, reversos) conservan la
// suya, y un posible falso positivo sigue en baja: ahi la severidad dice "dudoso", no "cuanto".
function calibrarSeveridad(discrepancias) {
  let cambiadas = 0;
  (discrepancias || []).forEach(d => {
    if (!d || d.posible_falso_positivo) return;
    const imp = Number(d.impacto_pago_minimo);
    if (!isFinite(imp) || imp === 0) return;
    const s = severidadPorMonto(imp);
    if (d.severidad !== s) { d.severidad_ia = d.severidad || null; d.severidad = s; cambiadas++; }
  });
  return cambiadas;
}

// ── Los intereses que la IA manda PARTIDOS (v7.2.0) ─────────────────────────────────────────────────
// Medido en la primera conciliacion real del diseño nuevo de RappiCard: en vez de un renglon con el cargo del
// banco, la IA mando dos con sus partes (la cuota del mes anterior y el periodo). Ninguno traia el total, asi que
// se quedaban al lado del renglon de la app: la misma plata contada dos veces.
// Un renglon de la IA es una parte si no propone ninguna accion, no tiene un tipo propio y habla de intereses (o
// vale justo una de las partes conocidas). Dos frenos para no esconder otra cosa: si la lista solo cierra dejando
// alguno, ese no era de intereses y se queda; y si nada la cierra, solo salen los que juntos dan la diferencia de
// intereses o caben en ella: lo que nombra otro cargo, o pesa mas que todos los intereses, se queda.
const OTRO_CARGO = /\bmora\b|moratori|cuota de manejo|comisi[oó]n|seguro|\bgmf\b|4\s*x\s*1\.?000|\biva\b|impuesto/i;
const DENTRO_DE_INTERESES = ['clasificacion_incorrecta', 'tasa_intl_incorrecta'];
function quitarPartesDeIntereses(resu, diferencia, impacto, partes) {
  const TOL = 5;
  const imp = (d) => Math.round(Number(d.impacto_pago_minimo) || 0);
  const vale = (v) => v != null && partes.some(p => Math.abs(p) >= 1 && Math.abs(Math.abs(Number(v)) - Math.abs(p)) <= 2);
  const esParte = (d) => {
    if (!d || d.determinista || !(!d.tipo || d.tipo === 'otro' || /^interes/.test(d.tipo))) return false;
    const op = d.accion_sugerida && d.accion_sugerida.operacion;
    if (op && op !== 'ninguna') return false;
    return vale(d.valor_extracto) || vale(d.impacto_pago_minimo) || (imp(d) !== 0 && /inter[eé]s/i.test(d.descripcion || ''));
  };
  const cand = resu.discrepancias.filter(esParte);
  if (!cand.length) return [];
  // Con mas de 10 no se prueban todas las combinaciones; ninguna lista real se acerca.
  const grupos = cand.length > 10 ? [] : Array.from({ length: 1 << cand.length }, (_, k) => cand.filter((_d, i) => k & (1 << i))).sort((a, b) => a.length - b.length);
  const queSume = (objetivo, min) => grupos.find(g => g.length >= min && Math.abs(g.reduce((s, d) => s + imp(d), 0) - objetivo) <= TOL);
  const resto = resu.discrepancias.filter(d => d && !cand.includes(d) && !DENTRO_DE_INTERESES.includes(d.tipo)).reduce((s, d) => s + imp(d), 0);
  const cierra = diferencia != null ? queSume(diferencia - impacto - resto, 0) : null;
  const juntos = queSume(impacto, 2) || [];
  const quedan = cierra || cand.filter(d => !juntos.includes(d) && (OTRO_CARGO.test(d.descripcion || '') || Math.abs(imp(d)) > Math.abs(impacto) + TOL));
  const quitados = cand.filter(d => !quedan.includes(d));
  resu.discrepancias = resu.discrepancias.filter(d => !quitados.includes(d));
  return quitados;
}
// Una compra mal clasificada o con otra tasa internacional cambia el interes: su plata ya esta en el renglon de
// intereses. Se marca para que la pantalla no la sume otra vez. La que cobra el extracto SIGUIENTE no esta ahi.
function marcarDentroDeIntereses(resu, mv) {
  const intl = mv && mv.desglose_intereses && mv.desglose_intereses.intl_compras;
  const despues = !!(intl && intl.hechas_en < mv.ciclo);
  let n = 0;
  (resu.discrepancias || []).forEach(d => {
    if (!d || !DENTRO_DE_INTERESES.includes(d.tipo) || d.efecto_mes_siguiente != null) return;
    if (despues) { d.impacto_pago_minimo = 0; return; }
    d.dentro_de_intereses = true; n++;
  });
  return n;
}
// Los intereses los explica UNA sola voz: el renglon de la app, con las cifras del papel y las suyas (v7.2.0). En el
// extracto de diciembre la IA conto otra cuenta en su resumen (una parte explicada y un resto sin causa) encima de
// un renglon que decia otra cosa. De su explicacion salen los intereses y el "sin explicar": lo que explica la lista
// lo suma la pantalla. La mora es otro cargo y se queda.
const DE_INTERESES = /inter[eé]s(?:es)?\b(?!\s+(?:de\s+mora|moratori))/i, SIN_EXPLICAR = /residual|sin explicar|no explicad|por explicar|sin causa/i;
function unaSolaVozDeIntereses(resu) {
  const c = resu && resu.conciliacion_pago_minimo;
  if (!c || !Array.isArray(c.explicacion)) return 0;
  let n = 0;
  c.explicacion = c.explicacion.map(x => {
    const frases = String(x == null ? '' : x).split(/(?<=\.)\s+(?=[A-ZÁÉÍÓÚÑ¿])|(?<=;)\s+/);
    const i = frases.findIndex(f => DE_INTERESES.test(f) || SIN_EXPLICAR.test(f));
    if (i === -1) return x;
    n++;
    return frases.slice(0, i).join(' ').replace(/;\s*$/, '.').trim();      // lo que sigue continua esa cuenta
  }).filter(x => String(x || '').trim());
  return n;
}
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
// Donde el papel separa los intereses, el calculo de la app queda a unos pesos: lo que no pase de aqui no es una diferencia.
const MARGEN_INTERES = 20;
const mesDe = (ciclo) => MESES[Number(String(ciclo).slice(5, 7)) - 1];
const enLetras = (f) => Number(String(f).slice(8, 10)) + ' de ' + mesDe(f);
// Por que el interes del periodo de la app no es el del banco. La app NO usa meses fijos: cuenta los dias entre
// SUS cortes (siempre el mismo dia del mes), y el banco corre el suyo cuando cae en viernes o sabado. Solo se
// afirma si los dias explican de verdad la diferencia; si no, no se inventa una causa.
function causaDelPeriodo(resu, dg, porCompra, diferencia) {
  const P = dg.periodo_app;
  if (!P || !(P.dias > 0) || !porCompra.dias || !porCompra.desde) return '';
  const dif = porCompra.dias - P.dias;
  if (!dif) return resu.discrepancias.some(d => d && d.tipo === 'tasa_plan_distinta') ? ', por la compra que el banco cobra con otra tasa' : '';
  const efecto = (Number((dg.componentes || {}).periodo) || 0) * dif / P.dias;
  if (efecto * diferencia <= 0 || Math.abs(efecto) < Math.abs(diferencia) / 2) return '';
  const previo = addDays(porCompra.desde, -1), cortes = [];
  if (previo !== P.desde) cortes.push('el corte anterior del banco fue el ' + enLetras(previo) + ' y la app cuenta desde el ' + enLetras(P.desde));
  if (porCompra.corte !== P.hasta) cortes.push('este mes el banco cortó el ' + enLetras(porCompra.corte) + ' y la app cuenta hasta el ' + enLetras(P.hasta));
  return (Math.abs(diferencia - efecto) > Math.max(20, Math.abs(efecto) * 0.05) ? ', sobre todo porque' : ', porque')
    + ' el banco contó ' + porCompra.dias + ' días y la app ' + P.dias + (cortes.length ? ' (' + cortes.join('; ') + ')' : '');
}

// ── El cargo INTERESES CORRIENTES contra el DESGLOSE de la app ───────────────────────────────────────
// La cifra del banco la lee la estrategia (parsearIntereses) y la de la app viene con su desglose por
// causa (services/movimientos.js). Con las dos, la diferencia y su severidad son aritmetica: no se le
// dejan al modelo, que en septiembre-2026 la atribuyo a "revolving" y la califico baja. Reemplaza el
// item de intereses que haya armado la IA (el que trae la cifra del banco como valor_extracto y no
// propone ninguna accion): nunca toca una discrepancia accionable.
// `fechaCorteBanco` (opcional): el corte que imprime el extracto. Si difiere del de la app, el periodo
// del banco tiene otros dias y eso se descuenta ANTES de leer el resto: en oct-2026 el banco corto el 31
// (un dia mas de periodo) y, sin ese descuento, la diferencia que quedaba "parecia" el desfase del intl
// por coincidencia de tamano, cuando era el abono parcial del mes anterior.
// `porCompra` (opcional, v7.2.0): { interes_impreso, dias } cuando el banco imprime el interes de CADA compra
// (RappiCard desde dic-2026). Con eso la diferencia se reparte con cifras del papel, sin modelar nada.
function conciliarIntereses(resu, mv, interesBanco, fechaCorteBanco, porCompra) {
  const dg = mv && mv.desglose_intereses;
  if (!(Number(interesBanco) >= 0) || !dg || !Array.isArray(resu.discrepancias)) return null;
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  const banco = Math.round(Number(interesBanco) * 100) / 100;
  const app = Number(dg.total_app) || 0;
  const impacto = Math.round(app - banco);          // + la app cobra de MAS que el banco, - de MENOS
  const antes = resu.discrepancias.length;
  resu.discrepancias = resu.discrepancias.filter(d => {
    if (!d || d.determinista || d.valor_extracto == null || Math.abs(Number(d.valor_extracto) - banco) > 2) return true;
    const op = d.accion_sugerida && d.accion_sugerida.operacion;
    return !!(op && op !== 'ninguna');
  });
  const reemplazadas = antes - resu.discrepancias.length;
  const impreso = porCompra && porCompra.interes_impreso != null ? Number(porCompra.interes_impreso) : null;
  const minBanco = (resu.pago_minimo_oficial && resu.pago_minimo_oficial.valor) || (resu.conciliacion_pago_minimo && resu.conciliacion_pago_minimo.pago_minimo_extracto);
  const difMinimo = (Number(minBanco) > 0 && mv.pago_minimo_app != null) ? Math.round(Number(mv.pago_minimo_app) - Number(minBanco)) : null;
  const c = dg.componentes || {};
  // Lo que la app cuenta de la cuota del mes anterior, y lo demas: las dos partes que el papel separa.
  const appAnterior = (Number(c.cuota_facturada_hasta_pago) || 0) + (Number(c.cola_ultima_cuota) || 0), appPeriodo = app - appAnterior;
  const partesIa = quitarPartesDeIntereses(resu, difMinimo, impacto, [impacto].concat(impreso != null ? [impreso, banco - impreso, impreso - appPeriodo, banco - impreso - appAnterior] : []));
  const fp = dg.cuota_facturada;
  const intlDe = dg.intl_compras && dg.intl_compras.hechas_en;
  const partes = [
    ['periodo', c.periodo], ['cuota facturada hasta el pago' + (fp && fp.devenga_hasta ? ' (' + fp.devenga_hasta + ')' : ''), c.cuota_facturada_hasta_pago],
    ['interés diferido de cuotas 1', c.interes_cuota1_diferido], ['arrastre de reprogramaciones', c.arrastre_reprogramacion],
    ['última cuota de planes terminados', c.cola_ultima_cuota], ['compras internacionales' + (intlDe ? ' de ' + mesDe(intlDe) : ''), c.intl_compras_1_1],
  ].filter(p => Math.round(Number(p[1]) || 0) !== 0).map(p => p[0] + ' ' + fmt(p[1]));
  // 1) Dias de periodo: si el banco corto otro dia, su periodo tiene otros dias que la app no cuenta.
  const dias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  let ajusteCorte = 0, textoCorte = '';
  if (fechaCorteBanco && dg.corte && dg.corte_anterior && fechaCorteBanco !== dg.corte) {
    const diasApp = dias(dg.corte_anterior, dg.corte), extra = dias(dg.corte, fechaCorteBanco);
    if (diasApp > 0 && extra && Math.abs(extra) <= 5) {
      ajusteCorte = (Number(c.periodo) || 0) * extra / diasApp;
      textoCorte = 'El banco cortó el ' + fechaCorteBanco + ' (' + Math.abs(extra) + (Math.abs(extra) === 1 ? ' día ' : ' días ') + (extra > 0 ? 'después' : 'antes') + ' que la app): eso '
        + (extra > 0 ? 'suma' : 'resta') + ' unos ' + fmt(Math.abs(ajusteCorte)) + ' de periodo que la app no cuenta. ';
    }
  }
  // 2) Lo que queda tras ese descuento: banco - (app + ajuste). Negativo = el banco cobro MENOS.
  const resto = Math.round(banco - app - ajusteCorte);
  let lectura = textoCorte;
  if (impreso != null && banco - impreso >= -1) {
    const anterior = banco - impreso, periodo = impreso - appPeriodo, cola = anterior - appAnterior;
    const calcula = (d) => 'calcula ' + fmt(Math.abs(d)) + (d > 0 ? ' de menos' : ' de más');
    lectura = 'De los intereses del extracto, ' + fmt(impreso) + ' son de tus compras a cuotas este mes' + (porCompra.dias ? ' (' + porCompra.dias + ' días)' : '')
      + (anterior >= 1 ? ' y ' + fmt(anterior) + ' los generó la cuota del mes pasado entre su corte y el día en que la pagaste' : '') + '. ';
    if (Math.abs(banco - app) < MARGEN_INTERES && Math.abs(periodo) < MARGEN_INTERES) lectura += 'La diferencia (' + fmt(Math.abs(banco - app)) + ') está dentro del margen del cálculo.';
    else {
      const partesApp = [];
      if (Math.abs(periodo) >= 1) partesApp.push(calcula(periodo) + (anterior >= 1 ? ' en la primera parte' : '') + causaDelPeriodo(resu, dg, porCompra, periodo));
      if (anterior >= 1 && appAnterior < 1) partesApp.push('no cuenta la segunda parte');
      else if (Math.abs(cola) >= 1) {
        partesApp.push(calcula(cola) + (anterior >= 1 ? ' en la segunda' : ' por la cuota del mes pasado')
          + (fp && fp.devenga_hasta && !/^dia real/.test(fp.segun || '') ? ', porque no tiene registrado ese pago y lo supone el ' + enLetras(fp.devenga_hasta) : ''));
      }
      lectura += (partesApp.length ? 'La app ' + partesApp.join(partesApp.length > 1 && partesApp[0].includes(',') ? '; y ' : ' y ') + '. ' : '') + 'No es un cobro equivocado del banco.';
    }
  } else
  if (Math.abs(resto) < UMBRAL_SEVERIDAD_MEDIA) lectura += (textoCorte ? 'Descontado eso, la' : 'La') + ' diferencia (' + fmt(Math.abs(resto)) + ') está dentro del margen del cálculo.';
  else {
    const abonos = (fp && Array.isArray(fp.abonos_al_extracto_anterior)) ? fp.abonos_al_extracto_anterior.filter(a => fp.devenga_hasta && a.fecha < fp.devenga_hasta) : [];
    const base = (textoCorte ? 'Descontado eso, quedan ' : 'Quedan ') + fmt(Math.abs(resto)) + (resto > 0 ? ' que el banco cobra de más' : ' que el banco cobra de menos');
    if (abonos.length && resto < 0) {
      // Medido en oct-2026 (investigacion/interes_bancolombia/veredicto_interes.js): un abono parcial
      // SI apaga parte de la cuota facturada, pero no toda; el orden exacto aun no se identifica.
      lectura += base + ': el extracto anterior tuvo abonos antes del ' + fp.devenga_hasta + ', y el banco descuenta parte de la cuota facturada con cada abono (la app aún no lo calcula).';
    } else {
      lectura += base + ' sin causa identificada por la app.';
    }
  }
  const item = {
    tipo: 'intereses_corrientes',
    descripcion: 'El extracto cobra ' + fmt(banco) + ' de intereses corrientes y la app ' + fmt(app) + (partes.length > 1 ? ' (' + partes.join(' + ') + ')' : '') + '. ' + lectura,
    valor_extracto: banco, valor_app: app, impacto_pago_minimo: impacto,
    severidad: severidadPorMonto(impacto), compra_id: null, desglose: c,
    accion_sugerida: { operacion: 'ninguna', parametros: {} },
  };
  resu.discrepancias.push(item);
  const calladas = unaSolaVozDeIntereses(resu);
  return { extracto: banco, app, diferencia: Math.round(banco - app), ajuste_corte: Math.round(ajusteCorte), resto, reemplazo_ia: reemplazadas, partes_ia: partesIa.length, explicaciones_ia: calladas };
}

// ── Compras con la FECHA CORRIDA junto al corte ─────────────────────────────────────────────────────
// Que la app y el banco difieran en un dia en la fecha de una compra es inocuo... salvo en el borde
// del corte, que es justo donde un dia la cambia de mes (hubo un caso real en jul-2026).
// Se avisa solo ahi, para no llenar la lista de ruido. Informativo: no hay nada que aplicar.
function detectarFechasCorridas(cruce, fechaCorte) {
  if (!cruce || !fechaCorte) return [];
  const dias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  const out = [];
  (cruce.matches || []).forEach(m => {
    if (!m || (m.tipo && m.tipo !== 'compra') || !m.fecha_app || m.dia_extracto == null || m.mes_extracto == null) return;
    const fa = String(m.fecha_app).slice(0, 10);
    const mesA = Number(fa.slice(5, 7)), mesE = Number(m.mes_extracto);
    let y = Number(fa.slice(0, 4));
    if (mesA === 1 && mesE === 12) y -= 1; else if (mesA === 12 && mesE === 1) y += 1;
    const fe = y + '-' + String(mesE).padStart(2, '0') + '-' + String(Number(m.dia_extracto)).padStart(2, '0');
    const d = dias(fa, fe);
    if (!d || Math.abs(d) > 2) return;
    const aCorte = Math.min(dias(fa, fechaCorte), dias(fe, fechaCorte));
    if (aCorte < 0 || aCorte > 2) return;
    out.push({
      tipo: 'fecha_corrida',
      descripcion: 'Compra "' + (m.descripcion_app || ('#' + m.compra_id)) + '": la app la tiene el ' + fa + ' y el banco el ' + fe + ', ' + (aCorte ? 'a ' + aCorte + (aCorte === 1 ? ' día' : ' días') + ' del corte' : 'el día del corte')
        + ' (' + fechaCorte + '). Hoy cuadra, pero en el borde del corte un día la cambia de mes: confirma la fecha.',
      severidad: 'baja', compra_id: m.compra_id, fecha_app: fa, fecha_extracto: fe,
      accion_sugerida: { operacion: 'ninguna', parametros: {} },
    });
  });
  return out;
}

// ── Segundo cruce, sobre lo que el primero dejo SIN PAREJA ──────────────────────────────────────────
// El cruce principal empareja compra a compra con ±1 dia, y se le escapan dos cosas que el banco
// imprime en UNA linea (conciliacion de oct-2026): (a) una compra DIVIDIDA entre personas (dos partes
// en la app contra una sola linea del banco por la suma), y (b) la cuota de un plan cuya fecha la app
// tiene corrida mas de un dia (un plan nuevo a 3 cuotas, ademas dividido, con tres dias de diferencia).
// Aqui se vuelven a cruzar las lineas sobrantes contra las compras divididas SUMADAS por grupo (±1
// dia) y contra los planes NUEVOS del ciclo, sumados por grupo si son divididos (±7 dias: la fecha del
// plan es justo lo que se quiere comparar). OJO con el monto de un plan: en su linea el banco imprime
// primero el VALOR de la compra y despues la cuota, y el parser se queda con el mayor; por eso el plan
// se compara por su valor total (`planes`: Map compra_id -> { monto }), no por el capital de la cuota.
// Cada match trae `partes` (los compra_id reales).
function cruzarSobrantes(cruce, mv, planes) {
  const lineas = (cruce && cruce.lineasSinMatch) || [];
  if (!lineas.length || !mv) return { matches: [] };
  const yaCruzadas = new Set(((cruce && cruce.matches) || []).map(m => String(m.compra_id)));
  const porClave = new Map();
  const sumar = (clave, base, monto, id) => {
    const g = porClave.get(clave) || Object.assign({ partes: [], monto: 0 }, base);
    g.monto += Number(monto) || 0; g.partes.push(id); porClave.set(clave, g);
  };
  (mv.compras || []).forEach(c => {
    if (c && c.grupo_id && !yaCruzadas.has(String(c.id))) sumar('c:' + c.grupo_id, { id: 'grupo:' + c.grupo_id, tipo: 'compra', descripcion: c.descripcion, fecha: c.fecha }, c.total, c.id);
  });
  const sueltos = [];
  (mv.diferidas || []).forEach(d => {
    const id = d && d.compra_id;
    const plan = id != null && planes ? planes.get(String(id)) : null;
    if (!plan || yaCruzadas.has(String(id))) return;
    if (d.grupo_id) sumar('d:' + d.grupo_id, { id: 'plan:' + d.grupo_id, tipo: 'diferida', descripcion: d.etiqueta, fecha: d.fecha }, plan.monto, id);
    else sueltos.push({ id: 'plan:' + id, tipo: 'diferida', descripcion: d.etiqueta, fecha: d.fecha, monto: Number(plan.monto) || 0, partes: [id] });
  });
  const todos = [...porClave.values(), ...sueltos];
  const comoCompra = g => ({ id: g.id, descripcion: g.descripcion, fecha: g.fecha, total: Math.round(g.monto * 100) / 100 });
  const estrategia = { parsearLineas: () => lineas };
  const matches = [];
  const correr = (lista, tolDias) => {
    if (!lista.length) return;
    const r = cruzar('', { COP: lista.map(comoCompra) }, estrategia, { tolDias });
    const porId = new Map(lista.map(g => [g.id, g]));
    (r.matches || []).forEach(m => { const g = porId.get(m.compra_id); if (g) matches.push(Object.assign({}, m, { tipo: g.tipo, partes: g.partes, fecha_app: g.fecha })); });
  };
  correr(todos.filter(g => g.tipo === 'compra'), 1);
  correr(todos.filter(g => g.tipo === 'diferida'), 7);
  return { matches };
}

// Fecha (YYYY-MM-DD) de una linea del extracto, tomando el año de la fecha de la app (con el salto de año).
function fechaDeLinea(m) {
  const fa = String(m.fecha_app || '').slice(0, 10);
  if (!fa || m.dia_extracto == null || m.mes_extracto == null) return null;
  const mesA = Number(fa.slice(5, 7)), mesE = Number(m.mes_extracto);
  let y = Number(fa.slice(0, 4));
  if (mesA === 1 && mesE === 12) y -= 1; else if (mesA === 12 && mesE === 1) y += 1;
  return y + '-' + String(mesE).padStart(2, '0') + '-' + String(Number(m.dia_extracto)).padStart(2, '0');
}

// ── Compras que el banco cobra al 0% y la app tiene como INTERNACIONALES (y al reves) ───────────────
// El banco imprime la tasa en cada linea: 0,0000% es una compra nacional, una tasa > 0 es una compra
// internacional que acumula interes. Si la app las clasifica distinto, el interes intl de la app esta
// mal y ningun modelo lo arregla: en oct-2026 tres compras de comercios locales (una dividida) le
// sumaban miles de pesos de interes que el banco no cobra, y la IA no lo vio.
// Solo para tarjetas donde la bandera intl cobra interes (aplicaIntInternacional). Propone una accion
// (marcar_nacional / marcar_internacional) que actua sobre TODAS las partes de una compra dividida.
// Ese interes NO esta en este extracto (v7.2.0): el banco lo cobra en el SIGUIENTE. Por eso no explica nada del
// minimo que se concilia: va en `efecto_mes_siguiente`, con el mes que lo cobra.
// `costoDe(compra_id, tasa)`: { interes, ciclo } que la app le calcula a esa compra como internacional, con la
// tasa dada (null = la que ya tiene). Es la misma cuenta que hara al aplicar la accion (helpers/interesIntl.js).
function detectarClasificacionIntl(cruce, sobrantes, mv, costoDe) {
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  const porId = new Map(((mv && mv.compras) || []).map(c => [String(c.id), c]));
  const casos = [];
  ((cruce && cruce.matches) || []).forEach(m => {
    if ((m.tipo || 'compra') !== 'compra') return;
    const c = porId.get(String(m.compra_id));
    if (c) casos.push({ m, partes: [c] });
  });
  ((sobrantes && sobrantes.matches) || []).forEach(m => {
    if (m.tipo !== 'compra') return;
    const partes = (m.partes || []).map(id => porId.get(String(id))).filter(Boolean);
    if (partes.length) casos.push({ m, partes });
  });
  const out = [];
  casos.forEach(({ m, partes }) => {
    const bancoIntl = Number(m.tasa_extracto) > 0 ? true : (m.tasa_cero_extracto ? false : null);
    if (bancoIntl == null) return;                       // la linea no dice nada de la tasa
    const appIntl = partes.some(p => p.es_internacional);
    if (appIntl === bancoIntl) return;
    const ids = partes.map(p => p.id);
    const valor = partes.reduce((s, p) => s + (Number(p.total) || 0), 0);
    const desc = partes[0].descripcion;
    const dividida = partes.length > 1 ? ' Es una compra dividida: se corrigen sus ' + partes.length + ' partes.' : '';
    const tasa = bancoIntl ? Number(m.tasa_extracto) : null;
    const costos = partes.map(p => costoDe(p.id, tasa));
    const interes = costos.reduce((s, x) => s + x.interes, 0), cobra = costos[0].ciclo;
    const despues = cobra > mv.ciclo, mes = mesDe(cobra);
    const signo = bancoIntl ? -1 : 1;                    // + la app cobra de mas, - de menos
    out.push({
      tipo: 'clasificacion_incorrecta',
      descripcion: (!bancoIntl
        ? 'El banco cobra "' + desc + '" al 0%: es nacional. La app la tiene como internacional y ' + (despues ? 'le sumaría ' + fmt(interes) + ' de interés en el extracto de ' + mes : 'le suma ' + fmt(interes) + ' de interés') + ' que el banco no cobra.'
        : 'El banco cobra "' + desc + '" con ' + (tasa * 100).toFixed(4).replace('.', ',') + '% mensual: es internacional. La app la tiene como nacional'
          + (despues ? '. Su interés, unos ' + fmt(interes) + ', lo cobra el extracto de ' + mes + ', no este.' : ' y le faltan unos ' + fmt(interes) + ' de interés.')) + dividida,
      valor_extracto: Math.round(m.monto), valor_app: Math.round(valor), compra_id: ids[0], compra_ids: ids,
      impacto_pago_minimo: despues ? 0 : signo * interes, ...(despues ? { efecto_mes_siguiente: signo * interes } : {}),
      severidad: severidadPorMonto(interes), determinista: true,
      accion_sugerida: { operacion: bancoIntl ? 'marcar_internacional' : 'marcar_nacional', parametros: bancoIntl ? { compra_ids: ids, tasa_intl: tasa } : { compra_ids: ids } },
    });
  });
  return out;
}

// ── La fecha de un plan NUEVO que la app y el banco tienen distinta ─────────────────────────────────
// Con la gracia de Bancolombia, el interes de la cuota 1 corre desde la fecha del plan hasta el primer
// corte y lo cobra la cuota 2: cada dia de diferencia es plata del mes siguiente (en un plan grande de
// oct-2026, tres dias eran miles de pesos). Medido despues en el extracto siguiente (v7.2.0): el banco cuenta
// desde SU fecha, la que imprime en la linea. Es un aviso con la cifra, no una accion.
// `planesNuevos`: Map compra_id -> { monto, tasa } de los planes cuyo primer corte cae en este ciclo.
function detectarFechasPlanes(cruce, sobrantes, planesNuevos) {
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  if (!planesNuevos || !planesNuevos.size) return [];
  const dias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  const candidatos = [];
  ((cruce && cruce.matches) || []).forEach(m => { if (m.tipo === 'diferida') candidatos.push({ m, partes: [m.compra_id] }); });
  ((sobrantes && sobrantes.matches) || []).forEach(m => { if (m.tipo === 'diferida') candidatos.push({ m, partes: m.partes || [] }); });
  const out = [];
  candidatos.forEach(({ m, partes }) => {
    const nuevos = partes.map(id => planesNuevos.get(String(id))).filter(Boolean);
    if (!nuevos.length) return;
    const fa = String(m.fecha_app || '').slice(0, 10), fe = fechaDeLinea(m);
    if (!fa || !fe) return;
    const d = dias(fa, fe);
    if (!d) return;
    const efecto = nuevos.reduce((s, p) => s + p.monto * p.tasa * Math.abs(d) / 30, 0);
    out.push({
      tipo: 'fecha_corrida',
      descripcion: 'Plan nuevo "' + (m.descripcion_app || m.descripcion_extracto || '') + '": la app lo fecha el ' + fa + ' y el banco el ' + fe + ' (' + Math.abs(d) + (Math.abs(d) === 1 ? ' día ' : ' días ')
        + (d > 0 ? 'después' : 'antes') + '). El interés de su cuota 1 cuenta desde esa fecha y lo cobra la cuota 2: son unos ' + fmt(efecto) + ' el mes que viene. '
        + 'El banco cuenta desde la suya.',
      severidad: severidadPorMonto(efecto), compra_id: partes[0], compra_ids: partes, fecha_app: fa, fecha_extracto: fe,
      // Mismo signo que impacto_pago_minimo: si el banco empieza despues, la app va a cobrar de MAS.
      efecto_mes_siguiente: Math.round(efecto) * (d > 0 ? 1 : -1),
      accion_sugerida: { operacion: 'ninguna', parametros: {} },
    });
  });
  return out;
}

// ── El SALDO PENDIENTE de cada plan contra el que imprime el banco ───────────────────────────────────
// Conciliacion de nov-2026: el excedente de un pago se fue como abono a capital a una compra a cuotas.
// El extracto lo dejaba a la vista -el saldo pendiente de ese plan bajo en lo abonado- y nadie lo miro:
// la IA solo cruza la cuota del mes, y la cuota no cambia con un abono (el plan se acorta). Aqui se
// empareja cada plan del extracto (`planesBanco`, de estrategia.parsearPlanes) con el de la app por su
// VALOR (±$2; el de una compra dividida es la suma de sus partes) y su fecha, y se compara el saldo que
// queda tras la cuota de ESTE ciclo -y tras los abonos a capital que la app ya tiene-. Informativo: la
// diferencia no cambia el minimo de este mes, pero si el interes de los siguientes y cuando termina el plan.
const TOL_SALDO_PLAN = 100;            // pesos: por debajo es la convencion de centavos del motor

// Los planes de la app con cuota en este ciclo (una compra dividida cuenta como uno solo, sumado).
function planesDeLaApp(db, tarjetaId, ciclo) {
  const app = [], grupos = new Map();
  db.prepare("SELECT * FROM diferidas WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(tarjetaId).forEach(d => {
    const abonos = db.prepare('SELECT * FROM abonos_diferida WHERE diferida_id=? ORDER BY fecha').all(d.id);
    const opts = nuOptsDif(db, d);
    const tabla = calcularAmortizacionDiferida(d.monto, d.tasa_mv, d.num_cuotas, d.fecha_compra, d.fecha_primer_corte, abonos, opts).tabla;
    const f = tabla.find(r => String(r.fechaCorte).slice(0, 7) === ciclo);
    if (!f) return;
    const c = db.prepare('SELECT id, grupo_id, tarjeta_id, fecha, persona_id, descripcion FROM compras WHERE diferida_id=? ORDER BY id LIMIT 1').get(d.id);
    // El saldo de una reprogramacion se busca en el papel por lo que el banco imprime de el: el valor y la fecha de la
    // COMPRA, no los de la fila (su monto es lo que faltaba y su fecha, el corte en que empezo el plan nuevo).
    const plan = planCompleto(db, d, c);
    const p = { tipo: 'diferida', diferida_ids: [d.id], compra_ids: c ? [c.id] : [], etiqueta: d.etiqueta, fecha: String(c && d.sin_gracia_cuota1 ? c.fecha : d.fecha_compra).slice(0, 10),
      dividida: !!(c && c.grupo_id), con_abonos: abonos.length > 0, numero: f.numCuota + plan.selladas, total: plan.total,
      valor: plan.valor || Number(d.monto) || 0, saldo: Math.max(0, f.saldoInicial - f.cuotaCapital - (f.abonoCapital || 0)), capital: f.cuotaCapital, tasa: tasaQueCobra(opts, ciclo, Number(d.tasa_mv) || 0),
      cuota: (f.numCuota + plan.selladas) + '/' + plan.total };
    if (c && c.grupo_id) {
      const g = grupos.get(c.grupo_id);
      if (!g) { grupos.set(c.grupo_id, p); return; }
      g.diferida_ids.push(d.id); g.compra_ids.push(...p.compra_ids); g.valor += p.valor; g.saldo += p.saldo; g.capital += p.capital;
      return;
    }
    app.push(p);
  });
  app.push(...grupos.values());
  db.prepare("SELECT * FROM avances WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(tarjetaId).forEach(av => {
    const abonos = db.prepare('SELECT * FROM abonos_avance WHERE avance_id=? ORDER BY fecha').all(av.id);
    const tabla = calcularAmortizacionAvance(av.monto, av.tasa_mv, av.plazo, av.fecha_desembolso, av.dia_corte, abonos, av.comision, avanceOpts(db, av.tarjeta_id)).tabla;
    const f = tabla.find(r => String(r.fechaCorte).slice(0, 7) === ciclo);
    if (!f) return;
    app.push({ tipo: 'avance', avance_ids: [av.id], compra_ids: [], etiqueta: av.etiqueta, fecha: String(av.fecha_desembolso).slice(0, 10),
      valor: Number(av.monto) || 0, saldo: Number(f.saldoFinal) || 0, capital: f.cuotaCapital, tasa: Number(av.tasa_mv) || 0, cuota: f.numCuota + '/' + av.plazo });
  });
  return app;
}

// Emparejar: valor exacto (±$2) obligatorio; luego nombre y fecha (el banco acorta el nombre y la
// fecha del plan puede diferir unos dias). Greedy por puntaje, cada plan una sola vez.
// Devuelve [{ banco, app }]. Lo comparten el saldo (aqui) y la tasa y el interes (_planes.js).
function emparejarPlanes(planesBanco, app) {
  const pares = [];
  planesBanco.forEach((b, bi) => {
    app.forEach((p, pi) => {
      if (Math.abs(Number(b.valor) - p.valor) > 2) return;
      const d = (b.fecha && p.fecha) ? Math.abs(diasEntre(p.fecha, b.fecha)) : 99;
      if (d > 10) return;
      const s = dice(normalizarDesc(b.descripcion), normalizarDesc(p.etiqueta));
      const avance = p.tipo === 'avance' && /AVANCE/i.test(String(b.descripcion || ''));
      if (s < 0.3 && d > 3 && !avance) return;
      pares.push({ bi, pi, puntaje: s + (d <= 3 ? 0.3 : 0) + (avance ? 0.3 : 0) });
    });
  });
  pares.sort((a, b) => b.puntaje - a.puntaje);
  const usB = new Set(), usP = new Set(), out = [];
  pares.forEach(x => {
    if (usB.has(x.bi) || usP.has(x.pi)) return;
    usB.add(x.bi); usP.add(x.pi);
    out.push({ banco: planesBanco[x.bi], app: app[x.pi] });
  });
  return out;
}

// Y con el saldo, el PLAN (v7.2.0): si al banco le quedan otras cuotas o factura otra cuota este mes, lo que cambio es
// el numero de cuotas. Son tres cifras impresas, asi que lo dice la app y no la IA, con la correccion lista para
// aplicar. `conPlan` en false donde el "N de M" impreso no identifica al plan (RappiCard lo reinicia).
// `iguales`: compras cuyo plan es el del papel; lo que la IA diga de sus cuotas se descarta (_planes.js).
function compararSaldosPlanes(db, tarjetaId, ciclo, planesBanco, conPlan = true) {
  const out = { comparados: 0, sin_pareja: 0, discrepancias: [], iguales: [] };
  if (!Array.isArray(planesBanco) || !planesBanco.length || !tarjetaId || !ciclo) return out;
  const fmt = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  const r2 = (n) => Math.round(n * 100) / 100;
  const pares = emparejarPlanes(planesBanco, planesDeLaApp(db, tarjetaId, ciclo));
  pares.forEach(({ banco: b, app: p }) => {
    out.comparados++;
    const dif = r2(Number(b.saldo) - p.saldo);                 // + el banco tiene MAS, - tiene MENOS
    const quedan = b.cuota_m - b.cuota_n, difCuota = r2(p.capital - Number(b.cuota));
    const otroPlan = conPlan && p.tipo === 'diferida' && b.cuota_n > 0 && b.cuota_m > 0
      && (Math.abs(difCuota) > TOL_SALDO_PLAN || (quedan !== p.total - p.numero && b.cuota_m !== p.total));
    if (otroPlan) {
      // La app no sabe reprogramar una compra dividida, ni un plan con abonos, ni uno sin compra: ahi solo avisa.
      const traba = p.dividida ? 'La app todavía no puede cambiar las cuotas de una compra dividida.' : p.con_abonos ? 'Como el plan tiene abonos a capital, la app no puede cambiarle las cuotas.'
        : !p.compra_ids.length ? 'Cambia las cuotas desde Diferidas.'
        : b.cuota_n !== p.numero ? 'Además van en cuotas distintas: revisa primero la fecha de la compra.' : null;
      out.discrepancias.push({
        tipo: 'cuota_reprogramada', determinista: true,
        descripcion: 'El banco lleva "' + p.etiqueta + '" en la cuota ' + b.cuota_n + ' de ' + b.cuota_m + ' y la app en la ' + p.numero + ' de ' + p.total + ': este mes el banco cobra ' + fmt(b.cuota) + ' y la app ' + fmt(p.capital)
          + '. Después de esta cuota al banco le quedan ' + fmt(b.saldo) + ' por cobrar y a la app ' + fmt(p.saldo) + '.' + (traba ? ' ' + traba : ''),
        valor_extracto: r2(Number(b.cuota)), valor_app: r2(p.capital), diferencia: r2(-difCuota),
        compra_id: p.compra_ids[0] != null ? p.compra_ids[0] : null, compra_ids: p.compra_ids,
        plan: { tipo: p.tipo, etiqueta: p.etiqueta, cuota_app: p.cuota, cuota_extracto: b.cuota_n + '/' + b.cuota_m, valor: r2(p.valor), saldo_extracto: r2(Number(b.saldo)), diferida_ids: p.diferida_ids },
        impacto_pago_minimo: Math.round(difCuota), severidad: severidadPorMonto(Math.max(Math.abs(difCuota), Math.abs(dif))),
        accion_sugerida: traba ? { operacion: 'ninguna', parametros: {} }
          : { operacion: 'reprogramar_cuotas', parametros: { compra_id: p.compra_ids[0], num_cuotas: b.cuota_m, capital_cuota: r2(Number(b.cuota)) } },
      });
      return;
    }
    if (Math.abs(dif) <= TOL_SALDO_PLAN) { out.iguales.push(...p.compra_ids); return; }
    const cuotaBanco = (b.cuota_n && b.cuota_m) ? b.cuota_n + '/' + b.cuota_m : null;
    const interes = Math.abs(dif) * p.tasa;                    // un mes de interes sobre la diferencia
    out.discrepancias.push({
      tipo: 'saldo_plan_distinto',
      descripcion: 'El banco deja ' + (p.tipo === 'avance' ? 'el avance' : 'el plan') + ' "' + p.etiqueta + '" (cuota ' + (cuotaBanco || p.cuota) + ') con ' + fmt(b.saldo) + ' por pagar y la app con ' + fmt(p.saldo)
        + ': el banco tiene ' + fmt(Math.abs(dif)) + (dif < 0
          ? ' MENOS. Suele ser un abono a capital (tuyo, o el excedente de un pago que aplicó el banco) que la app no tiene: regístralo como abono a capital del plan. Sin él, la app cobra unos ' + fmt(interes) + ' de interés de más el mes que viene.'
          : ' MÁS. Revisa el plan en la app: un abono que el banco no aplicó, otro número de cuotas u otra tasa. Con esa diferencia la app cobra unos ' + fmt(interes) + ' de interés de menos el mes que viene.')
        + (cuotaBanco && cuotaBanco !== p.cuota ? ' La app va en la cuota ' + p.cuota.replace('/', ' de ') + '.' : ''),
      valor_extracto: r2(Number(b.saldo)), valor_app: r2(p.saldo), diferencia: dif,
      compra_id: p.compra_ids[0] != null ? p.compra_ids[0] : null, compra_ids: p.compra_ids,
      plan: { tipo: p.tipo, etiqueta: p.etiqueta, cuota_app: p.cuota, cuota_extracto: cuotaBanco, valor: r2(p.valor), diferida_ids: p.diferida_ids || [], avance_ids: p.avance_ids || [] },
      // Mismo signo que impacto_pago_minimo: + si la app va a cobrar de MAS que el banco el mes que viene.
      impacto_pago_minimo: 0, efecto_mes_siguiente: Math.round(dif < 0 ? interes : -interes),
      severidad: severidadPorMonto(dif),
      accion_sugerida: { operacion: 'ninguna', parametros: {} },
    });
  });
  out.sin_pareja = planesBanco.length - pares.length;
  return out;
}

module.exports = { detectarReversos, detectarPagosOmitidos, severidadPorMonto, calibrarSeveridad, conciliarIntereses, marcarDentroDeIntereses, cruzarPagosDetectados, detectarFechasCorridas,
  cruzarSobrantes, detectarClasificacionIntl, detectarFechasPlanes, detectarAbonosReversados, marcarPagosReversados, compararSaldosPlanes, planesDeLaApp, emparejarPlanes, esConceptoDePago,
  UMBRAL_SEVERIDAD_ALTA, UMBRAL_SEVERIDAD_MEDIA };
