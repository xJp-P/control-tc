// public/js/app.js — Raiz de la interfaz: navegacion, tema, auto-updater y el contenedor con
// pestanas de cada tarjeta. OJO: es public/js/app.js, no tiene nada que ver con backend/app.js.
//
// El BOOTSTRAP (ReactDOM.createRoot(...).render(e(App))) NO esta aqui: se queda en el <script>
// en linea de index.html, que es la ultima pieza que ejecuta el navegador. Es la unica
// sentencia ejecutable de nivel superior de todo el frontend y tiene que ir de ultima.


// ═══════════════════════════════════════════════════════════════════
// CARD VIEW — Container with tabs
// ═══════════════════════════════════════════════════════════════════
const CARD_TABS = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'pagos', label: 'Pagos' },
  { id: 'terceros', label: 'Terceros' },
  { id: 'proyecciones', label: 'Proyecciones' }
];

function CardView({ tarjetaId, initialTab, onBack, onRefreshTarjetas }) {
  const [tarjeta, setTarjeta] = useState(null);
  const [tab, setTab] = useState(initialTab || 'resumen');
  const [showEditModal, setShowEditModal] = useState(false);

  useEffect(() => { api('/tarjetas/' + tarjetaId).then(setTarjeta); }, [tarjetaId]);

  function saveTarjeta(data) {
    api('/tarjetas/' + tarjetaId, { method: 'PUT', body: data }).then(() => {
      setShowEditModal(false);
      api('/tarjetas/' + tarjetaId).then(setTarjeta);
      if (onRefreshTarjetas) onRefreshTarjetas();
      toast('Tarjeta actualizada');
    });
  }

  async function deleteTarjeta() {
    if (!await confirmDialog('Se borran la tarjeta y todos sus registros: compras, avances, diferidas y pagos. No se puede deshacer.',
      { title: '¿Eliminar esta tarjeta?', confirmText: 'Eliminar tarjeta', resumen: tarjeta ? { nombre: tarjeta.nombre, detalle: [tarjeta.banco, tarjeta.franquicia].filter(Boolean).join(' · ') } : null })) return;
    api('/tarjetas/' + tarjetaId, { method: 'DELETE' }).then(() => {
      toast('Tarjeta eliminada');
      if (onRefreshTarjetas) onRefreshTarjetas();
      onBack();
    });
  }

  async function updateRatesFromWeb() {
    if (!tarjeta.url_tasas) { toastErr('Configura una URL de tasas primero'); return; }
    try {
      const r = await api('/tarjetas/' + tarjetaId + '/actualizar-tasas', { method: 'POST' });
      if (r.ok && r.found) {
        toast('Tasas actualizadas desde la web');
        api('/tarjetas/' + tarjetaId).then(setTarjeta);
      } else if (r.ok && !r.found) {
        toastErr('No se encontraron tasas en la pagina. Ingresalas manualmente en la configuracion de la tarjeta.');
      } else { toastErr(r.error || 'Error al actualizar tasas'); }
    } catch (err) { toastErr(err.message); }
  }

  if (!tarjeta) return e('div', { className: 'loading' }, 'Cargando tarjeta...');

  const tabViews = {
    resumen: () => e(CardResumen, { tarjeta, onDataChange: () => { if (onRefreshTarjetas) onRefreshTarjetas(); } }),
    pagos: () => e(Pagos, { tarjeta, onDataChange: () => { if (onRefreshTarjetas) onRefreshTarjetas(); } }),
    terceros: () => e(Terceros, { tarjeta }),
    proyecciones: () => e(Proyecciones, { tarjeta })
  };

  return e('div', null,
    // Cabecera de la tarjeta (v7)
    e('div', { className: 'res-head' },
      e('button', { type: 'button', className: 'res-back', onClick: onBack, title: 'Volver', 'aria-label': 'Volver al Dashboard' }, e(Ico, { name: 'chevron-left', size: 18 })),
      tarjeta.imagen
        ? e('span', { className: 'ds-glyph res-glyph img', style: { backgroundImage: 'url("' + tarjeta.imagen + '")' } })
        : e('span', { className: 'ds-glyph res-glyph', style: { background: 'linear-gradient(135deg, ' + tarjeta.color + ', color-mix(in srgb, ' + tarjeta.color + ' 55%, #000))' } }),
      e('div', { className: 'res-title' },
        e('h1', null, tarjeta.nombre),
        e('p', null, [tarjeta.banco, tarjeta.franquicia, 'corta el día ' + tarjeta.dia_corte].filter(Boolean).join(' · '))
      ),
      e('div', { className: 'res-actions' },
        tarjeta.url_tasas && e('button', { type: 'button', className: 'btn-ghost', onClick: updateRatesFromWeb, title: 'Actualizar tasas desde la web' }, e(Ico, { name: 'refresh', size: 15 }), 'Actualizar tasas'),
        e('button', { type: 'button', className: 'btn-ghost', onClick: () => setShowEditModal(true) }, e(Ico, { name: 'edit', size: 15 }), 'Editar'),
        e('button', { type: 'button', className: 'btn-ghost icono peligro', onClick: deleteTarjeta, title: 'Eliminar tarjeta', 'aria-label': 'Eliminar tarjeta' }, e(Ico, { name: 'trash', size: 15 }))
      )
    ),

    // Pestañas
    e('div', { className: 'res-tabs' },
      CARD_TABS.map(t => e('button', { key: t.id, type: 'button', className: 'res-tab', 'aria-current': tab === t.id ? 'page' : null, onClick: () => setTab(t.id) }, t.label))
    ),

    // Tab content
    (tabViews[tab] || tabViews.resumen)(),

    // Edit modal
    e(Modal, { show: showEditModal, onClose: () => setShowEditModal(false), title: 'Editar Tarjeta', large: true },
      e(TarjetaForm, { item: tarjeta, onSave: saveTarjeta, onCancel: () => setShowEditModal(false) })
    )
  );
}

// ═══════════════════════════════════════════════════════════════════
// APP ROOT
// ═══════════════════════════════════════════════════════════════════
function App() {
  const [view, setView] = useState('dashboard');
  const [showInactivasNav, setShowInactivasNav] = useState(false); // sección "Historial / Inactivas" colapsada por defecto
  const [tarjetas, setTarjetas] = useState([]);
  const [selectedCardId, setSelectedCardId] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [theme, setTheme] = useState(localStorage.getItem('theme') || 'dark');
  const [showNewCardModal, setShowNewCardModal] = useState(false);
  const [updateStatus, setUpdateStatus] = useState(null);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [changelogDlg, setChangelogDlg] = useState(null);
  const [appVersion, setAppVersion] = useState('');
  // Estado de la config de IA (provider/model/hasKey). Reactivo: Configuracion lo
  // recarga al guardar/borrar y se refleja al instante en la seccion IA Asistente.
  const [iaConfig, setIaConfig] = useState({ provider: null, model: '', hasKey: false, encryptionAvailable: false });
  // Modo Demo: estado de sesion (NO se persiste). Al reiniciar, sin key real → tutorial.
  const [iaDemo, setIaDemo] = useState(false);
  // IaAsistente se monta perezosamente al entrar la primera vez y NO se desmonta al cambiar de
  // vista (se oculta con CSS): preserva la vista previa y el analisis, sin re-gastar tokens.
  const [iaMontado, setIaMontado] = useState(false);
  useEffect(() => { if (view === 'ia') setIaMontado(true); }, [view]);
  const reloadIaConfig = useCallback(() => {
    if (window.electronAPI && window.electronAPI.iaGetConfig) window.electronAPI.iaGetConfig().then(setIaConfig);
  }, []);
  useEffect(() => { reloadIaConfig(); }, [reloadIaConfig]);

  // Expose restart setter globally so Configuracion can trigger it. Recibe el MOTIVO para decir lo
  // correcto en cada caso: { motivo: 'mover' | 'restaurar' | 'original', ruta }. Con true, un texto general.
  window.__setNeedsRestart = setNeedsRestart;
  // Una entrada del changelog que empieza con un titulo en MAYUSCULAS ("EL HISTORIAL, RENOVADO. ...")
  // se muestra con ese titulo en negrita y en tipo oracion; las siglas se respetan.
  const SIGLAS = { IA: 'IA', PDF: 'PDF', USD: 'USD', COP: 'COP', TRM: 'TRM', API: 'API', BD: 'BD', URL: 'URL', URLS: 'URLs' };
  const partirNovedad = (item) => {
    const m = /^([A-ZÁÉÍÓÚÑÜ0-9][A-ZÁÉÍÓÚÑÜ0-9 ,"«»¿?¡!()'-]{3,}?)\.\s+(.+)$/.exec(String(item));
    if (!m || m[1].split(' ').length < 2) return { titulo: null, texto: String(item) };
    const t = m[1].toLowerCase().split(' ').map(w => { const k = w.replace(/[^a-záéíóúñü]/g, '').toUpperCase(); return SIGLAS[k] ? w.replace(new RegExp(k, 'i'), SIGLAS[k]) : w; }).join(' ');
    return { titulo: t.charAt(0).toUpperCase() + t.slice(1) + '.', texto: m[2] };
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    // La pantalla de arranque se dibuja antes que la app: el tema le llega por su propio archivo.
    if (window.electronAPI && window.electronAPI.guardarTema) window.electronAPI.guardarTema(theme);
  }, [theme]);

  // Get app version + show changelog if updated
  useEffect(() => {
    if (window.electronAPI && window.electronAPI.getVersion) {
      window.electronAPI.getVersion().then(v => {
        setAppVersion(v);
        const lastSeen = localStorage.getItem('lastSeenVersion');
        if (lastSeen && lastSeen !== v) {
          setChangelogDlg({ version: v, items: CHANGELOG[v] || ['Mejoras y correcciones generales'] });
        }
        localStorage.setItem('lastSeenVersion', v);
      });
    }
  }, []);

  // Auto-update listeners
  useEffect(() => {
    if (!window.electronAPI) return;
    if (window.electronAPI.onUpdateAvailable) {
      window.electronAPI.onUpdateAvailable((info) => {
        setUpdateStatus({ status: 'available', version: info.version });
      });
    }
    if (window.electronAPI.onDownloadProgress) {
      window.electronAPI.onDownloadProgress((progress) => {
        setUpdateStatus(s => s ? { ...s, status: 'downloading', percent: Math.round(progress.percent || 0) } : s);
      });
    }
    if (window.electronAPI.onUpdateDownloaded) {
      window.electronAPI.onUpdateDownloaded(() => {
        setUpdateStatus(s => s ? { ...s, status: 'downloaded' } : { status: 'downloaded', version: '' });
      });
    }
  }, []);

  const loadTarjetas = useCallback(() => { api('/tarjetas').then(setTarjetas); }, []);
  useEffect(() => { loadTarjetas(); }, [loadTarjetas]);

  // Load saved bank URLs into global presets
  useEffect(() => {
    api('/config').then(cfg => {
      if (cfg.bancos_urls) {
        try {
          const saved = JSON.parse(cfg.bancos_urls);
          saved.forEach(s => {
            const preset = BANCOS_PRESETS.find(p => p.nombre === s.nombre);
            if (preset) preset.url = s.url;
            else if (!s.builtin) BANCOS_PRESETS.push({ nombre: s.nombre, url: s.url, color: s.color || '#666' });
          });
        } catch (e) {}
      }
    });
  }, []);

  // One-time notice: ask Bancolombia users to set franquicia
  const franquiciaCheckRef = useRef(false);
  useEffect(() => {
    if (franquiciaCheckRef.current || !tarjetas.length) return;
    franquiciaCheckRef.current = true;
    const sinFranquicia = tarjetas.filter(t => t.banco === 'Bancolombia' && !t.franquicia);
    if (sinFranquicia.length === 0) return;
    const already = localStorage.getItem('franquicia_notice_shown');
    if (already) return;
    localStorage.setItem('franquicia_notice_shown', '1');
    const nombres = sinFranquicia.map(t => '· ' + t.nombre).join('\n');
    const n = sinFranquicia.length;
    confirmDialog('Para calcular bien estas tarjetas la app necesita saber si son Visa, Mastercard o American Express: cada franquicia maneja distinto las compras internacionales. Edita cada una y elige su franquicia.\n\n' + nombres,
      { mode: 'info', title: 'Faltan datos en ' + n + (n === 1 ? ' tarjeta' : ' tarjetas'), subtitulo: n === 1 ? 'Tarjeta Bancolombia sin franquicia' : 'Tarjetas Bancolombia sin franquicia' });
  }, [tarjetas]);

  // Data sync on startup
  const syncDoneRef = useRef(false);
  useEffect(() => {
    if (syncDoneRef.current) return;
    syncDoneRef.current = true;
    api('/sync', { method: 'POST' }).then(r => {
      if (r && r.fixes > 0) {
        console.log('[Sync] ' + r.fixes + ' correcciones aplicadas');
        loadTarjetas();
      }
    });
  }, []);

  // Modal bloqueante: tarjetas Bancolombia que no tienen difiere_intereses_cuota1 configurado
  const [bancolombiaPendientes, setBancolombiaPendientes] = useState([]);
  const [bancolombiaSelections, setBancolombiaSelections] = useState({}); // id → 0 | 1
  const [savingBancolombia, setSavingBancolombia] = useState(false);
  useEffect(() => {
    api('/tarjetas/pendientes-config').then(list => {
      if (Array.isArray(list)) setBancolombiaPendientes(list);
    });
  }, [tarjetas]);
  function selectBancolombia(id, value) {
    setBancolombiaSelections(s => ({ ...s, [id]: value }));
  }
  async function saveBancolombiaConfig() {
    if (savingBancolombia) return;
    const todas = bancolombiaPendientes.every(t => bancolombiaSelections[t.id] === 0 || bancolombiaSelections[t.id] === 1);
    if (!todas) {
      toastErr('Elige una opción para cada tarjeta.');
      return;
    }
    setSavingBancolombia(true);
    try {
      const resps = await Promise.all(bancolombiaPendientes.map(t =>
        api('/tarjetas/' + t.id + '/difiere-intereses', { method: 'PUT', body: { difiere: bancolombiaSelections[t.id] } })
      ));
      // api() no lanza en un 4xx: devuelve { error }. Un rechazo no puede cerrar el modal anunciando que
      // se guardo: el modal se queda (es bloqueante a proposito) y dice por que. Reintentar es seguro,
      // el PUT solo fija el valor.
      const fallo = resps.find(r => r && r.error);
      if (fallo) { toastErr('No se pudo guardar: ' + fallo.error); setSavingBancolombia(false); return; }
      setBancolombiaPendientes([]);
      setBancolombiaSelections({});
      loadTarjetas();
      toast('Configuración guardada');
    } catch (err) {
      toastErr('Error al guardar: ' + (err.message || 'desconocido'));
    }
    setSavingBancolombia(false);
  }

  // Auto-update rates on app startup for cards that have a URL configured
  const ratesUpdatedRef = useRef(false);
  useEffect(() => {
    if (ratesUpdatedRef.current || tarjetas.length === 0) return;
    ratesUpdatedRef.current = true;
    const cardsWithUrl = tarjetas.filter(t => t.url_tasas && t.estado === 'activa');
    if (cardsWithUrl.length === 0) return;
    console.log('[Tasas] Actualizando tasas para ' + cardsWithUrl.length + ' tarjeta(s)...');
    Promise.allSettled(
      cardsWithUrl.map(t =>
        api('/tarjetas/' + t.id + '/actualizar-tasas', { method: 'POST' })
          .then(r => {
            if (r.ok && r.found) console.log('[Tasas] ' + t.nombre + ' actualizada:', r.rates);
            else if (r.ok && !r.found) console.log('[Tasas] ' + t.nombre + ': no se encontraron tasas en la pagina');
            else console.warn('[Tasas] ' + t.nombre + ' error:', r.error);
            return r;
          })
      )
    ).then(results => {
      const updated = results.filter(r => r.status === 'fulfilled' && r.value && r.value.ok && r.value.found).length;
      if (updated > 0) {
        loadTarjetas();
        toast('Tasas actualizadas en ' + updated + (updated === 1 ? ' tarjeta' : ' tarjetas'));
      }
    });
  }, [tarjetas]);

  const [initialTab, setInitialTab] = useState(null);
  function selectCard(id, tab) { setSelectedCardId(id); setInitialTab(tab || null); setView('card'); }
  function goToDashboard() { setView('dashboard'); setSelectedCardId(null); loadTarjetas(); }
  function irAMisCompras() { setView('compras'); setSelectedCardId(null); loadTarjetas(); }

  function saveNewCard(data) {
    api('/tarjetas', { method: 'POST', body: data }).then(r => {
      setShowNewCardModal(false);
      loadTarjetas();
      selectCard(r.id);
      toast('Tarjeta creada');
    });
  }

  // v7: titulo en texto plano (los iconos ya estan en la barra lateral) y, debajo, la fecha de hoy.
  const headerTitle = view === 'dashboard' ? 'Dashboard' : '';
  const hoyHeader = new Date(todayISO() + 'T00:00:00');
  const fechaHeader = (s => s.charAt(0).toUpperCase() + s.slice(1))(hoyHeader.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
    + (view === 'dashboard' ? ' · ciclo de ' + hoyHeader.toLocaleDateString('es-CO', { month: 'long' }) : '');

  return e('div', { className: 'app-layout' },
    // Sidebar
    e('div', { className: 'sidebar' + (sidebarOpen ? '' : ' collapsed') },
      e('div', { className: 'sidebar-header' },
        e('div', { className: 'brand-mark', 'aria-hidden': 'true' }, 'TC'),
        e('div', { className: 'sidebar-logo' }, 'Control TC')
      ),
      e('div', { className: 'sidebar-nav' },
        // Dashboard
        e('div', { className: 'nav-item' + (view === 'dashboard' ? ' active' : ''), onClick: goToDashboard },
          e(Ico, { name: 'home', size: 18 }), 'Dashboard'
        ),
        e('div', { className: 'nav-item' + (view === 'compras' ? ' active' : ''), onClick: irAMisCompras },
          e(Ico, { name: 'bag', size: 18 }), 'Mis compras'
        ),

        // Tarjetas section — solo activas
        (() => {
          const tjActivas = tarjetas.filter(t => t.estado === 'activa');
          const tjInactivas = tarjetas.filter(t => t.estado === 'inactiva');
          return e(Fragment, null,
            e('div', { className: 'nav-section-title' }, 'Mis Tarjetas'),
            tjActivas.map(t =>
              e('div', { key: t.id, className: 'nav-item nav-card-item' + (view === 'card' && selectedCardId === t.id ? ' active' : ''), onClick: () => selectCard(t.id) },
                t.imagen
                  ? e('span', { className: 'ds-glyph sm img', style: { backgroundImage: 'url("' + t.imagen + '")' } })
                  : e('span', { className: 'ds-glyph sm', style: { background: t.color } }),
                e('span', { className: 'nav-card-name' }, t.nombre),
                t.deudaTotal > 0 && e('span', { className: 'nav-card-badge' }, fmtCOP(t.deudaTotal))
              )
            ),
            e('div', { className: 'nav-item nav-add-btn', onClick: () => setShowNewCardModal(true) },
              e(Ico, { name: 'plus', size: 18 }), 'Nueva tarjeta'
            ),
            // Sección colapsable de tarjetas inactivas — solo se renderiza si hay alguna.
            tjInactivas.length > 0 && e(Fragment, null,
              e('div', {
                className: 'nav-section-title',
                style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' },
                onClick: () => setShowInactivasNav(v => !v),
                title: showInactivasNav ? 'Ocultar' : 'Mostrar'
              },
                e(Ico, { name: showInactivasNav ? 'chevron-down' : 'chevron-right', size: 10, color: 'currentColor' }),
                'Historial / Inactivas',
                e('span', { style: { marginLeft: 'auto', opacity: 0.6 } }, '(' + tjInactivas.length + ')')
              ),
              showInactivasNav && tjInactivas.map(t =>
                e('div', { key: t.id, className: 'nav-item nav-card-item' + (view === 'card' && selectedCardId === t.id ? ' active' : ''), style: { opacity: 0.7 }, onClick: () => selectCard(t.id) },
                  t.imagen
                    ? e('span', { className: 'ds-glyph sm img', style: { backgroundImage: 'url("' + t.imagen + '")', filter: 'grayscale(0.4)' } })
                    : e('span', { className: 'ds-glyph sm', style: { background: t.color, opacity: 0.6 } }),
                  e('span', { className: 'nav-card-name' }, t.nombre)
                )
              )
            )
          );
        })(),

        // Calculadora, Historial & Config
        e('div', { className: 'nav-section-title', style: { marginTop: 12 } }, ''),
        e('div', { className: 'nav-item' + (view === 'calculadora' ? ' active' : ''), onClick: () => { setView('calculadora'); setSelectedCardId(null); } },
          e(Ico, { name: 'calculator', size: 18 }), 'Calculadora'
        ),
        e('div', { className: 'nav-item' + (view === 'historial' ? ' active' : ''), onClick: () => { setView('historial'); setSelectedCardId(null); } },
          e(Ico, { name: 'activity', size: 18 }), 'Historial'
        ),
        e('div', { className: 'nav-item' + (view === 'ia' ? ' active' : ''), onClick: () => { setView('ia'); setSelectedCardId(null); } },
          e(Ico, { name: 'sparkles', size: 18, color: 'var(--accent)', className: 'ai-glow' }), 'IA Asistente'
        ),
        e('div', { className: 'nav-item' + (view === 'config' ? ' active' : ''), onClick: () => { setView('config'); setSelectedCardId(null); } },
          e(Ico, { name: 'settings', size: 18 }), 'Configuracion'
        )
      ),
      e('div', { className: 'sidebar-footer' }, appVersion ? 'v' + appVersion : 'v1.0.1')
    ),

    // Main
    e('div', { className: 'main-area' },
      e('div', { className: 'header' },
        e('button', { className: 'hamburger', onClick: () => setSidebarOpen(s => !s), title: sidebarOpen ? 'Ocultar menú' : 'Mostrar menú', 'aria-label': 'Menú' }, e(Ico, { name: 'menu', size: 18 })),
        e('div', { className: 'header-title' },
          headerTitle && e('div', { className: 'header-title-main' }, headerTitle),
          e('div', { className: 'header-sub' }, fechaHeader)
        ),
        e('div', { className: 'header-actions' },
          // Switch de tema v7: dos opciones visibles en vez de un icono que alterna.
          e('div', { className: 'theme-switch', role: 'group', 'aria-label': 'Tema' },
            e('span', { className: 'theme-switch-thumb', 'aria-hidden': 'true' }),
            e('button', { type: 'button', className: theme === 'light' ? 'on' : '', 'aria-pressed': theme === 'light', title: 'Tema claro', onClick: () => setTheme('light') },
              e(Ico, { name: 'sun', size: 15 }), e('span', { className: 'lbl' }, 'Claro')),
            e('button', { type: 'button', className: theme === 'dark' ? 'on' : '', 'aria-pressed': theme === 'dark', title: 'Tema oscuro', onClick: () => setTheme('dark') },
              e(Ico, { name: 'moon', size: 15 }), e('span', { className: 'lbl' }, 'Oscuro'))
          ),
          view === 'dashboard' && e('button', { type: 'button', className: 'btn-v7', onClick: () => setShowNewCardModal(true), 'aria-label': 'Nueva tarjeta' },
            e(Ico, { name: 'plus', size: 16 }), e('span', { className: 'lbl' }, 'Nueva tarjeta'))
        )
      ),
      // Actualizacion (v7): una franja tenue bajo el encabezado, sin verdes ni degradados.
      updateStatus && updateStatus.status === 'available' && e('div', { className: 'av-franja', role: 'status' },
        e(Ico, { name: 'download', size: 16 }),
        e('span', { className: 't' }, 'Hay una versión nueva: ', e('b', null, updateStatus.version), '. Se descarga en segundo plano y la instalas cuando quieras.'),
        e('span', { className: 'acc' },
          e('button', { type: 'button', className: 'btn-ghost av-mini', onClick: () => { if (window.electronAPI) window.electronAPI.downloadUpdate(); } }, 'Descargar'),
          e('button', { type: 'button', className: 'av-x', title: 'Ahora no', 'aria-label': 'Ahora no', onClick: () => setUpdateStatus(null) }, e(Ico, { name: 'x', size: 15 })))),
      updateStatus && updateStatus.status === 'downloading' && e('div', { className: 'av-franja', role: 'status' },
        e(Ico, { name: 'download', size: 16 }),
        e('span', { className: 'av-progreso' },
          e('span', { className: 't' }, 'Descargando la versión ', e('b', null, updateStatus.version)),
          e('span', { className: 'barra', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': updateStatus.percent || 0 }, e('i', { style: { width: (updateStatus.percent || 0) + '%' } })),
          e('span', { className: 'pct' }, (updateStatus.percent || 0) + ' %'))),
      updateStatus && updateStatus.status === 'downloaded' && e('div', { className: 'av-franja', role: 'status' },
        e(Ico, { name: 'check-circle', size: 16, color: 'var(--good)' }),
        e('span', { className: 't' }, updateStatus.version ? ['La versión ', e('b', { key: 'v' }, updateStatus.version), ' está lista.'] : 'La versión nueva está lista.', ' Se instala al reiniciar la app.'),
        e('span', { className: 'acc' },
          e('button', { type: 'button', className: 'btn-v7 av-mini', onClick: () => { if (window.electronAPI) window.electronAPI.installUpdate(); } }, 'Reiniciar e instalar'),
          e('button', { type: 'button', className: 'av-x', title: 'Después', 'aria-label': 'Después', onClick: () => setUpdateStatus(null) }, e(Ico, { name: 'x', size: 15 })))),

      e('div', { className: 'content' },
        view === 'dashboard' && e(GlobalDashboard, { tarjetas, onSelectCard: selectCard, onNewCard: () => setShowNewCardModal(true), onMisCompras: irAMisCompras }),
        view === 'compras' && e(MisCompras, { tarjetas }),
        view === 'card' && selectedCardId && e(CardView, { tarjetaId: selectedCardId, initialTab, onBack: goToDashboard, onRefreshTarjetas: loadTarjetas }),
        view === 'calculadora' && e(Calculadora, { tarjetas }),
        view === 'historial' && e(Historial, { tarjetas }),
        iaMontado && e('div', { key: 'ia-wrap', style: { display: view === 'ia' ? 'block' : 'none' } }, e(IaAsistente, { iaConfig, onIaConfigChange: reloadIaConfig, tarjetas, onGoConfig: () => setView('config'), demoMode: iaDemo, onActivarDemo: () => { setIaDemo(true); toast('Modo demo activado (solo esta sesión)', 'info'); }, onSalirDemo: () => setIaDemo(false), onRefrescarTarjetas: loadTarjetas })),
        view === 'config' && e(Configuracion, { iaConfig, onIaConfigChange: reloadIaConfig })
      )
    ),

    // Modal bloqueante (v7): el modal base SIN X, porque no se puede saltar. Un control segmentado por
    // tarjeta; guardar se habilita solo cuando TODAS tienen su eleccion (1 = pasa el interes de la cuota 1
    // a la 2, 0 = cobra desde la cuota 1: los mismos valores de siempre en difiere_intereses_cuota1).
    bancolombiaPendientes.length > 0 && (function () {
      const faltan = bancolombiaPendientes.filter(t => bancolombiaSelections[t.id] !== 0 && bancolombiaSelections[t.id] !== 1).length;
      return e('div', { className: 'modal-overlay av-bloqueo' },
        e('div', { className: 'modal v7', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Configura tus tarjetas Bancolombia' },
          e('div', { className: 'modal-cab' }, e('div', { className: 'modal-cab-txt' },
            e('div', { className: 'modal-title' }, 'Configura tus tarjetas Bancolombia'),
            e('div', { className: 'modal-sub' }, 'Un dato que cambia el cálculo de las compras a cuotas'))),
          e('div', { className: 'modal-cuerpo' },
            e('p', { className: 'av-texto' }, 'No todas las tarjetas Bancolombia cobran igual el interés de la primera cuota: unas lo cobran desde la cuota 1 y otras lo pasan a la cuota 2. Revísalo en la ',
              e('b', null, 'página oficial de tu tarjeta'), ' y elige para cada una.'),
            e('div', { className: 'av-tarjetas' }, bancolombiaPendientes.map(t => {
              const sel = bancolombiaSelections[t.id];
              return e('div', { key: t.id, className: 'av-tarjeta' },
                e('div', { className: 'av-tarjeta-cab' },
                  t.imagen ? e('img', { className: 'av-tarjeta-img', src: t.imagen, alt: '' }) : e('span', { className: 'ds-glyph sm', style: { background: t.color || '#666' } }),
                  e('span', { className: 'n' }, t.nombre),
                  e('span', { className: 's' }, [t.banco, t.franquicia].filter(Boolean).join(' · '))),
                e('div', { className: 'mf-seg', role: 'radiogroup', 'aria-label': 'Intereses de la cuota 1 de ' + t.nombre },
                  e('button', { type: 'button', role: 'radio', 'aria-checked': sel === 0, className: sel === 0 ? 'activa' : '', onClick: () => selectBancolombia(t.id, 0) }, 'Cobra desde la cuota 1'),
                  e('button', { type: 'button', role: 'radio', 'aria-checked': sel === 1, className: sel === 1 ? 'activa' : '', onClick: () => selectBancolombia(t.id, 1) }, 'Pasa el interés a la cuota 2')),
                e('p', { className: 'av-que' }, sel === 0 ? 'Cada cuota cobra su propio interés desde la primera.'
                  : sel === 1 ? 'La cuota 1 no cobra interés: la cuota 2 cobra el de la 1 y el suyo.' : 'Elige cómo lo hace esta tarjeta.'));
            })),
            e('div', { className: 'modal-actions' },
              e('span', { className: 'av-izq' }, faltan > 0 ? 'Falta elegir en ' + faltan + (faltan === 1 ? ' tarjeta' : ' tarjetas') : 'Puedes cambiarlo después al editar la tarjeta'),
              e('button', { type: 'button', className: 'btn btn-primary', disabled: savingBancolombia || faltan > 0, onClick: saveBancolombiaConfig },
                savingBancolombia ? 'Guardando…' : 'Guardar configuración')))));
    })(),

    // Reinicio (v7): pantalla neutra que dice POR QUE hay que reiniciar y, si aplica, donde queda la base.
    needsRestart && (function () {
      const m = typeof needsRestart === 'object' ? needsRestart : {};
      const TEXTO = {
        mover: ['La base de datos ya está en su nueva ubicación. La app tiene que reiniciarse para empezar a usarla.', 'Al reiniciar, la app abre la base de datos de esa carpeta.'],
        restaurar: ['Se restauró la copia de seguridad. La app tiene que reiniciarse para cargarla.', null],
        original: ['La base de datos vuelve a su ubicación original. La app tiene que reiniciarse para empezar a usarla.', null],
      };
      const t = TEXTO[m.motivo] || ['La app tiene que reiniciarse para aplicar los cambios.', null];
      return e('div', { className: 'av-reinicio', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'av-reinicio-t' },
        e('div', { className: 'av-reinicio-caja' },
          e('div', { className: 'circ' }, e(Ico, { name: 'refresh', size: 24 })),
          e('h2', { id: 'av-reinicio-t' }, 'Reinicia para terminar'),
          e('p', null, t[0]),
          m.ruta && e('span', { className: 'ruta' }, m.ruta),
          e('div', null, e('button', { type: 'button', className: 'btn-v7', onClick: () => { if (window.electronAPI) window.electronAPI.relaunchApp(); } },
            e(Ico, { name: 'refresh', size: 15 }), 'Reiniciar ahora')),
          t[1] && e('p', { className: 'nota' }, t[1])));
    })(),

    // Novedades de la version (v7): el modal base, sin asa ni check verde gigante.
    changelogDlg && e(Modal, { show: true, onClose: () => setChangelogDlg(null), title: 'Novedades de la versión ' + changelogDlg.version, subtitulo: 'Ya está instalada' },
      e('ul', { className: 'av-novedades' }, changelogDlg.items.map((item, i) => {
        const nv = partirNovedad(item);
        return e('li', { key: i }, e(Ico, { name: 'check', size: 16 }), e('span', null, nv.titulo && e('b', null, nv.titulo), nv.texto));
      })),
      e('div', { className: 'modal-actions' }, e('button', { type: 'button', className: 'btn btn-primary', onClick: () => setChangelogDlg(null) }, 'Entendido'))),

    e(ToastContainer),
    e(ConfirmDialog),

    // New card modal
    e(Modal, { show: showNewCardModal, onClose: () => setShowNewCardModal(false), title: 'Nueva Tarjeta de Credito', large: true },
      e(TarjetaForm, { item: null, onSave: saveNewCard, onCancel: () => setShowNewCardModal(false) })
    )
  );
}
