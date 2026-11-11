// public/js/historial.js — Historial v7: lo que se registro o cambio, como linea de tiempo por dia.
// Diseno aprobado en docs/prototipos/historial_prototype.html. Carga de a PAGINA y "Ver mas antiguos"
// agrega los siguientes al final, sin repetir los que ya estan.


// ═══════════════════════════════════════════════════════════════════
// HISTORIAL (Log de acciones)
// ═══════════════════════════════════════════════════════════════════
function Historial({ tarjetas }) {
  const PAGINA = 40;
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [estado, setEstado] = useState('cargando');

  function cargar(desde) {
    setEstado(desde ? 'mas' : 'cargando');
    return api('/log?limit=' + PAGINA + '&offset=' + desde).then(data => {
      if (!data || !Array.isArray(data.rows)) { setEstado('error'); return; }
      // Si entraron registros nuevos entre una carga y otra, el desplazamiento repite algunos: se descartan.
      setLogs(prev => {
        if (!desde) return data.rows;
        const vistos = new Set(prev.map(l => l.id));
        return prev.concat(data.rows.filter(l => !vistos.has(l.id)));
      });
      setTotal(data.total || 0);
      setEstado('listo');
    }).catch(() => setEstado('error'));
  }
  useEffect(() => { cargar(0); }, []);

  async function limpiar() {
    const ok = await confirmDialog('Se borran todos los registros de actividad; tus compras y pagos no cambian. No se puede deshacer.', { title: '¿Borrar todo el historial?', confirmText: 'Borrar historial' });
    if (!ok) return;
    api('/log', { method: 'DELETE' }).then(() => { setLogs([]); setTotal(0); toast('Historial borrado'); });
  }

  const cabeza = e('div', { className: 'res-head' },
    e('div', { className: 'res-title' },
      e('h1', null, 'Historial'),
      e('p', null, 'Todo lo que se registró o cambió en la app, de lo más reciente a lo más antiguo.')),
    total > 0 && e('div', { className: 'hi-cab-acc' },
      e('span', { className: 'hi-total' }, total.toLocaleString('es-CO') + (total === 1 ? ' registro' : ' registros')),
      e('button', { type: 'button', className: 'btn-ghost peligro', onClick: limpiar }, e(Ico, { name: 'trash', size: 15 }), e('span', { className: 'lbl' }, 'Limpiar historial'))));

  if (estado === 'cargando') return e('div', { className: 'res' }, cabeza, e('div', { className: 'loading' }, 'Cargando…'));
  if (estado === 'error' && !logs.length) return e('div', { className: 'res' }, cabeza, e('div', { className: 'loading' }, 'No se pudo cargar el historial.'));
  if (!logs.length) {
    return e('div', { className: 'res' }, cabeza,
      e('div', { className: 'hi-vacio' }, e('article', { className: 'ds-panel dash-hero' },
        e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Aún no hay actividad')),
        e('p', null, 'Aquí aparecerá cada compra, pago o cambio que registres, agrupado por día.'))));
  }

  // ─── Agrupar por dia (la lista ya llega ordenada de lo mas nuevo a lo mas viejo) ───
  const hoy = todayISO();
  const ayer = (() => { const d = new Date(hoy + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
  const dias = [];
  logs.forEach(l => {
    const dia = String(l.fecha).slice(0, 10);
    let g = dias[dias.length - 1];
    if (!g || g.dia !== dia) dias.push(g = { dia, items: [] });
    g.items.push(l);
  });
  const nombreDia = dia => {
    const f = new Date(dia + 'T12:00:00');
    const largo = f.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '');
    if (dia === hoy) return ['Hoy', largo];
    if (dia === ayer) return ['Ayer', largo];
    return [DS.capital(largo) + (dia.slice(0, 4) !== hoy.slice(0, 4) ? ' de ' + dia.slice(0, 4) : ''), null];
  };
  const ICONO = { crear: 'plus', editar: 'edit', eliminar: 'trash', pago: 'dollar', revertir: 'undo', actualizar: 'refresh' };
  // El backend antepone "[Tarjeta] " a la descripcion: aqui va en una linea propia, con su glifo.
  const partir = desc => { const m = /^\[([^\]]+)\] ([\s\S]*)$/.exec(String(desc || '')); return m ? { tarjeta: m[1], texto: m[2] } : { tarjeta: null, texto: String(desc || '') }; };
  const titulo = texto => { const i = texto.indexOf(': '); return i > 0 ? [texto.slice(0, i + 1) + ' ', e('b', { key: 'b' }, texto.slice(i + 2))] : texto; };
  const glifo = nombre => {
    const t = (tarjetas || []).find(x => x.nombre === nombre);
    if (t && t.imagen) return e('span', { className: 'ds-glyph sm img', style: { backgroundImage: 'url("' + t.imagen + '")' } });
    return e('span', { className: 'ds-glyph sm', style: { background: (t && t.color) || 'var(--surface-3)' } });
  };
  const hayMas = logs.length < total;

  return e('div', { className: 'res' }, cabeza,
    dias.map((g, gi) => {
      const [nombre, fecha] = nombreDia(g.dia);
      // El ultimo dia cargado puede estar a medias: su conteo esperaria a "Ver mas antiguos".
      const completo = !(hayMas && gi === dias.length - 1);
      return e('section', { key: g.dia, className: 'hi-dia', 'aria-label': nombre },
        e('div', { className: 'hi-dia-cab' },
          e('h2', null, nombre, fecha && e('span', null, fecha)),
          completo && e('span', { className: 'n' }, g.items.length + (g.items.length === 1 ? ' acción' : ' acciones'))),
        e('ol', { className: 'hi-lista' },
          g.items.map(l => {
            const p = partir(l.descripcion);
            return e('li', { key: l.id, className: 'hi-item' },
              e('span', { className: 'hi-ico ' + l.accion, title: l.accion }, e(Ico, { name: ICONO[l.accion] || 'clipboard', size: 14 })),
              e('div', { className: 'hi-txt' },
                e('div', { className: 'hi-tit' }, titulo(p.texto)),
                l.detalles && e('div', { className: 'hi-det' }, l.detalles),
                p.tarjeta && e('div', { className: 'hi-meta' }, glifo(p.tarjeta), p.tarjeta)),
              e('span', { className: 'hi-hora' }, String(l.fecha).slice(11, 16)));
          })));
    }),
    e('div', { className: 'hi-mas' },
      hayMas && e('button', { type: 'button', className: 'btn-ghost', onClick: () => cargar(logs.length), disabled: estado === 'mas' },
        e(Ico, { name: 'clock', size: 15 }), e('span', { className: 'lbl' }, estado === 'mas' ? 'Cargando…' : 'Ver más antiguos')),
      e('p', null, hayMas ? 'Mostrando ' + logs.length.toLocaleString('es-CO') + ' de ' + total.toLocaleString('es-CO') : 'No hay registros más antiguos'),
      estado === 'error' && e('p', null, 'No se pudieron cargar más registros.')));
}
