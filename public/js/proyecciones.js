// public/js/proyecciones.js — Proyecciones v7: cuando queda libre de cuotas la tarjeta y la cuota de cada mes.


// ═══════════════════════════════════════════════════════════════════
// PROYECCIONES (per card)
// ═══════════════════════════════════════════════════════════════════
function Proyecciones({ tarjeta }) {
  // La fecha de "libre de cuotas" no puede depender del selector: siempre se pide un horizonte amplio
  // y el selector solo recorta la grafica y la tabla.
  const HORIZONTE = 120;
  const [data, setData] = useState(null);
  const [rango, setRango] = useState(24);
  useEffect(() => {
    let vigente = true;
    const poner = r => { if (vigente) setData(Object.assign({ tarjetaId: tarjeta.id }, r)); };
    api('/proyecciones?tarjeta_id=' + tarjeta.id + '&meses=' + HORIZONTE).then(poner).catch(() => poner({ error: true }));
    return () => { vigente = false; };
  }, [tarjeta.id]);

  if (!data || data.tarjetaId !== tarjeta.id) return e('div', { className: 'loading' }, 'Calculando...');
  if (data.error || !Array.isArray(data.proyeccion)) return e('div', { className: 'loading' }, 'No se pudo calcular la proyección.');

  // Diferidas + avances, no totalExtracto: el backend redondea cada total por su lado y la fila debe cuadrar a la vista.
  const meses = data.proyeccion.map(f => Object.assign({}, f, { total: f.totalDiferidas + f.totalAvances, interes: f.interesesDiferidas + f.interesesAvances }));

  if (meses.length === 0) {
    return e('div', { className: 'res' },
      e('div', { className: 'py-vacio' },
        e('article', { className: 'ds-panel dash-hero' },
          e('div', { className: 'ds-panel-head' },
            e('h2', { className: 'ds-panel-title' }, 'Libre de cuotas'),
            e('span', { className: 'ds-chip ds-chip-good' }, e(Ico, { name: 'check-circle', size: 14, color: 'var(--good)' }), 'Sin cuotas futuras')),
          e('p', { className: 'py-sub' }, 'Esta tarjeta no tiene diferidas ni avances activos.'))));
  }

  const hoy = todayISO();
  const mesHoy = hoy.slice(0, 7);
  const mesMas = (c, k) => { const p = c.split('-').map(Number), d = new Date(p[0], p[1] - 1 + k, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
  const entreMeses = (a, b) => { const x = a.split('-').map(Number), y = b.split('-').map(Number); return (y[0] - x[0]) * 12 + (y[1] - x[1]); };
  const nombreMes = c => DS.capital(DS.mesLargo(c)) + ' ' + c.slice(0, 4);
  const suma = k => meses.reduce((s, f) => s + f[k], 0);

  const ultimo = meses[meses.length - 1];
  const libre = mesMas(ultimo.mes, 1);
  // Un plan que llega al borde del horizonte no tiene fecha fiable: mejor decirlo que inventarla.
  const sinFin = ultimo.mes >= mesMas(mesHoy, HORIZONTE - 1);
  const total = suma('total');
  const intereses = suma('interes');
  const partes = [
    { nombre: 'Diferidas', valor: suma('totalDiferidas') - suma('interesesDiferidas'), color: 'var(--s-diferidas)' },
    { nombre: 'Avances', valor: suma('totalAvances') - suma('interesesAvances'), color: 'var(--s-avances)' },
    { nombre: 'Intereses', valor: intereses, color: 'var(--text-3)' },
  ].filter(p => p.valor > 0).map(p => Object.assign(p, { texto: fmtCOP(p.valor), parte: DS.pct(p.valor / total * 100) }));

  // Si el corte de este mes ya paso, su cuota ya esta facturada: la proxima es la del corte siguiente.
  const proxima = meses.find(f => f.fechaCorte >= hoy) || meses[0];
  const mejorBaja = meses.slice(1).reduce((a, f, i) => { const baja = meses[i].total - f.total; return baja > a.baja ? { mes: f.mes, baja } : a; }, { mes: null, baja: 0 });
  const alivio = mejorBaja.mes ? mejorBaja : { mes: libre, baja: ultimo.total };
  const mesEnUnAno = mesMas(mesHoy, 12);
  const enUnAno = meses.find(f => f.mes === mesEnUnAno);

  const panelHero = e('article', { className: 'ds-panel dash-hero py-hero' },
    e('div', { className: 'ds-panel-head' },
      e('h2', { className: 'ds-panel-title' }, 'Libre de cuotas en'),
      !sinFin && e('span', { className: 'ds-chip ds-chip-neutral' }, e(Ico, { name: 'calendar', size: 14 }), 'En ' + entreMeses(mesHoy, libre) + (entreMeses(mesHoy, libre) === 1 ? ' mes' : ' meses'))),
    e('div', { className: 'dash-hero-figure' }, sinFin ? 'Más de 10 años' : nombreMes(libre)),
    e('p', { className: 'py-sub' }, 'Si no sumas nuevas diferidas ni avances. Las compras del mes no están incluidas.'),
    e('div', { className: 'dash-hero-meta' },
      e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Cuotas por pagar'), e('span', { className: 'v ds-num py-total' }, fmtCOP(total))),
      e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'De eso, intereses'), e('span', { className: 'v ds-num py-intereses' }, fmtCOP(intereses)))),
    e('div', { className: 'ds-segbar', role: 'group', 'aria-label': 'De qué se compone lo que falta' },
      partes.map((p, i) => DS.segmento(p, i, partes.length, p.parte + ' de lo que falta'))),
    e('div', { className: 'dash-legend' },
      partes.map(p => e('div', { key: p.nombre },
        e('span', { className: 'name' }, e('span', { className: 'ds-dot', style: { background: p.color } }), p.nombre),
        e('span', { className: 'val ds-num' }, p.texto),
        e('span', { className: 'share' }, p.parte)))));

  const panelLado = e('article', { className: 'ds-panel res-fechas' },
    e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Lo que viene')),
    e('div', { className: 'res-bloque py-proxima' }, e('span', { className: 'k' }, 'Próxima cuota'),
      e('div', { className: 'res-fecha ds-num' }, fmtCOP(proxima.total)),
      e('div', { className: 'res-fecha-sub' }, nombreMes(proxima.mes))),
    e('div', { className: 'res-bloque py-alivio' }, e('span', { className: 'k' }, 'Mayor alivio'),
      e('div', { className: 'res-fecha sm' }, nombreMes(alivio.mes)),
      e('div', { className: 'res-fecha-sub ds-num' }, 'La cuota baja ' + fmtCOP(alivio.baja))),
    e('div', { className: 'res-bloque py-unano' }, e('span', { className: 'k' }, 'En un año'),
      e('div', { className: 'res-fecha sm ds-num' }, fmtCOP(enUnAno ? enUnAno.total : 0)),
      e('div', { className: 'res-fecha-sub' }, enUnAno ? 'Por mes, en ' + DS.mesLargo(mesEnUnAno) + ' de ' + mesEnUnAno.slice(0, 4) : mesEnUnAno > ultimo.mes ? 'Ya sin cuotas' : 'Sin cuota ese mes')));

  // Se recorta por mes y no por posicion: el backend omite los meses sin cuota.
  const limite = mesMas(mesHoy, rango);
  const visibles = meses.filter(f => f.mes < limite);

  // La escala: de 3 a 6 guias redondas, sea cual sea el tamano de la cuota.
  const pico = Math.max(1, ...visibles.map(f => f.total));
  const pasoPara = p => { for (let b = 1e4; ; b *= 10) for (const k of [1, 2, 2.5, 5]) if (Math.ceil(p / (b * k)) <= 6) return b * k; };
  const paso = pasoPara(pico);
  const techo = Math.ceil(pico / paso) * paso;
  const guias = [];
  for (let v = paso; v <= techo; v += paso) guias.push(v);
  const etiquetaGuia = v => (techo >= 1e6 ? '$' + String(v / 1e6).replace('.', ',') + ' M' : '$' + (v / 1000) + ' mil');
  const esEnero = c => c.endsWith('-01');

  const barras = visibles.map((f, i) => {
    const alto = f.total / techo * 100, av = f.totalAvances / f.total * 100;
    return e('div', { key: f.mes, className: 'py-col', tabIndex: 0, 'aria-label': nombreMes(f.mes) + ': ' + fmtCOP(f.total) },
      i === 0 && e('span', { className: 'py-valor ini', style: { '--alto': alto.toFixed(1) + '%' } }, fmtCOP(f.total)),
      e('div', { className: 'py-barra', style: { height: alto.toFixed(2) + '%' } },
        f.totalAvances > 0 && e('i', { style: { height: av.toFixed(2) + '%', background: 'var(--s-avances)' } }),
        f.totalDiferidas > 0 && e('i', { style: { height: (100 - av).toFixed(2) + '%', background: 'var(--s-diferidas)' } })),
      e('span', { className: 'ds-tip ' + (i < visibles.length / 2 ? 'start' : 'end'), 'aria-hidden': 'true' },
        e('span', { className: 'tv' }, fmtCOP(f.total)),
        e('span', { className: 'tl' }, nombreMes(f.mes)),
        f.totalDiferidas > 0 && e('span', { className: 'py-tip-fila' }, e('span', null, 'Diferidas'), e('b', null, fmtCOP(f.totalDiferidas))),
        f.totalAvances > 0 && e('span', { className: 'py-tip-fila' }, e('span', null, 'Avances'), e('b', null, fmtCOP(f.totalAvances))),
        e('span', { className: 'py-tip-fila' }, e('span', null, 'Intereses'), e('b', null, fmtCOP(f.interes)))));
  });

  const celda = (v, int) => v > 0 && [
    e('span', { key: 'v', className: 'm2 ds-num' }, fmtCOP(v)),
    e('span', { key: 'i', className: 'sub ds-num' }, 'Int. ' + fmtCOP(int)),
  ];
  let restante = total, anio = null;
  const filas = [];
  visibles.forEach((f, i) => {
    restante -= f.total;
    const a = f.mes.slice(0, 4);
    if (a !== anio) { anio = a; filas.push(e('tr', { key: 'a' + a, className: 'py-anio' }, e('td', { colSpan: 5 }, a))); }
    const previo = visibles[i - 1];
    const cambio = previo ? (f.total - previo.total) / previo.total : 0;
    filas.push(e('tr', { key: f.mes, className: 'f' },
      e('td', null, e('span', { className: 'd-n' }, DS.capital(DS.mesLargo(f.mes)))),
      e('td', { className: 'r py-dif' }, celda(f.totalDiferidas, f.interesesDiferidas)),
      e('td', { className: 'r py-av' }, celda(f.totalAvances, f.interesesAvances)),
      e('td', { className: 'r py-tot' }, e('span', { className: 'm ds-num' }, fmtCOP(f.total)),
        previo && Math.abs(cambio) >= 0.1 && e('span', { className: 'sub ds-num py-cambio' }, (cambio < 0 ? 'Baja ' : 'Sube ') + Math.round(Math.abs(cambio) * 100) + ' %')),
      e('td', { className: 'r py-queda' }, e('span', { className: 'm2 ds-num' }, restante > 0 ? fmtCOP(restante) : 'Sin cuotas'))));
  });

  return e('div', { className: 'res' },
    e('section', { className: 'res-top', 'aria-label': 'Cuándo terminas de pagar' }, panelHero, panelLado),
    e('section', { 'aria-label': 'Cuota mensual proyectada' },
      e('div', { className: 'res-section-head' },
        e('div', null,
          e('h2', null, 'Cuota mensual proyectada'),
          e('p', { className: 'res-sub' }, 'Cuotas de diferidas y avances activos, con sus intereses')),
        e('div', { className: 'py-rango', role: 'group', 'aria-label': 'Horizonte' },
          [12, 24, 36].map(n => e('button', { key: n, type: 'button', className: rango === n ? 'activa' : '', 'aria-pressed': rango === n, onClick: () => setRango(n) }, n + ' meses')))),
      e('article', { className: 'ds-panel py-grafica' },
        e('div', { className: 'py-leyenda' },
          e('span', null, e('span', { className: 'ds-dot', style: { background: 'var(--s-diferidas)' } }), 'Diferidas'),
          e('span', null, e('span', { className: 'ds-dot', style: { background: 'var(--s-avances)' } }), 'Avances')),
        e('div', { className: 'py-area' },
          guias.map(v => e('div', { key: v, className: 'py-guia', style: { bottom: (v / techo * 100).toFixed(2) + '%' } }, e('span', null, etiquetaGuia(v)))),
          e('div', { className: 'py-barras' }, barras)),
        e('div', { className: 'py-eje' + (visibles.length > 24 ? ' denso' : '') },
          visibles.map(f => e('span', { key: f.mes, className: esEnero(f.mes) ? 'enero' : '' }, DS.MES3[Number(f.mes.slice(5)) - 1], esEnero(f.mes) && e('b', null, f.mes.slice(0, 4))))))),
    e('section', { className: 'tb py-seccion', 'aria-label': 'Detalle por mes' },
      e('div', { className: 'tb-wrap' },
        e('table', { className: 'tb-t py-tabla', 'aria-label': 'Proyección por mes' },
          e('colgroup', null, ['c-mes', 'c-dif', 'c-av', 'c-tot', 'c-queda'].map(c => e('col', { key: c, className: c }))),
          e('thead', null, e('tr', null,
            e('th', { scope: 'col' }, 'Mes'),
            e('th', { scope: 'col', className: 'r' }, 'Diferidas'),
            e('th', { scope: 'col', className: 'r' }, 'Avances'),
            e('th', { scope: 'col', className: 'r' }, 'Total del mes'),
            e('th', { scope: 'col', className: 'r' }, 'Queda después'))),
          e('tbody', null, filas)))));
}
