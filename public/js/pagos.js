// public/js/pagos.js — Pestana Pagos: linea de tiempo de extractos, cada pago bajo su mes, y registro del pago.


// ═══════════════════════════════════════════════════════════════════
// PAGOS (per card)
// ═══════════════════════════════════════════════════════════════════
function Pagos({ tarjeta, onDataChange }) {
  const [extractos, setExtractos] = useState([]);
  const [pagos, setPagos] = useState([]);
  const [showPagoModal, setShowPagoModal] = useState(false);
  const [pagoExtracto, setPagoExtracto] = useState(null);
  const [pagoMonto, setPagoMonto] = useState('');
  const [pagoFecha, setPagoFecha] = useState(todayISO());
  const [pagoTipo, setPagoTipo] = useState('pago_minimo');
  const [pagoMoneda, setPagoMoneda] = useState('COP'); // 'COP' | 'USD'

  const loadExtractos = useCallback(() => { api('/extractos?tarjeta_id=' + tarjeta.id).then(l => { setExtractos(l); setListo(true); }); }, [tarjeta.id]);
  const loadPagos = useCallback(() => { api('/pagos?tarjeta_id=' + tarjeta.id).then(setPagos); }, [tarjeta.id]);
  useEffect(() => { loadExtractos(); loadPagos(); }, [loadExtractos, loadPagos]);

  // El modal abre con el minimo AL DIA (v7.0.1): se vuelve a pedir la lista antes de abrirlo, porque el
  // GET recalcula la proyeccion de los pendientes. Sin esto, con la pestana abierta un rato (o tras
  // registrar compras en otra vista) el boton anunciaba un minimo viejo. El backend tambien recalcula
  // al pagar: los dos comparan contra la misma cifra.
  function openPagar(ext) {
    api('/extractos?tarjeta_id=' + tarjeta.id).then(l => {
      const lista = Array.isArray(l) ? l : null;
      if (lista) setExtractos(lista);
      abrirModalPago((lista && lista.find(y => y.id === ext.id)) || ext);
    });
  }
  function abrirModalPago(ext) {
    setPagoExtracto(ext);
    // Si el ciclo es dual y la porción COP ya está pagada, arrancar con USD por default.
    const monedaInicial = (ext.estado === 'pagado' && ext.dual_extracto && ext.estado_usd === 'pendiente' && ext.pago_minimo_usd > 0)
      ? 'USD'
      : 'COP';
    setPagoMoneda(monedaInicial);
    if (monedaInicial === 'USD') {
      const restanteUsd = Math.max(0, (ext.pago_minimo_usd || 0) - (ext.monto_pagado_usd || 0));
      setPagoMonto(restanteUsd);
    } else if (sinCortar(ext)) {
      // Mes en curso: solo un abono, sin proponer cifra. Su minimo es una proyeccion que todavia cambia.
      setPagoMonto('');
    } else {
      // `ext.pago_minimo` ya viene siendo el valor OFICIAL del extracto cuando se concilio el PDF
      // (v5.7.0, backend routes/extractos.js). Si no hay oficial, cae al estimado de la app.
      const restante = Math.max(0, ext.pago_minimo - (ext.monto_pagado || 0));
      setPagoMonto(restante);
    }
    setPagoTipo(sinCortar(ext) ? 'otro' : 'pago_restante');
    setPagoFecha(todayISO());
    setShowPagoModal(true);
  }

  async function submitPago(ev) {
    ev.preventDefault();
    var monto = parseFloat(pagoMonto);
    if (!monto || monto <= 0) { toast('Ingresa un monto válido'); return; }
    const resp = await api('/extractos/' + pagoExtracto.id + '/pagar', {
      method: 'PUT',
      body: { monto_pagado: monto, fecha_pagado: pagoFecha, tipo: 'abono_extracto', moneda: pagoMoneda }
    });
    // api() no lanza ante 4xx/5xx: devuelve {error}. Sin este corte, un pago fallido mostraba
    // igualmente un toast de exito y el usuario creia haber pagado.
    if (!resp || resp.error) { toastErr('No se registró el pago: ' + ((resp && resp.error) || 'sin respuesta del servidor')); return; }
    setShowPagoModal(false);
    loadExtractos(); loadPagos();
    if (onDataChange) onDataChange();
    if (pagoMoneda === 'USD') {
      var nuevoTotalUsd = (pagoExtracto.monto_pagado_usd || 0) + monto;
      toast(nuevoTotalUsd >= (pagoExtracto.pago_minimo_usd || 0) ? 'Pago USD completado' : 'Abono USD registrado');
    } else {
      // El veredicto lo da el BACKEND (aplica la tolerancia y conoce la cifra oficial): compararlo aca
      // contra el estimado del front daria un mensaje distinto al efecto real. Fallback local solo si
      // la respuesta no trae el dato.
      var completo = (resp && typeof resp.pagadoCompleto === 'boolean')
        ? resp.pagadoCompleto
        : ((pagoExtracto.monto_pagado || 0) + monto) >= pagoExtracto.pago_minimo;
      var aj = (resp && resp.ajuste) || 0;
      if (completo && aj) {
        toast('Pago mínimo en pesos completado. Se ajustó una diferencia de ' + (aj > 0 ? 'más ' : 'menos ') + fmtCOP(Math.abs(aj)) + ' por días de interés.');
      } else if (completo && resp.absorbido_por_tolerancia) {
        // Sella por tolerancia pero SIN adoptar cifra (ya habia una del PDF): hay que decirlo igual,
        // porque el usuario pago menos que la cifra del banco que la app tiene guardada.
        toast('Pago mínimo en pesos completado. Se aceptó una diferencia de ' + fmtCOP(Math.abs(resp.faltante_absorbido || 0)) + ' frente a la cifra del extracto.');
      } else {
        toast(completo ? 'Pago mínimo en pesos completado' : 'Abono en pesos registrado');
      }
    }
  }



  const hoy = todayISO();
  // Un mes que todavia no ha cortado (v7.0.1): no se le ofrece su minimo y el backend no deja saldarlo.
  // `fecha_corte` ya viene con el corte adelantado aplicado (GET /extractos), y el dia del corte cuenta
  // como cortado, igual que en "Por pagar".
  const sinCortar = x => !!(x && x.fecha_corte && x.fecha_corte > hoy);
  // Ciclo "actual" = ciclo vigente consciente del corte adelantado (viene del backend); si el banco ya
  // cortó junio, el actual es julio y junio pasa a "Por pagar". Fallback al cálculo local (sin corte) solo
  // si el backend no lo envió.
  const cicloAct = tarjeta.ciclo_vigente || cicloVigente(tarjeta.dia_corte);
  const [expandedExt, setExpandedExt] = useState(null);
  // Barra de la línea de tiempo: 'pagados', 'porpagar' o 'proximos'.
  const [vistaPagos, setVistaPagos] = useState('pagados');
  // Sin esto, mientras llega la respuesta la pantalla afirmaría "Al día, $0".
  const [listo, setListo] = useState(false);

  // ─── Línea de tiempo (v7) ─── Diseño aprobado en docs/prototipos/pagos_tarjeta_prototype.html.
  const { fechaCorta: fc, mesLargo: mes, capital: cap, pct } = DS;
  const mesAnio = c => cap(mes(c)) + ' ' + String(c).slice(0, 4);
  const entreDias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  const plural = (n, s, p) => n + ' ' + (n === 1 ? s : p);
  const TIPO_PAGO = { pago_minimo: 'Pago mínimo', pago_total: 'Pago total', abono_capital: 'Abono a capital', abono_extracto: 'Abono al extracto' };
  const fmtPago = p => (p.moneda === 'USD' ? fmtUsd(p.monto) : fmtCOP(p.monto));

  // Soporte dual COP/USD: solo cuando la tarjeta es dual y el extracto tiene saldo USD.
  const tieneUsd = x => !!(x.dual_extracto && (x.pago_minimo_usd || 0) > 0);
  const usdPendiente = x => tieneUsd(x) && x.estado_usd !== 'pagado';
  const cerrado = x => x.estado === 'pagado' && (x.estado_usd === 'pagado' || x.estado_usd === 'no_aplica' || !tieneUsd(x));
  const faltaCop = x => (x.estado === 'pagado' ? 0 : Math.max(0, (x.pago_minimo || 0) - (x.monto_pagado || 0)));
  const faltaUsd = x => (usdPendiente(x) ? Math.max(0, (x.pago_minimo_usd || 0) - (x.monto_pagado_usd || 0)) : 0);

  // Una sola línea de tiempo. "Por pagar" es lo ya cortado sin saldar: los meses futuros van en "Próximos"
  // y no cuentan como deuda exigible.
  const porPagar = extractos.filter(x => (x.estado === 'pendiente' && x.ciclo !== cicloAct && x.fecha_corte <= hoy) || (x.estado === 'pagado' && !cerrado(x))).sort((a, b) => a.ciclo.localeCompare(b.ciclo));
  const pagados = extractos.filter(cerrado).sort((a, b) => b.ciclo.localeCompare(a.ciclo));
  const proximos = extractos.filter(x => x.estado === 'pendiente' && porPagar.indexOf(x) === -1).sort((a, b) => a.ciclo.localeCompare(b.ciclo));
  const pagosDe = c => pagos.filter(p => p.ciclo === c).sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id);
  // Un pago cuyo mes ya no tiene extracto no puede quedarse sin forma de verlo ni de revertirlo.
  const sinExtracto = extractos.length > 0 ? pagos.filter(p => !extractos.some(x => x.ciclo === p.ciclo)) : [];

  async function revertirPago(p) {
    const etiqueta = TIPO_PAGO[p.tipo] || p.tipo;
    const ok = await confirmDialog('El pago se borra del historial y el extracto vuelve a contar ese monto como pendiente.',
      { title: '¿Revertir este pago?', confirmText: 'Revertir pago', resumen: { nombre: etiqueta, detalle: DS.fechaCorta(p.fecha) + ' ' + String(p.fecha).slice(0, 4) + (p.notas ? ' · ' + p.notas : ''), valor: fmtCOP(p.monto) } });
    if (!ok) return;
    api('/pagos/' + p.id, { method: 'DELETE' }).then(() => {
      toast('Pago revertido exitosamente');
      loadExtractos(); loadPagos();
    // Mismo criterio: api() ya avisa de la escritura fallida y marca el error.
    }).catch(err => { if (!err || !err.__avisado) toast('Error al revertir: ' + err.message); });
  }

  // ── Piezas ──
  const chip = (k, icono, t) => e('span', { className: 'ds-chip ds-chip-' + k }, e(Ico, { name: icono, size: 14, color: k === 'neutral' ? 'currentColor' : 'var(--' + k + ')' }), t);
  const kv = (k, v) => e('div', { key: k, className: 'ds-kv' }, e('span', { className: 'k' }, k), e('span', { className: 'v ds-num' }, v));
  const sub = (key, texto, clase, titulo) => e('span', { key, className: 'sub' + (clase ? ' ' + clase : ''), title: titulo }, texto);
  const m2 = (key, texto) => e('span', { key, className: 'm2 ds-num' }, texto);
  const m3 = (key, texto) => e('span', { key, className: 'm3 ds-num' }, texto);
  const conCentavos = n => { const s = fmtCOPDec(n), i = s.lastIndexOf(','); return i < 0 ? s : [s.slice(0, i), e('span', { key: 'c', className: 'c' }, s.slice(i))]; };
  const SERIES = [['compras', 'Compras', 'var(--s-compras)'], ['diferidas_total', 'Diferidas', 'var(--s-diferidas)'], ['avances_total', 'Avances', 'var(--s-avances)'], ['intereses_intl', 'Intereses int.', 'var(--text-3)'], ['interes_cuotas_finales', 'Planes terminados', 'var(--text-3)']];
  // De qué se compone: lo que no cuadra con la cifra oficial (o un crédito) se dice, no se esconde.
  const componentes = lista => {
    const partes = SERIES.map(([k, nombre, color]) => ({ nombre, color, valor: lista.reduce((s, x) => s + (x[k] || 0), 0) })).filter(c => c.valor > 0);
    const minimo = lista.reduce((s, x) => s + (x.pago_minimo || 0), 0);
    const resto = minimo - partes.reduce((s, c) => s + c.valor, 0);
    if (Math.abs(resto) > 1) partes.push({ nombre: resto < 0 ? 'Créditos y ajustes' : lista.some(x => x.tiene_oficial) ? 'Ajuste del banco' : 'Otros cargos', color: 'var(--text-3)', valor: resto });
    return { partes, minimo };
  };
  const segmentos = (partes, grueso) => {
    const pos = partes.filter(c => c.valor > 0), tot = pos.reduce((s, c) => s + c.valor, 0) || 1;
    return e('div', { key: 'seg', className: 'ds-segbar' + (grueso ? '' : ' thin'), role: 'group', 'aria-label': 'De qué se compone' },
      pos.map((c, i) => DS.segmento({ valor: Math.round(c.valor), color: c.color, texto: fmtCOP(c.valor), nombre: c.nombre }, i, pos.length, pct(c.valor / tot * 100) + ' del pago mínimo')));
  };
  const leyenda = partes => e('div', { key: 'ley', className: 'dash-legend' }, partes.map(c => e('div', { key: c.nombre },
    e('span', { className: 'name' }, e('span', { className: 'ds-dot', style: { background: c.color } }), c.nombre),
    e('span', { className: 'val ds-num' }, fmtCOP(c.valor)))));
  const botonRevertir = p => e('button', { key: 'rev', type: 'button', className: 'tb-ib b pel', title: 'Revertir este pago', 'aria-label': 'Revertir este pago', onClick: ev => { ev.stopPropagation(); revertirPago(p); } }, e(Ico, { name: 'undo', size: 15 }));
  const botonPagar = (x, soloRaton) => e('button', { key: 'pagar', type: 'button', className: 'pg-pagar' + (soloRaton ? ' b' : ''), onClick: ev => { ev.stopPropagation(); openPagar(x); } }, (sinCortar(x) || (x.monto_pagado || 0) > 0 || (x.monto_pagado_usd || 0) > 0) ? 'Abonar' : 'Pagar');
  const estadoCelda = (icono, color, texto) => e('span', { key: 'e', className: 'tb-est' }, icono === 'parcial' ? DS.parcial('i') : e(Ico, { key: 'i', name: icono, size: 15, color }), texto);
  const estadoDe = (x, tipo) => {
    let cop;
    if (tipo === 'proximo' && !(x.monto_pagado > 0)) cop = x.ciclo === cicloAct ? estadoCelda('clock', 'var(--text-2)', 'En curso') : estadoCelda('circle', 'var(--text-3)', 'Por facturar');
    else if (x.estado === 'pagado') cop = estadoCelda('check-circle', 'var(--good)', 'Pagado');
    else if (x.monto_pagado > 0) cop = estadoCelda('parcial', null, 'Abonado');
    else if (x.fecha_pago < hoy) cop = estadoCelda('alert', 'var(--crit)', 'Vencido');
    else cop = estadoCelda('circle', 'var(--text-3)', 'Pendiente');
    if (!tieneUsd(x)) return cop;
    const textoUsd = x.estado_usd === 'pagado' ? 'USD pagado' : (x.monto_pagado_usd || 0) > 0 ? 'USD abonado' : 'USD pendiente';
    return [cop, sub('u', textoUsd)];
  };

  // ── De qué se compuso el mes: compras divididas y diferidas divididas van como madre + partes ──
  const itemsDe = x => {
    const items = [];
    const agrupar = (lista, deFila) => {
      const grupos = {};
      (lista || []).forEach(c => { if (c.grupo_id) (grupos[c.grupo_id] = grupos[c.grupo_id] || []).push(c); else items.push(deFila(c)); });
      Object.keys(grupos).forEach(gid => {
        const ps = grupos[gid].map(deFila);
        if (ps.length < 2) { items.push(ps[0]); return; }
        items.push(Object.assign({}, ps[0], { capital: ps.reduce((s, p) => s + p.capital, 0), interes: ps.reduce((s, p) => s + p.interes, 0), partes: ps }));
      });
    };
    agrupar(x.detalle_compras, c => ({ tipo: 'Compra', fecha: c.fecha || '', orden: c.id, nombre: c.descripcion, capital: c.total, interes: c.interes_intl || 0, usd: c.valor_usd, quien: c.persona_id ? c.persona_nombre : 'Personal' }));
    (x.detalle_avances || []).forEach(a => items.push({ tipo: 'Avance', fecha: a.fecha || '', orden: 0, nombre: a.etiqueta, capital: a.capital, interes: a.interes }));
    agrupar(x.detalle_diferidas, d => ({ tipo: 'Diferida', fecha: d.fecha || '', orden: 0, nombre: d.etiqueta, capital: d.capital, interes: d.interes, quien: d.persona_id ? d.persona_nombre : 'Personal' }));
    // Lo que este extracto cobra por meses anteriores: solo interés, sin capital.
    agrupar(x.detalle_intl_anterior, c => ({ tipo: 'Interés', fecha: c.fecha || '', orden: c.id, nombre: c.descripcion, capital: 0, interes: c.interes, quien: c.persona_id ? c.persona_nombre : 'Personal' }));
    (x.detalle_cuotas_finales || []).forEach(d => items.push({ tipo: 'Última cuota', fecha: d.fecha || '', orden: 0, nombre: d.etiqueta, capital: 0, interes: d.interes }));
    return items.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.orden - b.orden);
  };
  const panelDesglose = x => {
    const { partes } = componentes([x]);
    const pagado = x.estado === 'pagado';
    const anioExt = String(x.fecha_corte).slice(0, 4);
    // Una cuota de otro año lleva el año: sin él, "22 oct" parece ir después de "23 ago".
    const fechaItem = f => (f ? fc(f) + (f.slice(0, 4) !== anioExt ? ' ' + f.slice(0, 4) : '') : '');
    const filas = itemsDe(x).flatMap((it, i) => [
      e('tr', { key: 'i' + i },
        e('td', { className: 'l' }, fechaItem(it.fecha)),
        e('td', { className: 'concepto' }, e('span', { className: 'pg-cro-tipo' }, it.tipo), it.nombre, it.usd ? e('span', { className: 'pg-cro-tipo pg-usd' }, fmtUsd(it.usd)) : null),
        e('td', null, it.capital ? fmtCOP(it.capital) : null), e('td', { className: 'x-conc-int' }, it.interes ? conCentavos(it.interes) : null), e('td', { className: 'tot' }, fmtCOP(it.capital + it.interes))),
    ].concat((it.partes || []).map((p, j) => e('tr', { key: 'i' + i + 'p' + j, className: 'parte' },
      e('td', { className: 'l' }), e('td', { className: 'concepto' }, p.quien),
      e('td', null, p.capital ? fmtCOP(p.capital) : null), e('td', { className: 'x-conc-int' }, p.interes ? conCentavos(p.interes) : null), e('td', { className: 'tot' }, fmtCOP(p.capital + p.interes))))));
    const creditos = (x.creditos_reverso || []).map(c => e('tr', { key: 'cr' + c.id, className: 'credito' },
      e('td', { className: 'l' }, fechaItem(c.fecha)), e('td', { className: 'concepto' }, e('span', { className: 'pg-cro-tipo' }, 'Crédito'), 'Reverso del banco'),
      e('td'), e('td', { className: 'x-conc-int' }), e('td', { className: 'tot' }, '-' + fmtCOP(c.monto))));
    const enUsd = x.dual_extracto ? (x.detalle_compras_usd || []).map((c, i) => e('tr', { key: 'u' + i },
      e('td', { className: 'l' }, fechaItem(c.fecha)), e('td', { className: 'concepto' }, e('span', { className: 'pg-cro-tipo' }, 'Compra USD'), c.descripcion),
      e('td'), e('td', { className: 'x-conc-int' }), e('td', { className: 'tot' }, fmtUsd(c.total_usd)))) : [];
    const pie = (k, etiqueta, valor) => e('tr', { key: k }, e('td', { className: 'l' }), e('td', { className: 'concepto' }, etiqueta), e('td'), e('td', { className: 'x-conc-int' }), e('td', { className: 'tot' }, valor));
    const notas = [
      x.oficial_es_ajuste ? 'La cifra se adoptó de lo que pagaste, no se leyó de un extracto.' : x.tiene_oficial ? 'El pago mínimo es la cifra del extracto del banco; el detalle es el que calcula la app.' : null,
      x.dual_extracto && (x.cuotas_interes || 0) > 0 ? 'Incluye intereses corrientes por ' + fmtCOP(x.cuotas_interes) + '.' : null,
      x.dual_extracto && x.intereses_compras_usd > 0 ? 'Intereses de compras en dólares: ' + fmtUsd(x.intereses_compras_usd) + '.' : null,
    ].filter(Boolean);
    return e('tr', { key: x.id + '-det', className: 'tb-det' }, e('td', { colSpan: 8 }, e('div', { className: 'ds-panel tb-plan pg-plan' },
      e('div', { className: 'ds-panel-head' }, e('div', null,
        e('h4', { className: 'ds-panel-title' }, 'De qué se ' + (pagado ? 'compuso ' : 'compone ') + mes(x.ciclo)),
        e('p', { className: 'tb-plan-sub' }, (x.fecha_corte <= hoy ? 'Cortó' : 'Corta') + ' el ' + fc(x.fecha_corte) + (x.es_corte_adelantado ? ' (adelantado)' : '') + ' · se ' + (pagado ? 'pagaba' : 'paga') + ' hasta el ' + fc(x.fecha_pago)))),
      segmentos(partes), leyenda(partes),
      e('div', { className: 'tb-cro-wrap' }, e('table', { className: 'tb-cro ds-num' },
        e('thead', null, e('tr', null, e('th', { className: 'l', scope: 'col' }, 'Fecha'), e('th', { className: 'concepto', scope: 'col' }, 'Concepto'), e('th', { scope: 'col' }, 'Capital'), e('th', { scope: 'col', className: 'x-conc-int' }, 'Intereses'), e('th', { scope: 'col' }, 'Total'))),
        e('tbody', null, filas, creditos, enUsd),
        e('tfoot', null, pie('m', x.dual_extracto ? 'Pago mínimo COP' : 'Pago mínimo', fmtCOP(x.pago_minimo)), x.dual_extracto && x.pago_minimo_usd > 0 ? pie('mu', 'Pago mínimo USD', fmtUsd(x.pago_minimo_usd)) : null))),
      notas.length > 0 && e('p', { className: 'pg-nota-plan' }, notas.join(' ')))));
  };

  // ── Un mes y, debajo, sus pagos ──
  function filaExtracto(x, tipo) {
    const ps = pagosDe(x.ciclo);
    // En un mes sin saldar la fila lleva el boton de pagar: sus abonos van debajo, cada uno con su reversa.
    const conHijas = ps.length > 1 || ps.some(p => p.tipo === 'abono_capital') || (tipo !== 'pagado' && ps.length > 0);
    const ultimo = ps.filter(p => p.tipo !== 'abono_capital').slice(-1)[0];
    const abierta = expandedExt === x.id;
    const hayDetalle = !!(x.compras > 0 || (x.detalle_avances && x.detalle_avances.length > 0) || (x.detalle_diferidas && x.detalle_diferidas.length > 0));
    const alternar = () => setExpandedExt(abierta ? null : x.id);
    const usd = tieneUsd(x);

    const limite = () => {
      const lineas = [m3('f', fc(x.fecha_pago))];
      if (tipo === 'porpagar') {
        const d = entreDias(hoy, x.fecha_pago);
        lineas.push(sub('d', d < 0 ? 'Venció hace ' + plural(-d, 'día', 'días') : d === 0 ? 'Vence hoy' : 'En ' + plural(d, 'día', 'días'), d < 0 ? 'pg-mal' : d <= 5 ? 'pg-tarde' : ''));
      }
      if (x.es_fecha_pago_manual || x.es_fecha_pago_estimada) lineas.push(sub('m', x.es_fecha_pago_manual ? 'Fecha manual' : 'Estimada', '', x.es_fecha_pago_manual ? undefined : FECHA_ESTIMADA));
      return lineas;
    };
    const celdaMinimo = () => {
      if (tipo === 'proximo') return null;
      // La cifra OFICIAL del banco se distingue del estimado, y del monto adoptado de un pago (v5.7.1).
      const origen = x.tiene_oficial && sub('o', x.oficial_es_ajuste ? 'Ajustado al pago' : 'Del extracto', '', (x.oficial_es_ajuste ? 'Cifra adoptada de lo que pagaste, no leida de un extracto. Estimado de la app: ' : 'Cifra tomada del extracto del banco. Estimado de la app: ') + fmtCOP(x.pago_minimo_calculado));
      return [m2('v', fmtCOP(x.pago_minimo)), origen,
        x.credito_reverso_total > 0 && sub('r', '−' + fmtCOP(x.credito_reverso_total) + ' por reverso'),
        usd && sub('u', fmtUsd(x.pago_minimo_usd))];
    };
    let hero, cuando = null, accion = null;
    if (tipo === 'pagado') {
      hero = [e('span', { key: 'h', className: 'm ds-num' }, fmtCOP(x.monto_pagado)),
        (x.monto_pagado_usd || 0) > 0 && sub('u', fmtUsd(x.monto_pagado_usd)),
        sub('t', ps.length > 1 ? ps.length + ' pagos' : ps[0] ? (TIPO_PAGO[ps[0].tipo] || ps[0].tipo) : '')];
      const fp = x.fecha_pagado || (ultimo && ultimo.fecha);
      if (fp) {
        const d = entreDias(fp, x.fecha_pago);
        cuando = [m3('f', fc(fp)), sub('d', d > 0 ? plural(d, 'día', 'días') + ' antes' : d === 0 ? 'El día límite' : plural(-d, 'día', 'días') + ' tarde', d < 0 ? 'pg-tarde' : 'pg-bien')];
      }
      if (!conHijas && ps.length === 1) accion = botonRevertir(ps[0]);
    } else if (tipo === 'porpagar') {
      const cop = faltaCop(x), us = faltaUsd(x);
      hero = [e('span', { key: 'h', className: 'm ds-num' }, cop > 0 || !(us > 0) ? fmtCOP(cop) : fmtUsd(us)),
        cop > 0 && us > 0 && sub('u', '+ ' + fmtUsd(us)),
        x.monto_pagado > 0 && x.estado !== 'pagado' && sub('a', 'Abonado ' + fmtCOP(x.monto_pagado))];
      if (ultimo) cuando = [m3('f', fc(ultimo.fecha)), sub('d', plural(ps.length, 'abono', 'abonos'), 'pg-bien')];
      accion = botonPagar(x, false);
    } else {
      hero = [e('span', { key: 'h', className: 'm ds-num' }, fmtCOP(x.pago_minimo)), usd && sub('u', fmtUsd(x.pago_minimo_usd)), x.monto_pagado > 0 && sub('a', 'Abonado ' + fmtCOP(x.monto_pagado))];
      if (!ultimo) cuando = null; else cuando = [m3('f', fc(ultimo.fecha)), sub('d', plural(ps.length, 'abono', 'abonos'), 'pg-bien')];
      // Solo el mes en curso admite un abono anticipado; a un mes que ni siquiera ha empezado no se le paga.
      accion = x.ciclo === cicloAct ? botonPagar(x, true) : null;
    }
    const madre = e('tr', { key: x.id, className: 'f' + (hayDetalle ? ' clic' : '') + (conHijas ? ' cont' : ''), onClick: hayDetalle ? alternar : undefined },
      e('td', null, e('span', { className: 'd-n' }, mesAnio(x.ciclo)),
        e('span', { className: 'sub d-s', title: x.es_corte_adelantado && x.fecha_corte_auto ? 'Corte teórico: ' + fmtDate(x.fecha_corte_auto) : undefined }, 'Corte ' + fc(x.fecha_corte) + (x.es_corte_adelantado ? ' · adelantado' : ''))),
      e('td', null, limite()),
      e('td', { className: 'r x-min' }, celdaMinimo()),
      e('td', { className: 'r x-tot' }, m2('v', fmtCOP(x.pago_total)), usd && sub('u', fmtUsd(x.pago_total_usd || x.pago_minimo_usd))),
      e('td', { className: 'r' }, hero),
      e('td', null, cuando),
      e('td', null, estadoDe(x, tipo)),
      e('td', { className: 'tb-acc' }, e('span', { className: 'tb-acc-in' }, accion, hayDetalle && e('button', {
        key: 'chev', type: 'button', className: 'tb-chev' + (abierta ? ' abierta' : ''), title: 'Ver de qué se compuso', 'aria-label': 'Ver de qué se compuso ' + mes(x.ciclo), 'aria-expanded': abierta,
        onClick: ev => { ev.stopPropagation(); alternar(); },
      }, e(Ico, { name: 'chevron-down', size: 16 })))));
    const hijas = conHijas ? ps.map((p, i) => e('tr', { key: x.id + '-p' + p.id, className: 'f hija' + (i < ps.length - 1 ? ' cont' : '') },
      e('td', null, e('span', { className: 'hija-n' }, TIPO_PAGO[p.tipo] || p.tipo)), e('td'), e('td', { className: 'r x-min' }), e('td', { className: 'r x-tot' }),
      e('td', { className: 'r' }, m3('v', fmtPago(p))),
      e('td', null, m3('f', fc(p.fecha))),
      e('td', null, p.tipo === 'abono_capital' ? sub('n', 'No cuenta para el mínimo') : null),
      e('td', { className: 'tb-acc' }, e('span', { className: 'tb-acc-in' }, botonRevertir(p))))) : [];
    return [madre].concat(hijas, abierta && hayDetalle ? [panelDesglose(x)] : []);
  }
  const col = () => e('colgroup', null, ['c-mes', 'c-lim', 'c-min', 'c-tot', 'c-hero', 'c-cuando', 'c-est', 'c-acc'].map(k => e('col', { key: k, className: k })));
  const cabecera = (min, tot, h, cu) => e('thead', null, e('tr', null,
    e('th', { scope: 'col' }, 'Extracto'), e('th', { scope: 'col' }, 'Fecha límite'), e('th', { scope: 'col', className: 'r x-min' }, min), e('th', { scope: 'col', className: 'r x-tot' }, tot),
    e('th', { scope: 'col', className: 'r' }, h), e('th', { scope: 'col' }, cu), e('th', { scope: 'col' }, 'Estado'), e('th', { scope: 'col' }, e('span', { className: 'sr-only' }, 'Acciones'))));
  const tablaDe = (lista, tipo, etiqueta, cab, vacio) => (lista.length === 0
    ? e('p', { className: 'tb-vacio' }, vacio)
    : e('div', { className: 'tb-wrap' }, e('table', { className: 'tb-t pg-tabla', 'aria-label': etiqueta }, col(), cab, e('tbody', null, lista.flatMap(x => filaExtracto(x, tipo))))));
  const seccionSinExtracto = () => sinExtracto.length > 0 && e('div', { className: 'pg-sin-extracto' },
    e('h3', { className: 'tb-sec' }, 'Pagos sin extracto'),
    e('div', { className: 'tb-wrap' }, e('table', { className: 'tb-t pg-tabla', 'aria-label': 'Pagos sin extracto' }, col(), cabecera('', '', 'Pagado', 'Se pagó el'),
      e('tbody', null, sinExtracto.map(p => e('tr', { key: p.id, className: 'f' },
        e('td', null, e('span', { className: 'd-n' }, TIPO_PAGO[p.tipo] || p.tipo), p.ciclo && e('span', { className: 'sub d-s' }, mesAnio(p.ciclo))),
        e('td'), e('td', { className: 'r x-min' }), e('td', { className: 'r x-tot' }),
        e('td', { className: 'r' }, e('span', { className: 'm ds-num' }, fmtPago(p))),
        e('td', null, m3('f', fc(p.fecha)), sub('a', p.fecha.slice(0, 4), 'pg-bien')),
        e('td'),
        e('td', { className: 'tb-acc' }, e('span', { className: 'tb-acc-in' }, botonRevertir(p)))))))));

  // ── Panel principal: lo que hay que pagar y de qué se compone ──
  function panelPorPagar() {
    const totCop = porPagar.reduce((s, x) => s + faltaCop(x), 0);
    const totUsd = porPagar.reduce((s, x) => s + faltaUsd(x), 0);
    const masViejo = porPagar[0], ultimoExt = porPagar[porPagar.length - 1];
    const comp = componentes(porPagar);
    const abonado = porPagar.reduce((s, x) => s + (x.monto_pagado || 0), 0);
    let aviso, detalle;
    if (!masViejo) {
      aviso = chip('good', 'check-circle', 'Al día');
      detalle = proximos[0] ? 'El extracto de ' + mes(proximos[0].ciclo) + ' corta el ' + fc(proximos[0].fecha_corte) : 'No hay extractos pendientes';
    } else {
      const d = entreDias(hoy, masViejo.fecha_pago);
      aviso = d < 0 ? chip('crit', 'alert', 'Venció hace ' + plural(-d, 'día', 'días')) : d === 0 ? chip('crit', 'alert', 'Vence hoy') : d <= 5 ? chip('warn', 'clock', 'Vence en ' + plural(d, 'día', 'días')) : chip('neutral', 'calendar', 'Vence en ' + d + ' días');
      detalle = porPagar.length === 1
        ? 'Extracto de ' + mes(masViejo.ciclo) + ' · cortó el ' + fc(masViejo.fecha_corte) + ' · se paga hasta el ' + fc(masViejo.fecha_pago)
        : porPagar.length + ' extractos sin saldar · el más antiguo es ' + mes(masViejo.ciclo) + ', hasta el ' + fc(masViejo.fecha_pago);
    }
    // Solo un mes YA CORTADO (v7.0.1). Antes, al estar al dia, apuntaba al siguiente extracto (el mes en
    // curso, sin cortar) y ofrecia su minimo proyectado como si fuera lo que habia que pagar.
    const objetivo = masViejo;
    const porc = comp.minimo > 0 ? Math.min(100, abonado / comp.minimo * 100) : 0;
    return e('article', { className: 'ds-panel dash-hero pg-hero' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Por pagar'), aviso),
      e('div', { className: 'dash-hero-figure' }, e('span', { className: 'cur' }, '$'), fmtCOP(totCop).replace('$', ''), totUsd > 0 && e('span', { className: 'ds-usd-pill ds-num' }, '+ ' + fmtUsd(totUsd))),
      e('p', { className: 'pg-figura-sub' }, detalle),
      masViejo && e('div', { className: 'res-meter' },
        e('div', { className: 'dash-meter-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(porc), style: { background: 'color-mix(in srgb, var(--good) 16%, transparent)' } },
          e('div', { className: 'dash-meter-fill', style: { width: porc + '%', background: 'var(--good)' } })),
        e('div', { className: 'dash-meter-lbl' }, e('span', null, abonado > 0 ? 'Abonado ' + fmtCOP(abonado) : 'Sin abonos todavía'), e('span', { className: 'ds-num' }, 'de ' + fmtCOP(comp.minimo)))),
      e('div', { className: 'pg-hero-pie' },
        e('div', { className: 'dash-hero-meta' }, kv('Pago mínimo', fmtCOP(comp.minimo)), kv('Abonado', fmtCOP(abonado)), kv('Pago total', fmtCOP(ultimoExt ? ultimoExt.pago_total : 0))),
        objetivo && e('button', { type: 'button', className: 'btn-v7', onClick: () => openPagar(objetivo) }, e(Ico, { name: 'plus', size: 15 }), 'Registrar pago')),
      masViejo && segmentos(comp.partes, true),
      masViejo && leyenda(comp.partes));
  }
  // ── Panel lateral: el último pago, la puntualidad y lo pagado en el año ──
  function panelHistorial() {
    const enPesos = pagos.filter(p => !p.moneda || p.moneda === 'COP').slice().sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
    const u = enPesos[0];
    const conFecha = pagados.filter(x => x.fecha_pagado);
    const aTiempo = conFecha.filter(x => x.fecha_pagado <= x.fecha_pago).length, tarde = conFecha.length - aTiempo;
    const promedio = conFecha.length ? Math.round(conFecha.reduce((s, x) => s + entreDias(x.fecha_pagado, x.fecha_pago), 0) / conFecha.length) : 0;
    const anio = hoy.slice(0, 4), delAnio = enPesos.filter(p => p.fecha.slice(0, 4) === anio);
    const barras = pagados.slice(0, 6).reverse(), tope = Math.max(1, ...barras.map(x => x.monto_pagado || 0));
    return e('article', { className: 'ds-panel res-fechas pg-lado' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Historial')),
      e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Último pago'),
        u ? [e('div', { key: 'f', className: 'res-fecha' }, fc(u.fecha)), e('div', { key: 's', className: 'res-fecha-sub ds-num' }, fmtCOP(u.monto) + ' · ' + (u.tipo === 'abono_capital' ? 'abono a capital' : u.ciclo ? 'extracto de ' + mes(u.ciclo) : (TIPO_PAGO[u.tipo] || u.tipo)))]
          : e('div', { className: 'res-fecha-sub' }, 'Aún no hay pagos')),
      conFecha.length > 0 && e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Puntualidad'),
        e('div', { className: 'res-fecha sm ds-num' }, aTiempo + ' de ' + conFecha.length + ' a tiempo'),
        e('div', { className: 'res-fecha-sub' }, tarde ? plural(tarde, 'con retraso', 'con retraso') : promedio > 0 ? 'En promedio, ' + plural(promedio, 'día', 'días') + ' antes del límite' : 'Siempre dentro del plazo')),
      e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Pagado en ' + anio),
        e('div', { className: 'res-fecha sm ds-num' }, fmtCOP(delAnio.reduce((s, p) => s + p.monto, 0))),
        e('div', { className: 'res-fecha-sub' }, plural(delAnio.length, 'pago', 'pagos')),
        barras.length > 0 && e('div', { className: 'dash-spark' },
          e('div', { className: 'dash-spark-bars' }, barras.map((x, i) => e('div', { key: x.ciclo, className: 'b' + (i === barras.length - 1 ? ' now' : ''), tabIndex: 0, style: { height: Math.max(4, Math.round((x.monto_pagado || 0) / tope * 100)) + '%' }, 'aria-label': mes(x.ciclo) + ': ' + fmtCOP(x.monto_pagado) },
            DS.tip(fmtCOP(x.monto_pagado), 'Extracto de ' + mes(x.ciclo), 'var(--text-2)', null, DS.borde(i, barras.length))))),
          e('div', { className: 'dash-spark-lbl' }, barras.map((x, i) => e('span', { key: x.ciclo, className: i === barras.length - 1 ? 'now' : '' }, DS.MES3[Number(x.ciclo.split('-')[1]) - 1]))))));
  }
  const pestana = (id, nombre, n, cop, usd) => e('button', { key: id, type: 'button', className: 'tb-tab' + (vistaPagos === id ? ' activa' : ''), 'aria-pressed': vistaPagos === id, onClick: () => setVistaPagos(id) },
    e('span', { className: 'l' }, nombre, e('span', { className: 'n ds-num' }, n)),
    e('span', { className: 'v ds-num' }, (cop > 0 || !(usd > 0)) ? fmtCOP(cop) : null, usd > 0 && e('span', { className: 'u' }, (cop > 0 ? '+ ' : '') + fmtUsd(usd))));
  const suma = (lista, f) => lista.reduce((s, x) => s + (f(x) || 0), 0);

  return e('div', null,
    !listo ? e('div', { className: 'loading' }, 'Cargando...') : e('div', { className: 'res' },
      e('section', { className: 'res-top', 'aria-label': 'Estado de los pagos' }, panelPorPagar(), panelHistorial()),
      e('section', { className: 'tb', 'aria-label': 'Extractos' },
        e('div', { className: 'tb-bar' }, e('div', { className: 'tb-nav', role: 'group', 'aria-label': 'Filtrar extractos' },
          pestana('pagados', 'Pagados', pagados.length, suma(pagados, x => x.monto_pagado), suma(pagados, x => x.monto_pagado_usd)),
          pestana('porpagar', 'Por pagar', porPagar.length, suma(porPagar, faltaCop), suma(porPagar, faltaUsd)),
          pestana('proximos', 'Próximos', proximos.length, suma(proximos, x => x.pago_minimo), suma(proximos, x => (tieneUsd(x) ? x.pago_minimo_usd : 0))))),
        vistaPagos === 'pagados' && e('section', { className: 'tb-vista', 'aria-label': 'Pagados' },
          tablaDe(pagados, 'pagado', 'Pagados', cabecera('Pago mínimo', 'Pago total', 'Pagado', 'Se pagó el'), 'Todavía no hay extractos pagados.'), seccionSinExtracto()),
        vistaPagos === 'porpagar' && e('section', { className: 'tb-vista', 'aria-label': 'Por pagar' },
          tablaDe(porPagar, 'porpagar', 'Por pagar', cabecera('Pago mínimo', 'Pago total', 'Falta por pagar', 'Último abono'), 'No tienes extractos por pagar.')),
        vistaPagos === 'proximos' && e('section', { className: 'tb-vista', 'aria-label': 'Próximos' },
          tablaDe(proximos, 'proximo', 'Próximos', cabecera('', 'Total estimado', 'Mínimo estimado', ''), 'No hay extractos próximos.')))),

    // Modal de pago
    e(Modal, { show: showPagoModal, onClose: () => setShowPagoModal(false), title: 'Registrar pago', subtitulo: pagoExtracto ? tarjeta.nombre + ' · ciclo de ' + DS.mesLargo(pagoExtracto.ciclo) : '' },
      pagoExtracto && (function() {
        // Helper de formato según la moneda seleccionada.
        var esUsd = pagoMoneda === 'USD';
        var fmtMon = (n) => esUsd
          ? 'USD $' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0)
          : fmtCOP(n || 0);
        var pagoMinimoActual = esUsd ? (pagoExtracto.pago_minimo_usd || 0) : pagoExtracto.pago_minimo;
        var pagoTotalActual  = esUsd ? (pagoExtracto.pago_total_usd  || pagoExtracto.pago_minimo_usd || 0) : pagoExtracto.pago_total;
        var yaPagado = esUsd ? (pagoExtracto.monto_pagado_usd || 0) : (pagoExtracto.monto_pagado || 0);
        var restante = Math.max(0, pagoMinimoActual - yaPagado);
        // Banda sobre el minimo COMPLETO (como el backend), no sobre el restante: con un abono previo
        // el 2% se calcularia sobre una base menor y el aviso prometeria menos de lo que se acepta.
        var bandaCop = bandaToleranciaCop(pagoExtracto, pagoMinimoActual);
        var porcentaje = pagoMinimoActual > 0 ? Math.min(100, Math.round(yaPagado / pagoMinimoActual * 100)) : 0;
        var muestraSelector = pagoExtracto.dual_extracto && (pagoExtracto.pago_minimo_usd || 0) > 0;
        var copYaPagado = pagoExtracto.estado === 'pagado';
        var usdYaPagado = pagoExtracto.estado_usd === 'pagado';
        // Mes en curso: sin minimo ni total que ofrecer, solo un abono (el backend no deja saldarlo).
        var anticipado = sinCortar(pagoExtracto);
        // Pesos o dolares (solo tarjetas duales con saldo en dolares): el control segmentado del modal
        // base. Una moneda ya saldada queda deshabilitada y lo dice.
        function tabBtn(label, moneda, activo, saldado) {
          return e('button', {
            type: 'button',
            className: activo ? 'activa' : '',
            disabled: saldado,
            onClick: () => {
              if (saldado) return;
              setPagoMoneda(moneda);
              // Mes en curso: cambiar de moneda tampoco propone el minimo.
              if (anticipado) { setPagoMonto(''); setPagoTipo('otro'); return; }
              if (moneda === 'USD') {
                setPagoMonto(Math.max(0, (pagoExtracto.pago_minimo_usd || 0) - (pagoExtracto.monto_pagado_usd || 0)));
              } else {
                setPagoMonto(Math.max(0, pagoExtracto.pago_minimo - (pagoExtracto.monto_pagado || 0)));
              }
              setPagoTipo('pago_restante');
            }
          },
            label,
            saldado && e('span', { className: 'mf-opc' }, 'saldado')
          );
        }
        // Lo que pide el extracto, en las filas de los paneles; con abonos previos, cuanto falta y la barra.
        const fila = (k, v, clase) => e('div', { className: 'ds-row' + (clase ? ' ' + clase : '') }, e('span', { className: 'k' }, k), e('span', { className: 'v ds-num' }, v));
        return e('form', { onSubmit: submitPago },
          muestraSelector && e('div', { className: 'mf-seg mf-movimiento' },
            tabBtn('Pago en pesos', 'COP', pagoMoneda === 'COP', copYaPagado),
            tabBtn('Pago en dólares', 'USD', pagoMoneda === 'USD', usdYaPagado)
          ),
          anticipado && e('div', { className: 'mf-aviso' }, e(Ico, { name: 'info', size: 15 }),
            e('span', null, 'Este mes todavía no ha cortado (corta el ' + fmtDate(pagoExtracto.fecha_corte) + '). Puedes registrar un abono; ' +
              'el mes se salda cuando corte y pagues lo que falte.')),
          anticipado && e('div', { className: 'mf-ficha' },
            fila('Corta el', fmtDate(pagoExtracto.fecha_corte)),
            fila('Fecha límite', fmtDate(pagoExtracto.fecha_pago)),
            yaPagado > 0 && fila('Ya abonado', fmtMon(yaPagado))),
          !anticipado && e('div', { className: 'mf-ficha' },
            fila('Pago mínimo' + (esUsd ? ' en dólares' : ''), fmtMon(pagoMinimoActual)),
            fila('Pago total' + (esUsd ? ' en dólares' : ''), fmtMon(pagoTotalActual)),
            !esUsd && pagoExtracto.intereses_intl > 0 && fila('Intereses internacionales (incluidos)', fmtCOP(pagoExtracto.intereses_intl)),
            fila('Fecha límite', e(Fragment, null, fmtDate(pagoExtracto.fecha_pago), (pagoExtracto.es_fecha_pago_manual || pagoExtracto.es_fecha_pago_estimada) && e('span', { className: 'mf-opc' }, pagoExtracto.es_fecha_pago_manual ? ' · manual' : ' · estimada'))),
            yaPagado > 0 && fila('Ya abonado', fmtMon(yaPagado)),
            yaPagado > 0 && fila('Restante', fmtMon(restante), 'total'),
            yaPagado > 0 && e('div', { className: 'dash-meter' },
              e('div', { className: 'dash-meter-track' }, e('div', { className: 'dash-meter-fill', style: { width: porcentaje + '%' } })),
              e('div', { className: 'dash-meter-lbl' }, e('span', null, porcentaje + ' % completado')))
          ),
          !anticipado && e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Tipo de pago'),
            e('select', { className: 'form-select', value: pagoTipo, onChange: ev => {
              setPagoTipo(ev.target.value);
              if (ev.target.value === 'pago_restante') setPagoMonto(restante);
              else if (ev.target.value === 'pago_total') setPagoMonto(Math.max(0, pagoTotalActual - yaPagado));
              else setPagoMonto('');
            }},
              e('option', { value: 'pago_restante' }, restante < pagoMinimoActual ? 'Pagar el restante (' + fmtMon(restante) + ')' : 'Pago mínimo'),
              e('option', { value: 'pago_total' }, 'Pago total'),
              e('option', { value: 'otro' }, 'Otro valor (abono parcial)')
            )
          ),
          e('div', { className: 'form-row' },
            e('div', { className: 'form-group' },
              e('label', { className: 'form-label' }, (anticipado ? 'Monto del abono' : 'Monto a pagar') + (esUsd ? ' (USD)' : '')),
              e(MoneyInput, { value: pagoMonto, onChange: val => setPagoMonto(val), required: true }),
              // Desacople de la conciliacion: conciliar el PDF es opcional, pagar no. Si el banco pide
              // unos pesos mas (o menos) que el estimado, se acepta igual y el extracto queda saldado.
              // El aviso anuncia la banda REAL de este ciclo, no el tope absoluto: con la cifra del
              // extracto ya cargada no hay margen que ofrecer, y prometerlo llevaria al usuario a pagar
              // de menos creyendo que sella (v5.7.2).
              !anticipado && !esUsd && pagoExtracto.tiene_oficial && e('div', { className: 'form-hint' },
                'Este valor viene del extracto del banco: escríbelo tal cual. Aquí no hay margen: un faltante deja el mes sin saldar.'),
              !anticipado && !esUsd && !pagoExtracto.tiene_oficial && bandaCop > 0 && e('div', { className: 'form-hint' },
                'Puedes escribir el valor exacto que te pide el banco: las diferencias menores a ' + fmtCOP(bandaCop) + ' se aceptan como pago completo y la app ajusta sola el ciclo.')
            ),
            e('div', { className: 'form-group' },
              e('label', { className: 'form-label' }, 'Fecha del pago'),
              e('input', { type: 'date', className: 'form-input', value: pagoFecha, onChange: ev => setPagoFecha(ev.target.value), required: true })
            )
          ),
          e('div', { className: 'modal-actions' },
            e('button', { type: 'button', className: 'btn', onClick: () => setShowPagoModal(false) }, 'Cancelar'),
            e('button', { type: 'submit', className: 'btn btn-primary' },
              (!anticipado && parseFloat(pagoMonto) >= (restante - (esUsd ? 0 : bandaCop)) ? 'Completar pago ' : 'Registrar abono ') + (esUsd ? 'USD' : 'COP'))
          )
        );
      })()
    )
  );
}
