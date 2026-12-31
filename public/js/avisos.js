// public/js/avisos.js — Notificaciones y dialogos de confirmacion propios de la app.
//
// Convencion del proyecto: JAMAS window.confirm/alert/prompt en produccion; siempre este modal.
//
// CONTRATO NO OBVIO: ToastContainer y ConfirmDialog PUBLICAN window.__addToast y
// window.__showConfirm durante su render, y los helpers toast()/confirmDialog() los LEEN. Es una
// comunicacion por window, no por referencia directa, asi que sobrevive al reparto en archivos
// — pero se rompe si alguien envuelve estos archivos en una IIFE, porque entonces `toastId`
// (el unico estado mutable de modulo del frontend) dejaria de compartirse.


// ═══════════════════════════════════════════════════════════════════
// TOAST SYSTEM
// ═══════════════════════════════════════════════════════════════════
let toastId = 0;
// v7: una pastilla en el color inverso con el icono como unica senal de color. Los errores se quedan
// mas (suelen ser largos y piden hacer algo) y se pueden cerrar con la X; los demas se van solos.
// Tipos: 'success' (por defecto), 'error' e 'info' (confirmaciones neutras, como "Mensaje copiado").
function ToastContainer() {
  const [toasts, setToasts] = useState([]);
  window.__addToast = (msg, type) => {
    const id = ++toastId;
    const tipo = type || 'success';
    const dura = tipo === 'error' ? 6000 : 2400;
    setToasts(t => [...t, { id, msg, type: tipo }]);
    setTimeout(() => setToasts(t => t.map(x => x.id === id ? { ...x, out: true } : x)), dura);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), dura + 300);
  };
  const cerrar = (id) => setToasts(t => t.filter(x => x.id !== id));
  const icono = (tipo) => tipo === 'error'
    ? e(Ico, { name: 'alert', size: 18, color: 'var(--crit)' })
    : tipo === 'info' ? e(Ico, { name: 'info', size: 18 }) : e(Ico, { name: 'check-circle', size: 18, color: 'var(--good)' });
  return e('div', { className: 'toast-container', role: 'status', 'aria-live': 'polite' },
    toasts.map(t => e('div', { key: t.id, className: 'toast toast-' + t.type + (t.out ? ' out' : ''), role: t.type === 'error' ? 'alert' : undefined },
      e('span', { className: 'toast-ic' }, icono(t.type)),
      e('span', { className: 'toast-t' }, t.msg),
      t.type === 'error' && e('button', { type: 'button', className: 'toast-x', title: 'Cerrar', 'aria-label': 'Cerrar', onClick: () => cerrar(t.id) }, e(Ico, { name: 'x', size: 15 }))))
  );
}
function toast(msg, type) { if (window.__addToast) window.__addToast(msg, type || 'success'); }
function toastErr(msg) { toast(msg, 'error'); }

// ═══════════════════════════════════════════════════════════════════
// CONFIRM DIALOG (replaces native confirm())
// ═══════════════════════════════════════════════════════════════════
// v7: el encabezado del modal base (titulo, contexto opcional y la X real). Tres formas: confirmar
// algo destructivo (rojo solo en ese boton), decidir entre dos opciones normales (danger: false) e
// informar (mode: 'info', un solo boton). opts.resumen = { nombre, detalle, valor } muestra QUE se va a
// tocar, para que la confirmacion no sea a ciegas.
function ConfirmDialog() {
  const [state, setState] = useState(null);
  // Campo opcional de MONTO (v7.1.0, el reverso parcial): `opts.campo = { etiqueta, valor, max, nota }`.
  // Con campo, aceptar devuelve `{ ok: true, valor }` (sigue siendo verdadero para los `if` de siempre).
  // Va ANTES del `return null` de abajo: un hook despues de un return condicional rompe el orden de React.
  const [campo, setCampo] = useState('');
  window.__showConfirm = (message, opts) => {
    return new Promise(resolve => {
      const o = opts || {};
      setCampo(o.campo && o.campo.valor != null ? String(o.campo.valor) : '');
      setState({ message, resolve, opts: o });
    });
  };
  if (!state) return null;
  function respond(val) { state.resolve(val); setState(null); }
  const isInfo = state.opts.mode === 'info';
  const title = state.opts.title || (isInfo ? 'Información' : 'Confirmar');
  const confirmText = state.opts.confirmText || 'Confirmar';
  // cancelText: cuando cancelar NO es "abortar" sino la otra mitad de una decisión legítima.
  // danger=false: no todo lo que se confirma es destructivo; pintar de rojo una elección normal miente.
  const cancelText = state.opts.cancelText || 'Cancelar';
  const confirmClass = state.opts.danger === false ? 'btn btn-primary' : 'btn btn-danger';
  const rs = state.opts.resumen;
  const cp = state.opts.campo;
  const valorCampo = cp ? (parseFloat(campo) || 0) : 0;
  const campoMal = !!cp && (!(valorCampo > 0) || (cp.max != null && valorCampo > cp.max));
  const aceptar = () => respond(cp ? { ok: true, valor: valorCampo } : true);
  // Regla de la app: ninguna ventana se cierra con un clic fuera ni con Esc, solo con sus botones (F40).
  return e('div', { className: 'modal-overlay' }, e(FocoEnVentana),
    e('div', { className: 'modal v7 modal-chico', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
      e('div', { className: 'modal-cab' },
        e('div', { className: 'modal-cab-txt' },
          e('div', { className: 'modal-title' }, title),
          state.opts.subtitulo && e('div', { className: 'modal-sub' }, state.opts.subtitulo)),
        e('button', { type: 'button', className: 'modal-close-btn', title: 'Cerrar', 'aria-label': 'Cerrar', onClick: () => respond(isInfo) }, e(Ico, { name: 'x', size: 17 }))),
      e('div', { className: 'modal-cuerpo' },
        state.message && e('p', { className: 'av-texto' }, state.message),
        rs && e('div', { className: 'av-resumen' },
          e('span', null, e('span', { className: 'n' }, rs.nombre), rs.detalle && e('span', { className: 's' }, rs.detalle)),
          rs.valor != null && e('span', { className: 'v' }, rs.valor)),
        cp && e('div', { className: 'form-group av-campo' },
          e('label', { className: 'form-label' }, cp.etiqueta || 'Monto'),
          e(MoneyInput, { value: campo, onChange: v => setCampo(v) }),
          campoMal
            ? e('div', { className: 'form-hint error' }, cp.max != null && valorCampo > cp.max ? 'No puede ser mayor que ' + fmtCOP(cp.max) + '.' : 'Escribe un monto mayor que cero.')
            : cp.nota && e('div', { className: 'form-hint' }, typeof cp.nota === 'function' ? cp.nota(valorCampo) : cp.nota)),
        e('div', { className: 'modal-actions' },
          isInfo
            ? e('button', { type: 'button', className: 'btn btn-primary', onClick: () => respond(true) }, state.opts.confirmText || 'Entendido')
            : [
                e('button', { key: 'c', type: 'button', className: 'btn', onClick: () => respond(false) }, cancelText),
                e('button', { key: 'k', type: 'button', className: confirmClass, disabled: campoMal, onClick: aceptar }, confirmText)
              ])))
  );
}
async function confirmDialog(msg, opts) { return window.__showConfirm ? window.__showConfirm(msg, opts) : confirm(msg); }
async function infoDialog(msg, title) { return confirmDialog(msg, { mode: 'info', title: title || 'Información' }); }
// Respuesta comun de los tres botones "consultar tasas" cuando el sitio del banco devuelve una
// verificacion antibot en lugar del contenido. Antes se mostraba "No se encontraron tasas en la
// pagina", que manda a buscar un problema de lectura cuando lo que paso es que no dejaron entrar.
// Se ofrece abrir la pagina en el navegador, que es donde la verificacion se resuelve sola y el
// usuario puede leer la cifra. Devuelve true si se abrio (para que quien llame no muestre ademas
// su propio error).
async function avisoTasasBloqueadas(url) {
  const abrir = await confirmDialog(
    'El sitio del banco respondió con una verificación antibot en vez de la página de tasas, así que la app no pudo leerla.\n\n' +
    'Ábrela en tu navegador (allí la verificación se resuelve sola) y escribe la tasa a mano.',
    { title: 'El banco bloqueó la consulta automática', confirmText: 'Abrir la página', cancelText: 'Ahora no', danger: false }
  );
  if (abrir && url && window.electronAPI && window.electronAPI.openExternal) window.electronAPI.openExternal(url);
  return !!abrir;
}
