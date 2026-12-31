// public/js/novedades.js — Ventana "Novedades": la version que corre arriba y todas las anteriores debajo.
//
// Los textos viven en public/js/changelog.js. Es la MISMA ventana cuando sale sola al arrancar tras una
// actualizacion y cuando se abre desde la pildora de la cabecera (public/js/app.js).
//
// A proposito NO usa el Modal de ui.js: tiene sus propias medidas, el titulo y el boton quedan quietos
// mientras el texto se desplaza, y se cierra UNICAMENTE con el boton (ni Esc ni un clic fuera).
// Lo vigila el detector F39.

// Clave con prefijo propio: en localhost varias apps pueden compartir el almacenamiento.
const CLAVE_VISTA = 'control-tc.ultima-version-vista';

function compararVersiones(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// Lo que dibuja la ventana: de `desde` hacia atras, por numero (la 1.10 va despues de la 1.9). Una version
// mas nueva que la que corre no sale: su texto puede estar a medio escribir.
function historialDeNovedades(desde, cl) {
  return Object.keys(cl).filter(v => compararVersiones(v, desde) <= 0)
    .sort((a, b) => compararVersiones(b, a))
    .map(v => ({ version: v, secciones: cl[v].map(s => ({ titulo: s[0], parrafos: s.slice(1) })) }));
}

// La version desde la que se abre sola al arrancar, o null si no toca.
function novedadesAMostrar(version, vista, cl) {
  return version && vista !== version && cl[version] ? version : null;
}

function NovedadesModal({ desde, changelogs, onClose }) {   // desde: la version de arriba
  const cuerpo = useRef(null), cerrarBoton = useRef(null);

  useEffect(() => {
    const antes = document.activeElement;
    cuerpo.current.focus({ preventScroll: true });
    function tecla(ev) {
      // Esc no la cierra, ni llega a lo que haya detras.
      if (ev.key === 'Escape') ev.stopPropagation();
      // Solo hay dos paradas: el texto y el boton.
      if (ev.key === 'Tab') { ev.preventDefault(); (document.activeElement === cerrarBoton.current ? cuerpo : cerrarBoton).current.focus(); }
    }
    document.addEventListener('keydown', tecla, true);
    return () => {
      document.removeEventListener('keydown', tecla, true);
      if (antes && antes !== document.body && document.contains(antes)) antes.focus({ preventScroll: true });
    };
  }, []);

  return e('div', { className: 'nv-fondo' },
    e('div', { className: 'nv', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'nv-titulo' },
      e('div', { className: 'nv-cab' },
        e('h2', { id: 'nv-titulo' }, 'Novedades'),
        e('button', { type: 'button', className: 'nv-x', ref: cerrarBoton, onClick: onClose, 'aria-label': 'Cerrar' },
          e('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' },
            e('path', { d: 'M18 6L6 18M6 6l12 12' })))),
      e('div', { className: 'nv-cuerpo', ref: cuerpo, tabIndex: 0, role: 'region', 'aria-labelledby': 'nv-titulo' },
        historialDeNovedades(desde, changelogs).map(v =>
          e('section', { key: v.version, className: 'nv-version' },
            e('h3', null, v.version),
            v.secciones.map((s, i) =>
              e('div', { key: i, className: 'nv-seccion' },
                e('h4', null, s.titulo),
                s.parrafos.map((p, j) => e('p', { key: j }, p)))))))));
}
