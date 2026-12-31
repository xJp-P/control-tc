// public/js/ui.js — Piezas de interfaz reutilizables y sin estado propio de negocio.

// Parse formatted string back to raw number string
// MoneyInput component - shows formatted number with thousand separators, supports decimals
function MoneyInput({ value, onChange, className, required, placeholder, disabled, style, prefijo }) {
  const [display, setDisplay] = useState(fmtNumInput(value));
  const ref = useRef(null);
  useEffect(() => {
    if (document.activeElement !== ref.current) setDisplay(fmtNumInput(value));
  }, [value]);
  function handleChange(ev) {
    const input = ev.target.value;
    // Allow digits, dots (thousands), and one comma (decimal separator)
    const cleaned = input.replace(/[^\d.,]/g, '');
    // Normalize: remove thousand dots, keep comma as decimal
    const noThousands = cleaned.replace(/\./g, '');
    // Only allow one comma
    const commaIdx = noThousands.indexOf(',');
    let intPart, decPart;
    if (commaIdx >= 0) {
      intPart = noThousands.slice(0, commaIdx).replace(/[^\d]/g, '');
      decPart = noThousands.slice(commaIdx + 1).replace(/[^\d]/g, '');
    } else {
      intPart = noThousands.replace(/[^\d]/g, '');
      decPart = null;
    }
    const formatted = intPart ? parseInt(intPart).toLocaleString('es-CO') : (commaIdx >= 0 ? '0' : '');
    const displayVal = decPart !== null ? formatted + ',' + decPart : formatted;
    setDisplay(displayVal);
    // Send raw numeric value (with dot as decimal)
    const raw = decPart !== null ? (intPart || '0') + '.' + decPart : intPart;
    onChange(raw || '');
  }
  // v7: la moneda va dentro del campo, a la izquierda. prefijo '' la quita.
  return e('span', { className: 'mf-dinero' },
    prefijo !== '' && e('span', { className: 'pre', 'aria-hidden': 'true' }, prefijo == null ? '$' : prefijo),
    e('input', { ref, type: 'text', inputMode: 'decimal', className: className || 'form-input', value: display, onChange: handleChange, required, placeholder, disabled, style }));
}

// Piezas del sistema v7 que comparten las pantallas ya rediseñadas (Dashboard y Resumen). Son funciones
// puras: se evalúan al dibujar, así que el orden de carga de los scripts no les afecta.
const DS = {
  MES3: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
  fechaCorta: iso => { const p = String(iso).split('-').map(Number); return p[2] + ' ' + DS.MES3[p[1] - 1]; },
  mesLargo: ciclo => { const p = String(ciclo).split('-'); return new Date(p[0], p[1] - 1).toLocaleDateString('es-CO', { month: 'long' }); },
  capital: s => s.charAt(0).toUpperCase() + s.slice(1),
  pct: (x, dec) => x.toFixed(dec == null ? 1 : dec).replace('.', ',') + ' %',
  iniciales: n => String(n || '').trim().split(/\s+/).slice(0, 2).map(p => p.charAt(0)).join('').toUpperCase(),
  // Umbrales del cupo (50 % / 80 %). El estado va con icono y texto, nunca solo color.
  nivelUso: (p, sobrecupo) =>
    sobrecupo ? { k: 'crit', icon: 'alert', label: 'Sobrecupo' }
    : p >= 80 ? { k: 'crit', icon: 'alert', label: 'Uso alto' }
    : p >= 50 ? { k: 'warn', icon: 'clock', label: 'Uso moderado' }
    : { k: 'good', icon: 'check-circle', label: 'Uso saludable' },
  // Tooltip CSS: valor primero, nombre después. Los de los extremos se anclan al borde.
  tip: (valor, nombre, color, extra, borde) =>
    e('span', { className: 'ds-tip' + (borde ? ' ' + borde : ''), 'aria-hidden': 'true' },
      e('span', { className: 'tv' }, valor),
      e('span', { className: 'tl' }, e('i', { style: { background: color } }), nombre),
      extra && e('span', { className: 'ts' }, extra)),
  borde: (i, n) => i === 0 ? 'start' : i === n - 1 ? 'end' : null,
  // Estado "a medias" (abonado, bolsillo parcial): medio circulo relleno.
  parcial: key => e('svg', { key, width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'var(--warn)', strokeWidth: 1.8, 'aria-hidden': 'true' },
    e('path', { d: 'M12 21a9 9 0 100-18 9 9 0 000 18z' }), e('path', { d: 'M12 6.5a5.5 5.5 0 010 11z', fill: 'var(--warn)', stroke: 'none' })),
  segmento: (p, i, n, extra) => e('div', {
      key: p.nombre, className: 'ds-seg' + (p.track ? ' track' : ''), tabIndex: 0,
      style: Object.assign({ flex: p.valor + ' 1 0px' }, p.track ? {} : { background: p.color }),
      'aria-label': p.nombre + ': ' + p.texto + ' (' + extra + ')'
    }, DS.tip(p.texto, p.nombre, p.color, extra, DS.borde(i, n))),
};

function CicloPicker({ value, onChange, max }) {
  function shift(delta) {
    const [y, m] = value.split('-').map(Number);
    const d = new Date(y, m - 1 + delta);
    onChange(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
  }
  const label = value ? DS.capital(DS.mesLargo(value)) + ' ' + value.slice(0, 4) : '';
  return e('div', { className: 'res-ciclo', role: 'group', 'aria-label': 'Ciclo' },
    e('button', { type: 'button', title: 'Ciclo anterior', 'aria-label': 'Ciclo anterior', onClick: () => shift(-1) }, e(Ico, { name: 'chevron-left', size: 16 })),
    e('span', null, label),
    e('button', { type: 'button', title: 'Ciclo siguiente', 'aria-label': 'Ciclo siguiente', disabled: !!max && value >= max, onClick: () => shift(1) }, e(Ico, { name: 'chevron-right', size: 16 }))
  );
}

// ═══════════════════════════════════════════════════════════════════
// MODAL COMPONENT
// ═══════════════════════════════════════════════════════════════════
// Con el teclado tampoco se sale de una ventana abierta. El foco se quedaba en el boton que la abrio, DETRAS
// del velo: Enter lo volvia a pulsar y con Mayus+Tab se llegaba a las pestañas de la tarjeta, que al cambiar
// se llevaban la ventana. Va dentro de cada capa (.modal-overlay y .av-reinicio); la de Novedades trae el suyo.
function FocoEnVentana() {
  const ancla = useRef(null);
  useEffect(() => {
    const capa = ancla.current.parentNode, antes = document.activeElement;
    // Con dos ventanas a la vez manda la que se ve encima: el reinicio y, si no, la ultima del documento.
    const arriba = () => { const c = document.querySelectorAll('.modal-overlay'); return document.querySelector('.av-reinicio') || c[c.length - 1] || null; };
    const ir = el => el.focus({ preventScroll: true });
    // La ventana, no su primer boton: al abrirla no debe quedar nada listo para el Enter.
    const irALaCaja = c => { const caja = c.querySelector('.modal, .av-reinicio-caja'); caja.tabIndex = -1; ir(caja); };
    function tecla(ev) {
      if (ev.key !== 'Tab' || capa !== arriba()) return;
      const paradas = Array.from(capa.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]'))
        .filter(x => x.tabIndex >= 0 && !x.disabled && x.checkVisibility({ visibilityProperty: true }));
      const foco = document.activeElement, i = paradas.indexOf(foco), fin = paradas.length - 1;
      // Solo se interviene en los extremos o si el foco no esta en ninguna parada: en medio, el orden normal.
      if (i !== -1 && i !== (ev.shiftKey ? 0 : fin)) return;
      ev.preventDefault();
      if (paradas.length) ir(paradas[ev.shiftKey ? fin : 0]);
    }
    document.addEventListener('keydown', tecla, true);
    if (capa === arriba() && !capa.contains(antes)) irALaCaja(capa);
    return () => {
      document.removeEventListener('keydown', tecla, true);
      // Al cerrar, de vuelta a donde estaba; si queda otra ventana abierta, a esa y nunca a la pagina.
      const queda = arriba(), vive = antes && antes !== document.body && document.contains(antes);
      if (queda && queda.contains(document.activeElement)) return;
      if (vive && (!queda || queda.contains(antes))) ir(antes);
      else if (queda) irALaCaja(queda);
    };
  }, []);
  return e('span', { ref: ancla, hidden: true });
}

// Modal base v7: velo con desenfoque, cabecera (titulo, contexto y cerrar), cuerpo que se desplaza y
// pie fijo: las .modal-actions de cada formulario quedan pegadas abajo mientras el cuerpo se mueve.
function Modal({ show, onClose, title, subtitulo, large, children }) {
  if (!show) return null;
  return e('div', { className: 'modal-overlay' }, e(FocoEnVentana),
    e('div', { className: 'modal v7' + (large ? ' modal-lg' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': typeof title === 'string' ? title : undefined },
      e('div', { className: 'modal-cab' },
        e('div', { className: 'modal-cab-txt' },
          e('div', { className: 'modal-title' }, title),
          subtitulo && e('div', { className: 'modal-sub' }, subtitulo)),
        e('button', { type: 'button', className: 'modal-close-btn', onClick: onClose, title: 'Cerrar', 'aria-label': 'Cerrar' }, e(Ico, { name: 'x', size: 17 }))),
      e('div', { className: 'modal-cuerpo' }, children)
    )
  );
}
