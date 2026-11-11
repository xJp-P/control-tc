// public/js/configuracion.js — Pantalla de configuracion: personas, URLs de tasas y ajustes
// del proveedor de IA (la API key se maneja por IPC con safeStorage, nunca llega aqui).


// ═══════════════════════════════════════════════════════════════════
// CONFIGURACION
// ═══════════════════════════════════════════════════════════════════
function BancosUrlsConfig() {
  const [urls, setUrls] = useState([]);
  const [saved, setSaved] = useState(true);
  const [newBanco, setNewBanco] = useState('');
  // v7: bancos predefinidos a los que se les apago la direccion oficial (se esta escribiendo una propia).
  const [editando, setEditando] = useState({});

  useEffect(() => {
    api('/config').then(cfg => {
      // Empezamos siempre desde los presets canónicos (DEFAULT_BANCO_URLS) para que
      // si el usuario en algún momento borró un built-in, se reaparezca solo.
      let list = BANCOS_PRESETS.map(b => ({ nombre: b.nombre, url: b.url, nota: b.nota || '', color: b.color, builtin: true }));
      if (cfg.bancos_urls) {
        try {
          const savedData = JSON.parse(cfg.bancos_urls);
          // Sobrescribir URLs de los built-in con las personalizadas del usuario.
          // Si el usuario guardó string vacío, conservamos la URL default (no quedaría
          // sin fallback nunca). Esto hace que la URL del built-in sea "irrompible".
          list = list.map(b => {
            const s = savedData.find(x => x.nombre === b.nombre);
            const overrideUrl = s && s.url && s.url.trim() ? s.url.trim() : null;
            return overrideUrl ? { ...b, url: overrideUrl } : b;
          });
          // Agregar bancos personalizados (no built-in) creados por el usuario.
          savedData.filter(s => !BANCOS_PRESETS.find(p => p.nombre === s.nombre)).forEach(s => {
            list.push({ nombre: s.nombre, url: s.url || '', nota: '', color: s.color || '#666', builtin: false });
          });
          // Sincronizar BANCOS_PRESETS in-memory con los overrides (sin tocar built-ins
          // si el override está vacío — la URL por defecto se mantiene).
          savedData.forEach(s => {
            const preset = BANCOS_PRESETS.find(p => p.nombre === s.nombre);
            if (preset && s.url && s.url.trim()) preset.url = s.url.trim();
          });
        } catch (e) {}
      }
      setUrls(list);
    });
  }, []);

  function updateUrl(i, val) {
    const next = [...urls];
    next[i] = { ...next[i], url: val };
    setUrls(next);
    setSaved(false);
    // Solo mutamos BANCOS_PRESETS para bancos custom (no built-in). Los built-in
    // mantienen su URL canónica viva en memoria — si el usuario guarda string
    // vacío, al recargar la app la URL default se restaura automáticamente.
    const preset = BANCOS_PRESETS.find(p => p.nombre === next[i].nombre);
    if (preset && !next[i].builtin && val && val.trim()) preset.url = val.trim();
    if (preset && next[i].builtin && val && val.trim()) preset.url = val.trim();
  }

  async function resetToDefault(i) {
    const b = urls[i];
    const defaultUrl = DEFAULT_BANCO_URLS[b.nombre];
    if (!defaultUrl) return;
    const next = [...urls];
    next[i] = { ...next[i], url: defaultUrl };
    setUrls(next);
    setSaved(false);
    const preset = BANCOS_PRESETS.find(p => p.nombre === b.nombre);
    if (preset) preset.url = defaultUrl;
    // Propagar la URL canónica también a las tarjetas individuales con ese banco
    // para evitar el caso "el preset está bien pero la tarjeta sigue con URL vieja".
    try {
      const r = await api('/config/sync-bank-url', { method: 'POST', body: { banco: b.nombre, url: defaultUrl } });
      if (r && r.tarjetasActualizadas > 0) {
        toast('Dirección oficial restaurada en ' + r.tarjetasActualizadas + (r.tarjetasActualizadas === 1 ? ' tarjeta' : ' tarjetas'));
      } else {
        toast('URL del preset restaurada');
      }
    } catch (e) {
      toastErr('URL restaurada en preset, pero no se pudo propagar a tarjetas: ' + e.message);
    }
  }

  function addBanco() {
    const name = newBanco.trim();
    if (!name) return;
    if (urls.find(b => b.nombre.toLowerCase() === name.toLowerCase())) { toastErr('Ese banco ya existe'); return; }
    setUrls([...urls, { nombre: name, url: '', nota: '', color: '#666', builtin: false }]);
    BANCOS_PRESETS.push({ nombre: name, url: '', color: '#666' });
    setNewBanco('');
    setSaved(false);
  }

  async function removeBanco(i) {
    const b = urls[i];
    // Los built-in (Bancolombia, Nu, RappiCard) NO se pueden eliminar — solo
    // pueden ser reseteados a su URL canónica. Esto garantiza que el sistema
    // automático de scraping nunca pierda el fallback.
    if (b.builtin) {
      const ok = await confirmDialog(
        '«' + b.nombre + '» viene con la app y no se puede quitar de la lista. ¿Quieres volver a su dirección oficial?',
        { title: 'Este banco no se puede quitar', confirmText: 'Usar la dirección oficial', cancelText: 'Dejarlo así', danger: false }
      );
      if (ok) resetToDefault(i);
      return;
    }
    if (!await confirmDialog('«' + b.nombre + '» deja de aparecer en la lista de bancos.', { title: '¿Quitar este banco?', confirmText: 'Quitar banco' })) return;
    const next = urls.filter((_, j) => j !== i);
    setUrls(next);
    const pi = BANCOS_PRESETS.findIndex(p => p.nombre === b.nombre);
    if (pi >= 0) BANCOS_PRESETS.splice(pi, 1);
    setSaved(false);
  }

  function save() {
    // Include custom (non-builtin) banks too
    const allData = urls.map(b => ({ nombre: b.nombre, url: b.url, color: b.color, builtin: b.builtin }));
    api('/config/bancos_urls', { method: 'PUT', body: { value: JSON.stringify(allData) } }).then(() => { setSaved(true); toast('URLs guardadas'); });
  }

  // ─── v7: cada banco en su fila; la direccion oficial es un interruptor (prototipo aprobado el 11-nov) ───
  // Apagar el interruptor deja escribir una direccion propia; encenderlo vuelve a la oficial con la misma
  // logica que tenia "Restaurar" (que ademas la propaga a las tarjetas de ese banco).
  const esOficial = b => {
    const def = DEFAULT_BANCO_URLS[b.nombre];
    return !!(b.builtin && def && !editando[b.nombre] && b.url === def);
  };
  const alternarOficial = (i, encender) => {
    const b = urls[i];
    // Si la direccion no se llego a cambiar, encender solo vuelve a mostrarla: no hay nada que restaurar.
    if (encender) { setEditando(prev => Object.assign({}, prev, { [b.nombre]: false })); if (b.url !== DEFAULT_BANCO_URLS[b.nombre]) resetToDefault(i); }
    else setEditando(prev => Object.assign({}, prev, { [b.nombre]: true }));
  };

  return e('article', { className: 'ds-panel cf-card' },
    e('div', { className: 'cf-card-cab' },
      e('span', { className: 't' + (saved ? '' : ' sucio') }, saved ? urls.length + (urls.length === 1 ? ' banco' : ' bancos') : 'Cambios sin guardar'),
      !saved && e('div', { className: 'acc' }, e('button', { type: 'button', className: 'cf-btn prim', onClick: save }, 'Guardar cambios'))),
    urls.map((b, i) => {
      const def = DEFAULT_BANCO_URLS[b.nombre];
      const oficial = esOficial(b);
      const conInterruptor = !b.nota && b.builtin && !!def;
      return e('div', { key: b.nombre + i, className: 'cf-fila' },
        e('div', { className: 'cf-fila-txt' },
          e('div', { className: 'cf-banco-cab' },
            e('span', { className: 'n cf-banco-n' }, b.nombre, !b.builtin && e('span', { className: 'cf-tag' }, 'Agregado por ti')),
            conInterruptor && e('label', { className: 'cf-oficial' },
              e('input', { type: 'checkbox', className: 'sr-only', checked: oficial, onChange: ev => alternarOficial(i, ev.target.checked) }),
              'Dirección oficial', e('span', { className: 'cf-switch', 'aria-hidden': 'true' })),
            // Los predefinidos no se pueden quitar: solo volver a su direccion oficial.
            !b.builtin && e('button', { type: 'button', className: 'cf-ib peligro b', title: 'Quitar de la lista', 'aria-label': 'Quitar ' + b.nombre, onClick: () => removeBanco(i) }, e(Ico, { name: 'trash', size: 15 }))),
          b.nota
            ? e('div', { className: 'cf-url' }, e('span', { className: 's' }, b.nota))
            : oficial
              ? e('div', { className: 'cf-url' }, e('span', { className: 's' }, b.url))
              : e('div', { className: 'cf-url' }, e('input', { type: 'url', className: 'cf-input sm', value: b.url, onChange: ev => updateUrl(i, ev.target.value), placeholder: def || 'https://…', 'aria-label': 'Dirección de tasas de ' + b.nombre }))));
    }),
    e('div', { className: 'cf-agregar' },
      e('input', { type: 'text', className: 'cf-input sm', value: newBanco, onChange: ev => setNewBanco(ev.target.value), placeholder: 'Nombre de otro banco', 'aria-label': 'Nombre de otro banco', onKeyDown: ev => ev.key === 'Enter' && (ev.preventDefault(), addBanco()) }),
      e('button', { type: 'button', className: 'cf-btn', onClick: addBanco }, e(Ico, { name: 'plus', size: 14 }), 'Agregar banco')));
}

function Configuracion({ iaConfig, onIaConfigChange }) {
  const [personas, setPersonas] = useState([]);
  const [showPersonaModal, setShowPersonaModal] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  useEffect(() => {
    if (window.electronAPI && window.electronAPI.getVersion) {
      window.electronAPI.getVersion().then(v => setAppVersion(v));
    }
  }, []);
  const [editPersona, setEditPersona] = useState(null);

  // IA Asistente — configuración de proveedor/modelo/key. La key se cifra y guarda
  // vía IPC (safeStorage en main); aquí solo se captura para enviarla una vez.
  const [iaProvider, setIaProvider] = useState((iaConfig && iaConfig.provider && iaConfig.provider !== 'mock') ? iaConfig.provider : 'openai');
  const [iaModel, setIaModel] = useState((iaConfig && iaConfig.model) || '');
  const [iaKeyInput, setIaKeyInput] = useState('');
  const [iaSaving, setIaSaving] = useState(false);
  useEffect(() => {
    if (iaConfig) { setIaProvider((iaConfig.provider && iaConfig.provider !== 'mock') ? iaConfig.provider : 'openai'); setIaModel(iaConfig.model || ''); }
  }, [iaConfig]);
  async function saveIaConfig() {
    if (!window.electronAPI || !window.electronAPI.iaSaveKey) { toastErr('Disponible solo en la app de escritorio'); return; }
    setIaSaving(true);
    const model = iaModel || iaProviderDefaultModel(iaProvider);
    const r = await window.electronAPI.iaSaveKey({ provider: iaProvider, model, key: iaKeyInput });
    setIaSaving(false);
    if (r && r.ok) { setIaKeyInput(''); if (onIaConfigChange) onIaConfigChange(); toast('Configuracion de IA guardada'); }
    else { toastErr('Error: ' + ((r && r.error) || 'desconocido')); }
  }
  async function clearIaKey() {
    if (!window.electronAPI || !window.electronAPI.iaClearKey) return;
    if (!await confirmDialog('El Asistente de IA no podrá analizar hasta que guardes otra. El modo demo sigue disponible.', { title: '¿Borrar la clave de API?', confirmText: 'Borrar clave' })) return;
    const r = await window.electronAPI.iaClearKey();
    if (r && r.ok) { if (onIaConfigChange) onIaConfigChange(); toast('API key borrada'); }
    else { toastErr('Error: ' + ((r && r.error) || 'desconocido')); }
  }

  // Perfil de datos personales a ocultar (se redactan del extracto antes de enviarlo a la IA).
  const [pii, setPii] = useState({ nombre: '', ciudad: '', departamento: '', direccion: '', documento: '', palabras: '' });
  const [piiSaving, setPiiSaving] = useState(false);
  // v7: lo ultimo guardado (para decir "Cambios sin guardar") y la palabra que se esta escribiendo.
  const [piiGuardado, setPiiGuardado] = useState(null);
  const [nuevaPalabra, setNuevaPalabra] = useState('');
  const listaPalabras = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  const perfilDe = (p, extra) => {
    const palabras = listaPalabras(p.palabras);
    const otra = String(extra || '').trim();
    if (otra && !palabras.some(w => w.toLowerCase() === otra.toLowerCase())) palabras.push(otra);
    return { nombre: p.nombre.trim(), ciudad: p.ciudad.trim(), departamento: p.departamento.trim(), direccion: p.direccion.trim(), documento: p.documento.trim(), palabras };
  };
  useEffect(() => {
    api('/config').then(cfg => {
      let base = { nombre: '', ciudad: '', departamento: '', direccion: '', documento: '', palabras: '' };
      if (cfg && cfg.pii_perfil) {
        try {
          const p = JSON.parse(cfg.pii_perfil);
          base = { nombre: p.nombre || '', ciudad: p.ciudad || '', departamento: p.departamento || '', direccion: p.direccion || '', documento: p.documento || '', palabras: Array.isArray(p.palabras) ? p.palabras.join(', ') : '' };
        } catch (_) { /* perfil inválido */ }
      }
      setPii(base);
      setPiiGuardado(JSON.stringify(perfilDe(base)));
    });
  }, []);
  async function savePii() {
    setPiiSaving(true);
    // Una palabra escrita sin pulsar Enter tambien se guarda: es lo que la persona ve en el campo.
    const obj = perfilDe(pii, nuevaPalabra);
    await api('/config/pii_perfil', { method: 'PUT', body: { value: JSON.stringify(obj) } });
    setPii(p => ({ ...p, palabras: obj.palabras.join(', ') }));
    setNuevaPalabra('');
    setPiiGuardado(JSON.stringify(obj));
    setPiiSaving(false);
    toast('Datos personales guardados. Se ocultaran en los analisis.');
  }
  const piiSucio = piiGuardado !== null && JSON.stringify(perfilDe(pii, nuevaPalabra)) !== piiGuardado;
  // Agrega la palabra escrita (con Enter o al teclear una coma); sin repetir mayusculas y minusculas.
  const agregarPalabra = texto => {
    const w = String(texto).replace(/,/g, '').trim();
    setNuevaPalabra('');
    if (!w) return;
    setPii(p => {
      const lista = listaPalabras(p.palabras);
      return lista.some(x => x.toLowerCase() === w.toLowerCase()) ? p : { ...p, palabras: lista.concat(w).join(', ') };
    });
  };
  const quitarPalabra = w => setPii(p => ({ ...p, palabras: listaPalabras(p.palabras).filter(x => x !== w).join(', ') }));

  const load = useCallback(() => { api('/personas').then(setPersonas); }, []);
  useEffect(() => { load(); }, [load]);

  function savePersona(data) {
    const method = editPersona ? 'PUT' : 'POST';
    const url = editPersona ? '/personas/' + editPersona.id : '/personas';
    api(url, { method, body: data }).then(() => { setShowPersonaModal(false); load(); toast('Persona guardada'); });
  }
  async function removePersona(id) {
    const per = personas.find(x => x.id === id);
    if (!await confirmDialog('Se quita de tu lista de personas.', { title: per ? '¿Eliminar a ' + per.nombre + '?' : '¿Eliminar esta persona?', confirmText: 'Eliminar' })) return;
    api('/personas/' + id, { method: 'DELETE' }).then(() => { load(); toast('Persona eliminada'); });
  }

  async function doBackup() {
    if (window.electronAPI) {
      const r = await window.electronAPI.backupDb();
      if (r.ok) toast('Backup guardado en: ' + r.path);
      else if (!r.cancelled) toastErr('Error: ' + r.error);
    } else { window.open(API + '/backup'); }
  }
  async function doRestore() {
    if (!window.electronAPI) return;
    const ok = await confirmDialog(
      'La copia que elijas reemplaza tu base de datos actual. Al terminar, la app se reinicia para cargarla.',
      { title: '¿Restaurar una copia de seguridad?', confirmText: 'Elegir copia' }
    );
    if (!ok) return;
    const r = await window.electronAPI.restoreDb();
    if (r.ok) {
      // Forzar la pantalla de reinicio (igual que moveDb) en lugar de depender de
      // que el usuario reinicie manualmente. El backend sigue con la DB anterior
      // en memoria hasta que el proceso se reinicia con createApp() de nuevo.
      if (r.needsRestart && window.__setNeedsRestart) window.__setNeedsRestart({ motivo: 'restaurar' });
      else toast(r.msg);
    } else if (!r.cancelled) {
      toastErr('Error: ' + r.error);
    }
  }

  const [dbLocation, setDbLocation] = useState(null);
  useEffect(() => {
    if (window.electronAPI && window.electronAPI.getDbLocation) {
      window.electronAPI.getDbLocation().then(setDbLocation);
    }
  }, []);

  async function moveDb() {
    if (!window.electronAPI) return;
    const r = await window.electronAPI.moveDb();
    if (r.ok) {
      if (window.__setNeedsRestart) window.__setNeedsRestart({ motivo: 'mover', ruta: r.newPath });
    } else if (!r.cancelled) {
      toastErr(r.error);
    }
  }

  async function restoreDbLocation() {
    if (!window.electronAPI) return;
    if (!await confirmDialog('La base de datos vuelve a la carpeta de la app. Al terminar, la app se reinicia.', { title: '¿Volver a la ubicación original?', confirmText: 'Volver a la original', danger: false })) return;
    const r = await window.electronAPI.restoreDbLocation();
    if (r.ok) {
      if (window.__setNeedsRestart) window.__setNeedsRestart({ motivo: 'original', ruta: r.newPath });
    } else if (!r.cancelled) {
      toastErr(r.error);
    }
  }

  // ─── v7: piezas de la pantalla (prototipo aprobado el 11-nov) ───
  const seccion = (titulo, texto, contenido) => e('section', { className: 'cf-seccion', 'aria-label': titulo },
    e('div', { className: 'cf-lado' }, e('h2', null, titulo), e('p', null, texto)), contenido);
  const campo = (id, etiqueta, control, nota, ancho) => e('div', { className: 'cf-campo' + (ancho ? ' ancho' : '') },
    e('label', { htmlFor: id }, etiqueta), control, nota && e('span', { className: 'cf-nota' }, nota));
  const texto = (id, valor, alCambiar, ph, tipo) => e('div', { className: 'cf-control' },
    e('input', { id, type: tipo || 'text', className: 'cf-input', value: valor, onChange: ev => alCambiar(ev.target.value), placeholder: ph || '', spellCheck: false, autoComplete: 'off' }));
  const selector = (id, valor, alCambiar, opciones) => e('div', { className: 'cf-control' },
    e('select', { id, className: 'cf-input', value: valor, onChange: ev => alCambiar(ev.target.value) }, opciones),
    e(Ico, { name: 'chevron-down', size: 16, className: 'cf-flecha' }));
  const opc = t => e('span', { className: 'opc' }, ' (' + t + ')');
  const campoPii = (k, etiqueta, ph, ancho) => campo('pii-' + k, etiqueta, texto('pii-' + k, pii[k], v => setPii(p => ({ ...p, [k]: v })), ph), null, ancho);

  const tarjetaPersonas = e('article', { className: 'ds-panel cf-card' },
    e('div', { className: 'cf-card-cab' },
      e('span', { className: 't' }, personas.length + (personas.length === 1 ? ' persona' : ' personas')),
      e('div', { className: 'acc' }, e('button', { type: 'button', className: 'cf-btn', onClick: () => { setEditPersona(null); setShowPersonaModal(true); } }, e(Ico, { name: 'plus', size: 14 }), 'Agregar persona'))),
    personas.length === 0
      ? e('div', { className: 'cf-fila' }, e('div', { className: 'cf-fila-txt' }, e('span', { className: 's' }, 'Aún no hay personas. Agrégalas para poder dividir compras.')))
      : personas.map(p => e('div', { key: p.id, className: 'cf-fila' },
          e('span', { className: 'cf-avatar', style: { boxShadow: 'inset 0 0 0 1.5px ' + (p.color || 'var(--line-strong)') }, 'aria-hidden': 'true' }, DS.iniciales(p.nombre)),
          e('div', { className: 'cf-fila-txt' }, e('span', { className: 'n' }, p.nombre), p.telefono && e('span', { className: 's' }, p.telefono)),
          e('button', { type: 'button', className: 'cf-ib b', title: 'Editar', 'aria-label': 'Editar a ' + p.nombre, onClick: () => { setEditPersona(p); setShowPersonaModal(true); } }, e(Ico, { name: 'edit', size: 15 })),
          e('button', { type: 'button', className: 'cf-ib peligro b', title: 'Eliminar', 'aria-label': 'Eliminar a ' + p.nombre, onClick: () => removePersona(p.id) }, e(Ico, { name: 'trash', size: 15 })))));

  const modelos = (function () {
    const ms = iaProviderModels(iaProvider);
    const opts = ms.slice();
    // Un modelo ya guardado que no este en la lista se conserva como opcion en vez de sustituirse en
    // silencio: puede ser uno nuevo, o uno de acceso restringido que este usuario si tiene.
    const actual = iaModel || iaProviderDefaultModel(iaProvider);
    if (actual && !opts.some(m => m.id === actual)) opts.unshift({ id: actual, label: actual + ' (no listado)' });
    return opts.map(m => e('option', { key: m.id, value: m.id }, m.label));
  })();
  const tarjetaIa = e('article', { className: 'ds-panel cf-card form' },
    e('div', { className: 'cf-campos' },
      campo('ia-prov', 'Proveedor', selector('ia-prov', iaProvider, p => { setIaProvider(p); setIaModel(iaProviderDefaultModel(p)); },
        IA_PROVIDERS.filter(p => p.id !== 'mock').map(p => e('option', { key: p.id, value: p.id }, p.label)))),
      // Desplegable, no texto libre: escribir el ID a mano era la via mas facil de llamar a un modelo retirado.
      campo('ia-mod', 'Modelo por defecto', selector('ia-mod', iaModel || iaProviderDefaultModel(iaProvider), setIaModel, modelos), 'En el Asistente puedes cambiarlo para cada análisis.'),
      campo('ia-key', ['Clave de API', iaConfig && iaConfig.hasKey && e('span', { key: 'c', className: 'ds-chip ds-chip-good cf-chip-ok' }, e(Ico, { name: 'check-circle', size: 13, color: 'var(--good)' }), 'Guardada')],
        texto('ia-key', iaKeyInput, setIaKeyInput, (iaConfig && iaConfig.hasKey) ? 'Guardada. Escribe para reemplazarla' : 'Pega tu clave de API', 'password'),
        'Se guarda cifrada en este equipo; no viaja en los respaldos ni al mover la base de datos.', true)),
    e('div', { className: 'cf-aviso' }, e(Ico, { name: 'alert', size: 15, color: 'var(--warn)' }),
      e('span', null, 'Al analizar un extracto, los movimientos y el texto del PDF se envían a ' + iaProviderLabel(iaProvider) + '. Cada análisis consume créditos de tu cuenta.')),
    (window.electronAPI && iaConfig && iaConfig.encryptionAvailable === false) && e('div', { className: 'cf-aviso' }, e(Ico, { name: 'alert', size: 15, color: 'var(--crit)' }),
      e('span', null, 'El cifrado seguro del sistema no está disponible: no se puede guardar la clave en este equipo.')),
    e('div', { className: 'cf-acciones' },
      (iaConfig && iaConfig.hasKey) && e('button', { type: 'button', className: 'cf-btn peligro', style: { marginRight: 'auto' }, onClick: clearIaKey }, e(Ico, { name: 'trash', size: 14 }), 'Borrar la clave'),
      e('button', { type: 'button', className: 'cf-btn prim', onClick: saveIaConfig, disabled: iaSaving }, iaSaving ? 'Guardando…' : 'Guardar')));

  const palabras = listaPalabras(pii.palabras);
  const tarjetaPrivacidad = e('article', { className: 'ds-panel cf-card form' },
    e('div', { className: 'cf-campos' },
      campoPii('nombre', 'Nombre completo', 'Tal como aparece en el extracto'),
      campo('pii-documento', ['Documento', opc('opcional')], texto('pii-documento', pii.documento, v => setPii(p => ({ ...p, documento: v })))),
      campoPii('ciudad', 'Ciudad'),
      campoPii('departamento', 'Departamento'),
      campoPii('direccion', 'Dirección', 'Cópiala como te sale en el extracto', true),
      e('div', { className: 'cf-campo ancho' },
        e('label', { htmlFor: 'pii-palabra' }, 'Otras palabras a ocultar'),
        e('div', { className: 'cf-chips' },
          palabras.map(w => e('span', { key: w, className: 'cf-chip' }, w,
            e('button', { type: 'button', title: 'Quitar', 'aria-label': 'Quitar ' + w, onClick: () => quitarPalabra(w) }, e(Ico, { name: 'x', size: 12 })))),
          e('input', { id: 'pii-palabra', type: 'text', value: nuevaPalabra, placeholder: palabras.length ? 'Agregar otra' : 'Escribe una palabra y pulsa Enter', spellCheck: false, autoComplete: 'off',
            onChange: ev => { const v = ev.target.value; if (v.indexOf(',') !== -1) agregarPalabra(v); else setNuevaPalabra(v); },
            onKeyDown: ev => {
              if (ev.key === 'Enter') { ev.preventDefault(); agregarPalabra(nuevaPalabra); }
              else if (ev.key === 'Backspace' && !nuevaPalabra && palabras.length) quitarPalabra(palabras[palabras.length - 1]);
            } })))),
    e('div', { className: 'cf-acciones' },
      e('span', { className: 'izq' + (piiSucio ? ' sucio' : '') }, piiSucio ? 'Cambios sin guardar' : 'Se reemplazan por [DATO_OCULTO] antes de enviar el extracto a la IA.'),
      e('button', { type: 'button', className: 'cf-btn prim', onClick: savePii, disabled: piiSaving || !piiSucio }, piiSaving ? 'Guardando…' : 'Guardar')));

  const tarjetaDatos = e('article', { className: 'ds-panel cf-card' },
    e('div', { className: 'cf-fila' },
      e('div', { className: 'cf-fila-txt' }, e('span', { className: 'n' }, 'Copia de seguridad'), e('span', { className: 's' }, 'La base de datos se guarda sola. Exporta una copia antes de cambios grandes.')),
      e('button', { type: 'button', className: 'cf-btn', onClick: doBackup }, e(Ico, { name: 'save', size: 14 }), 'Exportar'),
      window.electronAPI && e('button', { type: 'button', className: 'cf-btn', onClick: doRestore }, e(Ico, { name: 'download', size: 14 }), 'Restaurar…')),
    window.electronAPI && e('div', { className: 'cf-fila' },
      e('div', { className: 'cf-fila-txt' }, e('span', { className: 'n' }, 'Ubicación'), dbLocation && e('span', { className: 'cf-ruta' }, dbLocation.currentPath)),
      e('button', { type: 'button', className: 'cf-btn', onClick: moveDb }, e(Ico, { name: 'folder', size: 14 }), 'Mover…'),
      dbLocation && !dbLocation.isDefault && e('button', { type: 'button', className: 'cf-btn', onClick: restoreDbLocation }, e(Ico, { name: 'refresh', size: 14 }), 'Usar la original')),
    window.electronAPI && e('div', { className: 'cf-fila' }, e('div', { className: 'cf-fila-txt' }, e('span', { className: 's' }, 'Restaurar una copia o mover la base de datos reinicia la aplicación.'))));

  const tarjetaAcerca = e('article', { className: 'ds-panel cf-card' },
    [['Versión', appVersion || '—'], ['Motor', 'Electron + Express'], ['Base de datos', 'SQLite'], ['Interfaz', 'React 18']].map(([k, v]) =>
      e('div', { key: k, className: 'cf-kv' }, e('span', { className: 'k' }, k), e('span', { className: 'v' }, v))));

  return e('div', { className: 'res' },
    e('div', { className: 'res-head' }, e('div', { className: 'res-title' },
      e('h1', null, 'Configuración'),
      e('p', null, 'Personas, bancos, asistente de IA y respaldo de tus datos.'))),
    seccion('Personas', 'Quienes te deben compras. Aparecen al dividir una compra y en Terceros.', tarjetaPersonas),
    seccion('Tasas de los bancos', 'Dónde publica cada banco sus tasas. Con la dirección oficial activa, la app usa la que viene de fábrica.', e(BancosUrlsConfig, null)),
    seccion('Asistente de IA', 'El proveedor que concilia tus extractos con lo que registraste.', tarjetaIa),
    seccion('Privacidad', 'Datos tuyos que se ocultan del extracto antes de enviarlo a la IA. Necesario en bancos que imprimen tu nombre y dirección sin etiquetas.', tarjetaPrivacidad),
    seccion('Tus datos', 'Copias de seguridad y dónde vive la base de datos.', tarjetaDatos),
    seccion('Acerca de', 'La versión instalada.', tarjetaAcerca),
    e(Modal, { show: showPersonaModal, onClose: () => setShowPersonaModal(false), title: editPersona ? 'Editar persona' : 'Nueva persona' },
      e(PersonaForm, { item: editPersona, onSave: savePersona, onCancel: () => setShowPersonaModal(false) })
    )
  );
}
