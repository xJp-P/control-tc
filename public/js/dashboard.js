// public/js/dashboard.js — Vista inicial (Dashboard v7): deuda total y uso del cupo, proximos pagos,
// indicadores del ciclo y la grilla de tarjetas.
//
// Diseno aprobado en docs/prototipos/dashboard_v7_prototype.html. Las piezas visuales usan las clases
// ds-* (reutilizables por las demas secciones cuando se redisenen) y dash-* (propias de esta vista).
// Los tooltips son CSS puro (hover y foco de teclado): van dentro de cada segmento o barra.


// ═══════════════════════════════════════════════════════════════════
// GLOBAL DASHBOARD
// ═══════════════════════════════════════════════════════════════════
function GlobalDashboard({ tarjetas, onSelectCard, onNewCard }) {
  const [dashData, setDashData] = useState(null);
  const [cardDash, setCardDash] = useState({});
  const [cardDashListo, setCardDashListo] = useState(false);

  useEffect(() => { api('/dashboard').then(setDashData); }, []);
  // Solo fetcheamos dashboards de tarjetas activas — las inactivas no aportan al centro del Dashboard.
  // De cada una salen sus extractos ya cortados sin pagar (Proximos pagos) y su deuda/corte (la grilla).
  const tarjetasActivas = tarjetas.filter(t => t.estado === 'activa');
  useEffect(() => {
    if (!tarjetasActivas.length) { setCardDashListo(true); return; }
    // Al llegar (o cambiar) las tarjetas se vuelve a "cargando": el primer render corre con la lista
    // aun vacia y deja la bandera en true, y sin esto "Proximos pagos" decia "No tienes pagos
    // proximos" durante los segundos que tardan los dashboards por tarjeta.
    setCardDashListo(false);
    Promise.all(tarjetasActivas.map(t => api('/dashboard?tarjeta_id=' + t.id).then(d => ({ id: t.id, data: d }))))
      .then(results => {
        const map = {};
        results.forEach(r => { map[r.id] = r.data; });
        setCardDash(map);
        setCardDashListo(true);
      });
  }, [tarjetas]);

  // ─── Formato y reglas de la vista ───────────────────────────────
  const hoy = todayISO();
  const MES3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fechaCorta = iso => { const p = String(iso).split('-').map(Number); return p[2] + ' ' + MES3[p[1] - 1]; };
  const diasHasta = iso => Math.round((new Date(iso + 'T00:00:00') - new Date(hoy + 'T00:00:00')) / 86400000);
  const mesLargo = ciclo => { const p = String(ciclo).split('-'); return new Date(p[0], p[1] - 1).toLocaleDateString('es-CO', { month: 'long' }); };
  const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
  const pct = x => x.toFixed(1).replace('.', ',') + ' %';
  // Umbrales del cupo: los mismos de siempre (50 % / 80 %). El estado va con icono y texto, nunca solo color.
  const nivelUso = (p, sobrecupo) =>
    sobrecupo ? { k: 'crit', icon: 'alert', label: 'Sobrecupo' }
    : p >= 80 ? { k: 'crit', icon: 'alert', label: 'Uso alto' }
    : p >= 50 ? { k: 'warn', icon: 'clock', label: 'Uso moderado' }
    : { k: 'good', icon: 'check-circle', label: 'Uso saludable' };
  // Tooltip CSS: valor primero, nombre despues. Los de los extremos se anclan al borde.
  const tip = (valor, nombre, color, extra, borde) =>
    e('span', { className: 'ds-tip' + (borde ? ' ' + borde : ''), 'aria-hidden': 'true' },
      e('span', { className: 'tv' }, valor),
      e('span', { className: 'tl' }, e('i', { style: { background: color } }), nombre),
      extra && e('span', { className: 'ts' }, extra));
  const borde = (i, n) => i === 0 ? 'start' : i === n - 1 ? 'end' : null;
  const segmento = (p, i, n, extra) => e('div', {
      key: p.nombre, className: 'ds-seg' + (p.track ? ' track' : ''), tabIndex: 0,
      style: Object.assign({ flex: p.valor + ' 1 0px' }, p.track ? {} : { background: p.color }),
      'aria-label': p.nombre + ': ' + p.texto + ' (' + extra + ')'
    }, tip(p.texto, p.nombre, p.color, extra, borde(i, n)));

  // ─── Deuda total y uso del cupo ─────────────────────────────────
  function hero() {
    const cupo = dashData.cupoTotal || 0;
    // Para vista global: si alguna tarjeta es dual, deudaTotalEnCop incluye conversión USD.
    const deuda = dashData.deudaTotalEnCop != null ? dashData.deudaTotalEnCop : (dashData.deudaTotal || 0);
    const conCupo = cupo > 0;
    // Sobrecupo: disponible puede ser negativo (la deuda superó el cupo). El % "usado" se muestra
    // real (ej. 104,5 %) y la barra se escala sobre max(cupo, deuda) para no romper el layout.
    const disponible = cupo - deuda;
    const sobrecupo = conCupo && disponible < 0;
    const usado = conCupo ? deuda / cupo * 100 : 0;
    const nivel = nivelUso(usado, sobrecupo);
    const avances = dashData.deudaAvances || 0, diferidas = dashData.deudaDiferidas || 0;
    const tipos = [
      { nombre: 'Compras', valor: Math.max(0, deuda - avances - diferidas), color: 'var(--s-compras)' },
      { nombre: 'Diferidas', valor: diferidas, color: 'var(--s-diferidas)' },
      { nombre: 'Avances', valor: avances, color: 'var(--s-avances)' }
    ];
    if (conCupo && disponible > 0) tipos.push({ nombre: 'Disponible', valor: disponible, color: 'var(--line-strong)', track: true });
    tipos.forEach(p => { p.texto = fmtCOP(p.valor); });
    const base = conCupo ? Math.max(cupo, deuda) : Math.max(deuda, 1);
    const sobre = conCupo ? ' del cupo' : ' de la deuda';
    const segs = tipos.filter(p => p.valor > 0);
    const fig = fmtCOP(deuda);

    return e('div', { className: 'ds-panel dash-hero' },
      e('div', { className: 'ds-panel-head' },
        e('h2', { className: 'ds-panel-title' }, 'Deuda total'),
        conCupo && e('span', { className: 'ds-chip ds-chip-' + nivel.k },
          e(Ico, { name: nivel.icon, size: 14, color: 'var(--' + nivel.k + ')' }), pct(usado) + ' del cupo · ' + nivel.label)
      ),
      e('div', { className: 'dash-hero-figure' }, fig.charAt(0) === '-' && '-', e('span', { className: 'cur' }, '$'), fig.replace(/^-?\$/, '')),
      e('div', { className: 'dash-hero-meta' },
        e('div', { className: 'ds-kv' },
          e('span', { className: 'k' }, sobrecupo ? 'Sobrecupo' : 'Disponible'),
          e('span', { className: 'v ds-num' }, conCupo ? fmtCOP(disponible) : '—')),
        e('div', { className: 'ds-kv' },
          e('span', { className: 'k' }, 'Cupo total'),
          e('span', { className: 'v ds-num' }, conCupo ? fmtCOP(cupo) : 'Sin configurar'))
      ),
      segs.length > 0 && e('div', { className: 'ds-segbar', role: 'group', 'aria-label': conCupo ? 'Uso del cupo por tipo de deuda' : 'Deuda por tipo' },
        segs.map((p, i) => segmento(p, i, segs.length, pct(p.valor / base * 100) + sobre))),
      e('div', { className: 'dash-legend' },
        tipos.map(p => e('div', { key: p.nombre },
          e('span', { className: 'name' }, e('span', { className: 'ds-dot' + (p.track ? ' track' : ''), style: p.track ? null : { background: p.color } }), p.nombre),
          e('span', { className: 'val ds-num' }, p.texto),
          e('span', { className: 'share' }, pct(Math.max(0, p.valor) / base * 100))))
      ),
      e('p', { className: 'ds-footnote' }, 'El disponible puede diferir del banco por intereses devengados sin facturar y cuota de manejo del mes.')
    );
  }

  // ─── Proximos pagos ─────────────────────────────────────────────
  // Solo extractos cuyo corte YA CERRÓ y siguen sin pagar (con su fecha límite). Aparecen el día
  // siguiente al corte y desaparecen al pagar. Se muestran todos los pendientes por tarjeta (vencido +
  // recién cerrado), del más urgente al menos.
  function proximosPagos() {
    const items = tarjetasActivas.flatMap(t => ((cardDash[t.id] || {}).extractosVencidos || []).map(ext => {
      const vencido = ext.tipo === 'vencido';
      const dias = ext.fechaPago ? diasHasta(ext.fechaPago) : null;
      const k = vencido ? 'crit' : (dias != null && dias <= 5) ? 'warn' : 'neutral';
      const cuando = vencido ? 'Vencido' : dias == null ? 'Sin fecha límite' : dias <= 0 ? 'Vence hoy' : 'Vence en ' + dias + (dias === 1 ? ' día' : ' días');
      return {
        t, ext, k, icon: vencido ? 'alert' : k === 'warn' ? 'clock' : 'calendar',
        estado: cuando + (ext.fechaPago ? ' · ' + fechaCorta(ext.fechaPago) : '') + (ext.esFechaManual ? ' · manual' : ''),
        detalle: 'Extracto de ' + mesLargo(ext.ciclo) + (ext.pagado > 0 ? ' · abonado ' + fmtCOP(ext.pagado) : '') + (vencido ? ' · págalo antes de abonar' : '')
      };
    })).sort((a, b) => String(a.ext.fechaPago || '9999').localeCompare(String(b.ext.fechaPago || '9999')));
    const total = items.reduce((s, i) => s + (i.ext.falta || 0), 0);
    // Listo = cargado Y con el dashboard de CADA tarjeta activa. La bandera sola no basta: el render
    // que llega con las tarjetas recien cargadas corre ANTES que el efecto que la baja a false.
    const listo = cardDashListo && tarjetasActivas.every(t => cardDash[t.id]);

    return e('div', { className: 'ds-panel dash-pagos' },
      e('div', { className: 'ds-panel-head' },
        e('h2', { className: 'ds-panel-title' }, 'Próximos pagos'),
        items.length > 0 && e('span', { className: 'ds-panel-aside' }, items.length + (items.length === 1 ? ' extracto' : ' extractos'))
      ),
      !listo
        ? e('p', { className: 'dash-vacio', style: { marginTop: 18 } }, 'Cargando pagos…')
        : items.length === 0
          ? e('p', { className: 'dash-vacio', style: { marginTop: 18 } }, 'No tienes pagos próximos. El pago de cada tarjeta aparecerá aquí cuando cierre su corte, con la fecha límite.')
          : e(Fragment, null,
              e('div', { className: 'dash-pagos-total' },
                e('span', { className: 'v ds-num' }, fmtCOP(total)),
                e('span', { className: 'k' }, 'Total por pagar de extractos ya cortados')),
              e('div', { className: 'dash-pagos-list' }, items.map(it =>
                e('button', { key: it.t.id + '-' + it.ext.ciclo, type: 'button', className: 'dash-pago', onClick: () => onSelectCard(it.t.id, 'pagos') },
                  e('span', { className: 'dash-pago-ico ' + it.k }, e(Ico, { name: it.icon, size: 17 })),
                  e('span', { className: 'info' },
                    e('span', { className: 't' }, it.t.nombre),
                    e('span', { className: 'd' }, it.detalle)),
                  e('span', { className: 'amt' },
                    e('span', { className: 'v ds-num' }, fmtCOP(it.ext.falta)),
                    e('span', { className: 's dash-s-' + it.k }, it.estado))
                )))
            ),
      e('p', { className: 'ds-footnote' }, 'Cada extracto aparece al día siguiente de su corte y sale de la lista al pagarlo.')
    );
  }

  // ─── Indicadores del ciclo ──────────────────────────────────────
  function tileCompras() {
    // Ultimos 6 ciclos (el backend los manda solo en la vista global). El ultimo es el ciclo en curso
    // y vale exactamente lo mismo que la cifra grande.
    const serie = Array.isArray(dashData.comprasPorCiclo) ? dashData.comprasPorCiclo : [];
    const n = serie.length;
    const max = Math.max(1, ...serie.map(s => s.total || 0));
    return e('div', { className: 'ds-panel dash-tile' },
      e('div', { className: 'ds-panel-head' },
        e('h3', { className: 'ds-panel-title' }, 'Compras del ciclo'),
        e('span', { className: 'ds-panel-aside' }, capital(mesLargo(hoy.slice(0, 7))))
      ),
      e('div', { className: 'dash-tile-value' }, fmtCOP(dashData.comprasCiclo)),
      e('p', { className: 'dash-tile-sub' }, tarjetasActivas.length + (tarjetasActivas.length === 1 ? ' tarjeta' : ' tarjetas') + ' · ciclo en curso'),
      n > 1 && e('div', { className: 'dash-spark' },
        e('div', { className: 'dash-spark-bars', role: 'group', 'aria-label': 'Compras de los últimos ' + n + ' ciclos' },
          serie.map((s, i) => {
            const ahora = i === n - 1;
            return e('div', {
                key: s.ciclo, className: 'b' + (ahora ? ' now' : ''), tabIndex: 0,
                style: { height: Math.max(3, (s.total || 0) / max * 100) + '%' },
                'aria-label': capital(mesLargo(s.ciclo)) + ': ' + fmtCOP(s.total) + (ahora ? ' (ciclo en curso)' : '')
              }, tip(fmtCOP(s.total), capital(mesLargo(s.ciclo)), ahora ? 'var(--s-compras)' : 'var(--bar-muted)', ahora ? 'Ciclo en curso · pendiente' : null, borde(i, n)));
          })),
        e('div', { className: 'dash-spark-lbl', 'aria-hidden': 'true' },
          serie.map((s, i) => e('span', { key: s.ciclo, className: i === n - 1 ? 'now' : null }, MES3[Number(String(s.ciclo).slice(5, 7)) - 1])))
      )
    );
  }

  function tileIntereses() {
    // Las filas suman exactamente el total: la cola (interes de la ultima cuota de los planes que
    // terminaron el ciclo anterior) va en su propia fila porque cubre diferidas Y avances.
    const partes = [
      { nombre: 'Diferidas', valor: dashData.interesesMesDiferidas || 0, color: 'var(--s-diferidas)' },
      { nombre: 'Avances', valor: dashData.interesesMesAvances || 0, color: 'var(--s-avances)' },
      { nombre: 'Compras internacionales', valor: dashData.interesesComprasIntl || 0, color: 'var(--s-compras)' },
      { nombre: 'Última cuota de planes terminados', valor: dashData.interesesMesCuotasFinales || 0, color: 'var(--text-3)' }
    ].filter(p => p.valor > 0);
    partes.forEach(p => { p.texto = fmtCOPDec(p.valor); });
    const total = dashData.interesesMes || 0;
    const t = fmtCOPDec(total);
    const coma = t.lastIndexOf(',');
    return e('div', { className: 'ds-panel dash-tile' },
      e('div', { className: 'ds-panel-head' },
        e('h3', { className: 'ds-panel-title' }, 'Intereses del mes'),
        e('span', { className: 'ds-panel-aside' }, 'Estimado')
      ),
      e('div', { className: 'dash-tile-value' }, t.slice(0, coma), e('span', { className: 'cents' }, t.slice(coma))),
      e('p', { className: 'dash-tile-sub' }, 'Lo que suman los intereses de este ciclo'),
      partes.length > 0 && total > 0 && e('div', { className: 'ds-segbar thin', role: 'group', 'aria-label': 'Reparto de los intereses' },
        partes.map((p, i) => segmento(p, i, partes.length, pct(p.valor / total * 100) + ' del total'))),
      e('div', { className: 'ds-rows' },
        partes.length === 0
          ? e('div', { className: 'ds-row' }, e('span', { className: 'k' }, 'Sin intereses este ciclo'))
          : partes.map(p => e('div', { key: p.nombre, className: 'ds-row' },
              e('span', { className: 'k' }, e('span', { className: 'ds-dot', style: { background: p.color } }), e('span', { className: 'n' }, p.nombre)),
              e('span', { className: 'v ds-num' }, p.texto))))
    );
  }

  function tileMeDeben() {
    const md = dashData.meDeben || { total: 0, totalUsd: 0, detalle: [] };
    const detalle = (md.detalle || []).slice().sort((a, b) => (b.total || 0) - (a.total || 0));
    const iniciales = n => String(n || '').trim().split(/\s+/).slice(0, 2).map(p => p.charAt(0)).join('').toUpperCase();
    return e('div', { className: 'ds-panel dash-tile' },
      e('div', { className: 'ds-panel-head' },
        e('h3', { className: 'ds-panel-title' }, 'Me deben'),
        detalle.length > 0 && e('span', { className: 'ds-panel-aside' }, detalle.length + (detalle.length === 1 ? ' persona' : ' personas'))
      ),
      e('div', { className: 'dash-tile-value' }, fmtCOP(md.total),
        (md.totalUsd || 0) > 0 && e('span', { className: 'ds-usd-pill ds-num' }, '+ ' + fmtUsd(md.totalUsd))),
      e('p', { className: 'dash-tile-sub' }, 'Compras de terceros en tus tarjetas'),
      e('div', { className: 'ds-rows' },
        detalle.length === 0
          ? e('div', { className: 'ds-row' }, e('span', { className: 'k' }, 'Sin deudas pendientes'))
          : detalle.map(d => e('div', { key: d.nombre, className: 'ds-row' },
              e('span', { className: 'k' },
                e('span', { className: 'ds-avatar', 'aria-hidden': 'true', style: d.color ? { boxShadow: 'inset 0 0 0 1.5px ' + d.color } : null }, iniciales(d.nombre)),
                e('span', { className: 'n' }, d.nombre)),
              e('span', { className: 'v ds-num' },
                (d.total || 0) > 0 ? fmtCOP(d.total) : '—',
                (d.totalUsd || 0) > 0 && e('span', { className: 'usd' }, '+ ' + fmtUsd(d.totalUsd))))))
    );
  }

  // ─── Mis tarjetas ───────────────────────────────────────────────
  function tarjetaCard(t) {
    // Con el dashboard de la tarjeta cargado se usa SU deuda (la misma que muestra la tarjeta al
    // abrirla y la que suma la cifra grande); mientras carga, la del listado de tarjetas.
    const cd = cardDash[t.id];
    const deuda = cd ? cd.deudaTotal : t.deudaTotal;
    const deudaEnCop = cd && cd.deudaTotalEnCop != null ? cd.deudaTotalEnCop : deuda;
    const deudaUsd = cd && cd.deudaUsd > 0 ? cd.deudaUsd : 0;
    const cupo = t.cupo_total || 0;
    const usado = cupo > 0 ? deudaEnCop / cupo * 100 : 0;
    const nivel = nivelUso(usado, cupo > 0 && deudaEnCop > cupo);
    const relleno = nivel.k === 'good' ? 'var(--s-compras)' : 'var(--' + nivel.k + ')';
    const nAv = t.numAvancesActivos || 0;
    const abrir = () => onSelectCard(t.id);
    return e('div', {
        key: t.id, className: 'ds-panel dash-tcard', role: 'button', tabIndex: 0, 'aria-label': 'Abrir ' + t.nombre,
        onClick: abrir, onKeyDown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrir(); } }
      },
      e('div', { className: 'dash-tcard-head' },
        t.imagen
          ? e('span', { className: 'ds-glyph img', style: { backgroundImage: 'url("' + t.imagen + '")' } })
          : e('span', { className: 'ds-glyph', style: { background: 'linear-gradient(135deg, ' + t.color + ', color-mix(in srgb, ' + t.color + ' 55%, #000))' } }),
        e('div', { style: { minWidth: 0 } },
          e('div', { className: 'dash-tcard-name' }, t.nombre),
          e('div', { className: 'dash-tcard-bank' }, [t.banco, t.franquicia].filter(Boolean).join(' · '))),
        e('span', { className: 'chev' }, e(Ico, { name: 'chevron-right', size: 18 }))
      ),
      e('div', { className: 'dash-tcard-debt' },
        e('div', { className: 'k' }, 'Deuda total'),
        e('div', { className: 'v ds-num' }, fmtCOP(deuda),
          deudaUsd > 0 && e('span', { className: 'ds-usd-pill' }, '+ ' + fmtUsd(deudaUsd)))
      ),
      cupo > 0
        ? e('div', { className: 'dash-meter' },
            e('div', { className: 'dash-meter-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(usado * 10) / 10, 'aria-label': 'Uso del cupo',
                style: { background: 'color-mix(in srgb, ' + relleno + ' 16%, transparent)' } },
              e('div', { className: 'dash-meter-fill', style: { width: Math.min(100, Math.max(0, usado)) + '%', background: relleno } })),
            e('div', { className: 'dash-meter-lbl' },
              e('span', null, e('b', null, pct(usado)), ' del cupo', nivel.k !== 'good' ? ' · ' + nivel.label : ''),
              e('span', { className: 'ds-num' }, 'Cupo ' + fmtCOP(cupo))))
        : e('div', { className: 'dash-meter' }, e('div', { className: 'dash-meter-lbl' }, e('span', null, 'Cupo sin configurar'))),
      e('div', { className: 'dash-tstats' },
        e('div', null, e('span', { className: 'k' }, 'Compras del ciclo'), e('span', { className: 'v ds-num' }, fmtCOP(t.comprasCiclo))),
        e('div', null, e('span', { className: 'k' }, 'Disponible'), e('span', { className: 'v ds-num' }, cupo > 0 ? fmtCOP(cupo - deudaEnCop) : '—')),
        e('div', null, e('span', { className: 'k' }, 'Diferidas activas'),
          e('span', { className: 'v ds-num' }, (t.numDiferidasActivas || 0) + (nAv > 0 ? ' · ' + nAv + (nAv === 1 ? ' avance' : ' avances') : ''))),
        e('div', null, e('span', { className: 'k' }, 'Próximo corte'),
          e('span', { className: 'v' }, cd && cd.proximoCorte && cd.proximoCorte.fecha ? fechaCorta(cd.proximoCorte.fecha) : '—'))
      )
    );
  }

  return e('div', { className: 'dash' },
    dashData && e('section', { className: 'dash-top' }, hero(), proximosPagos()),
    dashData && e('section', { className: 'dash-kpi', 'aria-label': 'Indicadores del ciclo' }, tileCompras(), tileIntereses(), tileMeDeben()),

    e('div', { className: 'dash-section-head' },
      e('h2', null, 'Mis tarjetas'),
      tarjetasActivas.length > 0 && e('span', { className: 'aside' }, tarjetasActivas.length + (tarjetasActivas.length === 1 ? ' activa' : ' activas'))
    ),
    tarjetasActivas.length === 0
      ? e('div', { className: 'empty-state' },
          e('div', { className: 'icon' }, e(Ico, { name: 'credit-card', size: 48, color: 'var(--text-muted)' })),
          e('div', null, tarjetas.length === 0 ? 'No tienes tarjetas registradas' : 'No hay tarjetas activas — todas están archivadas'),
          e('div', { style: { marginTop: 16 } },
            e('button', { type: 'button', className: 'btn-v7', onClick: onNewCard }, e(Ico, { name: 'plus', size: 16 }), e('span', { className: 'lbl' }, 'Crear tu primera tarjeta'))
          )
        )
      : e('div', { className: 'dash-cards' }, tarjetasActivas.map(tarjetaCard))
  );
}
