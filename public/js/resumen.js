// public/js/resumen.js — Vista Resumen de una tarjeta: cards, tablas y todas sus acciones.
//
// El simbolo mas grande del frontend (~1.790 lineas). Se mueve ENTERO y no se parte por dentro:
// sus ~26 funciones internas son closures sobre el estado de React del propio componente, asi
// que extraerlas no seria mover codigo sino redisenarlo.


// ═══════════════════════════════════════════════════════════════════
// CARD VIEW — Resumen per card
// ═══════════════════════════════════════════════════════════════════
function CardResumen({ tarjeta, onDataChange }) {
  const [data, setData] = useState(null);
  const [compras, setCompras] = useState([]);
  const [personas, setPersonas] = useState([]);
  const [resumen, setResumen] = useState(null);
  // Ciclo por defecto = ciclo_sugerido que calcula el backend: el vigente según el corte, salvo
  // que el extracto del ciclo anterior siga pendiente (pago mínimo sin cubrir al 100%), en cuyo
  // caso arranca en ese anterior para que el usuario vea primero lo que debe pagar. Fallback al
  // vigente si el backend no lo envió.
  const [ciclo, setCiclo] = useState(tarjeta.ciclo_sugerido || cicloVigente(tarjeta.dia_corte));
  const [avances, setAvances] = useState([]);
  const [diferidas, setDiferidas] = useState([]);
  const [selectedAvance, setSelectedAvance] = useState(null);
  const [avanceDetail, setAvanceDetail] = useState(null);
  const [selectedDiferida, setSelectedDiferida] = useState(null);
  const [diferidaDetail, setDiferidaDetail] = useState(null);
  const [showMovModal, setShowMovModal] = useState(false);
  const [editCompra, setEditCompra] = useState(null);
  const [showCompraModal, setShowCompraModal] = useState(false);
  const [showAvanceModal, setShowAvanceModal] = useState(false);
  const [editAvance, setEditAvance] = useState(null);
  const [showDiferidaModal, setShowDiferidaModal] = useState(false);
  const [editDiferida, setEditDiferida] = useState(null);
  const [showReprogramarModal, setShowReprogramarModal] = useState(false);
  // Animación del reordenamiento: qué filas acaban de moverse y en qué sentido. Se limpia sola con
  // el timer, cuyo handle vive en un ref para poder cancelarlo si el usuario encadena clics.
  const [filasMovidas, setFilasMovidas] = useState(null);
  const movTimer = useRef(null);
  // Posiciones de las filas ANTES de reordenar, para la técnica FLIP.
  const posPrevias = useRef(null);

  // FLIP (First, Last, Invert, Play): la unica forma de que se vea el RECORRIDO entre las dos
  // posiciones y no un simple desliz al aparecer ya colocada. Se mide donde estaba cada fila
  // (First), se deja que React pinte el orden nuevo (Last), se la devuelve visualmente a su sitio
  // viejo con un transform (Invert) y se suelta con transicion (Play).
  //
  // El transform va sobre las <td> y no sobre el <tr>: en layout de tabla el transform de una fila
  // lo ignoran varios motores, y las celdas se mueven igual de bien.
  function medirFilas() {
    const pos = {};
    document.querySelectorAll('tr[data-cid]').forEach(tr => {
      // Se limpia cualquier transform que siga vivo de un movimiento anterior ANTES de medir: si el
      // usuario encadena clics, getBoundingClientRect devolvería la posición a medio animar y el
      // siguiente salto arrancaría desde un punto falso.
      const celdas = tr.children;
      for (let i = 0; i < celdas.length; i++) { celdas[i].style.transition = ''; celdas[i].style.transform = ''; }
      pos[tr.getAttribute('data-cid')] = tr.getBoundingClientRect().top;
    });
    return pos;
  }
  function flipReordenar(previas) {
    if (!previas) return;
    document.querySelectorAll('tr[data-cid]').forEach(tr => {
      const antes = previas[tr.getAttribute('data-cid')];
      if (antes == null) return;
      const delta = antes - tr.getBoundingClientRect().top;
      if (!delta) return;                       // no se movio: nada que animar
      const celdas = tr.children;
      for (let i = 0; i < celdas.length; i++) {
        const td = celdas[i];
        td.style.transition = 'none';
        td.style.transform = 'translateY(' + delta + 'px)';
      }
      void tr.offsetHeight;                      // reflow: fija el punto de partida
      for (let i = 0; i < celdas.length; i++) {
        const td = celdas[i];
        td.style.transition = 'transform 700ms cubic-bezier(.4,0,.2,1)';
        td.style.transform = '';
      }
      setTimeout(() => {
        for (let i = 0; i < celdas.length; i++) { celdas[i].style.transition = ''; celdas[i].style.transform = ''; }
      }, 760);
    });
  }
  // useLayoutEffect corre con el DOM ya actualizado y ANTES de pintar: es justo el hueco donde el
  // FLIP tiene que invertir la posicion, para que el usuario nunca llegue a ver el salto.
  React.useLayoutEffect(() => {
    if (!posPrevias.current) return;
    flipReordenar(posPrevias.current);
    posPrevias.current = null;
  }, [compras]);
  const [reproDiferida, setReproDiferida] = useState(null);
  // Diferida STANDALONE cuyo plan completo se va a regenerar (via distinta de "Sellar y Renacer").
  const [planDiferida, setPlanDiferida] = useState(null);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [showAbonoModal, setShowAbonoModal] = useState(false);
  const [movType, setMovType] = useState('compra');
  const [showAbonoCapitalModal, setShowAbonoCapitalModal] = useState(false);
  const [abonoCapitalMonto, setAbonoCapitalMonto] = useState('');
  const [abonoCapitalFecha, setAbonoCapitalFecha] = useState(todayISO());
  const [abonoCapitalResult, setAbonoCapitalResult] = useState(null);
  const [abonoCapitalPreview, setAbonoCapitalPreview] = useState(null);
  const [abonoCapitalSaving, setAbonoCapitalSaving] = useState(false);
  const [showBolsilloModal, setShowBolsilloModal] = useState(false);
  const [showFechaPagoModal, setShowFechaPagoModal] = useState(false);
  const [fechaPagoInput, setFechaPagoInput] = useState('');
  const [bolsilloCompra, setBolsilloCompra] = useState(null);
  const [bolsilloMonto, setBolsilloMonto] = useState('');
  // Barra de las tablas del corte: 'todos' (los tres grupos seguidos), 'compras', 'diferidas' o 'avances'.
  const [vistaMov, setVistaMov] = useState('todos');

  useEffect(() => { api('/dashboard?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setData); }, [tarjeta.id, ciclo]);

  // Preview EN VIVO del abono a capital: cuando cambia el monto/fecha con el modal abierto,
  // consulta la distribución (sin aplicar) con un pequeño debounce. La respuesta puede traer
  // .detalle (distribución) o .error (ej. extracto pendiente); ambos se muestran en el form.
  useEffect(() => {
    if (!showAbonoCapitalModal || abonoCapitalResult) return;
    const monto = parseFloat(abonoCapitalMonto);
    if (!monto || monto <= 0) { setAbonoCapitalPreview(null); return; }
    let cancelado = false;
    const t = setTimeout(() => {
      const params = new URLSearchParams({ tarjeta_id: tarjeta.id, monto, fecha: abonoCapitalFecha });
      api('/abono-capital/preview?' + params).then(r => { if (!cancelado) setAbonoCapitalPreview(r); });
    }, 400);
    return () => { cancelado = true; clearTimeout(t); };
  }, [abonoCapitalMonto, abonoCapitalFecha, showAbonoCapitalModal, abonoCapitalResult, tarjeta.id]);

  const loadCompras = useCallback(() => {
    api('/compras?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setCompras);
    api('/compras/resumen?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setResumen);
    api('/personas').then(setPersonas);
  }, [ciclo, tarjeta.id]);
  const loadAvances = useCallback(() => { api('/avances?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setAvances); }, [tarjeta.id, ciclo]);
  const loadDiferidas = useCallback(() => { api('/diferidas?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setDiferidas); }, [tarjeta.id, ciclo]);

  useEffect(() => { loadCompras(); }, [loadCompras]);
  useEffect(() => { loadAvances(); }, [loadAvances]);
  useEffect(() => { loadDiferidas(); }, [loadDiferidas]);
  function refreshAll() { loadCompras(); loadAvances(); loadDiferidas(); api('/dashboard?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then(setData); if (onDataChange) onDataChange(); }

  function saveCompra(compraData) {
    // Split purchase: array de nuevas compras
    if (Array.isArray(compraData)) {
      // Si la edición convierte una compra individual existente en dividida (Recreate & Delete, v7.1.2):
      // las partes nacen PRIMERO heredando el lugar de la original en su día (`hereda_orden_de`: su
      // registro y su orden manual), y solo después se borra la original. Antes se borraba primero y las
      // partes nuevas saltaban al primer lugar del día. Si alguna parte falla, se borran las que sí se
      // crearon y la original queda intacta (no hay duplicados ni compra perdida).
      const replaceId = compraData._replaceItemId;
      Promise.all(compraData.map(d => {
        d.tarjeta_id = tarjeta.id;
        if (replaceId) d.hereda_orden_de = replaceId;
        return api('/compras', { method: 'POST', body: d });
      })).then(async (resultados) => {
        const conError = (resultados || []).find(r => r && r.error);
        if (conError) {
          if (replaceId) await Promise.all((resultados || []).filter(r => r && r.id).map(r => api('/compras/' + r.id, { method: 'DELETE' })));
          refreshAll(); toastErr(conError.error); return;
        }
        if (replaceId) {
          const borrada = await api('/compras/' + replaceId, { method: 'DELETE' });
          if (borrada && borrada.error) { refreshAll(); toastErr(borrada.error); return; }
        }
        setShowCompraModal(false); setShowMovModal(false); refreshAll();
        toast(replaceId ? 'Compra convertida en dividida' : compraData.length + ' compras registradas');
      });
      return;
    }
    // Conversión grupo dividido → 100% personal
    if (compraData._mergePersonal) {
      handleMergePersonal(compraData._grupoId);
      return;
    }
    // Edición de grupo existente
    if (compraData._editGrupo) {
      handleEditGrupo(compraData).then((resultados) => {
        // Surface de errores: si algun PUT/POST fallo (ej. 403 de ciclo cerrado), avisa en vez de
        // mostrar un exito falso (antes el .then corria siempre aunque las ops fallaran).
        const conError = (resultados || []).find(r => r && r.error);
        if (conError) { refreshAll(); toastErr(conError.error); return; }
        setShowCompraModal(false); refreshAll(); toast('Compra dividida actualizada');
      });
      return;
    }
    compraData.tarjeta_id = tarjeta.id;
    // Libertad total de cuotas: la señal estructural viaja en _convertirCuotas / _reprogramarCuotas /
    // _revertirCuotas. Primero el PUT guarda los campos editados; luego el endpoint dedicado hace la
    // transición (transaccional), conservando la fila original — fecha y orden cronológico intactos
    // (prelación de pagos).
    const conv = compraData._convertirCuotas;
    const repro = compraData._reprogramarCuotas;
    const rever = compraData._revertirCuotas;
    delete compraData._convertirCuotas; delete compraData._reprogramarCuotas; delete compraData._revertirCuotas;
    const method = editCompra ? 'PUT' : 'POST';
    const url = editCompra ? '/compras/' + editCompra.id : '/compras';
    api(url, { method, body: compraData }).then(async (resp) => {
      // El backend bloquea (403) crear/editar en ciclos pagados; mostramos el motivo y no cerramos en falso.
      if (resp && resp.error) {
        // ROLLBACK: si el flujo de cuotas ya creó el plan y la compra no entró, esa diferida quedaría
        // HUÉRFANA — sin compra que la referencie, sumando a la deuda y al cupo, y sin forma de
        // borrarla desde la app. El guard de POST /diferidas cubre el caso del mes pagado; esto cubre
        // cualquier otro fallo del POST de la compra.
        if (!editCompra && compraData.diferida_id) {
          await api('/diferidas/' + compraData.diferida_id, { method: 'DELETE' }).catch(() => {});
        }
        toastErr(resp.error); return;
      }
      if (editCompra && (conv || repro || rever)) {
        const accion = conv
          ? api('/compras/' + editCompra.id + '/convertir-a-diferida', { method: 'POST', body: conv })
          : repro
            ? api('/diferidas/' + repro.diferida_id + '/reprogramar', { method: 'POST', body: { num_cuotas: repro.num_cuotas } })
            : api('/compras/' + editCompra.id + '/revertir-diferida', { method: 'POST', body: {} });
        accion.then((rc) => {
          if (rc && rc.error) { toastErr(rc.error); refreshAll(); return; }
          setShowCompraModal(false); setShowMovModal(false); refreshAll();
          toast(conv ? 'Compra convertida a ' + conv.num_cuotas + ' cuotas'
            : repro ? 'Cuotas reprogramadas a ' + repro.num_cuotas
            : 'Compra revertida a 1 cuota');
          // Pasar una compra a cuotas (o al revés) es lo que MÁS mueve el pago mínimo del mes, así que
          // es justo donde el aviso de cifra oficial más hace falta. `resp` es la respuesta del PUT.
          avisarCifraOficial(resp);
        });
        return;
      }
      setShowCompraModal(false); setShowMovModal(false); refreshAll(); toast('Compra guardada');
      avisarCifraOficial(resp);
    });
  }
  // v5.8.0 — Si el mes que se acaba de tocar tiene un pago mínimo tomado del PDF, esa cifra MANDA sobre
  // el cálculo, así que NO refleja el movimiento nuevo: el mínimo se queda quieto en Pagos y en el
  // dashboard y, al sellar el mes, la compra quedaría marcada como pagada sin haberse pagado. La app no
  // descarta esa cifra por su cuenta (conciliarla costó y es más confiable que el estimado): avisa y
  // deja decidir. "Usar el cálculo" borra el override vía el mismo endpoint que lo creó.
  async function avisarCifraOficial(resp) {
    const av = resp && resp.aviso_cifra_oficial;
    if (!av) return;
    const ok = await confirmDialog(
      'El pago mínimo de ' + fmtCicloLabel(av.ciclo) + ' (' + fmtCOP(av.pago_minimo_oficial) + ') viene del extracto del banco, '
      + 'así que no incluye este cambio.\n\nPuedes dejarlo así (si el extracto sigue siendo la cifra correcta) '
      + 'o volver al cálculo de la app, que sí tiene en cuenta lo que acabas de registrar.',
      { title: 'Este mes usa el pago mínimo del extracto', confirmText: 'Usar el cálculo de la app',
        cancelText: 'Dejarlo así', danger: false }
    );
    if (!ok) return;
    const r = await api('/extractos/pago-oficial', { method: 'POST', body: { tarjeta_id: av.tarjeta_id, ciclo: av.ciclo, pago_minimo: null } });
    if (r && r.error) { toastErr(r.error); return; }
    refreshAll();
    toast('El pago mínimo de ' + fmtCicloLabel(av.ciclo) + ' vuelve a calcularse con tus movimientos');
  }
  async function handleMergePersonal(grupoId) {
    // Primera confirmación (no destructiva).
    if (!await confirmDialog(
      'Las partes se juntan en una sola compra 100 % tuya. El dinero apartado (bolsillo) de cada parte se conserva sumado.',
      { title: '¿Convertir en compra personal?', confirmText: 'Convertir a personal', danger: false }
    )) return;
    // Intento sin force.
    let resp = await api('/compras/grupo/' + grupoId + '/merge-personal', { method: 'POST', body: { force: false } });
    // Bloqueo crítico: hay reembolsos reales de terceros → segunda confirmación destructiva.
    if (resp && resp.needsForce) {
      const lista = (resp.detalle || []).map(d => '• ' + d.persona_nombre + ': ' + fmtCOP(d.monto)).join('\n');
      const ok = await confirmDialog(
        'ATENCIÓN: hay dinero que tus terceros ya te reembolsaron registrado en esta compra:\n\n' + lista +
        '\n\nTotal: ' + fmtCOP(resp.total) +
        '\n\nSi continúas, estos abonos se ELIMINARÁN y la compra quedará 100% personal. Esta acción no se puede deshacer.',
        { title: '¿Eliminar los abonos y convertir?', confirmText: 'Eliminar abonos y convertir' }
      );
      if (!ok) return;
      resp = await api('/compras/grupo/' + grupoId + '/merge-personal', { method: 'POST', body: { force: true } });
    }
    if (resp && resp.ok) {
      setShowCompraModal(false); refreshAll(); toast('Compra convertida a 100% personal');
    } else {
      toastErr((resp && resp.error) || 'No se pudo convertir la compra');
    }
  }
  async function handleEditGrupo({ _grupoId, _partesOriginales, fecha, descripcion, valor_usd, tasa_usd, es_internacional, splits, remainder, ciclo: cicloForm, ciclo_manual: cicloManualForm }) {
    // Construir lista completa de nuevas partes: personas asignadas + parte personal
    const nuevasPartes = [
      ...splits.map(sp => ({ persona_id: parseInt(sp.persona_id), valor_cop: Math.round(parseFloat(sp.monto) || 0) })),
      ...(remainder > 0 ? [{ persona_id: null, valor_cop: remainder }] : [])
    ].filter(np => np.valor_cop > 0);
    // Índice de originales por persona_id ('personal' para la parte sin persona)
    const originalesByPersona = {};
    _partesOriginales.forEach(p => { originalesByPersona[p.persona_id != null ? p.persona_id : 'personal'] = p; });
    const intlFlag = es_internacional ? 1 : 0;
    // Ciclo del grupo: todas las partes comparten ciclo/ciclo_manual (se crearon juntas). Se CONSERVA
    // al editar para no perder un ciclo fijado a mano (ej. spillover / canje retrasado): sin esto el
    // backend recalcularia el ciclo desde la nueva fecha y, si ese ciclo natural ya cerro, cada PUT
    // fallaria con 403 y la edicion no se aplicaria. Para partes NUEVAS se usa el ciclo del grupo.
    // Si el form trae un ciclo fijado a mano, MANDA sobre el original y se aplica a todas las
    // partes (una compra dividida vive entera en un solo ciclo). Sin él, se conserva el que ya
    // tenían, que es lo que evita el 403 al reeditar una compra de un mes ya cerrado.
    const grupoCiclo = cicloForm || (_partesOriginales[0] ? _partesOriginales[0].ciclo : undefined);
    const grupoCicloManual = cicloForm ? (cicloManualForm ? 1 : 0)
      : (_partesOriginales[0] ? (_partesOriginales[0].ciclo_manual || 0) : 0);
    const ops = [];
    const idsVisitados = new Set();
    for (const np of nuevasPartes) {
      const key = np.persona_id != null ? np.persona_id : 'personal';
      const orig = originalesByPersona[key];
      if (orig) {
        idsVisitados.add(orig.id);
        ops.push(api('/compras/' + orig.id, { method: 'PUT', body: {
          tarjeta_id: tarjeta.id, fecha, descripcion,
          valor_cop: np.valor_cop,
          valor_usd: valor_usd || null, tasa_usd: tasa_usd || null,
          persona_id: orig.persona_id, estado: orig.estado, notas: orig.notas,
          es_internacional: intlFlag,
          ciclo: grupoCiclo, ciclo_manual: grupoCicloManual
        }}));
      } else {
        // Nueva persona agregada al grupo
        ops.push(api('/compras', { method: 'POST', body: {
          tarjeta_id: tarjeta.id, fecha, descripcion,
          valor_cop: np.valor_cop,
          valor_usd: valor_usd || null, tasa_usd: tasa_usd || null,
          persona_id: np.persona_id, estado: 'pendiente', grupo_id: _grupoId,
          es_internacional: intlFlag,
          ciclo: grupoCiclo, ciclo_manual: grupoCicloManual
        }}));
      }
    }
    // Eliminar partes que ya no están
    for (const p of _partesOriginales) {
      if (!idsVisitados.has(p.id)) ops.push(api('/compras/' + p.id, { method: 'DELETE' }));
    }
    return Promise.all(ops);
  }
  function editGrupo(grupoItem) {
    // Todas las partes de un grupo comparten el mismo flag es_internacional
    // (se asigna a partir del checkbox del form). Tomamos el de la primera parte.
    const esInternacionalGrupo = grupoItem.partes.length > 0 && !!grupoItem.partes[0].es_internacional;
    setEditCompra({
      _isGrupo: true,
      _grupoId: grupoItem.grupo_id,
      _partes: grupoItem.partes,
      fecha: grupoItem.fecha,
      descripcion: grupoItem.descripcion,
      valor_usd: grupoItem.valor_usd || null,
      tasa_usd: grupoItem.tasa_usd || null,
      valor_cop: grupoItem.partes.reduce((s, p) => s + p.valor_cop, 0),
      esDiferida: grupoItem.esDiferida,
      es_internacional: esInternacionalGrupo ? 1 : 0,
      // Las partes de un grupo comparten ciclo (se crearon juntas). Se expone el de la primera
      // para que el campo "Ciclo (avanzado)" pueda mostrarlo y editarlo, igual que en una compra
      // simple: una compra dividida hecha el dia del corte tambien se va al ciclo siguiente.
      ciclo: grupoItem.partes.length ? grupoItem.partes[0].ciclo : undefined,
      ciclo_manual: grupoItem.partes.length ? (grupoItem.partes[0].ciclo_manual || 0) : 0,
    });
    setShowCompraModal(true);
  }
  async function removeGrupo(partes) {
    if (!await confirmDialog('Se eliminan sus ' + partes.length + (partes.length === 1 ? ' parte' : ' partes') + ' y deja de sumar en el extracto. No se puede deshacer.',
      { title: '¿Eliminar la compra dividida?', confirmText: 'Eliminar compra', resumen: partes.length ? { nombre: partes[0].descripcion, detalle: DS.fechaCorta(partes[0].fecha) + ' · ' + partes.length + (partes.length === 1 ? ' parte' : ' partes'), valor: fmtCOP(partes.reduce((t, x) => t + (Number(x.valor_cop) || 0), 0)) } : null })) return;
    await Promise.all(partes.map(p => api('/compras/' + p.id, { method: 'DELETE' })));
    refreshAll();
    toast('Compra eliminada');
  }
  function openBolsilloModal(compra) {
    // El bolsillo de una compra de tercero es su reembolso (la deuda se calcula como valor - bolsillo).
    // Su edición es EXCLUSIVA de la pestaña Terceros para no corromper esa contabilidad desde las
    // vistas generales (Resumen / Tarjeta).
    if (compra && compra.persona_id) {
      infoDialog('En una compra de otra persona, lo apartado es lo que te ha devuelto. Gestiónalo desde la pestaña Terceros.', 'Este abono se gestiona en Terceros');
      return;
    }
    const mb = compra.monto_bolsillo || 0;
    const target = compra._bolsilloTarget || ((compra.valor_cop || 0) - (compra.monto_reversado || 0));
    const isPartial = mb > 0 && mb < target;
    setBolsilloCompra(compra);
    setBolsilloMonto(isPartial ? '' : String(mb || ''));
    setShowBolsilloModal(true);
  }
  function openBolsilloAvanceModal(av, opts) {
    opts = opts || {};
    // Per-cuota: el bolsillo se identifica por cuota_num del ciclo navegado.
    // El target (meta) es la cuota proyectada de ESE mes específico.
    const cuotaNum = opts.cuota_num != null ? opts.cuota_num : 1;
    const target = opts.target != null ? opts.target : (av.cuotaCorte || 0);
    const mb = (av.bolsillo_por_cuota && av.bolsillo_por_cuota[cuotaNum]) || 0;
    const isPartial = mb > 0 && mb < target;
    setBolsilloCompra({
      _isAvance: true,
      id: av.id,
      descripcion: av.etiqueta,
      estado: 'avance',
      valor_cop: target,
      cuotaCorte: target,
      monto_bolsillo: mb,
      cuota_num: cuotaNum,
      cuotas_total: av.plazo
    });
    setBolsilloMonto(isPartial ? '' : String(mb || ''));
    setShowBolsilloModal(true);
  }
  function openBolsilloDiferidaModal(d) {
    // Defensa: una diferida de tercero gestiona su bolsillo (reembolso) en la pestaña Terceros.
    if (d && (d.es_de_tercero || d.persona_id)) {
      infoDialog('En una compra de otra persona, lo apartado es lo que te ha devuelto. Gestiónalo desde la pestaña Terceros.', 'Este abono se gestiona en Terceros');
      return;
    }
    const mb = d.monto_bolsillo || 0;
    const target = d.cuotaCorte || 0;
    const isPartial = mb > 0 && mb < target;
    setBolsilloCompra({
      _isDiferida: true,
      id: d.id,
      descripcion: d.etiqueta + (d.es_de_tercero ? ' (' + d.persona_nombre + ')' : ''),
      estado: 'diferida',
      valor_cop: target,
      cuotaCorte: target,
      monto_bolsillo: mb
    });
    setBolsilloMonto(isPartial ? '' : String(mb || ''));
    setShowBolsilloModal(true);
  }
  function saveBolsillo() {
    if (!bolsilloCompra) return;
    const _mb = bolsilloCompra.monto_bolsillo || 0;
    const _isAv = !!bolsilloCompra._isAvance;
    const _isDif = bolsilloCompra.estado === 'diferida' || !!bolsilloCompra._isDiferida;
    const _target = bolsilloCompra._bolsilloTarget || ((_isAv || _isDif) ? (bolsilloCompra.cuotaCorte || bolsilloCompra.valor_cop) : ((bolsilloCompra.valor_cop || 0) - (bolsilloCompra.monto_reversado || 0)));
    const _isAgregar = (_isAv || _isDif) && _mb > 0 && _mb < _target;
    let monto;
    if (_isAgregar) {
      const adicional = parseFloat(bolsilloMonto) || 0;
      monto = _mb + adicional;
    } else {
      monto = parseFloat(bolsilloMonto) || 0;
    }
    if (monto < 0) return;
    const url = bolsilloCompra._isAvance
      ? '/avances/' + bolsilloCompra.id + '/bolsillo'
      : bolsilloCompra._isDiferida
        ? '/diferidas/' + bolsilloCompra.id + '/bolsillo'
        : '/compras/' + bolsilloCompra.id + '/bolsillo';
    // Detectar moneda: USD si la compra solo tiene valor_usd > 0.
    const esUsdSave = !!(bolsilloCompra.valor_usd && bolsilloCompra.valor_usd > 0 && !bolsilloCompra.valor_cop);
    const body = { monto_bolsillo: monto, moneda: esUsdSave ? 'USD' : 'COP' };
    // Per-cuota: enviar cuota_num para diferidas y avances (compras 1-cuota usan global)
    if (bolsilloCompra.cuota_num && (_isDif || _isAv)) body.cuota_num = bolsilloCompra.cuota_num;
    api(url, { method: 'PUT', body })
      .then((resp) => {
        setShowBolsilloModal(false); refreshAll();
        if (resp && resp.capped) {
          const topeFmt = resp.moneda === 'USD'
            ? 'USD $' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(resp.tope)
            : fmtCOP(resp.tope);
          toast('Se apartó el máximo de la compra: ' + topeFmt);
        } else {
          toast('Bolsillo actualizado');
        }
      });
  }
  async function removeCompra(id) {
    const c = compras.find(x => x.id === id);
    if (!await confirmDialog('Se quita de su ciclo y deja de sumar en el extracto. No se puede deshacer.',
      { title: '¿Eliminar esta compra?', confirmText: 'Eliminar compra', resumen: c ? { nombre: c.descripcion, detalle: DS.fechaCorta(c.fecha) + (c.persona_nombre ? ' · ' + c.persona_nombre : ''), valor: fmtCOP(c.valor_cop) } : null })) return;
    api('/compras/' + id, { method: 'DELETE' }).then(() => { refreshAll(); toast('Compra eliminada'); });
  }
  // Reverso: el banco devolvió TODA la compra o PARTE de ella (v7.1.0). El cargo sigue en su mes (el
  // banco lo factura) y lo devuelto es un crédito que rebaja el mes anterior si sigue abierto, o el de la
  // compra si no. En una compra de un tercero, su deuda baja en lo devuelto; si ya te había reembolsado
  // de más, el excedente queda como saldo a favor suyo. Confirmación con modal propio, nunca window.confirm.
  async function reverseCompra(c) {
    const valor = Math.round(c.valor_cop || 0);
    const reembolso = c.persona_id ? Math.round(c.monto_bolsillo || 0) : 0;
    const quien = c.persona_nombre || 'El tercero';
    const nota = (m) => {
      if (!(m > 0) || m > valor) return null;
      const parcial = m < valor;
      let t = parcial ? 'Reverso parcial: quedan ' + fmtCOP(valor - m) + ' de la compra.' : 'Reverso total.';
      if (c.persona_id) {
        const debe = Math.max(0, valor - m);
        t += reembolso > debe ? ' ' + quien + ' ya te devolvió ' + fmtCOP(reembolso) + ': quedan ' + fmtCOP(reembolso - debe) + ' a favor suyo.'
          : debe > reembolso ? ' ' + quien + ' te seguirá debiendo ' + fmtCOP(debe - reembolso) + '.' : '';
      }
      return t;
    };
    const resp = await confirmDialog('El cargo sigue en su mes, porque el banco lo factura igual. Lo que devolvió rebaja el pago del mes anterior si aún no lo has pagado; si ya lo pagaste, rebaja el de la compra.',
      { title: '¿Reversar esta compra?', confirmText: 'Reversar compra', danger: false,
        resumen: { nombre: c.descripcion, detalle: DS.fechaCorta(c.fecha) + (c.persona_nombre ? ' · ' + c.persona_nombre : ''), valor: fmtCOP(valor) },
        campo: { etiqueta: '¿Cuánto devolvió el banco?', valor: valor, max: valor, nota } });
    if (!resp) return;
    const monto = Math.round(resp.valor || valor);
    api('/compras/' + c.id + '/reversar', { method: 'POST', body: { monto } }).then((r) => {
      if (r && r.error) { toastErr(r.error); return; }
      refreshAll();
      const que = r.total ? 'Compra reversada' : 'Reverso parcial de ' + fmtCOP(r.monto_reversado) + ' registrado';
      toast(que + (r.credito_creado ? ' · saldo a favor de ' + fmtCOP(r.monto_favor) : r.debe_tercero > 0 ? ' · ' + quien + ' sigue debiendo ' + fmtCOP(r.debe_tercero) : ''));
    });
  }
  // Orden manual dentro del día (v6.0.0). El backend materializa el orden del día y hace el swap;
  // aquí solo se refresca. El 409 del borde trae su propio mensaje y se muestra tal cual.
  function moverCompra(c, direccion) {
    // `body` va como OBJETO: api() ya hace el JSON.stringify. Pasarlo stringificado lo envuelve dos
    // veces y el backend recibe una cadena, con lo que req.body.direccion queda undefined -> 400.
    api('/compras/' + c.id + '/mover', { method: 'POST', body: { direccion } }).then((r) => {
      if (r && r.error) { toastErr(r.error); return; }
      // Se ESPERA a tener las compras ya reordenadas antes de marcar la animación. Marcarla antes
      // (que es lo que se hacía) la arrancaba en la posición VIEJA: para cuando llegaban los datos
      // y la fila saltaba de sitio, la animación ya se había consumido y solo se veía el salto seco.
      // Ambos setState caen en el mismo tick, así que React pinta UNA vez: la fila ya en su sitio
      // nuevo y con la clase puesta.
      return api('/compras?tarjeta_id=' + tarjeta.id + '&ciclo=' + ciclo).then((nuevas) => {
        // FIRST: se fotografían las posiciones ANTES de que React repinte con el orden nuevo. El
        // useLayoutEffect de arriba las recoge y hace el resto del FLIP.
        posPrevias.current = medirFilas();
        setCompras(nuevas);
        setFilasMovidas({ dir: direccion, movidas: r.movida_ids || [c.id], cedieron: r.desplazada_ids || [], tick: Date.now() });
        if (movTimer.current) clearTimeout(movTimer.current);
        // Por encima de los 780ms que dura la animación: si el estado se limpiara antes, la clase
        // desaparecería a media transición y la fila daría un tirón justo al final.
        movTimer.current = setTimeout(() => setFilasMovidas(null), 1000);
        refreshAll();   // el resto de la vista (dashboard, diferidas) puede ir después
      });
    }).catch((err) => {
      // Sin este catch el clic era MUDO: ante un 400 la respuesta no es JSON, res.json() lanza y la
      // promesa se rechaza en silencio — ni toast ni rastro. Un boton que no hace nada y tampoco
      // dice por que es peor que uno que falla en voz alta.
      // api() ya avisa de los fallos de escritura y marca el error; este mensaje es MAS concreto,
      // asi que se muestra solo cuando el aviso generico no salio (o el error viene de otro sitio).
      if (!err || !err.__avisado) toastErr('No se pudo mover la compra: ' + (err && err.message ? err.message : 'error de conexión'));
    });
  }
  function saveAvance(data) {
    data.tarjeta_id = tarjeta.id; data.dia_corte = tarjeta.dia_corte;
    const method = editAvance ? 'PUT' : 'POST';
    const url = editAvance ? '/avances/' + editAvance.id : '/avances';
    api(url, { method, body: data }).then(() => { setShowAvanceModal(false); setShowMovModal(false); refreshAll(); if (selectedAvance) loadAvanceDetail(selectedAvance); toast('Avance guardado'); });
  }
  async function removeAvance(id) {
    if (!await confirmDialog('Se eliminan también todos sus abonos. No se puede deshacer.', { title: '¿Eliminar este avance?', confirmText: 'Eliminar avance' })) return;
    api('/avances/' + id, { method: 'DELETE' }).then(() => { refreshAll(); setSelectedAvance(null); setAvanceDetail(null); toast('Avance eliminado'); });
  }
  function saveDiferida(data) {
    data.tarjeta_id = tarjeta.id;
    const method = editDiferida ? 'PUT' : 'POST';
    const url = editDiferida ? '/diferidas/' + editDiferida.id : '/diferidas';
    api(url, { method, body: data }).then(() => { setShowDiferidaModal(false); setShowMovModal(false); refreshAll(); if (selectedDiferida) loadDiferidaDetail(selectedDiferida); toast('Diferida guardada'); });
  }
  async function removeDiferida(id) {
    if (!await confirmDialog('Se elimina con todo su plan de cuotas. No se puede deshacer.', { title: '¿Eliminar esta compra a cuotas?', confirmText: 'Eliminar' })) return;
    api('/diferidas/' + id, { method: 'DELETE' }).then(() => { refreshAll(); setSelectedDiferida(null); setDiferidaDetail(null); toast('Diferida eliminada'); });
  }
  // Elegibilidad de "Reprogramar saldo". UN SOLO punto para la FILA y para el DETALLE: si cada
  // superficie repitiera la cadena de ternarios, bastaria anadir un guard en una para que la otra
  // ofreciera un boton que el backend rechaza. No se bloquea por tercero_con_reembolso: el motor
  // preserva su libro (cada sellada conserva su reembolso + interes_sellado).
  function motivoNoReprogramable(d) {
    if (!d) return 'Sin datos de la diferida';
    // La regla del BANCO va primero y la resuelve el backend (bloqueo_banco). RappiCard no acepta
    // tocar cuotas de un extracto cerrado, asi que ahi no hay via alguna: ni el plan completo ni el
    // saldo. Mostrar el motivo real evita que parezca una limitacion de la app.
    if (d.bloqueo_banco) return d.bloqueo_banco;
    // Sin compra vinculada (STANDALONE) ya NO es un bloqueo: se reprograma por la via del plan
    // completo, que es la correcta cuando el banco aun no ha facturado nada. Lo decide planEsUniforme.
    if (!d.compra_id) return null;
    if (d.grupo_id) return 'Compra dividida: reprograma cada parte por separado';
    if (d.es_usd_pura) return 'Compra solo en dólares (no soportado)';
    if (d.tiene_abono_parcial) return 'Tiene un abono parcial registrado';
    // v7.1.0: el endpoint rechaza reprogramar el saldo de un plan con abonos a capital (el banco ya lo acortó).
    if (d.tiene_abono_capital) return 'Tiene abonos a capital registrados: el saldo no se puede reprogramar';
    return null;
  }
  // Una diferida SIN compra vinculada no puede pasar por "Sellar y Renacer" (ese endpoint opera
  // sobre la compra). Su camino es POST /diferidas/:id/reprogramar, que regenera el plan desde el
  // origen: correcto justo cuando no hay ninguna cuota facturada, que es el unico caso en que el
  // banco lo permite. Por eso las dos vias no compiten, se reparten el terreno.
  function planEsUniforme(d) { return !!d && !d.compra_id; }
  // El modal necesita `amortizacion` para calcular k y el saldo, y el LISTADO no la trae (seria una
  // tabla completa por cada diferida). Por eso la fila pide el detalle al abrir, en vez de exponer
  // la amortizacion en el listado: el modal siempre trabaja con datos frescos del backend.
  function abrirReprogramar(id) {
    api('/diferidas/' + id).then(dd => {
      if (!dd || dd.error) { toastErr((dd && dd.error) || 'No se pudo cargar el plan de cuotas.'); return; }
      const motivo = motivoNoReprogramable(dd);
      if (motivo) { toastErr(motivo); return; }
      // Dos destinos segun haya compra o no: plan completo (standalone) vs sellar y renacer.
      if (planEsUniforme(dd)) { setPlanDiferida(dd); setShowPlanModal(true); return; }
      setReproDiferida(dd); setShowReprogramarModal(true);
    }).catch(() => toastErr('No se pudo cargar el plan de cuotas.'));
  }
  // Plan COMPLETO de una diferida sin compra (regenera desde el origen). No sella nada porque no hay
  // nada facturado: el backend lo rechaza en cuanto alguna cuota cayo en un ciclo pagado, y el
  // candado del banco lo corta antes si el extracto ya cerro.
  function savePlanUniforme(data) {
    const did = planDiferida && planDiferida.id;
    if (!did) { toastErr('No se pudo identificar el plan de cuotas.'); return; }
    api('/diferidas/' + did + '/reprogramar', { method: 'POST', body: data }).then(r => {
      if (r && r.error) { toastErr(r.error); return; }
      setShowPlanModal(false); setPlanDiferida(null);
      setSelectedDiferida(null); setDiferidaDetail(null);
      refreshAll();
      toast('Plan de cuotas actualizado a ' + r.num_cuotas + (Number(r.num_cuotas) === 1 ? ' cuota' : ' cuotas'));
    }).catch(() => toastErr('No se pudo actualizar el plan de cuotas.'));
  }
  // Reprogramacion RETROACTIVA de saldo (Sellar y Renacer): opera sobre la COMPRA vinculada.
  function saveReprograma(data) {
    const cid = reproDiferida && reproDiferida.compra_id;
    if (!cid) { toastErr('Esta diferida no tiene una compra vinculada para reprogramar.'); return; }
    api('/compras/' + cid + '/reprogramar-saldo', { method: 'POST', body: data }).then(r => {
      if (r && r.error) { toastErr(r.error); return; }
      setShowReprogramarModal(false); setReproDiferida(null);
      setSelectedDiferida(null); setDiferidaDetail(null);
      refreshAll();
      let msg = 'Saldo reprogramado: ' + r.k + ' cuota(s) sellada(s), saldo a ' + r.remanente + ' cuota(s).';
      if (r.bolsillo_liberado > 0) msg += ' Se liberaron ' + fmtCOP(r.bolsillo_liberado) + ' del bolsillo.';
      // Prepago de cuotas futuras de un TERCERO: no se inyecta al bolsillo del saldo renacido (queda en
      // $0) — nace como crédito a su favor para que el usuario lo aplique donde decida. Hay que AVISARLO
      // o el crédito se crea en silencio (las dos ramas son excluyentes: en un tercero bolsillo_liberado
      // es siempre 0, así que sin esto nunca se informaba).
      if (r.saldo_favor_creado > 0) msg += ' Su prepago de cuotas futuras (' + fmtCOP(r.saldo_favor_creado) + ') pasó a saldo a favor del responsable: aplícalo desde "Dinero a favor" en Terceros.';
      toast(msg);
    });
  }
  function loadAvanceDetail(id) {
    if (selectedAvance === id) { setSelectedAvance(null); setAvanceDetail(null); return; }
    setSelectedAvance(id); api('/avances/' + id).then(setAvanceDetail);
  }
  function loadDiferidaDetail(id) {
    if (selectedDiferida === id) { setSelectedDiferida(null); setDiferidaDetail(null); return; }
    setSelectedDiferida(id); api('/diferidas/' + id).then(setDiferidaDetail);
  }
  function saveAbono(data) {
    api('/avances/' + selectedAvance + '/abonos', { method: 'POST', body: data }).then(() => { setShowAbonoModal(false); loadAvanceDetail(selectedAvance); refreshAll(); toast('Abono registrado'); });
  }
  async function removeAbono(id) {
    if (!await confirmDialog('El avance vuelve a deber ese monto.', { title: '¿Eliminar este abono?', confirmText: 'Eliminar abono' })) return;
    api('/abonos/' + id, { method: 'DELETE' }).then(() => { loadAvanceDetail(selectedAvance); refreshAll(); toast('Abono eliminado'); });
  }

  async function submitAbonoCapital() {
    setAbonoCapitalSaving(true);
    const result = await api('/abono-capital', { method: 'POST', body: { tarjeta_id: tarjeta.id, monto: parseFloat(abonoCapitalMonto), fecha: abonoCapitalFecha } });
    setAbonoCapitalSaving(false);
    if (result.error) { infoDialog(result.error, 'No se puede abonar'); return; }
    setAbonoCapitalPreview(null);
    setAbonoCapitalResult(result);
    refreshAll();
    toast(result.bolsilloLiberado > 0 ? ('Abono a capital aplicado. Se liberaron ' + fmtCOP(result.bolsilloLiberado) + ' del bolsillo') : 'Abono a capital aplicado');
  }
  function closeAbonoCapital() { setShowAbonoCapitalModal(false); setAbonoCapitalResult(null); setAbonoCapitalPreview(null); setAbonoCapitalMonto(''); }

  if (!data) return e('div', { className: 'loading' }, 'Cargando...');

  // Para tarjetas duales, deudaTotalEnCop incluye la deuda USD convertida a COP via TRM.
  // Para no-duales es igual a deudaTotal. Así el % de cupo refleja realmente cuánto ocupa
  // la deuda total (en moneda local equivalente) sobre el cupo de la tarjeta.
  const deudaParaCupo = data.deudaTotalEnCop != null ? data.deudaTotalEnCop : data.deudaTotal;
  // Cupo disponible = cupo total - deuda (en COP equivalente). Puede ser negativo si la
  // deuda supera el cupo (sobrecupo), caso que se muestra aparte en rojo.
  const cupoDisponible = (tarjeta.cupo_total || 0) - deudaParaCupo;
  const hoy = todayISO();
  // Ciclo VISUALIZADO ya pagado. Mismo criterio que cicloPagadoC/cicloPagadoDif mas abajo; se declara
  // aqui porque purchaseRows lo necesita para decidir si una cuota sellada es historial o deuda viva.
  const cicloEstaPagado = !!(data.extractoCiclo && data.extractoCiclo.estado === 'pagado');

  const esSellada = c => !!(c.notas && c.notas.indexOf('sellada por reprogramacion') !== -1);

  // Group split compras by grupo_id, singles stay individual
  const purchaseRows = (() => {
    const grupos = {};
    const singles = [];
    compras.forEach(c => {
      // (a) La compra RENACIDA (diferida HIJA) nunca va aqui: no es una compra real, es el saldo vivo
      // del plan, y se gestiona desde Diferidas.
      if (c.sin_gracia_cuota1) return;
      // (b) Las cuotas SELLADAS de un ciclo YA PAGADO son historial cerrado: basta la fila read-only de
      // Diferidas. Si el ciclo sigue abierto o impago son DEUDA VIVA y hay que poder verlas al cuadrar el mes.
      if (esSellada(c) && cicloEstaPagado) return;
      // (c) Regla de negocio: una compra diferida sale en Compras SOLO en el ciclo en que se hizo. Las
      // diferidas normales lo cumplen solas (tienen un unico ciclo); una sellada, en cambio, es una fila por
      // cuota con el ciclo de ESA cuota, asi que de la segunda en adelante vive unicamente en Diferidas, que
      // tambien le permite apartar bolsillo mientras siga impaga.
      if (esSellada(c) && cicloDeFecha(tarjeta, c.fecha) !== c.ciclo) return;
      if (c.grupo_id) {
        if (!grupos[c.grupo_id]) grupos[c.grupo_id] = [];
        grupos[c.grupo_id].push(c);
      } else {
        singles.push({ tipo: 'single', data: c });
      }
    });
    const result = [...singles];
    Object.entries(grupos).forEach(([gid, items]) => {
      const esDiferida = items[0].estado === 'diferida' && items[0].cuotaCorte !== undefined;
      const total = esDiferida
        ? items.reduce((s, c) => s + (c.cuotaCorte || 0), 0)
        : items.reduce((s, c) => s + c.valor_cop, 0);
      result.push({
        tipo: 'grupo',
        grupo_id: gid,
        fecha: items[0].fecha,
        descripcion: items[0].descripcion,
        nota_personal: items[0].nota_personal || null,
        estado: items[0].estado,
        valor_usd: items[0].valor_usd,
        tasa_usd: items[0].tasa_usd,
        esDiferida,
        cuota_num: esDiferida ? items[0].cuota_num : null,
        cuotas_total: esDiferida ? items[0].cuotas_total : null,
        total,
        // id de orden del grupo = el menor id de sus partes (nacimiento de la compra dividida) —
        // desempate determinista FINAL ante misma fecha + misma última edición.
        _ordenId: Math.min(...items.map(c => c.id)),
        // Orden manual del grupo: todas sus partes comparten valor, así la dividida se mueve entera.
        _ordenDia: items.reduce((m, c) => (c.orden_dia != null && (m == null || c.orden_dia < m) ? c.orden_dia : m), null),
        // Registro del grupo = el created_at de su parte MÁS VIEJA (su nacimiento): agregar una persona
        // o editar una parte no lo mueve. Desempate ante misma fecha y sin orden manual (v7.1.2).
        _ordenTs: items.reduce((m, c) => { const t = c.created_at || ''; return m == null || t < m ? t : m; }, null) || '',
        partes: items.sort((a, b) => (a.persona_id ? 1 : 0) - (b.persona_id ? 1 : 0))
      });
    });
    // Orden de la tabla (mismo criterio que el ORDER BY del backend y que POST /compras/:id/mover):
    // 1) fecha DESC; 2) orden manual del día (flechas); 3) REGISTRO (created_at) DESC → la más nueva
    // arriba, y editar una compra NO la mueve (v7.1.2; antes saltaba al primer lugar de su día);
    // 4) id DESC como desempate determinista final. Para grupos: el created_at de su parte más vieja
    // (_ordenTs) y el menor id (_ordenId). Sin desempate, el sort estable dejaba todos los singles antes
    // que todos los grupos (una dividida nueva caía bajo un single más viejo).
    result.sort((a, b) => {
      const fa = a.tipo === 'grupo' ? a.fecha : a.data.fecha;
      const fb = b.tipo === 'grupo' ? b.fecha : b.data.fecha;
      const byFecha = fb.localeCompare(fa);
      if (byFecha !== 0) return byFecha;
      // ORDEN MANUAL (v6.0.0): si el usuario fijó el orden de ese día con las flechas, MANDA sobre
      // el orden de registro. Sin número = 0 = ARRIBA: llegó después de ordenar el día (v7.1.3).
      // Espejo exacto del ORDER BY del backend.
      const oa = (a.tipo === 'grupo' ? a._ordenDia : a.data.orden_dia);
      const ob = (b.tipo === 'grupo' ? b._ordenDia : b.data.orden_dia);
      const byOrden = (oa == null ? 0 : oa) - (ob == null ? 0 : ob);
      if (byOrden !== 0) return byOrden;
      const ta = a.tipo === 'grupo' ? a._ordenTs : (a.data.created_at || '');
      const tb = b.tipo === 'grupo' ? b._ordenTs : (b.data.created_at || '');
      const byTs = String(tb).localeCompare(String(ta));
      if (byTs !== 0) return byTs;
      const ia = a.tipo === 'grupo' ? a._ordenId : a.data.id;
      const ib = b.tipo === 'grupo' ? b._ordenId : b.data.id;
      return ib - ia;
    });
    // Bordes del día: con ellos las flechas se deshabilitan ANTES del clic y el aviso se lee en el
    // tooltip, en vez de descubrirlo al chocar contra el 409.
    result.forEach((r, i) => {
      const f = r.tipo === 'grupo' ? r.fecha : r.data.fecha;
      const fPrev = i > 0 ? (result[i - 1].tipo === 'grupo' ? result[i - 1].fecha : result[i - 1].data.fecha) : null;
      const fNext = i < result.length - 1 ? (result[i + 1].tipo === 'grupo' ? result[i + 1].fecha : result[i + 1].data.fecha) : null;
      r._primeroDia = fPrev !== f;
      r._ultimoDia = fNext !== f;
    });
    return result;
  })();

  // ─── Panel superior (v7) ─── Diseño aprobado en docs/prototipos/resumen_tarjeta_prototype.html.
  const { pct, capital, mesLargo, fechaCorta, iniciales, nivelUso, segmento } = DS;
  const chip = (k, icon, texto) => e('span', { className: 'ds-chip ds-chip-' + k }, e(Ico, { name: icon, size: 14, color: k === 'neutral' ? 'currentColor' : 'var(--' + k + ')' }), texto);
  const cabeza = (titulo, aside) => e('div', { className: 'ds-panel-head' }, e('h3', { className: 'ds-panel-title' }, titulo), aside || null);
  const nota = t => e('span', { className: 'ds-panel-aside' }, t);
  const filas = items => e('div', { className: 'ds-rows' }, items.map(f => e('div', { key: f.k, className: 'ds-row' + (f.total ? ' total' : '') },
    e('span', { className: 'k' }, f.color && e('span', { className: 'ds-dot', style: { background: f.color } }), e('span', { className: 'n' }, f.k)),
    e('span', { className: 'v ds-num' + (f.menos ? ' menos' : '') }, f.v))));
  const medidor = (porc, izq, der) => e('div', { className: 'res-meter' },
    e('div', { className: 'dash-meter-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(porc), style: { background: 'color-mix(in srgb, var(--good) 16%, transparent)' } },
      e('div', { className: 'dash-meter-fill', style: { width: Math.min(100, Math.max(0, porc)) + '%', background: 'var(--good)' } })),
    e('div', { className: 'dash-meter-lbl' }, e('span', null, izq), der && e('span', { className: 'ds-num' }, der)));
  const pillUsd = v => e('span', { className: 'ds-usd-pill ds-num' }, '+ ' + fmtUsd(v));
  const fechaLarga = iso => {
    const d = new Date(iso + 'T00:00:00');
    return capital(d.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })) + (iso.slice(0, 4) !== hoy.slice(0, 4) ? ' de ' + iso.slice(0, 4) : '');
  };

  // Deuda total y cupo (antes dos cards). `Compras` es lo que queda de la deuda al apartar avances y
  // diferidas, igual que en el Dashboard: la leyenda reparte exactamente la cifra grande.
  function panelDeuda() {
    const cupo = tarjeta.cupo_total || 0;
    const conCupo = cupo > 0;
    const sobrecupo = conCupo && cupoDisponible < 0;
    const usado = conCupo ? deudaParaCupo / cupo * 100 : 0;
    const nivel = nivelUso(usado, sobrecupo);
    const avances = data.deudaAvances || 0, diferidas = data.deudaDiferidas || 0;
    // Tarjeta dual: la parte en dólares ocupa cupo, convertida a la TRM de referencia.
    const enDolares = Math.max(0, deudaParaCupo - data.deudaTotal);
    const hayUsd = !!(data.dualExtracto && data.deudaUsd > 0);
    const partes = [
      { nombre: 'Compras', valor: Math.max(0, data.deudaTotal - avances - diferidas), color: 'var(--s-compras)' },
      { nombre: 'Diferidas', valor: diferidas, color: 'var(--s-diferidas)' },
      { nombre: 'Avances', valor: avances, color: 'var(--s-avances)' }
    ];
    if (enDolares > 0) partes.push({ nombre: 'En dólares', valor: enDolares, color: 'var(--text-3)' });
    if (conCupo && cupoDisponible > 0) partes.push({ nombre: 'Disponible', valor: cupoDisponible, color: 'var(--line-strong)', track: true });
    partes.forEach(x => { x.texto = fmtCOP(x.valor); });
    const base = conCupo ? Math.max(cupo, deudaParaCupo) : Math.max(deudaParaCupo, 1);
    const sobre = conCupo ? ' del cupo' : ' de la deuda';
    const segs = partes.filter(x => x.valor > 0);
    const fig = fmtCOP(data.deudaTotal);
    return e('div', { className: 'ds-panel dash-hero' },
      e('div', { className: 'ds-panel-head' },
        e('h2', { className: 'ds-panel-title' }, 'Deuda total'),
        conCupo && chip(nivel.k, nivel.icon, pct(usado) + ' del cupo · ' + nivel.label)),
      e('div', { className: 'dash-hero-figure' }, fig.charAt(0) === '-' && '-', e('span', { className: 'cur' }, '$'), fig.replace(/^-?\$/, ''), hayUsd && pillUsd(data.deudaUsd)),
      e('div', { className: 'dash-hero-meta' },
        e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, sobrecupo ? 'Sobrecupo' : 'Disponible'), e('span', { className: 'v ds-num' }, conCupo ? fmtCOP(Math.abs(cupoDisponible)) : '—')),
        e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Cupo'), e('span', { className: 'v ds-num' }, conCupo ? fmtCOP(cupo) : 'Sin configurar')),
        hayUsd && e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Compras en dólares'), e('span', { className: 'v ds-num' }, fmtUsd(data.comprasTotalPendientesUsd || 0))),
        hayUsd && e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Diferidas en dólares'), e('span', { className: 'v ds-num' }, fmtUsd(data.deudaDiferidasUsd || 0)))
      ),
      segs.length > 0 && e('div', { className: 'ds-segbar', role: 'group', 'aria-label': 'Reparto de la deuda' }, segs.map((x, i) => segmento(x, i, segs.length, pct(x.valor / base * 100) + sobre))),
      e('div', { className: 'dash-legend' }, partes.map(x => e('div', { key: x.nombre },
        e('span', { className: 'name' }, e('span', { className: 'ds-dot' + (x.track ? ' track' : ''), style: x.track ? null : { background: x.color } }), x.nombre),
        e('span', { className: 'val ds-num' }, x.texto),
        e('span', { className: 'share' }, pct(x.valor / base * 100))))),
      e('p', { className: 'ds-footnote' },
        hayUsd && ('Para el cupo, los dólares cuentan a la TRM de referencia: ' + fmtUsd(data.deudaUsd) + ' × ' + fmtCOP(data.trmUsdCop) + '. '),
        'El disponible puede diferir del banco por intereses devengados sin facturar y cuota de manejo del mes.')
    );
  }

  // Fechas y tasas (antes tres cards).
  function panelFechas() {
    const fp = data.fechaPago;
    const estadoPago = !fp ? null
      : cicloEstaPagado ? { k: 'good', icon: 'check-circle', t: 'Extracto pagado' }
      : fp.diasFaltan < 0 ? { k: 'crit', icon: 'alert', t: 'Venció hace ' + (-fp.diasFaltan) + (fp.diasFaltan === -1 ? ' día' : ' días') }
      : fp.diasFaltan === 0 ? { k: 'warn', icon: 'clock', t: 'Vence hoy' }
      : { k: fp.diasFaltan <= 5 ? 'warn' : 'neutral', icon: fp.diasFaltan <= 5 ? 'clock' : 'calendar', t: 'Vence en ' + fp.diasFaltan + (fp.diasFaltan === 1 ? ' día' : ' días') };
    const dc = data.proximoCorte.diasFaltan;
    return e('div', { className: 'ds-panel res-fechas' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Fechas y tasas')),
      fp && e('div', { className: 'res-bloque' },
        e('div', { className: 'res-bloque-head' },
          e('span', { className: 'k' }, 'Fecha límite de pago', fp.esManual ? e('span', { className: 'res-tag' }, 'Manual') : fp.esEstimada && e('span', { className: 'res-tag', title: FECHA_ESTIMADA }, 'Estimada')),
          e('button', { type: 'button', className: 'res-icon-btn', title: 'Editar la fecha de pago de este ciclo', 'aria-label': 'Editar la fecha de pago de este ciclo',
            onClick: () => { setFechaPagoInput(fp.fecha || ''); setShowFechaPagoModal(true); } }, e(Ico, { name: 'edit', size: 14 }))),
        e('div', { className: 'res-fecha' }, fechaCorta(fp.fecha)),
        e('div', { className: 'res-fecha-sub' }, fechaLarga(fp.fecha)),
        e('div', { className: 'res-fecha-chip' }, chip(estadoPago.k, estadoPago.icon, estadoPago.t))),
      e('div', { className: 'res-bloque' },
        e('span', { className: 'k' }, 'Próximo corte'),
        e('div', { className: 'res-fecha sm' }, fechaCorta(data.proximoCorte.fecha)),
        e('div', { className: 'res-fecha-sub' }, (dc === 0 ? 'hoy' : 'en ' + dc + (dc === 1 ? ' día' : ' días')) + ' · corta el día ' + tarjeta.dia_corte)),
      e('div', { className: 'res-bloque' },
        e('span', { className: 'k' }, 'Tasa mes vencido'),
        e('div', { className: 'res-tasas' },
          e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Avances'), e('span', { className: 'v ds-num' }, pct(tarjeta.tasa_mv_avances * 100, 4))),
          e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Diferidas'), e('span', { className: 'v ds-num' }, pct(tarjeta.tasa_mv_diferidas * 100, 4)))))
    );
  }

  // El banco cobra el interés de una compra internacional en el extracto siguiente: si es así, se dice de qué mes son.
  const intlDelMes = nombre => nombre + (data.interesesComprasIntlDe ? ' de ' + DS.mesLargo(data.interesesComprasIntlDe) : '');

  // Pago mínimo en pesos: pagado, abono parcial o sin abonos.
  function panelMinimo() {
    const bruto = data.pagoMinimoBruto || 0, abonado = data.montoPagadoExtracto || 0;
    const fPagado = data.extractoCiclo && data.extractoCiclo.fecha_pagado;
    const titulo = data.dualExtracto ? 'Pago mínimo en pesos' : 'Pago mínimo';
    const composicion = filas([
      { k: 'Compras del ciclo', v: fmtCOP(data.comprasCiclo), color: 'var(--s-compras)' },
      { k: 'Cuotas de diferidas y avances', v: fmtCOP(data.cuotasCorte || 0), color: 'var(--s-diferidas)' }
    ].concat(data.interesesComprasIntl > 0 ? [{ k: intlDelMes('Interés internacional'), v: fmtCOP(data.interesesComprasIntl), color: 'var(--text-3)' }] : [])
      .concat(data.interesesMesCuotasFinales > 0 ? [{ k: 'Última cuota de planes terminados', v: fmtCOP(data.interesesMesCuotasFinales), color: 'var(--text-3)' }] : []));
    if (cicloEstaPagado) return e('div', { className: 'ds-panel dash-tile res-minimo' },
      cabeza(titulo, chip('good', 'check-circle', 'Pagado' + (fPagado ? ' el ' + fechaCorta(fPagado) : ''))),
      e('div', { className: 'dash-tile-value' }, fmtCOP(bruto)),
      e('p', { className: 'dash-tile-sub' }, 'Extracto saldado'),
      medidor(100, 'Pagado ' + fmtCOP(abonado), 'de ' + fmtCOP(bruto)));
    return e('div', { className: 'ds-panel dash-tile res-minimo' },
      cabeza(titulo, abonado > 0 ? chip('neutral', 'clock', 'Abono parcial') : chip('neutral', 'calendar', 'Sin abonos')),
      e('div', { className: 'dash-tile-value' }, fmtCOP(data.pagoMinimo || 0)),
      e('p', { className: 'dash-tile-sub' }, abonado > 0 ? 'Lo que falta para cubrir el mínimo' : 'Mínimo del extracto, sin abonos todavía'),
      abonado > 0 && bruto > 0 && medidor(abonado / bruto * 100, 'Abonado ' + fmtCOP(abonado), 'de ' + fmtCOP(bruto)),
      composicion);
  }

  // Pago mínimo en dólares: siempre en tarjetas duales; caso heredado si no es dual y hay mínimo USD.
  function panelMinimoUsd() {
    if (!data.dualExtracto) {
      if (!(data.minimoUsd > 0)) return null;
      return e('div', { className: 'ds-panel dash-tile' }, cabeza('Mínimo en dólares'),
        e('div', { className: 'dash-tile-value' }, fmtUsd(data.minimoUsd)),
        e('p', { className: 'dash-tile-sub' }, 'En pesos: ' + fmtCOP(data.minimoUsdEnCop)));
    }
    const pagado = data.estadoUsdExtractoCiclo === 'pagado' || (data.extractoCiclo && data.extractoCiclo.estado_usd === 'pagado');
    const abonado = data.montoPagadoExtractoUsd || 0, minimo = data.pagoMinimoUsd || 0;
    if (pagado) return e('div', { className: 'ds-panel dash-tile' },
      cabeza('Pago mínimo en dólares', chip('good', 'check-circle', 'Pagado')),
      e('div', { className: 'dash-tile-value' }, fmtUsd(minimo)),
      e('p', { className: 'dash-tile-sub' }, 'Se paga aparte del mínimo en pesos'),
      medidor(100, 'Pagado ' + fmtUsd(abonado || minimo), 'de ' + fmtUsd(minimo)));
    return e('div', { className: 'ds-panel dash-tile' },
      cabeza('Pago mínimo en dólares', abonado > 0 ? chip('neutral', 'clock', 'Abono parcial') : chip('neutral', 'calendar', 'Sin abonos')),
      e('div', { className: 'dash-tile-value' }, fmtUsd(Math.max(0, minimo - abonado))),
      e('p', { className: 'dash-tile-sub' }, 'Se paga aparte del mínimo en pesos'),
      abonado > 0 ? medidor(minimo > 0 ? abonado / minimo * 100 : 0, 'Abonado ' + fmtUsd(abonado), 'de ' + fmtUsd(minimo))
        : filas([{ k: 'Compras en dólares', v: fmtUsd(data.minimoUsd || 0) }]
            .concat(data.interesesComprasUsd > 0 ? [{ k: 'Interés corriente', v: fmtUsd(data.interesesComprasUsd) }] : [])
            .concat(data.deudaUsd > 0 ? [{ k: 'Deuda total en dólares', v: fmtUsd(data.deudaUsd) }] : [])));
  }

  // Intereses: las filas suman el total (la cola de planes terminados va en la suya, cubre diferidas y avances).
  function panelIntereses() {
    const partes = [
      { nombre: 'Diferidas', valor: data.interesesMesDiferidas || 0, color: 'var(--s-diferidas)' },
      { nombre: 'Avances', valor: data.interesesMesAvances || 0, color: 'var(--s-avances)' },
      { nombre: intlDelMes('Compras internacionales'), valor: data.interesesComprasIntl || 0, color: 'var(--s-compras)' },
      { nombre: 'Última cuota de planes terminados', valor: data.interesesMesCuotasFinales || 0, color: 'var(--text-3)' }
    ].filter(x => x.valor > 0);
    partes.forEach(x => { x.texto = fmtCOPDec(x.valor); });
    const total = data.interesesMes || 0, t = fmtCOPDec(total), coma = t.lastIndexOf(',');
    const hayUsd = !!(data.dualExtracto && (data.interesesMesUsd || 0) > 0);
    const usd = hayUsd ? [{ k: 'Diferidas en dólares', v: fmtUsd(data.interesesMesDiferidasUsd || 0) }, { k: 'Compras en dólares', v: fmtUsd(data.interesesComprasUsd || 0) }] : [];
    return e('div', { className: 'ds-panel dash-tile' },
      cabeza('Intereses del mes', nota('Estimado')),
      e('div', { className: 'dash-tile-value' }, t.slice(0, coma), e('span', { className: 'cents' }, t.slice(coma)), hayUsd && pillUsd(data.interesesMesUsd)),
      e('p', { className: 'dash-tile-sub' }, 'Lo que suman los intereses de este ciclo'),
      partes.length > 0 && total > 0 && e('div', { className: 'ds-segbar thin', role: 'group', 'aria-label': 'Reparto de los intereses' },
        partes.map((x, i) => segmento(x, i, partes.length, pct(x.valor / total * 100) + ' del total'))),
      filas(partes.length ? partes.map(x => ({ k: x.nombre, v: x.texto, color: x.color })).concat(usd) : [{ k: 'Sin intereses este ciclo', v: '' }]));
  }

  function panelPersonal() {
    const items = [
      { k: 'Compras', v: data.deudaPersonalCompras || 0 }, { k: 'Avances', v: data.deudaPersonalAvances || 0 },
      { k: 'Diferidas', v: data.deudaPersonalDiferidas || 0 }, { k: 'Interés internacional', v: data.deudaPersonalIntIntl || 0 }
    ].filter(x => x.v > 0).map(x => ({ k: x.k, v: fmtCOP(x.v) }));
    return e('div', { className: 'ds-panel dash-tile' },
      cabeza('Deuda personal', nota('Este corte')),
      e('div', { className: 'dash-tile-value' }, fmtCOP(data.deudaPersonal || 0), (data.deudaPersonalUsd || 0) > 0 && pillUsd(data.deudaPersonalUsd)),
      e('p', { className: 'dash-tile-sub' }, 'Tus compras y cuotas del corte, sin terceros'),
      items.length > 0 && filas(items));
  }

  // "Me Deben" (total) y "Me Deben Corte" en una tabla: una fila por persona, con quien aparezca en cualquiera de las dos.
  function panelMeDeben() {
    const total = data.meDeben || {}, corte = data.meDebenCorte || {};
    const porNombre = {};
    const fila = d => porNombre[d.nombre] || (porNombre[d.nombre] = { nombre: d.nombre, color: d.color, total: 0, totalUsd: 0, corte: 0, corteUsd: 0 });
    (total.detalle || []).forEach(d => { const x = fila(d); x.total = d.total || 0; x.totalUsd = d.totalUsd || 0; });
    (corte.detalle || []).forEach(d => { const x = fila(d); x.corte = d.total || 0; x.corteUsd = d.totalUsd || 0; });
    const personas = Object.values(porNombre).sort((a, b) => b.total - a.total);
    const celda = (cop, usd) => e('span', { className: 'ds-num', role: 'cell' },
      cop > 0 ? fmtCOP(cop) : (usd > 0 ? '' : '—'), usd > 0 && e('span', { className: 'res-usd' }, fmtUsd(usd)));
    return e('div', { className: 'ds-panel dash-tile res-medeben' },
      cabeza('Me deben', personas.length > 0 && nota(personas.length + (personas.length === 1 ? ' persona' : ' personas'))),
      e('div', { className: 'res-dos-cifras' },
        e('div', null, e('div', { className: 'dash-tile-value' }, fmtCOP(corte.total || 0), (corte.totalUsd || 0) > 0 && pillUsd(corte.totalUsd)), e('p', { className: 'dash-tile-sub' }, 'En este corte')),
        e('div', null, e('div', { className: 'dash-tile-value res-segunda' }, fmtCOP(total.total || 0), (total.totalUsd || 0) > 0 && pillUsd(total.totalUsd)), e('p', { className: 'dash-tile-sub' }, 'Total pendiente en esta tarjeta'))),
      personas.length === 0
        ? e('p', { className: 'dash-tile-sub res-nadie' }, 'Nadie te debe en esta tarjeta')
        : e('div', { className: 'res-tabla', role: 'table', 'aria-label': 'Lo que te debe cada persona' },
            e('div', { className: 'res-tabla-fila cab', role: 'row' }, e('span', { role: 'columnheader' }, 'Persona'), e('span', { role: 'columnheader' }, 'Este corte'), e('span', { role: 'columnheader' }, 'Total')),
            personas.map(p => e('div', { key: p.nombre, className: 'res-tabla-fila', role: 'row' },
              e('span', { className: 'quien', role: 'cell' }, e('span', { className: 'ds-avatar', 'aria-hidden': 'true', style: p.color ? { boxShadow: 'inset 0 0 0 1.5px ' + p.color } : null }, iniciales(p.nombre)), p.nombre),
              celda(p.corte, p.corteUsd), celda(p.total, p.totalUsd)))));
  }

  // El valor grande es el BRUTO apartado; lo abonado y lo que queda solo se desglosan si hay algo apartado
  // y hubo abonos (sin abonos el neto ES el bruto, y bajo un principal de $0 no explican nada).
  function panelBolsillo() {
    const bruto = data.saldoBolsilloBruto || 0, abonado = data.saldoBolsilloAbonado || 0;
    const brutoUsd = data.saldoBolsilloUsdBruto || 0, abonadoUsd = data.saldoBolsilloUsdAbonado || 0;
    const hayUsd = !!(data.dualExtracto && (brutoUsd > 0 || abonadoUsd > 0 || (data.saldoBolsilloUsd || 0) > 0));
    const items = (abonado > 0 && bruto > 0 ? [{ k: 'Abonado al extracto', v: '-' + fmtCOP(abonado), menos: true }, { k: 'Queda apartado', v: fmtCOP(data.saldoBolsillo || 0), total: true }] : [])
      .concat(hayUsd && abonadoUsd > 0 && brutoUsd > 0 ? [{ k: 'Abonado en dólares', v: '-' + fmtUsd(abonadoUsd), menos: true }, { k: 'Queda apartado en dólares', v: fmtUsd(data.saldoBolsilloUsd || 0), total: true }] : []);
    return e('div', { className: 'ds-panel dash-tile' },
      cabeza('Bolsillo', nota('Apartado')),
      e('div', { className: 'dash-tile-value' }, fmtCOP(bruto), hayUsd && pillUsd(brutoUsd)),
      e('p', { className: 'dash-tile-sub' }, 'Lo que separaste para pagar este corte'),
      items.length > 0 && filas(items));
  }

  const corteCiclo = data.extractoCiclo && data.extractoCiclo.fecha_corte;

  // ─── Tablas del corte (v7) ─── Diseño aprobado en docs/prototipos/tablas_resumen_prototype.html.
  // Las tres tablas comparten columnas: lo que entra al corte cae siempre en la misma vertical. El
  // ciclo lo gobierna el único selector, el de "Datos del corte".
  function seccionMovimientos() {
    const fc = DS.fechaCorta;
    const esFuturoCiclo = ciclo > (tarjeta.ciclo_vigente || cicloVigente(tarjeta.dia_corte));
    // Solo Bancolombia Visa cobra intereses sobre compras intl en COP (validado con extracto real).
    // Mastercard/Amex usan extracto dual; otros bancos (RappiCard/Nu) no se han validado todavía.
    const fr = tarjeta.franquicia ? tarjeta.franquicia.toLowerCase() : '';
    const dual = fr.includes('mastercard') || fr.includes('amex') || fr.includes('american express');
    const aplicaIntl = !!(tarjeta.banco && tarjeta.banco.toLowerCase().includes('bancolombia') && !dual);
    // El interés de una compra internacional lo calcula el backend (helpers/interesIntl.js) junto con el mes
    // cuyo extracto lo cobra. Si es el siguiente, se muestra en su fila pero no suma en este corte.
    const interesIntlDe = c => (c.estado === 'diferida' ? 0 : c.interes_intl || 0);
    const cobraDespues = c => !!(c.interes_intl_ciclo && c.interes_intl_ciclo > ciclo);
    const interesEsteCorte = c => (cobraDespues(c) ? 0 : interesIntlDe(c));
    const notaInteres = c => cobraDespues(c) && sub('mes', 'Se cobra en ' + DS.mesLargo(c.interes_intl_ciclo));

    // Una sola definición de lo que vale cada fila: la celda y la suma de la barra leen de aquí, así
    // que la barra no puede decir una cifra distinta de la que da sumar la tabla.
    const valorDeFila = c => (c.estado === 'diferida' && c.cuotaCorte ? c.cuotaCorte : c.valor_cop);
    const esPagadaFila = c => c.estado === 'pagado' || (cicloEstaPagado && c.estado === 'diferida');
    const totalCompra = c => {
      if (c.anulada) return 0;                     // nunca entró a la facturación
      const valor = valorDeFila(c);
      if (esPagadaFila(c)) return valor;           // pagada: el total bruto original, no un $0 confuso
      return Math.round(valor + interesEsteCorte(c) - (c.monto_abonado || 0));
    };
    const esUsdPura = c => !!(c.valor_usd && c.valor_usd > 0 && !valorDeFila(c));
    const esCuotaDeDiferida = c => c.estado === 'diferida' || esSellada(c);

    const diferidasCiclo = diferidas.filter(d => d.ciclos && d.ciclos.includes(ciclo));
    const avancesCiclo = avances.filter(a => a.ciclos && a.ciclos.includes(ciclo));
    // Compras que ese mes también están en la tabla de Diferidas: se ven en las dos, se cobran una vez.
    const idsEnDiferidas = new Set(diferidasCiclo.map(d => d.compra_id).filter(Boolean));
    const seCuentaEnDiferidas = c => idsEnDiferidas.has(c.id);

    let copCompras = 0, usdCompras = 0, repetidas = 0;
    const sumarCompra = c => {
      if (esCuotaDeDiferida(c)) return;            // su cuota se suma una sola vez, en Diferidas
      copCompras += totalCompra(c);
      if (esUsdPura(c) && !c.anulada) usdCompras += c.valor_usd;
    };
    purchaseRows.forEach(item => {
      if (item.tipo === 'grupo') {
        item.partes.forEach(sumarCompra);
        if (item.partes.some(seCuentaEnDiferidas)) repetidas++;
      } else {
        sumarCompra(item.data);
        if (esCuotaDeDiferida(item.data) && seCuentaEnDiferidas(item.data)) repetidas++;
      }
    });
    // Un plan anulado o liquidado sigue listado en su ciclo, pero el banco no cobra esa cuota: el pago
    // minimo del backend solo suma los planes activos, y la barra tiene que decir lo mismo.
    const planCobrado = p => p.estado === 'activo' || (cicloEstaPagado && p.estado === 'liquidado');
    const diferidaCobrada = d => !!d._sellada || planCobrado(d);
    const cuotaFila = d => (d.es_usd_pura ? (d.cuotaCorte || 0) : Math.round(d.cuotaCorte || 0));
    let copDiferidas = 0, usdDiferidas = 0;
    diferidasCiclo.filter(diferidaCobrada).forEach(d => { if (d.es_usd_pura) usdDiferidas += cuotaFila(d); else copDiferidas += cuotaFila(d); });
    const copAvances = avancesCiclo.filter(planCobrado).reduce((s, a) => s + Math.round(a.cuotaCorte || 0), 0);

    // ── Piezas ──
    const avatar = (nombre, color) => e('span', { className: 'ds-avatar', 'aria-hidden': 'true', style: color ? { boxShadow: 'inset 0 0 0 1.5px ' + color } : undefined }, nombre ? DS.iniciales(nombre) : null);
    const quien = (nombre, color) => nombre && e('span', { className: 'tb-quien' }, avatar(nombre, color), e('span', null, nombre));
    const divida = n => e('span', { className: 'tb-div' }, e(Ico, { name: 'users', size: 14 }), 'Dividida · ' + n + ' partes');
    const descripcion = (nombre, subs, persona) => {
      const s = subs.filter(Boolean).join(' · ');
      return [
        e('span', { key: 'n', className: 'd-n', title: nombre }, nombre),
        (s || persona) && e('span', { key: 's', className: 'sub d-s' }, s, persona && e('span', { className: 'resp-inline' }, (s ? ' · ' : '') + persona)),
      ];
    };
    const sub = (key, texto, clase) => e('span', { key, className: 'sub ds-num' + (clase ? ' ' + clase : '') }, texto);
    const m2 = (key, texto, clase) => e('span', { key, className: 'm2 ds-num' + (clase ? ' ' + clase : '') }, texto);
    const m3 = (key, texto) => e('span', { key, className: 'm3 ds-num' }, texto);
    const hija = (nombre, color) => e('span', { className: 'hija-n' }, avatar(nombre, color), nombre || 'Personal');
    const cuotaDe = (texto) => 'Cuota ' + String(texto).replace('/', ' de ');
    // Cuota de una compra SELLADA por reprogramación o DIVIDIDA en cuotas: el número vive en `notas`
    // ("Cuota k/n …") desde que el nombre comercial dejó de llevar el sufijo " (cuota k/n)" (v7.1.1).
    const cuotaEnNotas = (notas) => { const m = /^Cuota (\d+\/\d+) /.exec(notas || ''); return m ? cuotaDe(m[1]) : null; };
    const celdaFecha = (iso, visible) => e('td', { className: 'x-fecha fe' }, visible ? fc(iso) : e('span', { className: 'sr-only' }, fc(iso)));
    const col = () => e('colgroup', null, ['c-fecha', 'c-desc', 'c-resp', 'c-a', 'c-b', 'c-hero', 'c-estado', 'c-acc'].map(k => e('col', { key: k, className: k })));
    const cabecera = (b, c, d, h) => e('thead', null, e('tr', null,
      e('th', { scope: 'col', className: 'x-fecha' }, 'Fecha'), e('th', { scope: 'col' }, 'Descripción'),
      e('th', { scope: 'col', className: 'x-resp' }, b), e('th', { scope: 'col', className: 'r x-a' }, c),
      e('th', { scope: 'col', className: 'r x-b' }, d), e('th', { scope: 'col', className: 'r' }, h),
      e('th', { scope: 'col', className: 'x-est' }, 'Estado'), e('th', { scope: 'col' }, e('span', { className: 'sr-only' }, 'Acciones'))));

    const ESTADOS_TB = {
      pendiente: ['circle', 'var(--text-3)', 'Pendiente'], bolsillo: ['check-circle', 'var(--good)', 'Bolsillo'],
      bolsillo_parcial: [null, null, 'Bolsillo parcial'], pagado: ['check-circle', 'var(--good)', 'Pagado'],
      reversada: ['undo', 'var(--text-3)', 'Reversada'], reversada_parcial: ['undo', 'var(--text-3)', 'Reverso parcial'], anulada: ['ban', 'var(--text-3)', 'Anulada'],
      liquidado: ['check-circle', 'var(--text-3)', 'Liquidado'],
    };
    const icoEstado = k => {
      const [icono, color] = ESTADOS_TB[k];
      return icono ? e(Ico, { key: 'i', name: icono, size: 15, color }) : DS.parcial('i');
    };
    // Estado: icono de color y texto neutro. Es botón solo si abre el bolsillo; el de un tercero no
    // se edita aquí (su bolsillo es lo que te reembolsó), pero sigue explicándolo al pulsarlo.
    const estadoTb = (k, o) => {
      o = o || {};
      const nodo = o.pulsable
        ? e('button', { key: 'e', type: 'button', className: 'tb-est', title: o.titulo, onClick: o.onClick }, icoEstado(k), ESTADOS_TB[k][2])
        : e('span', { key: 'e', className: 'tb-est', title: o.titulo, onClick: o.onClick }, icoEstado(k), ESTADOS_TB[k][2]);
      return [nodo, o.falta > 0 ? e('span', { key: 'f', className: 'tb-falta ds-num' }, 'Falta ' + fmtCOP(o.falta)) : null];
    };
    const AVISO_TERCERO = 'Gestionar abono desde la pestaña Terceros';
    const AVISO_BOLSILLO = 'Clic para gestionar bolsillo';

    // Los botones de acción llevan la clase `b`: solo existen con el ratón sobre su fila (ver el CSS).
    const accion = (icono, titulo, onClick, op) => e('button', Object.assign({
      key: icono, type: 'button', className: 'tb-ib b' + (op && op.peligro ? ' pel' : ''), title: titulo, 'aria-label': titulo,
      onClick: ev => { ev.stopPropagation(); onClick(); },
    }, op && op.disabled ? { disabled: true } : null), e(Ico, { name: icono, size: 15 }));
    const acciones = (...hijos) => e('td', { className: 'tb-acc' }, e('span', { className: 'tb-acc-in' }, hijos));
    const chevron = (abierta, nombre, onClick) => e('button', {
      key: 'chev', type: 'button', className: 'tb-chev' + (abierta ? ' abierta' : ''), title: 'Ver amortización',
      'aria-label': 'Ver amortización de ' + nombre, 'aria-expanded': abierta,
      onClick: ev => { ev.stopPropagation(); onClick(); },
    }, e(Ico, { name: 'chevron-down', size: 16 }));

    // Clase de animacion de una fila recien reordenada. Devuelve '' cuando no hay movimiento en
    // curso, asi que no ensucia el className del resto del tiempo.
    // La key de una fila animada lleva el tick del movimiento: al cambiar, React DESMONTA y
    // remonta ese <tr>, que es lo unico que hace que el navegador lance la animacion otra vez.
    // Reordenar sin esto solo mueve el nodo, y mover un nodo no reinicia sus animaciones.
    const keyMov = (base, clase) => (clase && filasMovidas ? base + '~' + filasMovidas.tick : base);
    const claseMov = (id) => {
      if (!filasMovidas) return '';
      if ((filasMovidas.movidas || []).indexOf(id) !== -1) return 'fila-movida-' + filasMovidas.dir;
      if ((filasMovidas.cedieron || []).indexOf(id) !== -1) return 'fila-cedio';
      return '';
    };
    // Flechas de orden manual. Se deshabilitan en los bordes del día con el aviso educativo en el
    // `title`, para que se lea ANTES de pulsar y no como un error después.
    const AVISO_BORDE = 'Para mover esta compra a otro dia, por favor edite la fecha manualmente.';
    const flechasOrden = (c, row) => {
      const btn = (dir, icono, tope) => e('button', {
        key: dir, type: 'button', disabled: !!tope,
        title: tope ? AVISO_BORDE : ('Mover ' + dir + ' dentro del ' + fmtDate(c.fecha)),
        'aria-label': 'Mover ' + dir,
        onClick: () => { if (tope) { toastErr(AVISO_BORDE); return; } moverCompra(c, dir); },
      }, e(Ico, { name: icono, size: 12 }));
      return e('span', { key: 'orden', className: 'tb-orden b' }, btn('arriba', 'chevron-up', row._primeroDia), btn('abajo', 'chevron-down', row._ultimoDia));
    };
    const subTasa = c => {
      const esIntl = !!(c.es_internacional || (c.valor_usd && c.valor_usd > 0));
      if (!esIntl) return null;
      const congelada = c.tasa_intl != null;
      const tasa = congelada ? c.tasa_intl : (tarjeta.tasa_mv_avances || 0);
      if (!tasa) return null;
      return e('span', { key: 't', className: 'sub ds-num' + (congelada ? '' : ' i'),
        title: congelada ? 'Tasa congelada de esta compra (la del extracto)' : 'Usando la tasa ACTUAL de la tarjeta (no congelada). Edita la compra y fija la del extracto.' }, DS.pct(Number(tasa) * 100, 4));
    };
    // Las dos columnas de en medio y el total de una compra. `Chico` es el tamaño de las partes de una dividida.
    const celdasDeMonto = (c, chico) => {
      const valor = valorDeFila(c), soloUsd = esUsdPura(c), anulada = !!c.anulada;
      const abonado = c.monto_abonado || 0, parcial = abonado > 0 && c.estado !== 'pagado';
      const reverso = !!c.persona_id && c.estado === 'bolsillo' && abonado > 0;
      const interes = interesIntlDe(c), total = totalCompra(c);
      const principal = (k, t, cl) => chico ? m3(k, t) : m2(k, t, cl);
      const lineaAbono = parcial && sub('ab', (reverso ? 'Reverso ' : 'Abonado ') + fmtCOP(abonado));
      const usd = c.valor_usd > 0 ? fmtUsd(c.valor_usd) : null;
      const enDif = esCuotaDeDiferida(c);
      const a = aplicaIntl
        ? [soloUsd ? principal('v', usd) : principal('v', fmtCOP(valor), anulada ? 'tach' : ''), !soloUsd && usd && sub('u', usd), lineaAbono]
        : (parcial || anulada) ? [principal('v', fmtCOP(valor), anulada ? 'tach' : ''), lineaAbono] : null;
      const b = aplicaIntl
        ? [interes > 0 && principal('i', fmtCOP(interes)), notaInteres(c) || subTasa(c)]
        : (usd && !soloUsd ? principal('u', usd) : null);
      const textoTotal = soloUsd ? usd : fmtCOP(total);
      const hero = chico ? m3('h', textoTotal)
        : e('span', { key: 'h', className: 'm ds-num' + (anulada ? ' apag' : enDif ? ' apag2' : '') }, textoTotal);
      return [
        e('td', { key: 'a', className: 'r x-a' }, a),
        e('td', { key: 'b', className: 'r x-b' }, b),
        e('td', { key: 'h', className: 'r' }, hero,
          !chico && enDif && sub('nd', seCuentaEnDiferidas(c) ? 'Cuenta en Diferidas' : 'Sin cuota en este corte'),
          !chico && interes > 0 && sub('ii', 'Int. ' + fmtCOP(interes) + (cobraDespues(c) ? ' en ' + DS.mesLargo(c.interes_intl_ciclo) : ''), 'int-inline')),
      ];
    };

    // ── Compras ──
    const filaCompra = (c, row) => {
      const bolsillo = c.monto_bolsillo || 0;
      const isDif = c.estado === 'diferida';
      const isPaidLikePast = cicloEstaPagado && isDif;
      const interesIntl = interesEsteCorte(c);   // el que cobra otro mes se aparta con ese mes
      // Lo que el banco devolvió (v7.1.0) ya no hay que apartarlo; un reverso total no deja nada que cubrir.
      const reversado = Math.round(c.monto_reversado || 0);
      const bolsilloTarget = isDif ? (c.cuotaCorte || c.valor_cop)
        : (reversado > 0 && reversado >= c.valor_cop) ? 0 : (c.valor_cop - reversado + interesIntl);
      // Diferidas: el estado es el REAL (pendiente/bolsillo/pagado), igual que las compras de 1 cuota:
      // "Cuota X de Y" ya deja claro que es diferida.
      const badgeEstado = isPaidLikePast ? 'pagado'
        : isDif ? (esFuturoCiclo ? 'pendiente' : (Math.round(bolsillo) >= Math.round(bolsilloTarget) ? 'bolsillo' : bolsillo > 0 ? 'bolsillo_parcial' : 'pendiente'))
        : c.estado;
      const faltaBolsillo = (!esFuturoCiclo && badgeEstado === 'bolsillo_parcial') ? Math.round(bolsilloTarget - bolsillo) : 0;
      const showAsPaid = c.estado === 'pagado' || isPaidLikePast;
      const claseFila = claseMov(c.id);
      // REVERSADA manda sobre cualquier otro estado (v6.0.0) y ANULADA manda incluso sobre reversada:
      // la neutralización deja la compra en 'pagado', pero el cargo nunca entró a la facturación y
      // leerlo como "Pagado" cuenta la historia al revés.
      const estado = c.anulada ? estadoTb('anulada', { titulo: 'El banco anuló esta compra el mismo día: nunca entró a la facturación' })
        : c.reversada && reversado > 0 && reversado < c.valor_cop ? estadoTb('reversada_parcial', {
            titulo: 'El banco devolvió ' + fmtCOP(reversado) + ' de ' + fmtCOP(c.valor_cop) + '; ese dinero se aplicó como crédito',
            pulsable: !c.persona_id, onClick: () => openBolsilloModal(Object.assign({}, c, { _bolsilloTarget: bolsilloTarget })) })
        : c.reversada ? estadoTb('reversada', { titulo: 'El banco devolvió esta compra; el dinero se aplicó como crédito' })
        : showAsPaid ? estadoTb('pagado')
        : estadoTb(badgeEstado, {
            pulsable: !c.persona_id, titulo: c.persona_id ? AVISO_TERCERO : AVISO_BOLSILLO, falta: faltaBolsillo,
            onClick: () => openBolsilloModal(interesIntl > 0 ? Object.assign({}, c, { _bolsilloTarget: bolsilloTarget }) : c),
          });
      return e('tr', { key: keyMov(c.id, claseFila), 'data-cid': 'c' + c.id, className: ['f', claseFila, !row._ultimoDia && 'cont'].filter(Boolean).join(' ') },
        celdaFecha(c.fecha, row._primeroDia),
        e('td', null, descripcion(c.descripcion, [c.nota_personal, isDif ? (c.cuota_num && cuotaDe(badgeCuotaLabel(c.cuota_num, c.cuotas_total, c.reprog_total))) : cuotaEnNotas(c.notas)], c.persona_id ? c.persona_nombre : null)),
        e('td', { className: 'x-resp' }, c.persona_id ? quien(c.persona_nombre, c.persona_color) : null),
        celdasDeMonto(c),
        e('td', null, estado),
        acciones(
          flechasOrden(c, row),
          !showAsPaid && accion('edit', 'Editar', () => { setEditCompra(c); setShowCompraModal(true); }),
          // Reversar (devolución del banco): también en compras pagadas/antiguas, que es su caso de uso.
          (!isDif && !c.reversada && !c.anulada) ? accion('undo', 'Reversar compra (devolución del banco)', () => reverseCompra(c)) : null,
          !showAsPaid && accion('trash', 'Eliminar', () => removeCompra(c.id), { peligro: true })
        )
      );
    };
    const filasGrupoCompra = (item) => {
      const todasPagadas = item.partes.length > 0 && item.partes.every(c => c.estado === 'pagado');
      const grupoPagado = cicloEstaPagado || (!item.esDiferida && todasPagadas);
      // Estado del grupo: SIEMPRE por agregado, nunca por partes[0] ("bolsillo" falso si solo una parte está apartada).
      const bolTotal = item.partes.reduce((s, c) => s + (c.monto_bolsillo || 0), 0);
      const objetivo = item.partes.reduce((s, c) => s + (item.esDiferida ? (c.cuotaCorte || c.valor_cop) : c.valor_cop), 0);
      const grupoBadge = grupoPagado ? 'pagado' : (Math.round(bolTotal) >= Math.round(objetivo) ? 'bolsillo' : bolTotal > 0 ? 'bolsillo_parcial' : 'pendiente');
      const interes = item.partes.reduce((s, p) => s + interesIntlDe(p), 0);
      const despues = item.partes.find(cobraDespues);
      const total = item.partes.reduce((s, p) => s + totalCompra(p), 0);
      const usd = item.partes.reduce((s, p) => s + (p.valor_usd || 0), 0);
      const soloUsd = usd > 0 && !item.total;
      const enDif = item.esDiferida;
      const clase = item.partes.map(p => claseMov(p.id)).find(Boolean) || '';
      const madre = e('tr', { key: keyMov('grp-' + item.grupo_id, clase), 'data-cid': 'g' + item.grupo_id, className: ['f cont', clase].filter(Boolean).join(' ') },
        celdaFecha(item.fecha, item._primeroDia),
        e('td', null, descripcion(item.descripcion, [item.nota_personal, item.esDiferida && 'Cuota ' + item.cuota_num + ' de ' + item.cuotas_total])),
        e('td', { className: 'x-resp' }, divida(item.partes.length)),
        e('td', { className: 'r x-a' }, aplicaIntl ? [soloUsd ? m2('v', fmtUsd(usd)) : m2('v', fmtCOP(item.total)), !soloUsd && usd > 0 && sub('u', fmtUsd(usd))] : null),
        e('td', { className: 'r x-b' }, aplicaIntl ? (interes > 0 && [m2('i', fmtCOP(interes)), despues && notaInteres(despues)]) : (usd > 0 && !soloUsd ? m2('u', fmtUsd(usd)) : null)),
        e('td', { className: 'r' }, e('span', { className: 'm ds-num' + (enDif ? ' apag2' : '') }, soloUsd ? fmtUsd(usd) : fmtCOP(total)),
          enDif && sub('nd', item.partes.some(seCuentaEnDiferidas) ? 'Cuenta en Diferidas' : 'Sin cuota en este corte'),
          interes > 0 && sub('ii', 'Int. ' + fmtCOP(interes) + (despues ? ' en ' + DS.mesLargo(despues.interes_intl_ciclo) : ''), 'int-inline')),
        e('td', null, estadoTb(grupoBadge)),
        acciones(
          flechasOrden(item.partes[0], item),
          !grupoPagado && accion('edit', 'Editar compra dividida', () => editGrupo(item)),
          !grupoPagado && accion('trash', 'Eliminar compra dividida', () => removeGrupo(item.partes), { peligro: true })
        ));
      const hijas = item.partes.map((c, i) => {
        // Por cuota: monto_bolsillo_cuota en diferidas, monto_bolsillo en las de una cuota.
        const bol = item.esDiferida ? (c.monto_bolsillo_cuota || 0) : (c.monto_bolsillo || 0);
        // Un tercero reembolsa también el interés que se cobra después; lo propio se aparta con el mes que lo cobra.
        const meta = item.esDiferida ? (c.cuotaCorte || c.valor_cop) : (c.valor_cop + (c.persona_id ? interesIntlDe(c) : interesEsteCorte(c)));
        const pagada = cicloEstaPagado || c.estado === 'pagado';
        const badge = pagada ? 'pagado'
          : (item.esDiferida && esFuturoCiclo) ? 'pendiente'
          : (Math.round(bol) >= Math.round(meta) ? 'bolsillo' : bol > 0 ? 'bolsillo_parcial' : 'pendiente');
        const falta = (!esFuturoCiclo && badge === 'bolsillo_parcial') ? Math.round(meta - bol) : 0;
        const ultima = i === item.partes.length - 1;
        return e('tr', { key: keyMov(c.id, clase), 'data-cid': 'c' + c.id, className: ['f hija', clase, (!ultima || !item._ultimoDia) && 'cont'].filter(Boolean).join(' ') },
          e('td', { className: 'x-fecha' }),
          e('td', null, hija(c.persona_id ? c.persona_nombre : null, c.persona_id ? c.persona_color : null)),
          e('td', { className: 'x-resp' }),
          celdasDeMonto(c, true),
          e('td', null, c.anulada ? estadoTb('anulada', { titulo: 'El banco anuló esta compra el mismo día: nunca entró a la facturación' })
            : pagada ? estadoTb('pagado')
            : estadoTb(badge, {
                pulsable: !c.persona_id, titulo: c.persona_id ? AVISO_TERCERO : AVISO_BOLSILLO, falta,
                onClick: () => openBolsilloModal(Object.assign({}, c, { _bolsilloTarget: meta, monto_bolsillo: bol, cuota_num: item.esDiferida ? c.cuota_num : undefined, cuotas_total: item.esDiferida ? c.cuotas_total : undefined })),
              })),
          e('td', { className: 'tb-acc' }));
      });
      return [madre].concat(hijas);
    };

    // ── Amortización: se abre debajo de SU fila y resalta la cuota del ciclo que se está viendo ──
    const conCentavos = n => {
      const s = fmtCOPDec(n), i = s.lastIndexOf(',');
      return i < 0 ? s : [s.slice(0, i), e('span', { key: 'c', className: 'c' }, s.slice(i))];
    };
    const claseCuota = r => { const c = r.fechaCorte.slice(0, 7); return c === ciclo ? 'actual' : c < ciclo ? 'pasada' : ''; };
    const fechaCuota = r => [fc(r.fechaCorte), r.fechaCorte.slice(0, 7) === ciclo ? e('span', { key: 't', className: 'res-tag' }, 'Este corte') : null];
    const avancePlan = (filas, serie, monto, fm, desfase) => {
      const n = filas.length;
      const actual = filas.findIndex(r => r.fechaCorte.slice(0, 7) === ciclo);
      return [
        e('div', { key: 'seg', className: 'ds-segbar thin', role: 'group', 'aria-label': 'Avance del plan' }, filas.map((r, i) => {
          const est = claseCuota(r);
          const color = est === 'actual' ? 'var(' + serie + ')' : est === 'pasada' ? 'color-mix(in srgb, var(' + serie + ') 45%, transparent)' : 'var(--track)';
          return DS.segmento({ valor: 1, color, texto: fm(monto(r)), nombre: 'Cuota ' + (r.numCuota + desfase) + ' · ' + fc(r.fechaCorte) }, i, n,
            est === 'actual' ? 'Este corte' : est === 'pasada' ? 'Facturada' : 'Por facturar');
        })),
        e('div', { key: 'lbl', className: 'tb-plan-lbl' },
          e('span', null, actual >= 0 ? 'Cuota ' + (actual + 1 + desfase) + ' de ' + (n + desfase) + ' en este corte' : null),
          e('span', null, actual >= 0 ? (n - actual - 1) + ' por facturar' : null)),
      ];
    };
    const kv = (k, v, clase) => e('div', { key: k, className: 'ds-kv' }, e('span', { className: 'k' }, k), e('span', { className: 'v ds-num' + (clase ? ' ' + clase : '') }, v));
    const cro = (columnas, filas) => e('div', { className: 'tb-cro-wrap' }, e('table', { className: 'tb-cro ds-num' },
      e('thead', null, e('tr', null, columnas.map(c => e('th', { key: c[0], scope: 'col', className: c[1] || undefined }, c[0])))),
      e('tbody', null, filas)));

    const detalleDiferida = (dd, nombre) => {
      const usdPura = !!dd.es_usd_pura;
      const fm = usdPura ? fmtUsd : fmtCOP, fd = usdPura ? fmtUsd : conCentavos;
      const desfase = dd.reprog_total ? Math.max(0, dd.reprog_total - dd.num_cuotas) : 0;
      // El motivo sale del MISMO helper que usa la fila, y se abre por la MISMA via (que relee el
      // detalle): dos superficies, un solo criterio y un solo origen de datos para el modal.
      const noElegible = motivoNoReprogramable(dd);
      const uniforme = planEsUniforme(dd);
      // Abonos a capital (v7.1.0): la columna y la franja solo aparecen en un plan que los tiene, con el
      // mismo diseno del detalle de Avances. El abono baja el saldo desde la cuota siguiente y no se factura.
      const conAbonos = dd.amortizacion.some(r => (r.abonoCapital || 0) > 0);
      const filas = dd.amortizacion.map(r => {
        // El interés diferido no lo envía el backend: es lo que la cuota cobra por encima de su período.
        const diferido = (r.interesTotal || 0) - (r.interesPeriodo || 0);
        return e('tr', { key: r.numCuota, className: claseCuota(r) },
          e('td', { className: 'l' }, r.numCuota + desfase), e('td', { className: 'l' }, fechaCuota(r)), e('td', { className: 'x-dias' }, r.dias),
          e('td', null, fm(r.saldoInicial)),
          conAbonos && e('td', { className: 'abono' }, r.abonoCapital > 0 ? fm(r.abonoCapital) : null),
          e('td', null, fd(r.interesPeriodo)),
          e('td', { className: 'x-dif' }, diferido > 0.005 ? fd(diferido) : null),
          e('td', null, fd(r.interesTotal)), e('td', null, fm(r.cuotaCapital)), e('td', { className: 'tot' }, fm(r.totalPagar)));
      });
      return e('tr', { key: 'det-' + dd.id, className: 'tb-det' }, e('td', { colSpan: 8 }, e('div', { className: 'ds-panel tb-plan' },
        e('div', { className: 'ds-panel-head' },
          e('div', null, e('h4', { className: 'ds-panel-title' }, 'Plan de amortización'),
            e('p', { className: 'tb-plan-sub' }, [dd.amortizacion.length + desfase + ' cuotas', DS.pct(dd.tasa_mv * 100, 2) + ' MV', 'comprada el ' + fc(dd.fecha_compra), nombre].filter(Boolean).join(' · '))),
          e('button', { type: 'button', className: 'btn-ghost', disabled: !!noElegible,
            title: noElegible || (uniforme ? 'Regenera el plan completo desde el inicio' : 'Reprogramar el saldo restante a un nuevo número de cuotas'),
            onClick: () => { if (noElegible) return; abrirReprogramar(dd.id); } },
            e(Ico, { name: 'refresh', size: 15 }), uniforme ? 'Cambiar plan de cuotas' : 'Reprogramar saldo restante')),
        avancePlan(dd.amortizacion, '--s-diferidas', r => r.totalPagar, fm, desfase),
        dd.resumen && e('div', { className: 'tb-kpis' },
          kv('Cuota capital fija', fm(dd.resumen.cuotaCapitalFija)), kv('Total intereses', fd(dd.resumen.totalIntereses)), kv('Saldo actual', fm(dd.resumen.saldoActual))),
        dd.abonos && dd.abonos.length > 0 && e('div', { className: 'tb-abonos' },
          e('span', { className: 'k' }, 'Abonos a capital'),
          dd.abonos.map(ab => e('span', { key: ab.id, className: 'tb-abono solo ds-num', title: ab.notas || undefined }, fc(ab.fecha) + ' · ', e('b', null, fm(ab.monto))))),
        cro([['#', 'l'], ['Corte', 'l'], ['Días', 'x-dias'], ['Saldo inicial']].concat(conAbonos ? [['Abonos']] : [], [['Int. período'], ['Int. diferido', 'x-dif'], ['Int. total'], ['Capital'], ['Total a pagar']]), filas))));
    };
    const detalleAvance = (ad) => {
      const r = ad.resumen;
      const filas = ad.amortizacion.map(f => e('tr', { key: f.numCuota, className: claseCuota(f) },
        e('td', { className: 'l' }, f.numCuota), e('td', { className: 'l' }, fechaCuota(f)), e('td', { className: 'x-dias' }, f.dias),
        e('td', null, fmtCOP(f.saldoInicio)), e('td', { className: 'abono' }, f.abonos > 0 ? fmtCOP(f.abonos) : null), e('td', null, conCentavos(f.interes)),
        e('td', null, fmtCOP(f.cuotaCapital)), e('td', { className: 'tot' }, fmtCOP(f.totalExtracto)), e('td', null, fmtCOP(f.saldoFinal))));
      return e('tr', { key: 'det-' + ad.id, className: 'tb-det' }, e('td', { colSpan: 8 }, e('div', { className: 'ds-panel tb-plan' },
        e('div', { className: 'ds-panel-head' },
          e('div', null, e('h4', { className: 'ds-panel-title' }, 'Plan de amortización'),
            e('p', { className: 'tb-plan-sub' }, ad.plazo + ' meses · ' + DS.pct(ad.tasa_mv * 100, 3) + ' MV · desembolsado el ' + fc(ad.fecha_desembolso)))),
        avancePlan(ad.amortizacion, '--s-avances', f => f.totalExtracto, fmtCOP, 0),
        r && e('div', { className: 'tb-kpis' },
          kv('Cuota capital fija', fmtCOP(r.cuotaCapitalFija)), kv('Intereses pagados', conCentavos(r.interesesPagados)), kv('Saldo actual', fmtCOP(r.saldoActual)),
          kv('Cuotas restantes', r.cuotasRestantes + ' de ' + ad.amortizacion.length),
          r.ahorroIntereses > 0 && kv('Interés ahorrado', conCentavos(r.ahorroIntereses), 'ok')),
        ad.abonos && ad.abonos.length > 0 && e('div', { className: 'tb-abonos' },
          e('span', { className: 'k' }, 'Abonos a capital'),
          ad.abonos.map(ab => e('span', { key: ab.id, className: 'tb-abono ds-num' }, fc(ab.fecha) + ' · ', e('b', null, fmtCOP(ab.monto)),
            e('button', { type: 'button', title: 'Eliminar abono', 'aria-label': 'Eliminar abono', onClick: () => removeAbono(ab.id) }, '×')))),
        cro([['#', 'l'], ['Corte', 'l'], ['Días', 'x-dias'], ['Saldo inicio'], ['Abonos'], ['Interés'], ['Capital'], ['Total extracto'], ['Saldo final']], filas))));
    };

    // ── Diferidas ──
    const estadoDif = (d) => {
      const cn = d.ciclos ? d.ciclos.indexOf(ciclo) + 1 : 1;
      const bol = (d.bolsillo_por_cuota && d.bolsillo_por_cuota[cn]) || 0;
      const target = d.cuotaCorte || 0;
      if (d.estado === 'anulado') return estadoTb('anulada', { titulo: 'El banco anuló esta compra: su cuota no se cobra' });
      if (cicloEstaPagado) return estadoTb('pagado');
      if (d.estado === 'liquidado') return estadoTb('liquidado');
      const badge = esFuturoCiclo ? 'pendiente' : (Math.round(bol) >= Math.round(target) && target > 0 ? 'bolsillo' : bol > 0 ? 'bolsillo_parcial' : 'pendiente');
      return estadoTb(badge, {
        pulsable: !d.es_de_tercero, titulo: d.es_de_tercero ? AVISO_TERCERO : 'Clic para gestionar bolsillo (cuota del corte)',
        falta: (!esFuturoCiclo && badge === 'bolsillo_parcial') ? Math.round(target - bol) : 0,
        onClick: (ev) => {
          ev.stopPropagation();
          if (d.compra_id) {
            openBolsilloModal({ id: d.compra_id, persona_id: d.persona_id || null, descripcion: d.etiqueta + (d.es_de_tercero ? ' (' + d.persona_nombre + ')' : ''), estado: 'diferida', valor_cop: target, cuotaCorte: target, monto_bolsillo: bol, _bolsilloTarget: target, cuota_num: cn, cuotas_total: d.num_cuotas, reprog_total: d.reprog_total || null });
          } else { openBolsilloDiferidaModal(d); }
        },
      });
    };
    const cuotaDif = d => cuotaDe(badgeCuotaLabel((d.ciclos ? d.ciclos.indexOf(ciclo) + 1 : (d.num_cuotas - d.cuotasRestantes + 1)), d.num_cuotas, d.reprog_total));
    const fmDif = d => (d.es_usd_pura ? fmtUsd : fmtCOP);
    const abiertaDif = d => selectedDiferida === d.id;
    const detalleSiAbierta = (d, nombre) => (abiertaDif(d) && diferidaDetail && diferidaDetail.id === d.id ? detalleDiferida(diferidaDetail, nombre) : null);
    const filaDiferida = (d) => {
      const motivo = motivoNoReprogramable(d);
      const titulo = motivo || (planEsUniforme(d) ? 'Cambiar el número de cuotas de este plan (se regenera desde el inicio)' : 'Reprogramar el saldo restante a un nuevo número de cuotas');
      return [
        e('tr', { key: d.id, className: 'f clic', onClick: () => loadDiferidaDetail(d.id) },
          celdaFecha(d.fecha_compra, true),
          e('td', null, descripcion(d.etiqueta, [cuotaDif(d), d.nota_personal], d.es_de_tercero ? d.persona_nombre : null)),
          e('td', { className: 'x-resp' }, d.es_de_tercero ? quien(d.persona_nombre, d.persona_color) : null),
          e('td', { className: 'r x-a' }, m2('s', fmDif(d)(d.saldoActual))),
          e('td', { className: 'r x-b' }, m2('t', DS.pct(d.tasa_mv * 100, 2))),
          e('td', { className: 'r' }, e('span', { className: 'm ds-num' + (diferidaCobrada(d) ? '' : ' apag') }, fmDif(d)(d.cuotaCorte))),
          e('td', null, estadoDif(d)),
          acciones(
            accion('edit', 'Editar nombre y nota', () => { setEditDiferida(d); setShowDiferidaModal(true); }),
            accion('refresh', titulo, () => { if (motivo) return; abrirReprogramar(d.id); }, { disabled: !!motivo }),
            !cicloEstaPagado && accion('trash', 'Eliminar', () => removeDiferida(d.id), { peligro: true }),
            chevron(abiertaDif(d), d.etiqueta, () => loadDiferidaDetail(d.id)))),
        detalleSiAbierta(d),
      ];
    };
    const filasGrupoDif = (gid, partes) => {
      const primera = partes[0];
      const cuotaG = primera.ciclos ? primera.ciclos.indexOf(ciclo) + 1 : 1;
      const totalCuota = partes.filter(diferidaCobrada).reduce((s, p) => s + cuotaFila(p), 0);
      const totalSaldo = partes.reduce((s, p) => s + (p.saldoActual || 0), 0);
      const totalBol = partes.reduce((s, p) => { const cn = p.ciclos ? p.ciclos.indexOf(ciclo) + 1 : 1; return s + ((p.bolsillo_por_cuota && p.bolsillo_por_cuota[cn]) || 0); }, 0);
      const badge = cicloEstaPagado ? 'pagado' : esFuturoCiclo ? 'pendiente' : (Math.round(totalBol) >= Math.round(totalCuota) && totalCuota > 0 ? 'bolsillo' : totalBol > 0 ? 'bolsillo_parcial' : 'pendiente');
      const madre = e('tr', { key: 'dgrp-' + gid, className: 'f cont' },
        celdaFecha(primera.fecha_compra, true),
        e('td', null, descripcion(primera.etiqueta, ['Cuota ' + cuotaG + ' de ' + primera.num_cuotas, primera.nota_personal])),
        e('td', { className: 'x-resp' }, divida(partes.length)),
        e('td', { className: 'r x-a' }, m2('s', fmDif(primera)(totalSaldo))),
        e('td', { className: 'r x-b' }, m2('t', DS.pct(primera.tasa_mv * 100, 2))),
        e('td', { className: 'r' }, e('span', { className: 'm ds-num' }, fmDif(primera)(totalCuota))),
        e('td', null, estadoTb(badge)),
        acciones(accion('edit', 'Editar nombre y nota', () => { setEditDiferida(primera); setShowDiferidaModal(true); })));
      const hijas = partes.flatMap((d, i) => {
        const nombre = d.es_de_tercero ? d.persona_nombre : 'Personal';
        return [
          e('tr', { key: 'dchild-' + d.id, className: 'f hija clic' + (i < partes.length - 1 ? ' cont' : ''), onClick: () => loadDiferidaDetail(d.id) },
            e('td', { className: 'x-fecha' }),
            e('td', null, hija(d.es_de_tercero ? d.persona_nombre : null, d.es_de_tercero ? d.persona_color : null)),
            e('td', { className: 'x-resp' }),
            e('td', { className: 'r x-a' }, m3('s', fmDif(d)(d.saldoActual))),
            e('td', { className: 'r x-b' }, m3('t', DS.pct(d.tasa_mv * 100, 2))),
            e('td', { className: 'r' }, m3('c', fmDif(d)(d.cuotaCorte))),
            e('td', null, estadoDif(d)),
            acciones(chevron(abiertaDif(d), nombre, () => loadDiferidaDetail(d.id)))),
          detalleSiAbierta(d, nombre),
        ];
      });
      return [madre].concat(hijas);
    };
    // Cuota SELLADA por una reprogramación: de solo lectura, pero mientras siga impaga se le puede
    // apartar bolsillo desde aquí. El target lleva interes_sellado, y el intercept de
    // openBolsilloModal sigue desviando a Terceros cuando la cuota es de un tercero.
    const filaSellada = (s) => {
      const pagada = s.estado_sellada === 'pagado';
      const objetivo = Math.round((s.valor_cop || 0) + (s.interes_sellado || 0));
      const bol = Math.round(s.monto_bolsillo || 0);
      const est = (objetivo > 0 && bol >= objetivo) ? 'bolsillo' : (bol > 0 ? 'bolsillo_parcial' : 'pendiente');
      const etiquetaCuota = (s.cuota_num_sellada || 1) + (s.reprog_total_sellada ? '/' + s.reprog_total_sellada : '');
      return e('tr', { key: s.id, className: 'f' },
        celdaFecha(s.fecha_compra, true),
        e('td', null, descripcion(s.etiqueta, [cuotaDe(etiquetaCuota)], s.es_de_tercero ? s.persona_nombre : null)),
        e('td', { className: 'x-resp' }, s.es_de_tercero ? quien(s.persona_nombre, s.persona_color) : null),
        e('td', { className: 'r x-a' }, m2('s', fmtCOP(s.saldoActual || 0))),
        e('td', { className: 'r x-b' }),
        e('td', { className: 'r' }, e('span', { className: 'm ds-num' }, fmtCOP(s.cuotaCorte))),
        e('td', null, pagada ? estadoTb('pagado') : estadoTb(est, {
          pulsable: !s.persona_id, titulo: s.persona_id ? AVISO_TERCERO : AVISO_BOLSILLO, falta: bol > 0 ? Math.max(0, objetivo - bol) : 0,
          onClick: () => openBolsilloModal({ id: s.compra_id, persona_id: s.persona_id || null, descripcion: s.etiqueta + ' (cuota ' + etiquetaCuota + ')', estado: est, valor_cop: s.valor_cop, monto_bolsillo: bol, _bolsilloTarget: objetivo }),
        })),
        e('td', { className: 'tb-acc' }));
    };
    // Una dividida (una diferida por parte) se muestra como madre + hijas; el resto, filas sueltas.
    const gruposDif = {}, entradasDif = [];
    diferidasCiclo.forEach(d => { if (d.grupo_id && !d._sellada) { (gruposDif[d.grupo_id] = gruposDif[d.grupo_id] || []).push(d); } else { entradasDif.push({ fecha: d.fecha_compra, d }); } });
    Object.keys(gruposDif).forEach(gid => {
      if (gruposDif[gid].length < 2) { gruposDif[gid].forEach(d => entradasDif.push({ fecha: d.fecha_compra, d })); }
      else { entradasDif.push({ fecha: gruposDif[gid][0].fecha_compra, gid, partes: gruposDif[gid] }); }
    });
    entradasDif.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    const filasDiferidas = () => entradasDif.flatMap(x => (x.partes ? filasGrupoDif(x.gid, x.partes) : x.d._sellada ? [filaSellada(x.d)] : filaDiferida(x.d)));

    // ── Avances ──
    const filaAvance = (a) => {
      const cn = a.ciclos ? a.ciclos.indexOf(ciclo) + 1 : 1;
      const bol = (a.bolsillo_por_cuota && a.bolsillo_por_cuota[cn]) || 0;
      const target = a.cuotaCorte || 0;
      const badge = target > 0 ? (Math.round(bol) >= Math.round(target) ? 'bolsillo' : bol > 0 ? 'bolsillo_parcial' : 'pendiente') : null;
      // Renombrar/anotar: SIEMPRE permitido. Eliminar: inmutable salvo ciclo vigente + extracto no pagado.
      const puedeEliminar = tarjeta && calcCicloLocal(a.fecha_desembolso, tarjeta.dia_corte) === cicloVigente(tarjeta.dia_corte) && !cicloEstaPagado;
      const abierta = selectedAvance === a.id;
      const estado = cicloEstaPagado ? estadoTb('pagado')
        : a.estado === 'liquidado' ? estadoTb('liquidado')
        : badge ? estadoTb(badge, {
            pulsable: true, titulo: 'Clic para gestionar bolsillo de esta cuota', falta: badge === 'bolsillo_parcial' ? Math.round(target - bol) : 0,
            onClick: (ev) => { ev.stopPropagation(); openBolsilloAvanceModal(a, { cuota_num: cn, target }); },
          }) : null;
      return [
        e('tr', { key: a.id, className: 'f clic', onClick: () => loadAvanceDetail(a.id) },
          celdaFecha(a.fecha_desembolso, true),
          e('td', null, descripcion(a.etiqueta, ['Cuota ' + cn + ' de ' + (a.ciclos ? a.ciclos.length : a.plazo), a.notas])),
          e('td', { className: 'x-resp' }, e('span', { className: 'tb-plazo' }, a.plazo + ' meses')),
          e('td', { className: 'r x-a' }, m2('s', fmtCOP(a.saldoActual)), sub('m', 'de ' + fmtCOP(a.monto))),
          e('td', { className: 'r x-b' }, m2('t', DS.pct(a.tasa_mv * 100, 3))),
          e('td', { className: 'r' }, e('span', { className: 'm ds-num' + (planCobrado(a) ? '' : ' apag') }, target > 0 ? fmtCOP(target) : '-')),
          e('td', null, estado),
          acciones(
            accion('edit', 'Editar nombre y nota', () => { setEditAvance(a); setShowAvanceModal(true); }),
            puedeEliminar && accion('trash', 'Eliminar', () => removeAvance(a.id), { peligro: true }),
            chevron(abierta, a.etiqueta, () => loadAvanceDetail(a.id)))),
        abierta && avanceDetail && avanceDetail.id === a.id ? detalleAvance(avanceDetail) : null,
      ];
    };

    // ── Barra y vistas ──
    const hayCompras = purchaseRows.length > 0;
    const nDiferidas = entradasDif.length, nAvances = avancesCiclo.length;
    const tab = (id, nombre, color, n, cop, usd) => e('button', {
      key: id, type: 'button', className: 'tb-tab' + (vistaMov === id ? ' activa' : ''), 'aria-pressed': vistaMov === id, onClick: () => setVistaMov(id) },
      e('span', { className: 'l' }, color && e('span', { className: 'ds-dot', style: { background: 'var(' + color + ')' } }), nombre, e('span', { className: 'n ds-num' }, n)),
      e('span', { className: 'v ds-num' }, (cop > 0 || !(usd > 0)) ? fmtCOP(cop) : null, usd > 0 && e('span', { className: 'u' }, (cop > 0 ? '+ ' : '') + fmtUsd(usd))));
    const seccion = (id, nombre, color, n, vacio, tabla) => ((vistaMov === 'todos' || vistaMov === id) && e('section', { key: id, className: 'tb-vista', 'aria-label': nombre },
      vistaMov === 'todos' && e('h3', { className: 'tb-sec' }, e('span', { className: 'ds-dot', style: { background: 'var(' + color + ')' } }), nombre, e('span', { className: 'n ds-num' }, n)),
      n > 0 ? e('div', { className: 'tb-wrap' }, tabla()) : e('p', { className: 'tb-vacio' }, vacio)));
    const tablaCompras = () => e('table', { className: 'tb-t', 'aria-label': 'Compras del ciclo' }, col(),
      aplicaIntl ? cabecera('Responsable', 'Valor', 'Interés', 'Total') : cabecera('Responsable', '', 'Valor USD', 'Valor'),
      e('tbody', null, purchaseRows.flatMap(item => (item.tipo === 'grupo' ? filasGrupoCompra(item) : [filaCompra(item.data, item)]))));
    const tablaDiferidas = () => e('table', { className: 'tb-t', 'aria-label': 'Diferidas del ciclo' }, col(),
      cabecera('Responsable', 'Saldo actual', 'Tasa MV', 'Cuota del corte'), e('tbody', null, filasDiferidas()));
    const tablaAvances = () => e('table', { className: 'tb-t', 'aria-label': 'Avances del ciclo' }, col(),
      cabecera('Plazo', 'Saldo actual', 'Tasa MV', 'Cuota del corte'), e('tbody', null, avancesCiclo.flatMap(filaAvance)));

    return e('section', { className: 'tb', 'aria-label': 'Movimientos' },
      e('div', { className: 'tb-bar' },
        e('div', { className: 'tb-nav', role: 'group', 'aria-label': 'Filtrar movimientos' },
          tab('todos', 'Movimientos', null, purchaseRows.length + nDiferidas + nAvances - repetidas, copCompras + copDiferidas + copAvances, usdCompras + usdDiferidas),
          tab('compras', 'Compras', '--s-compras', purchaseRows.length, copCompras, usdCompras),
          tab('diferidas', 'Diferidas', '--s-diferidas', nDiferidas, copDiferidas, usdDiferidas),
          tab('avances', 'Avances', '--s-avances', nAvances, copAvances, 0)),
        e('div', { className: 'tb-botones' },
          e('button', { type: 'button', className: 'btn-ghost alto', onClick: () => setShowAbonoCapitalModal(true) }, 'Abono a capital'),
          e('button', { type: 'button', className: 'btn-v7', onClick: () => { setEditCompra(null); setEditAvance(null); setMovType('compra'); setShowMovModal(true); } }, e(Ico, { name: 'plus', size: 15 }), 'Registrar movimiento'))),
      seccion('compras', 'Compras', '--s-compras', purchaseRows.length, 'No hay compras en este ciclo', tablaCompras),
      seccion('diferidas', 'Diferidas', '--s-diferidas', nDiferidas, 'No hay diferidas en este ciclo', tablaDiferidas),
      seccion('avances', 'Avances', '--s-avances', nAvances, 'No hay avances en este ciclo', tablaAvances));
  }

  return e('div', null,
    e('div', { className: 'res' },
      e('section', { className: 'res-top', 'aria-label': 'Estado de la tarjeta' }, panelDeuda(), panelFechas()),
      e('section', { 'aria-label': 'Datos del corte' },
        e('div', { className: 'res-section-head' },
          e('div', null,
            e('h2', null, 'Datos del corte'),
            e('p', { className: 'res-sub' }, ['Extracto de ' + mesLargo(ciclo),
              corteCiclo && ((corteCiclo < hoy ? 'cortó' : 'corta') + ' el ' + fechaCorta(corteCiclo)),
              !cicloEstaPagado && data.fechaPago && ('se paga hasta el ' + fechaCorta(data.fechaPago.fecha))].filter(Boolean).join(' · '))),
          // Un solo selector de ciclo: gobierna estos datos y también las tablas de movimientos de abajo.
          e(CicloPicker, { value: ciclo, onChange: setCiclo })),
        e('div', { className: 'res-grid-corte' }, panelMinimo(), panelMinimoUsd(), panelIntereses(), panelPersonal(), panelMeDeben(), panelBolsillo())),
      seccionMovimientos()
    ),

    // ──── MODALS ────
    // Registrar Movimiento modal (unified)
    e(Modal, { show: showMovModal, onClose: () => setShowMovModal(false), title: 'Registrar movimiento', subtitulo: tarjeta.nombre + ' · ciclo de ' + DS.mesLargo(ciclo) },
      e('div', { className: 'mf-seg mf-movimiento', role: 'group', 'aria-label': 'Qué registras' },
        [['compra', 'Compra'], ['avance', 'Avance de dinero']].map(([t, n]) =>
          e('button', { key: t, type: 'button', className: movType === t ? 'activa' : '', 'aria-pressed': movType === t, onClick: () => setMovType(t) }, n))),
      movType === 'compra' && e(CompraForm, { personas, ciclo, tarjeta, onSave: saveCompra, onCancel: () => setShowMovModal(false) }),
      movType === 'avance' && e(AvanceForm, { tarjeta, onSave: saveAvance, onCancel: () => setShowMovModal(false) })
    ),
    // Edit compra modal
    e(Modal, { show: showCompraModal, onClose: () => setShowCompraModal(false), title: editCompra && editCompra._isGrupo ? 'Editar compra dividida' : 'Editar compra', subtitulo: tarjeta.nombre + ' · ciclo de ' + DS.mesLargo(ciclo) },
      e(CompraForm, { item: editCompra, personas, ciclo, tarjeta, onSave: saveCompra, onCancel: () => setShowCompraModal(false) })
    ),
    // Edit avance modal
    e(Modal, { show: showAvanceModal, onClose: () => setShowAvanceModal(false), title: 'Editar avance' },
      e(AvanceForm, { item: editAvance, tarjeta, onSave: saveAvance, onCancel: () => setShowAvanceModal(false) })
    ),
    // Edit diferida modal
    e(Modal, { show: showDiferidaModal, onClose: () => setShowDiferidaModal(false), title: 'Editar diferida' },
      e(DiferidaForm, { item: editDiferida, tarjeta, onSave: saveDiferida, onCancel: () => setShowDiferidaModal(false) })
    ),
    // Reprogramar saldo modal (Sellar y Renacer)
    e(Modal, { show: showReprogramarModal, large: true, onClose: () => { setShowReprogramarModal(false); setReproDiferida(null); }, title: 'Reprogramar el saldo restante' },
      reproDiferida && e(ReprogramarForm, { item: reproDiferida, tarjeta, onSave: saveReprograma, onCancel: () => { setShowReprogramarModal(false); setReproDiferida(null); } })
    ),
    // Plan completo de una diferida SIN compra vinculada (regenera desde el origen)
    e(Modal, { show: showPlanModal, onClose: () => { setShowPlanModal(false); setPlanDiferida(null); }, title: 'Cambiar el plan de cuotas' },
      planDiferida && e(ReprogramarPlanForm, { item: planDiferida, onSave: savePlanUniforme, onCancel: () => { setShowPlanModal(false); setPlanDiferida(null); } })
    ),
    // Abono a avance modal
    e(Modal, { show: showAbonoModal, onClose: () => setShowAbonoModal(false), title: 'Registrar abono al avance' },
      e(AbonoForm, { onSave: saveAbono, onCancel: () => setShowAbonoModal(false) })
    ),
    // Abono a Capital modal
    e(Modal, { show: showAbonoCapitalModal, onClose: closeAbonoCapital, title: 'Abono a capital' },
      (() => {
        // La distribucion del abono: la tabla de la app; tipo y estado como etiquetas, sin mayusculas.
        const TIPO_ABONO = { compra: 'Compra', diferida: 'Diferida', avance: 'Avance' };
        const detalleTable = (detalle) => e('table', { className: 'mf-tabla' },
          e('thead', null, e('tr', null,
            e('th', null, 'Tipo'),
            e('th', null, 'Descripción'),
            e('th', { className: 'r' }, 'Saldo'),
            e('th', { className: 'r' }, 'Se aplica'),
            e('th', null, 'Estado')
          )),
          e('tbody', null,
            detalle.map((d, i) =>
              e('tr', { key: i },
                e('td', null, e('span', { className: 'ds-chip ds-chip-neutral' }, TIPO_ABONO[d.tipo] || DS.capital(String(d.tipo || '')))),
                e('td', null, d.descripcion),
                e('td', { className: 'r ds-num' }, fmtCOP(d.saldoOriginal)),
                e('td', { className: 'r ds-num fuerte' }, fmtCOP(d.montoAplicado)),
                e('td', null, d.cubierto === 'total'
                  ? e('span', { className: 'ds-chip ds-chip-good' }, 'Liquidado')
                  : e('span', { className: 'ds-chip ds-chip-neutral' }, 'Parcial'))
              )
            )
          )
        );
        const sobrante = (n) => e('div', { className: 'mf-nota aviso' }, e(Ico, { name: 'alert', size: 14, color: 'var(--warn)' }),
          e('span', null, 'Sobrante (sin deudas donde aplicar): ', e('strong', null, fmtCOP(n))));

        if (abonoCapitalResult) return e('div', null,
          e('div', { className: 'mf-titulo' }, e(Ico, { name: 'check-circle', size: 18, color: 'var(--good)' }), 'Abono aplicado correctamente'),
          e('p', { className: 'mf-intro' }, 'Monto aplicado: ', e('strong', null, fmtCOP(abonoCapitalResult.aplicado))),
          abonoCapitalResult.restante > 0 && sobrante(abonoCapitalResult.restante),
          abonoCapitalResult.bolsilloLiberado > 0 && e('div', { className: 'mf-nota' }, e('span', null, 'Se liberaron del bolsillo: ', e('strong', null, fmtCOP(abonoCapitalResult.bolsilloLiberado)), ' (disponibles de nuevo)')),
          e('div', { className: 'mf-bloque' },
            e('div', { className: 'mf-bloque-t' }, 'Distribución del abono'),
            detalleTable(abonoCapitalResult.detalle),
            abonoCapitalResult.detalle.filter(d => d.tipo === 'compra' && d.cubierto === 'total').length > 0 &&
              e('div', { className: 'mf-nota' }, 'Las compras liquidadas quedaron marcadas como pagadas.')
          ),
          e('div', { className: 'modal-actions' },
            e('button', { className: 'btn btn-primary', onClick: closeAbonoCapital }, 'Cerrar')
          )
        );

        const montoNum = parseFloat(abonoCapitalMonto) || 0;
        const previewValido = abonoCapitalPreview && !abonoCapitalPreview.error && montoNum > 0;
        return e('form', { onSubmit: (ev) => { ev.preventDefault(); if (previewValido) submitAbonoCapital(); } },
          e('p', { className: 'mf-intro' },
            'El abono se distribuye en orden: 1° compras nacionales (las más antiguas primero), 2° compras internacionales, 3° cuotas diferidas y 4° avances.'
          ),
          e('div', { className: 'form-row' },
            e('div', { className: 'form-group' },
              e('label', { className: 'form-label' }, 'Fecha'),
              e('input', { type: 'date', className: 'form-input', value: abonoCapitalFecha, onChange: ev => setAbonoCapitalFecha(ev.target.value), required: true })
            ),
            e('div', { className: 'form-group' },
              e('label', { className: 'form-label' }, 'Monto'),
              e(MoneyInput, { value: abonoCapitalMonto, onChange: val => setAbonoCapitalMonto(val), required: true, placeholder: 'Ej: 1.000.000' })
            )
          ),
          // Resumen EN VIVO: se actualiza conforme cambias el monto, sin pulsar nada.
          (() => {
            if (montoNum <= 0) return null;
            if (!abonoCapitalPreview) return e('div', { className: 'form-hint' }, 'Calculando la distribución…');
            if (abonoCapitalPreview.error) return e('div', { className: 'mf-error' }, abonoCapitalPreview.error);
            if (!abonoCapitalPreview.detalle || abonoCapitalPreview.detalle.length === 0) return e('div', { className: 'form-hint aviso' }, 'No hay deudas donde aplicar este abono.');
            return e('div', { className: 'mf-bloque' },
              e('div', { className: 'mf-bloque-t' }, 'Se aplicará así (', fmtCOP(abonoCapitalPreview.aplicado), ')'),
              detalleTable(abonoCapitalPreview.detalle),
              abonoCapitalPreview.restante > 0 && sobrante(abonoCapitalPreview.restante),
              abonoCapitalPreview.bolsilloLiberado > 0 && e('div', { className: 'mf-nota' }, e('span', null, 'Se liberarán ', e('strong', null, fmtCOP(abonoCapitalPreview.bolsilloLiberado)), ' del bolsillo (quedarán disponibles).'))
            );
          })(),
          e('div', { className: 'modal-actions' },
            e('button', { type: 'button', className: 'btn', onClick: closeAbonoCapital }, 'Cancelar'),
            e('button', { type: 'submit', className: 'btn btn-success', disabled: abonoCapitalSaving || !previewValido }, abonoCapitalSaving ? 'Aplicando…' : 'Aplicar abono a capital')
          )
        );
      })()
    ),
    // Bolsillo modal (soporta compras regulares, diferidas y avances)
    (() => {
      if (!bolsilloCompra) return e(Modal, { show: showBolsilloModal, onClose: () => setShowBolsilloModal(false), title: 'Bolsillo' });
      var isAvance = !!bolsilloCompra._isAvance;
      var isDif = bolsilloCompra.estado === 'diferida';
      var isCuotaTarget = isDif || isAvance;
      // Detección de moneda: la compra es "USD pura" si valor_usd > 0 y valor_cop = 0/null.
      // Para diferidas USD, el target USD se calcula prorrateando valor_usd / num_cuotas.
      var esUsdBol = !!(bolsilloCompra.valor_usd && bolsilloCompra.valor_usd > 0 && !bolsilloCompra.valor_cop);
      var fmtBol = (n) => esUsdBol
        ? 'USD $' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0)
        : fmtCOP(n || 0);
      var targetCop = bolsilloCompra._bolsilloTarget || (isCuotaTarget ? (bolsilloCompra.cuotaCorte || bolsilloCompra.valor_cop) : ((bolsilloCompra.valor_cop || 0) - (bolsilloCompra.monto_reversado || 0)));
      var targetUsd = isCuotaTarget && bolsilloCompra.cuotas_total
        ? (bolsilloCompra.valor_usd || 0) / bolsilloCompra.cuotas_total
        : (bolsilloCompra.valor_usd || 0);
      var target = esUsdBol ? targetUsd : targetCop;
      var mb = esUsdBol ? (bolsilloCompra.monto_bolsillo_usd || 0) : (bolsilloCompra.monto_bolsillo || 0);
      // Helper: construir body con cuota_num y moneda
      var mkBody = function(monto) {
        var b = { monto_bolsillo: monto, moneda: esUsdBol ? 'USD' : 'COP' };
        if ((isDif || isAvance) && bolsilloCompra.cuota_num) b.cuota_num = bolsilloCompra.cuota_num;
        return b;
      };
      var bState = isCuotaTarget
        ? (mb >= target ? 'bolsillo' : mb > 0 ? 'bolsillo_parcial' : 'pendiente')
        : bolsilloCompra.estado;
      var modalTitle = (bState === 'pendiente' ? 'Apartar en el bolsillo' : bState === 'bolsillo' ? 'Retirar del bolsillo' : 'Gestionar el bolsillo') + (esUsdBol ? ' (USD)' : '');
      var endpoint = isAvance ? '/avances/' + bolsilloCompra.id + '/bolsillo' : bolsilloCompra._isDiferida ? '/diferidas/' + bolsilloCompra.id + '/bolsillo' : '/compras/' + bolsilloCompra.id + '/bolsillo';
      return e(Modal, { show: showBolsilloModal, onClose: () => setShowBolsilloModal(false), title: modalTitle },
        e('div', null,
          e('div', { className: 'mf-ficha mf-bolsillo' },
            e('div', { className: 'd' }, bolsilloCompra.descripcion),
            isAvance && bolsilloCompra.cuota_num && e('div', { className: 's' }, 'Cuota ' + bolsilloCompra.cuota_num + '/' + (bolsilloCompra.cuotas_total || '?')),
            isDif && bolsilloCompra.cuota_num && e('div', { className: 's' }, 'Cuota ' + badgeCuotaLabel(bolsilloCompra.cuota_num, bolsilloCompra.cuotas_total, bolsilloCompra.reprog_total)),
            isDif && bolsilloCompra.persona_id && e('div', { className: 's' }, 'Parte de: ' + (bolsilloCompra.persona_nombre || 'Tercero')),
            e('div', { className: 'v ds-num' }, (isCuotaTarget ? 'Cuota: ' : 'Total: '), fmtBol(target)),
            isDif && !esUsdBol && target !== bolsilloCompra.valor_cop && e('div', { className: 's' }, 'Valor total de la compra: ' + fmtCOP(bolsilloCompra.valor_cop)),
            isDif && esUsdBol && e('div', { className: 's' }, 'Valor total de la compra: USD $' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(bolsilloCompra.valor_usd)),
            mb > 0 && e('div', { className: 'ok' }, 'Apartado actualmente: ', fmtBol(mb))
          ),
          bState === 'pendiente' && e('div', null,
            e('button', { type: 'button', className: 'btn btn-success mf-ancho', onClick: () => {
              api(endpoint, { method: 'PUT', body: mkBody(target) })
                .then(() => { setShowBolsilloModal(false); refreshAll(); toast((isAvance ? 'Cuota' : 'Compra') + ' apartada en bolsillo'); });
            } }, 'Apartar todo (' + fmtBol(target) + ')'),
            e('div', { className: 'mf-o' }, 'o apartar un monto parcial:')
          ),
          bState === 'bolsillo' && e('p', { className: 'mf-intro' },
            'Ingresa el nuevo monto apartado (menor al total para parcial, 0 para quitar):'
          ),
          bState === 'bolsillo_parcial' && e('button', { type: 'button', className: 'btn btn-success mf-ancho', onClick: () => {
              api(endpoint, { method: 'PUT', body: mkBody(target) })
                .then(() => { setShowBolsilloModal(false); refreshAll(); toast('Apartado en bolsillo'); });
            } }, 'Apartar restante (' + fmtBol(target - mb) + ')'),
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, (bState === 'bolsillo_parcial' ? 'Monto a agregar' : 'Monto apartado') + (esUsdBol ? ' (USD)' : '')),
            e(MoneyInput, { value: bolsilloMonto, onChange: val => setBolsilloMonto(val), placeholder: esUsdBol ? 'Ej: 50.00' : 'Ej: 50.000' }),
            (() => {
              var val = parseFloat(bolsilloMonto) || 0;
              if (!val) return null;
              if (bState === 'bolsillo_parcial') {
                var totalR = mb + val;
                return totalR >= target
                  ? e('div', { className: 'form-hint' }, 'Total resultante: ' + fmtBol(totalR) + ' · cubre el total')
                  : e('div', { className: 'form-hint aviso' }, 'Total resultante: ' + fmtBol(totalR) + ' · faltaría: ' + fmtBol(target - totalR));
              }
              return val < target
                ? e('div', { className: 'form-hint aviso' }, 'Faltaría: ' + fmtBol(target - val))
                : e('div', { className: 'form-hint' }, 'Cubre el total: quedará como bolsillo completo');
            })()
          ),
          e('div', { className: 'modal-actions' },
            bState !== 'pendiente' && e('button', { type: 'button', className: 'btn btn-danger', onClick: () => {
              api(endpoint, { method: 'PUT', body: mkBody(0) })
                .then(() => { setShowBolsilloModal(false); refreshAll(); toast('Bolsillo removido'); });
            } }, 'Quitar de bolsillo'),
            e('button', { type: 'button', className: 'btn', onClick: () => setShowBolsilloModal(false) }, 'Cancelar'),
            e('button', { type: 'button', className: 'btn btn-primary', onClick: saveBolsillo }, 'Guardar')
          )
        )
      );
    })(),
    // Modal de edición de fecha de pago (override por ciclo)
    e(Modal, {
      show: showFechaPagoModal,
      onClose: () => setShowFechaPagoModal(false),
      title: 'Fecha de pago',
      subtitulo: tarjeta.nombre + ' · ciclo de ' + DS.mesLargo(ciclo)
    },
      e('div', null,
        e('p', { className: 'mf-intro' },
          'Si la fecha que muestra el banco en el extracto difiere de la calculada (festivos, fines de semana), fíjala aquí. Solo afecta a este ciclo, no a los demás meses ni a otros cálculos.'
        ),
        e('div', { className: 'form-group' },
          e('label', { className: 'form-label' }, 'Fecha de pago'),
          e('input', {
            type: 'date',
            className: 'form-input',
            value: fechaPagoInput,
            onChange: (ev) => setFechaPagoInput(ev.target.value)
          }),
          data.fechaPago && (data.fechaPago.esManual || data.fechaPago.esEstimada) && e('div', { className: 'form-hint' }, data.fechaPago.esManual ? 'Hoy esta fecha está fijada a mano.' : FECHA_ESTIMADA)
        ),
        e('div', { className: 'modal-actions' },
          data.fechaPago && data.fechaPago.esManual && e('button', {
            type: 'button',
            className: 'btn btn-danger',
            onClick: () => {
              api('/extractos/fecha-pago-custom', { method: 'PUT', body: { tarjeta_id: tarjeta.id, ciclo, fecha_pago: null } })
                .then(() => { setShowFechaPagoModal(false); refreshAll(); toast('Se quitó la fecha fijada'); });
            }
          }, 'Quitar la fecha fijada'),
          e('button', { type: 'button', className: 'btn', onClick: () => setShowFechaPagoModal(false) }, 'Cancelar'),
          e('button', {
            type: 'button',
            className: 'btn btn-primary',
            onClick: () => {
              if (!fechaPagoInput) { toast('Selecciona una fecha válida'); return; }
              api('/extractos/fecha-pago-custom', { method: 'PUT', body: { tarjeta_id: tarjeta.id, ciclo, fecha_pago: fechaPagoInput } })
                .then(() => { setShowFechaPagoModal(false); refreshAll(); toast('Fecha de pago actualizada'); });
            }
          }, 'Guardar')
        )
      )
    )
  );
}
