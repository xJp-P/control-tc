// public/js/mis_compras.js — Mis compras v7: lo personal de todas las tarjetas activas, ciclo por ciclo.
//
// Responde primero "cuanto gaste este mes" (compras del ciclo + la cuota de las diferidas hechas en el
// ciclo), y aparte las cuotas de meses anteriores: la suma de ambas es el impacto real en el flujo de caja.
// Diseno aprobado en docs/prototipos/mis_compras_prototype.html. Solo lectura: no escribe nada.


// ═══════════════════════════════════════════════════════════════════
// MIS COMPRAS (vista global)
// ═══════════════════════════════════════════════════════════════════
function MisCompras({ tarjetas }) {
  const activas = tarjetas.filter(t => t.estado === 'activa');
  const [elegido, setElegido] = useState(null);
  const [datos, setDatos] = useState(null);
  const [abiertas, setAbiertas] = useState(null);

  // Cada tarjeta corta en su dia: el ciclo en curso de esta pantalla es el mas antiguo que sigue abierto.
  const vigentes = activas.map(t => t.ciclo_vigente).filter(Boolean).sort();
  const cicloBase = vigentes[0] || todayISO().slice(0, 7);
  const cicloTope = vigentes[vigentes.length - 1] || cicloBase;
  const ciclo = elegido || cicloBase;
  const clave = ciclo + '|' + activas.map(t => t.id).join(',');

  useEffect(() => {
    if (!activas.length) return undefined;
    let vigente = true;
    const deTarjeta = t => Promise.all([
      api('/compras?tarjeta_id=' + t.id + '&ciclo=' + ciclo),
      api('/diferidas?tarjeta_id=' + t.id + '&ciclo=' + ciclo),
      api('/dashboard?tarjeta_id=' + t.id + '&ciclo=' + ciclo),
      api('/tarjetas/' + t.id),
    ]).then(([compras, diferidas, panel, detalle]) => {
      if (!Array.isArray(compras) || !Array.isArray(diferidas)) throw new Error('respuesta incompleta');
      return { t, compras, diferidas, pagado: !!(panel && panel.extractoCiclo && panel.extractoCiclo.estado === 'pagado'), cortes: (detalle && detalle.cortes_custom) || {}, alSiguiente: (detalle && detalle.corte_al_siguiente_desde) || null };
    });
    Promise.all(activas.map(deTarjeta))
      .then(filas => { if (vigente) setDatos({ clave, filas }); })
      .catch(() => { if (vigente) setDatos({ clave, error: true }); });
    return () => { vigente = false; };
  }, [clave]);

  if (!activas.length) return e('div', { className: 'loading' }, 'No hay tarjetas activas.');

  const enCurso = ciclo === cicloBase;
  const delMes = enCurso ? 'este mes' : DS.mesLargo(ciclo);
  const tituloCompras = 'Compras de ' + delMes;
  const cabeza = e('div', { className: 'res-head' },
    e('div', { className: 'res-title' },
      e('h1', null, 'Mis compras'),
      e('p', null, 'Tus compras en todas las tarjetas. Las compras a cuotas suman solo la cuota de cada ciclo.')));
  const selector = e(CicloPicker, { value: ciclo, onChange: setElegido, max: cicloTope });
  const encabezadoHero = e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, tituloCompras), selector);

  if (!datos || datos.clave !== clave || datos.error) {
    return e('div', { className: 'res' }, cabeza,
      e('section', { 'aria-label': tituloCompras },
        e('article', { className: 'ds-panel dash-hero mc-hero' }, encabezadoHero,
          e('div', { className: 'loading' }, datos && datos.clave === clave ? 'No se pudieron cargar tus compras.' : 'Cargando...'))));
  }

  // ─── Lo de cada tarjeta ─────────────────────────────────────────
  const esSellada = c => !!(c.notas && c.notas.indexOf('sellada por reprogramacion') !== -1);
  const sumar = (lista, k) => lista.reduce((s, f) => s + f[k], 0);
  const diaSiguiente = iso => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  const resumirTarjeta = ({ t, compras, diferidas, pagado, cortes, alSiguiente }) => {
    const corteDe = c => cortes[c] || corteDeCiclo(c, t.dia_corte);
    // Donde lo del dia del corte sale en el extracto siguiente, el mes empieza ese mismo dia.
    const desdeDe = previo => (alSiguiente && previo >= alSiguiente) ? previo : diaSiguiente(previo);
    const corte = corteDe(ciclo);
    const nuevas = [], anteriores = [];

    compras.forEach(c => {
      // Un reverso TOTAL no deja gasto; uno PARCIAL (v7.1.0) deja lo que el banco no devolvio. Una
      // reversada sin monto registrado es de antes de existir el parcial: era total.
      const rev = c.reversada ? Math.round(c.monto_reversado || 0) : 0;
      const parcial = rev > 0 && rev < Math.round(c.valor_cop || 0);
      if (c.persona_id != null || c.anulada || (c.reversada && !parcial)) return;
      // Lo que va a cuotas se cuenta una sola vez, desde su plan: aqui solo entran las compras directas.
      if (c.estado === 'diferida' || c.sin_gracia_cuota1 || esSellada(c)) return;
      const totalGrupo = c.grupo_id ? compras.filter(x => x.grupo_id === c.grupo_id).reduce((s, x) => s + (x.valor_cop || 0), 0) : 0;
      nuevas.push({
        id: 'c' + c.id, fecha: c.fecha, nombre: c.descripcion,
        valor: Math.round(c.valor_cop || 0) - (parcial ? rev : 0), usd: !c.valor_cop && c.valor_usd > 0 ? c.valor_usd : 0,
        detalle: [totalGrupo > c.valor_cop ? 'Tu parte de ' + fmtCOP(totalGrupo) : null, parcial ? 'El banco devolvió ' + fmtCOP(rev) : null, c.nota_personal],
      });
    });

    diferidas.forEach(d => {
      if (d.es_de_tercero || !(d.cuotaCorte > 0)) return;
      // Un plan anulado, o liquidado antes de pagar este ciclo, sigue listado pero el banco no cobra su cuota.
      if (!d._sellada && d.estado !== 'activo' && !(pagado && d.estado === 'liquidado')) return;
      const reprogramada = !!(d._sellada || d.sin_gracia_cuota1);
      const hechaEnElCiclo = d._sellada ? cicloConCorteFront(d.fecha_compra, t.dia_corte, cortes, alSiguiente) === ciclo : !d.sin_gracia_cuota1 && d.ciclos[0] === ciclo;
      const etiqueta = d._sellada
        ? (d.cuota_num_sellada || 1) + (d.reprog_total_sellada ? '/' + d.reprog_total_sellada : '')
        : badgeCuotaLabel(d.ciclos.indexOf(ciclo) + 1, d.num_cuotas, d.reprog_total);
      const fm = d.es_usd_pura ? fmtUsd : fmtCOP;
      const fila = {
        id: 'd' + d.id, fecha: hechaEnElCiclo ? d.fecha_compra : corte, nombre: d.etiqueta,
        valor: d.es_usd_pura ? 0 : Math.round(d.cuotaCorte), usd: d.es_usd_pura ? d.cuotaCorte : 0,
        detalle: ['Cuota ' + etiqueta, reprogramada ? null : (d.grupo_id ? 'tu parte: ' : 'compra de ') + fm(d.monto), d.nota_personal],
      };
      (hechaEnElCiclo ? nuevas : anteriores).push(fila);
    });

    nuevas.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    anteriores.sort((a, b) => b.valor - a.valor);
    const subNuevas = sumar(nuevas, 'valor'), subAnteriores = sumar(anteriores, 'valor');
    return { t, corte, desde: desdeDe(corteDe(cicloAnterior(ciclo))), nuevas, anteriores, subNuevas, subAnteriores, total: subNuevas + subAnteriores, usdNuevas: sumar(nuevas, 'usd'), usdAnteriores: sumar(anteriores, 'usd') };
  };

  const porTarjeta = datos.filas.map(resumirTarjeta);
  const totalCompras = sumar(porTarjeta, 'subNuevas'), totalCuotas = sumar(porTarjeta, 'subAnteriores'), total = totalCompras + totalCuotas;
  const usdCompras = sumar(porTarjeta, 'usdNuevas'), usdCuotas = sumar(porTarjeta, 'usdAnteriores');
  const nCompras = porTarjeta.reduce((s, x) => s + x.nuevas.length, 0), nCuotas = porTarjeta.reduce((s, x) => s + x.anteriores.length, 0);

  // ─── Panel superior ─────────────────────────────────────────────
  // Un solo tono, el de "compras", repartido por tarjeta: los colores por tipo de deuda ya significan otra cosa.
  const tonoDe = i => (i === 0 ? 'var(--s-compras)' : 'color-mix(in srgb, var(--s-compras) ' + Math.round(100 - i * 70 / Math.max(porTarjeta.length - 1, 2)) + '%, var(--surface))');
  const partes = porTarjeta.map((x, i) => ({ nombre: x.t.nombre, valor: x.total, color: tonoDe(i) })).filter(p => p.valor > 0)
    .map(p => Object.assign(p, { texto: fmtCOP(p.valor), parte: DS.pct(p.valor / total * 100) }));
  const conUsd = (cop, usd) => [e('span', { key: 'c', className: 'v ds-num' }, fmtCOP(cop)), usd > 0 && e('span', { key: 'u', className: 'mc-usd ds-num' }, '+ ' + fmtUsd(usd))];
  const nAnterior = DS.mesLargo(cicloAnterior(ciclo));
  const verAnterior = enCurso && e('button', { type: 'button', className: 'mc-ver', onClick: () => setElegido(cicloAnterior(ciclo)) }, 'Ver ' + nAnterior);
  const resumenLinea = nCompras + nCuotas === 0
    ? 'Aún no hay compras ni cuotas en este ciclo'
    : nCompras === 0 ? 'Aún no hay compras en este ciclo' : nCompras + (nCompras === 1 ? ' compra' : ' compras');

  const hero = e('article', { className: 'ds-panel dash-hero mc-hero' },
    encabezadoHero,
    e('div', { className: 'dash-hero-figure mc-compras' }, e('span', { className: 'cur' }, '$'), fmtCOP(totalCompras).replace('$', ''),
      usdCompras > 0 && e('span', { className: 'ds-usd-pill ds-num' }, '+ ' + fmtUsd(usdCompras))),
    e('p', { className: 'mc-sub' }, (enCurso ? 'En curso · ' : '') + resumenLinea, verAnterior && ' · ', verAnterior),
    e('div', { className: 'dash-hero-meta mc-meta' },
      e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Cuotas de meses anteriores'), e('span', { className: 'mc-cuotas' }, conUsd(totalCuotas, usdCuotas))),
      e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Total · flujo de caja del mes'), e('span', { className: 'mc-total' }, conUsd(total, usdCompras + usdCuotas)))),
    partes.length > 0 && e('p', { className: 'mc-reparto' }, 'El total, por tarjeta'),
    partes.length > 0 && e('div', { className: 'ds-segbar', role: 'group', 'aria-label': 'Cómo se reparte el total entre tus tarjetas' },
      partes.map((p, i) => DS.segmento(p, i, partes.length, p.parte + ' del total'))),
    partes.length > 0 && e('div', { className: 'dash-legend' },
      partes.map(p => e('div', { key: p.nombre },
        e('span', { className: 'name' }, e('span', { className: 'ds-dot', style: { background: p.color } }), p.nombre),
        e('span', { className: 'val ds-num' }, p.texto),
        e('span', { className: 'share' }, p.parte)))));

  // ─── Acordeon por tarjeta ───────────────────────────────────────
  const conMovimientos = x => x.nuevas.length + x.anteriores.length > 0;
  const primera = porTarjeta.find(conMovimientos);
  const idPrimera = primera ? primera.t.id : null;
  const estaAbierta = x => (abiertas === null ? x.t.id === idPrimera : !!abiertas[x.t.id]);
  const alternar = x => setAbiertas(prev => {
    const base = prev === null ? (idPrimera === null ? {} : { [idPrimera]: true }) : prev;
    return Object.assign({}, base, { [x.t.id]: !base[x.t.id] });
  });

  const filasDe = lista => lista.map((f, i) => {
    const previa = lista[i - 1], sig = lista[i + 1];
    const detalle = f.detalle.filter(Boolean).join(' · ');
    return e('tr', { key: f.id, className: 'fl' + (sig && sig.fecha === f.fecha ? ' sd' : '') },
      e('td', { className: 'fe' }, !previa || previa.fecha !== f.fecha ? DS.fechaCorta(f.fecha) : null),
      e('td', null, e('span', { className: 'd-n', title: f.nombre }, f.nombre), detalle && e('span', { className: 'sub d-s' }, detalle)),
      e('td', { className: 'r' }, e('span', { className: 'm ds-num' }, f.usd > 0 ? fmtUsd(f.usd) : fmtCOP(f.valor))));
  });
  const grupo = (id, nombre, cop, usd) => e('tr', { key: id, className: 'mc-g' }, e('td', { colSpan: 3 },
    e('span', { className: 'nom' }, nombre),
    e('span', { className: 'mc-g-tot ds-num' }, e('b', null, fmtCOP(cop)), usd > 0 ? ' + ' + fmtUsd(usd) : null)));

  const libro = x => e('table', { className: 'mc-libro' },
    e('colgroup', null, e('col', { className: 'l-fecha' }), e('col'), e('col', { className: 'l-val' })),
    e('thead', null, e('tr', null,
      e('th', { scope: 'col' }, 'Fecha'), e('th', { scope: 'col' }, 'Descripción'), e('th', { scope: 'col', className: 'r' }, 'Valor'))),
    e('tbody', null,
      x.nuevas.length > 0 && grupo('g-n', tituloCompras, x.subNuevas, x.usdNuevas),
      filasDe(x.nuevas),
      x.anteriores.length > 0 && grupo('g-a', 'Cuotas de meses anteriores', x.subAnteriores, x.usdAnteriores),
      filasDe(x.anteriores)));

  const celdaSub = (clase, cop, usd, fuerte) => e('td', { className: 'r ' + clase },
    e('span', { className: (fuerte ? 'm' : 'm2') + ' ds-num' }, fmtCOP(cop)),
    usd > 0 && e('span', { className: 'sub ds-num' }, '+ ' + fmtUsd(usd)));

  const filaTarjeta = x => {
    const t = x.t, hay = conMovimientos(x), abierta = hay && estaAbierta(x);
    const glifo = t.imagen
      ? e('span', { className: 'ds-glyph img', style: { backgroundImage: 'url("' + t.imagen + '")' } })
      : e('span', { className: 'ds-glyph', style: { background: 'linear-gradient(135deg, ' + t.color + ', color-mix(in srgb, ' + t.color + ' 55%, #000))' } });
    return [
      e('tr', { key: t.id, className: 'f mc-tarjeta' + (hay ? ' clic' : ' mc-sin'), onClick: hay ? () => alternar(x) : undefined },
        e('td', null, e('span', { className: 'mc-quien' }, glifo, e('span', null,
          e('span', { className: 'd-n' }, t.nombre),
          e('span', { className: 'sub d-s' }, 'Desde el ' + DS.fechaCorta(x.desde), e('span', { className: 'mc-corte-sub' }, ' · corte ' + DS.fechaCorta(x.corte)))))),
        e('td', { className: 'mc-colcorte' }, e('span', { className: 'mc-corte' }, DS.fechaCorta(x.corte))),
        celdaSub('mc-c-nuevas', x.subNuevas, x.usdNuevas),
        celdaSub('mc-c-ant', x.subAnteriores, x.usdAnteriores),
        celdaSub('mc-c-tot', x.total, x.usdNuevas + x.usdAnteriores, true),
        e('td', { className: 'tb-acc' }, hay && e('span', { className: 'tb-acc-in' }, e('button', {
          type: 'button', className: 'tb-chev' + (abierta ? ' abierta' : ''), title: 'Ver las compras', 'aria-label': 'Ver las compras de ' + t.nombre, 'aria-expanded': abierta,
          onClick: ev => { ev.stopPropagation(); alternar(x); } }, e(Ico, { name: 'chevron-down', size: 16 }))))),
      abierta && e('tr', { key: t.id + '-det', className: 'tb-det' }, e('td', { colSpan: 6 }, e('div', { className: 'ds-panel tb-plan mc-panel' }, libro(x)))),
    ];
  };

  return e('div', { className: 'res' }, cabeza,
    e('section', { 'aria-label': tituloCompras }, hero),
    e('section', { className: 'tb mc-seccion', 'aria-label': 'Por tarjeta' },
      e('div', { className: 'tc-cab' }, e('h2', null, 'Por tarjeta'), e('p', null, 'Cada una con su propio corte')),
      e('div', { className: 'tb-wrap' },
        e('table', { className: 'tb-t mc-tarjetas', 'aria-label': 'Tarjetas' },
          e('colgroup', null, ['c-tj', 'c-corte', 'c-nuevas', 'c-ant', 'c-tot', 'c-chev'].map(c => e('col', { key: c, className: c }))),
          e('thead', null, e('tr', null,
            e('th', { scope: 'col' }, 'Tarjeta'),
            e('th', { scope: 'col', className: 'mc-colcorte' }, e('span', null, 'Corte')),
            e('th', { scope: 'col', className: 'r' }, 'Compras del mes'),
            e('th', { scope: 'col', className: 'r' }, 'Cuotas anteriores'),
            e('th', { scope: 'col', className: 'r' }, 'Total'),
            e('th', { scope: 'col' }, e('span', { className: 'sr-only' }, 'Abrir')))),
          e('tbody', null, porTarjeta.flatMap(filaTarjeta))))));
}
