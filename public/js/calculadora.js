// public/js/calculadora.js — Calculadora v7: simula un avance o una compra a cuotas con el motor real.
//
// Tres bloques: los datos, el resultado y el plan de pagos. Recalcula sola mientras se escribe (sin boton):
// cada cambio valido pide al backend la amortizacion con las reglas del banco de la tarjeta. No guarda nada.
// Diseno aprobado en docs/prototipos/calculadora_prototype.html.


// ═══════════════════════════════════════════════════════════════════
// CALCULADORA
// ═══════════════════════════════════════════════════════════════════
function Calculadora({ tarjetas }) {
  const activas = (tarjetas || []).filter(t => t.estado === 'activa');
  const [tipo, setTipo] = useState('avance');
  const [tarjetaId, setTarjetaId] = useState(null);
  const [monto, setMonto] = useState('');
  const [fecha, setFecha] = useState(todayISO());
  const [cuotas, setCuotas] = useState('12');
  const [comision, setComision] = useState('');
  const [calculo, setCalculo] = useState(null);

  const tj = activas.find(t => String(t.id) === String(tarjetaId)) || activas[0] || null;
  const esAvance = tipo === 'avance';
  const tasaDec = tj ? (esAvance ? tj.tasa_mv_avances : tj.tasa_mv_diferidas) : null;
  // En porcentaje y con 4 decimales, como siempre la ha recibido /api/calculadora.
  const tasa = tasaDec > 0 ? parseFloat((tasaDec * 100).toFixed(4)) : null;
  const nMonto = parseInt(monto, 10) || 0;
  const nCuotas = esAvance ? 24 : (parseInt(cuotas, 10) || 0);
  const nComision = esAvance ? (parseInt(comision, 10) || 0) : 0;
  const fechaValida = /^\d{4}-\d{2}-\d{2}$/.test(fecha);
  // Lo primero que falta para poder calcular, en el orden en que se llena el formulario.
  const falta = !tj ? 'tarjeta' : !(tasa > 0) ? 'tasa' : nMonto <= 0 ? 'monto' : !fechaValida ? 'fecha' : (nCuotas < 1 || nCuotas > 120) ? 'cuotas' : null;
  const entrada = falta ? null : { tipo, monto: nMonto, tasa_mv: tasa, plazo: nCuotas, fecha, dia_corte: tj.dia_corte || 30, comision: nComision, tarjeta_id: tj.id };
  const clave = entrada ? JSON.stringify(entrada) : null;

  // Recalculo en vivo: espera a que se deje de escribir y descarta respuestas de datos que ya cambiaron.
  useEffect(() => {
    if (!entrada) return undefined;
    let vigente = true;
    const pedido = Object.assign({}, entrada);
    const espera = setTimeout(() => {
      api('/calculadora', { method: 'POST', body: pedido })
        .then(r => { if (vigente) setCalculo(r && Array.isArray(r.tabla) && r.tabla.length ? { clave, tipo: pedido.tipo, res: r } : { clave, error: (r && r.error) || 'El motor no devolvió cuotas.' }); })
        .catch(() => { if (vigente) setCalculo({ clave, error: 'No hay conexión con el motor de cálculo.' }); });
    }, 220);
    return () => { vigente = false; clearTimeout(espera); };
  }, [clave]);

  const fechaLarga = iso => DS.fechaCorta(iso) + ' ' + String(iso).slice(0, 4);
  const soloDigitos = v => String(v).replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 12);
  const conMiles = v => (v ? Number(v).toLocaleString('es-CO') : '');
  const nombreTasa = t => (t === 'avance' ? 'avances' : 'compras a cuotas');
  const esNu = !!(tj && tj.banco && tj.banco.toLowerCase().includes('nu'));

  // ─── Bloque 1: los datos ────────────────────────────────────────
  const campo = (clase, etiqueta, control, nota) => e('div', { className: 'cl-campo' + (clase ? ' ' + clase : '') }, etiqueta, control, nota && e('span', { className: 'cl-nota' }, nota));
  const conPeso = (id, valor, alCambiar, placeholder) => e('div', { className: 'cl-control cl-pref' },
    e('span', { className: 'pre', 'aria-hidden': 'true' }, '$'),
    e('input', { className: 'cl-input', id, type: 'text', inputMode: 'numeric', autoComplete: 'off', value: conMiles(valor), placeholder, onChange: ev => alCambiar(soloDigitos(ev.target.value)) }));
  const notaTarjeta = !tj ? 'Agrega una tarjeta para simular con su tasa'
    : tasa > 0 ? 'Tasa ' + DS.pct(tasa, 4) + ' MV · corta el día ' + (tj.dia_corte || 30) : 'Esta tarjeta no tiene tasa de ' + nombreTasa(tipo);

  const datos = e('section', { 'aria-label': 'Datos de la simulación' },
    e('div', { className: 'cl-datos' },
      campo('cl-tarjeta', e('label', { htmlFor: 'cl-tarjeta' }, 'Tarjeta'),
        e('div', { className: 'cl-control' },
          e('select', { className: 'cl-input', id: 'cl-tarjeta', value: tj ? String(tj.id) : '', disabled: !activas.length, onChange: ev => setTarjetaId(ev.target.value) },
            activas.length ? activas.map(t => e('option', { key: t.id, value: String(t.id) }, t.nombre)) : e('option', { value: '' }, 'Sin tarjetas activas')),
          e(Ico, { name: 'chevron-down', size: 16, className: 'cl-flecha' })),
        notaTarjeta),
      campo('', e('label', { htmlFor: 'cl-monto' }, esAvance ? 'Monto del avance' : 'Valor de la compra'), conPeso('cl-monto', monto, setMonto, '')),
      campo('', e('label', { htmlFor: 'cl-fecha' }, esAvance ? 'Fecha del desembolso' : 'Fecha de la compra'),
        e('div', { className: 'cl-control' }, e('input', { className: 'cl-input', id: 'cl-fecha', type: 'date', value: fecha, onChange: ev => setFecha(ev.target.value) }))),
      esAvance
        ? campo('', e('span', { className: 'k' }, 'Cuotas'), e('div', { className: 'cl-fijo' }, '24'), 'Fijo en los avances')
        : campo('', e('label', { htmlFor: 'cl-cuotas' }, 'Cuotas'),
          e('div', { className: 'cl-control' }, e('input', { className: 'cl-input', id: 'cl-cuotas', type: 'number', min: 1, max: 120, value: cuotas, onChange: ev => setCuotas(ev.target.value.replace(/\D/g, '').slice(0, 3)) })), 'De 1 a 120'),
      esAvance
        ? campo('', e('label', { htmlFor: 'cl-comision' }, 'Comisión ', e('span', { className: 'cl-opc' }, '(opcional)')), conPeso('cl-comision', comision, setComision, '0'), 'Se suma a la primera cuota')
        : e('div', null)),
    e('span', { className: 'cl-vivo' }, e('i', { 'aria-hidden': 'true' }), 'El resultado se actualiza mientras escribes'));

  // ─── Bloque 2 y 3: el resultado y el plan de pagos ──────────────
  const MENSAJES = {
    tarjeta: 'Agrega una tarjeta activa: la simulación usa su tasa y su día de corte.',
    tasa: 'Esta tarjeta no tiene tasa de ' + nombreTasa(tipo) + '. Agrégala al editar la tarjeta para poder simular.',
    monto: esAvance ? 'Escribe el monto del avance para ver tus cuotas.' : 'Escribe el valor de la compra para ver tus cuotas.',
    fecha: esAvance ? 'Elige la fecha del desembolso.' : 'Elige la fecha de la compra.',
    cuotas: 'Las cuotas van de 1 a 120.',
  };
  const aviso = texto => e('section', { className: 'cl-resultado', 'aria-label': 'Resultado', 'aria-live': 'polite' },
    e('article', { className: 'ds-panel dash-hero cl-vacio' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Cuota más alta')),
      e('p', { className: 'cl-sub' }, texto)));

  let resultado;
  if (falta) resultado = aviso(MENSAJES[falta]);
  else if (!calculo || (calculo.error && calculo.clave !== clave)) resultado = aviso('Calculando…');
  else if (calculo.error) resultado = aviso('No se pudo calcular: ' + calculo.error);
  else {
    const deAvance = calculo.tipo === 'avance';
    const tabla = calculo.res.tabla;
    // Cada cifra se redondea una vez y el total se arma con ellas: la tabla, el panel y la barra suman lo mismo.
    // El capital de la ultima cuota absorbe el redondeo, para que el capital sume exactamente lo simulado.
    const capitalTotal = Math.round(tabla.reduce((s, r) => s + (r.cuotaCapital || 0), 0));
    let acumulado = 0;
    const filas = tabla.map((r, i) => {
      const capital = i === tabla.length - 1 ? capitalTotal - acumulado : Math.round(r.cuotaCapital || 0);
      acumulado += capital;
      const interes = Math.round((deAvance ? r.interes : r.interesTotal) || 0);
      const com = Math.round(deAvance ? (r.comision || 0) : 0);
      return { n: r.numCuota, corte: r.fechaCorte, dias: r.dias, saldo: Math.round((deAvance ? r.saldoInicio : r.saldoInicial) || 0), capital, interes, comision: com, total: capital + interes + com };
    });
    const total = filas.reduce((s, f) => s + f.total, 0), intereses = filas.reduce((s, f) => s + f.interes, 0), comisiones = filas.reduce((s, f) => s + f.comision, 0);
    const primera = filas[0], ultima = filas[filas.length - 1];
    // La primera cuota cubre solo los dias hasta el primer corte: la mas alta suele ser la segunda.
    const alta = filas.reduce((a, f) => (f.total > a.total ? f : a), filas[0]);
    const porque = primera.interes === 0 ? ' porque no cobra intereses' : primera.dias < alta.dias ? ' porque cubre menos días' : '';
    const detalle = filas.length === 1 ? 'Es la única cuota, del corte del ' + fechaLarga(alta.corte) + '.'
      : (alta.n === 1 ? 'Es la primera, del corte del ' + fechaLarga(alta.corte) + '.' : 'Es la cuota ' + alta.n + ', del corte del ' + fechaLarga(alta.corte) + '. La primera es de ' + fmtCOP(primera.total) + porque + '.')
        + ' La última es de ' + fmtCOP(ultima.total) + '.';
    const partes = [
      { nombre: 'Capital', valor: capitalTotal, color: deAvance ? 'var(--s-avances)' : 'var(--s-diferidas)' },
      { nombre: 'Intereses', valor: intereses, color: 'var(--text-3)' },
      { nombre: 'Comisión', valor: comisiones, color: 'var(--warn)' },
    ].filter(p => p.valor > 0).map(p => Object.assign(p, { texto: fmtCOP(p.valor), parte: DS.pct(p.valor / total * 100) }));
    const sobre = deAvance ? 'del monto' : 'del valor';
    const chip = !deAvance && esNu
      ? e('span', { className: 'ds-chip ds-chip-good' }, e(Ico, { name: 'check-circle', size: 14, color: 'var(--good)' }), 'Cuota 1 sin intereses')
      : e('span', { className: 'ds-chip ds-chip-neutral' }, e(Ico, { name: 'calendar', size: 14 }), filas.length + (filas.length === 1 ? ' cuota' : ' cuotas'));

    const hero = e('article', { className: 'ds-panel dash-hero cl-hero' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Cuota más alta'), chip),
      e('div', { className: 'dash-hero-figure cl-alta' }, e('span', { className: 'cur' }, '$'), fmtCOP(alta.total).replace('$', '')),
      e('p', { className: 'cl-sub' }, detalle),
      e('div', { className: 'dash-hero-meta' },
        e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Total a pagar'), e('span', { className: 'v ds-num cl-total' }, fmtCOP(total))),
        e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Intereses'),
          e('span', { className: 'v ds-num' }, e('span', { className: 'cl-intereses' }, fmtCOP(intereses)), e('span', { className: 'cl-pct' }, DS.pct(capitalTotal > 0 ? intereses / capitalTotal * 100 : 0) + ' ' + sobre)))),
      e('div', { className: 'ds-segbar', role: 'group', 'aria-label': 'De qué se compone el total' },
        partes.map((p, i) => DS.segmento(p, i, partes.length, p.parte + ' del total'))),
      e('div', { className: 'dash-legend' },
        partes.map(p => e('div', { key: p.nombre },
          e('span', { className: 'name' }, e('span', { className: 'ds-dot', style: { background: p.color } }), p.nombre),
          e('span', { className: 'val ds-num' }, p.texto),
          e('span', { className: 'share' }, p.parte)))));

    const lado = e('article', { className: 'ds-panel res-fechas' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Cómo se calcula')),
      e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Tasa'),
        e('div', { className: 'res-fecha sm ds-num' }, DS.pct(tasa, 4) + ' MV'),
        e('div', { className: 'res-fecha-sub' }, 'La de ' + nombreTasa(calculo.tipo) + ' de ' + tj.nombre)),
      e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Primer corte'),
        e('div', { className: 'res-fecha sm' }, fechaLarga(primera.corte)),
        e('div', { className: 'res-fecha-sub' }, primera.dias + (primera.dias === 1 ? ' día' : ' días') + ' después ' + (deAvance ? 'del desembolso' : 'de la compra'))),
      e('div', { className: 'res-bloque' }, e('span', { className: 'k' }, 'Última cuota'),
        e('div', { className: 'res-fecha sm' }, DS.capital(DS.mesLargo(ultima.corte.slice(0, 7))) + ' ' + ultima.corte.slice(0, 4)),
        e('div', { className: 'res-fecha-sub' }, 'Capital fijo de ' + fmtCOP(Math.round(calculo.res.resumen && calculo.res.resumen.cuotaCapitalFija || primera.capital)) + ' por cuota')));

    let anio = null;
    const filasTabla = [];
    filas.forEach(f => {
      const a = f.corte.slice(0, 4);
      if (a !== anio) { anio = a; filasTabla.push(e('tr', { key: 'a' + a, className: 'cl-anio' }, e('td', { colSpan: 6 }, a))); }
      filasTabla.push(e('tr', { key: f.n, className: 'f' },
        e('td', null, e('span', { className: 'cl-num' }, f.n)),
        e('td', null, e('span', { className: 'd-n' }, DS.fechaCorta(f.corte)), e('span', { className: 'sub ds-num' }, f.dias + (f.dias === 1 ? ' día' : ' días'))),
        e('td', { className: 'r cl-saldo' }, e('span', { className: 'm2 ds-num' }, fmtCOP(f.saldo))),
        e('td', { className: 'r cl-c-cap' }, e('span', { className: 'm2 ds-num' }, fmtCOP(f.capital))),
        e('td', { className: 'r cl-c-int' }, e('span', { className: 'm2 ds-num' }, fmtCOP(f.interes))),
        e('td', { className: 'r cl-c-tot' }, e('span', { className: 'm ds-num' }, fmtCOP(f.total)),
          f.comision > 0 && e('span', { className: 'sub ds-num' }, 'Incluye comisión ' + fmtCOP(f.comision)))));
    });

    const viejo = calculo.clave !== clave;
    resultado = e('div', { className: 'cl-res' + (viejo ? ' cl-viejo' : ''), 'aria-busy': viejo },
      e('section', { className: 'res-top cl-resultado', 'aria-label': 'Resultado', 'aria-live': 'polite' }, hero, lado),
      e('section', { className: 'tb', 'aria-label': 'Plan de pagos' },
        e('div', { className: 'res-section-head' }, e('div', null,
          e('h2', null, 'Plan de pagos'),
          e('p', { className: 'res-sub' }, 'Cada cuota es capital fijo más el interés del saldo por los días del periodo'))),
        e('div', { className: 'tb-wrap' },
          e('table', { className: 'tb-t cl-tabla', 'aria-label': 'Plan de pagos' },
            e('colgroup', null, ['c-n', 'c-corte', 'c-saldo', 'c-cap', 'c-int', 'c-tot'].map(c => e('col', { key: c, className: c }))),
            e('thead', null, e('tr', null,
              e('th', { scope: 'col' }, 'Cuota'),
              e('th', { scope: 'col' }, 'Corte'),
              e('th', { scope: 'col', className: 'r cl-saldo' }, e('span', null, 'Saldo inicial')),
              e('th', { scope: 'col', className: 'r' }, 'Capital'),
              e('th', { scope: 'col', className: 'r' }, 'Interés'),
              e('th', { scope: 'col', className: 'r' }, 'Total cuota'))),
            e('tbody', null, filasTabla)))));
  }

  const cambiarTipo = t => { if (t !== tipo) setTipo(t); };
  return e('div', { className: 'res' },
    e('div', { className: 'res-head' }, e('div', { className: 'res-title' },
      e('h1', null, 'Calculadora'),
      e('p', null, 'Simula un avance o una compra a cuotas antes de hacerla. No guarda nada.'))),
    e('div', { className: 'cl-tipo', role: 'group', 'aria-label': 'Qué quieres simular' },
      [['avance', 'Avance de dinero'], ['diferida', 'Compra a cuotas']].map(([t, n]) =>
        e('button', { key: t, type: 'button', className: tipo === t ? 'activa' : '', 'aria-pressed': tipo === t, onClick: () => cambiarTipo(t) }, n))),
    e('p', { className: 'cl-hint' }, esAvance
      ? 'Efectivo a 24 cuotas con la tasa de avances de la tarjeta. Cobra interés desde la primera.'
      : 'Una compra pagada en cuotas, con la tasa de compras a cuotas de la tarjeta.'),
    datos,
    resultado);
}
