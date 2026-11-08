// public/js/ui.js — Piezas de interfaz reutilizables y sin estado propio de negocio.
//
// bimonCard NO es un componente: devuelve un arbol de React pero se invoca como funcion normal
// (bimonCard(...), nunca e(bimonCard, ...)). Ademas declara su PROPIO `const e` dentro del cuerpo,
// un sombreado local inofensivo que se conserva tal cual. Hoy solo la usa la pestana Terceros.

// Parse formatted string back to raw number string
// MoneyInput component - shows formatted number with thousand separators, supports decimals
function MoneyInput({ value, onChange, className, required, placeholder, disabled, style }) {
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
  return e('input', { ref, type: 'text', inputMode: 'decimal', className: className || 'form-input', value: display, onChange: handleChange, required, placeholder, disabled, style });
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

function bimonCard(opts) {
  // opts: { variant, title, copValue, usdValue, hasUsd, copExtra, usdExtra, footer, footerSub }
  // variant -> 'success' | 'danger' | 'warning' | 'accent' | 'purple'
  // Diseño "dos pisos": title arriba, valor COP con prefix inline, divisor horizontal,
  // valor USD con prefix inline en cyan. Footer y footerSub opcionales separados.
  const e = React.createElement;
  const className = 'card' + (opts.variant ? ' card-' + opts.variant : '');
  const tierStyle = { padding: '12px 16px' };
  const dividerTier = Object.assign({}, tierStyle, { borderTop: '1px solid var(--border)' });
  // Valor principal: misma tipografía/jerarquía que la clase .card-value (sans-serif del
  // sistema, 28px, weight 700) usada por la card "Pago Mínimo", para que todas las cards del
  // dashboard se vean consistentes. Los mini-bloques de detalle (copExtra/usdExtra) conservan
  // su fuente monospace pequeña.
  const valueStyleCop = { fontSize: 25, fontWeight: 700, lineHeight: 1.1, color: 'var(--text-primary)' };
  const valueStyleUsd = Object.assign({}, valueStyleCop, { color: '#4FC3F7' });
  // Prefijo "COP" SOLO cuando la card maneja doble moneda (hasUsd): ahí hay un valor USD abajo
  // del que hay que distinguir el de pesos. En tarjetas de una sola moneda el prefijo es
  // redundante, así que mostramos el valor a secas ("$XXX").
  const copDisplay = (opts.hasUsd && typeof opts.copValue === 'string' && !opts.copValue.startsWith('COP '))
    ? 'COP ' + opts.copValue : opts.copValue;
  // USD ya viene como "USD $X.XX" desde fmtUsd, lo dejamos tal cual.
  return e('div', { className, style: { padding: 0, overflow: 'hidden' } },
    e('div', { style: { padding: '12px 16px 10px' } },
      e('div', { className: 'card-label', style: { margin: 0 } }, opts.title)
    ),
    e('div', { style: Object.assign({}, tierStyle, { borderTop: '1px solid var(--border)' }) },
      e('div', { style: valueStyleCop }, copDisplay),
      opts.copExtra || null
    ),
    opts.hasUsd ? e('div', { style: dividerTier },
      e('div', { style: valueStyleUsd }, opts.usdValue),
      opts.usdExtra || null
    ) : null,
    opts.footer ? e('div', { style: { borderTop: '1px solid var(--border)', padding: '10px 16px' } }, opts.footer) : null,
    opts.footerSub ? e('div', { style: { borderTop: '1px solid var(--border)', padding: '8px 16px 12px', fontSize: 11, color: 'var(--text-muted)' } }, opts.footerSub) : null
  );
}

function CicloPicker({ value, onChange }) {
  function shift(delta) {
    const [y, m] = value.split('-').map(Number);
    const d = new Date(y, m - 1 + delta);
    onChange(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
  }
  const label = value ? DS.capital(DS.mesLargo(value)) + ' ' + value.slice(0, 4) : '';
  return e('div', { className: 'res-ciclo', role: 'group', 'aria-label': 'Ciclo' },
    e('button', { type: 'button', title: 'Ciclo anterior', 'aria-label': 'Ciclo anterior', onClick: () => shift(-1) }, e(Ico, { name: 'chevron-left', size: 16 })),
    e('span', null, label),
    e('button', { type: 'button', title: 'Ciclo siguiente', 'aria-label': 'Ciclo siguiente', onClick: () => shift(1) }, e(Ico, { name: 'chevron-right', size: 16 }))
  );
}

// ═══════════════════════════════════════════════════════════════════
// MODAL COMPONENT
// ═══════════════════════════════════════════════════════════════════
function Modal({ show, onClose, title, large, children }) {
  if (!show) return null;
  return e('div', { className: 'modal-overlay' },
    e('div', { className: 'modal' + (large ? ' modal-lg' : '') },
      e('div', { className: 'modal-handle' }),
      e('button', { type: 'button', className: 'modal-close-btn', onClick: onClose, title: 'Cerrar' }, '\u2715'),
      e('div', { className: 'modal-title' }, title),
      children
    )
  );
}
