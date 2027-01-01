// public/js/formularios.js — Formularios de captura: compra, avance, abono, diferida,
// reprogramacion de saldo y persona.

// Atajos de fecha (v7.1.2) bajo el campo Fecha al REGISTRAR una compra o un avance: Hoy, Ayer y
// Anteayer. Fechas LOCALES contadas desde todayISO() (nunca toISOString: en Colombia salta al dia
// siguiente despues de las 19:00). El activo se DERIVA de la fecha del campo, sin estado propio
// (CompraForm tiene sus ranuras fijas): una fecha escrita a mano que no sea ninguna de las tres deja
// los tres apagados. Solo escriben el campo: el ciclo se sigue derivando de la fecha.
function atajosFecha(fecha, setFecha) {
  const haceDias = (n) => {
    const d = new Date(todayISO() + 'T12:00:00');
    d.setDate(d.getDate() - n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  return e('div', { className: 'mf-atajos', role: 'group', 'aria-label': 'Fecha rápida' },
    [['Hoy', 0], ['Ayer', 1], ['Anteayer', 2]].map(([nombre, n]) => {
      const f = haceDias(n);
      return e('button', { key: nombre, type: 'button', className: fecha === f ? 'activa' : '', 'aria-pressed': fecha === f, onClick: () => setFecha(f) }, nombre);
    }));
}

function CompraForm({ item, personas, ciclo, tarjeta, onSave, onCancel }) {
  const [fecha, setFecha] = useState(item ? item.fecha : todayISO());
  const [descripcion, setDescripcion] = useState(item ? item.descripcion : '');
  const [notaPersonal, setNotaPersonal] = useState(item ? (item.nota_personal || '') : '');
  // Tasa de interés intl congelada por compra (se muestra/edita como % mensual). Vacío = usa la global.
  const [tasaIntl, setTasaIntl] = useState(item && item.tasa_intl != null ? String(parseFloat((item.tasa_intl * 100).toFixed(6))) : '');
  const [valorCop, setValorCop] = useState(item ? item.valor_cop : '');
  const [valorUsd, setValorUsd] = useState(item ? (item.valor_usd || '') : '');
  const [tasaUsd, setTasaUsd] = useState(item ? (item.tasa_usd || '') : '');
  const [personaId, setPersonaId] = useState(item ? (item.persona_id || '') : '');
  const [notas, setNotas] = useState(item ? (item.notas || '') : '');
  // Ciclo manual (avanzado): vacío = el ciclo se deriva de la fecha. Con valor "YYYY-MM" la
  // compra pertenece a ese ciclo sin importar su fecha (cuotas reprogramadas por el banco que
  // se pagan en otro ciclo). Solo se ofrece al editar una compra individual de 1 cuota.
  const [cicloManualVal, setCicloManualVal] = useState(item && item.ciclo_manual ? item.ciclo : '');
  // Spillover / "canje retrasado" al corte siguiente: el banco a veces factura una compra hecha el
  // último día del corte en el extracto del mes SIGUIENTE. Al marcar este checkbox (SOLO al crear una
  // compra individual de 1 cuota), la compra se registra en el ciclo siguiente al natural de su fecha
  // (ciclo_manual=1) conservando su fecha real; el candado de "ciclo cerrado" se evalúa entonces contra
  // ese ciclo destino (que está abierto), tanto en el frontend como en el backend (que ya valida el destino).
  const [facturaSiguienteCorte, setFacturaSiguienteCorte] = useState(false);
  // Checkbox unificado: marca la compra como internacional (acumula intereses) y opcionalmente
  // permite registrar valor USD + tasa (datos informativos, no obligatorios).
  const [esInternacional, setEsInternacional] = useState(item ? !!(item.es_internacional || item.valor_usd) : false);
  // Al editar una diferida, el número real de cuotas viene en cuotas_total (num_cuotas no
  // existe en la fila compra). Lo usamos para que el campo (bloqueado en edición) muestre
  // el valor correcto y la lógica de estado trate la compra como diferida.
  const [numCuotas, setNumCuotas] = useState(item ? (item.num_cuotas || item.cuotas_total || 1) : 1);
  const [cobrarIntereses, setCobrarIntereses] = useState(true);
  const [dividir, setDividir] = useState(item && item._isGrupo ? true : false);
  // División "first-class": UN solo arreglo de filas donde el titular es una fila más con el
  // valor especial persona_id='personal' (los terceros usan su id real). Cada fila se elige en
  // el mismo dropdown, se borra con el mismo "×" y entra en la misma matemática: la suma de
  // TODAS las filas debe ser exactamente el Valor COP. Si no hay fila "Mi parte", el titular no
  // asume nada (un faltante se muestra en rojo y bloquea el guardado — no se le asigna solo).
  const [splits, setSplits] = useState(() => {
    if (item && item._isGrupo) {
      const sp = item._partes.map(p => ({ persona_id: p.persona_id ? String(p.persona_id) : 'personal', monto: String(p.valor_cop) }));
      return sp.length > 0 ? sp : [{ persona_id: '', monto: '' }];
    }
    return [{ persona_id: '', monto: '' }];
  });
  const lastUsdField = useRef(null); // tracks which field was edited last: 'usd', 'tasa', 'cop'
  // Soft lock de ciclo cerrado: confirmación con MODAL NATIVO (no window.confirm). El ref evita el
  // desfase asíncrono de setState al re-disparar submit() desde el botón "Confirmar edición".

  // Candado estructural de ciclo CERRADO (≠ pagado): la compra pertenece a un ciclo anterior al
  // vigente de su tarjeta — el banco YA generó ese extracto, esté pagado o no. Todos los campos
  // estructurales (fecha, valores, persona, intl, dividir, ciclo, cuotas) van bloqueados y opacos;
  // solo quedan editables el Nombre en el Extracto y las notas (el backend ignora el resto de
  // todas formas: PUT endurecido, espejo del form de Avances). Los grupos sin .ciclo propio usan
  // el ciclo de la vista desde la que se abrieron.
  // El vigente CONSCIENTE del corte adelantado lo entrega el backend (ciclo_vigente, derivado de
  // cortes_custom). item.ciclo ya viene del motor consciente del corte → comparar ambos sella sólo
  // los ciclos realmente cerrados y deja 100% editables las compras que el corte empujó al vigente
  // (ej. las del 19-20 que pasaron al mes siguiente). Fallback al cálculo teórico local sólo si el
  // backend no envió ciclo_vigente (robustez).
  const vigenteTarjeta = tarjeta && (tarjeta.ciclo_vigente || cicloVigente(tarjeta.dia_corte));
  // v5.8.0: la detección de "ciclo cerrado por tiempo" quedó DEROGADA como fuente de bloqueos. Un mes
  // que ya cortó pero sigue impago es plenamente editable — entre el corte y la fecha límite hay ~2
  // semanas en las que registrar lo que faltó es lo normal. El único cierre es el ciclo PAGADO, y de eso
  // manda el backend (403), que es quien conoce el estado real del extracto: el formulario ya no
  // pre-bloquea ni pide confirmaciones por el calendario.
  // SOFT LOCK (v4.7.5): downgrade del candado. Los campos estructurales de un ciclo cerrado YA NO se
  // deshabilitan — el usuario puede corregir errores de tipeo del pasado; al guardar se confirma (submit)
  // y el backend acepta el PUT completo (solo conserva el candado de PAGADOS). Por eso isCicloCerrado
  // —que gobierna disabled/opacidad de TODOS los inputs de abajo— queda fijo en false.
  const isCicloCerrado = false;
  // "Libertad total" de cuotas: en edición el campo Cuotas queda libre para compras individuales
  // sin abonos — 1→N convierte, N→M reprograma y N→1 revierte; cada acción la ejecuta su
  // endpoint transaccional DESPUÉS del PUT, conservando SIEMPRE la fila original de la compra
  // (fecha/registro intactos: la prelación de pagos del banco depende del orden cronológico real).
  // v5.8.0: ya NO se exige el ciclo vigente. Si la compra se puede registrar en un mes impago, se puede
  // poner a cuotas ahí mismo; el endpoint rechaza solo si el extracto está PAGADO.
  // Grupos, abonos parciales y terceros con reembolso siguen fuera (cada endpoint
  // los rechaza). USD: una compra internacional de Visa (valor_cop>0 + USD informativo) SÍ puede
  // diferirse (la amortización corre sobre el COP); solo se excluye la compra USD PURA (sin valor
  // en pesos, ej. MC/Amex dual), que no es amortizable en COP.
  const esUsdPura = !!(item && item.valor_usd > 0 && !(item.valor_cop > 0));
  // Cuotas del plan YA FACTURADAS por el banco (backend, GET /compras: su corte cayo en un ciclo
  // anterior al vigente). Este campo cambia el plan COMPLETO desde el origen, asi que con >=1 cuota
  // facturada borraria cuotas que el banco ya cobro: se bloquea y se manda a "Reprogramar saldo
  // restante" (Diferidas), que sella lo facturado y solo reprograma el saldo. Cubre las DOS
  // transiciones -N->M y N->1-, porque revertir tiene exactamente el mismo efecto destructivo.
  // El criterio lo calcula el BACKEND para que sea el mismo que la `k` de reprogramar-saldo.
  const cuotasFacturadas = item ? (parseInt(item.cuotas_facturadas, 10) || 0) : 0;
  const yaFacturoCuotas = cuotasFacturadas >= 1;
  const cuotasEditables = !!item && !item._isGrupo && !esUsdPura && !((item.monto_abonado || 0) > 0) && !yaFacturoCuotas;
  // Cuotas con las que la compra está HOY en la BD (diferida → su total real; si no, 1).
  const cuotasOriginales = item ? ((item.estado === 'diferida' || item.diferida_id) ? (parseInt(item.cuotas_total || item.num_cuotas, 10) || 1) : 1) : 1;

  // Asistente INTL: cargamos al montar el form la lista de descripciones que ya tienen
  // alguna compra marcada como es_internacional=1 en la DB (real-time, auto-aprende/desaprende).
  const [intlDescripciones, setIntlDescripciones] = useState([]);
  useEffect(() => {
    api('/compras/intl-descripciones').then(setIntlDescripciones).catch(() => setIntlDescripciones([]));
  }, []);

  // Autocompletado del "Nombre en el Extracto": nombres distintos ya usados en compras, para
  // sugerirlos en un dropdown custom mientras el usuario escribe (ej. "A" → APPLE.COM/US, AMAZON).
  const [nombresUnicos, setNombresUnicos] = useState([]);
  useEffect(() => {
    // Aislado por tarjeta: solo descripciones ya usadas en ESTA tarjeta (no mezcla el historial entre
    // tarjetas — estando en la Visa no sugiere nombres de la RappiCard). Sin tarjeta → global (fallback
    // defensivo; al registrar un movimiento siempre hay una tarjeta activa). Re-fetch si cambia la tarjeta.
    const tid = tarjeta && tarjeta.id;
    api('/compras/nombres-unicos' + (tid ? '?tarjeta_id=' + tid : '')).then(setNombresUnicos).catch(() => setNombresUnicos([]));
  }, [tarjeta && tarjeta.id]);
  // Visibilidad del dropdown de autocompletado (solo con foco + coincidencias).
  const [descSugAbierto, setDescSugAbierto] = useState(false);

  // TRM del día (Tasa Representativa del Mercado) — se consulta del backend que la trae
  // del dataset abierto del Banco República. Si no responde, usa el valor guardado en config.
  // Se usa como fallback automático cuando el usuario marca compra internacional en una
  // tarjeta dual (Mastercard/Amex Bancolombia) y deja vacío el campo Tasa USD.
  // v5.8.0: la TRM se pide para la FECHA DE LA COMPRA, no para hoy. Al poder registrar días atrás, usar
  // la de hoy metía un error real (6-jul-2026: $3.334,93 vs $3.144,14 el 1-ago, ~6%). Se re-consulta al
  // cambiar la fecha. Si esa fecha no tiene dato (feriado sin publicar, sin conexión) se cae a la TRM
  // del día, marcándolo, en vez de dejar al usuario sin referencia.
  const [trmInfo, setTrmInfo] = useState(null);
  // /trm-actual es el ÚNICO escritor de la TRM que el dashboard usa para estimar el cupo en pesos, y
  // este formulario era su único llamador. Al pasar a pedir la TRM por fecha, ese caché se habría
  // quedado congelado envejeciendo en silencio: se conserva una llamada al montar solo para refrescarlo.
  useEffect(() => { api('/trm-actual').catch(() => {}); }, []);
  useEffect(() => {
    let vivo = true;
    const aplicar = (r, deFecha) => { if (vivo) setTrmInfo(r && r.trm ? Object.assign({}, r, { de_fecha_compra: !!deFecha }) : null); };
    if (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      api('/trm-fecha?fecha=' + fecha)
        .then(r => {
          if (r && r.ok && r.trm) return aplicar(r, true);
          return api('/trm-actual').then(r2 => aplicar(r2, false));
        })
        .catch(() => { if (vivo) setTrmInfo(null); });
    } else {
      api('/trm-actual').then(r => aplicar(r, false)).catch(() => { if (vivo) setTrmInfo(null); });
    }
    return () => { vivo = false; };
  }, [fecha]);

  function onUsdChange(val) { lastUsdField.current = 'usd'; setValorUsd(val); }
  function onTasaChange(val) { lastUsdField.current = 'tasa'; setTasaUsd(val); }
  function onCopUsdChange(val) { lastUsdField.current = 'cop'; setValorCop(val); }

  // Auto-calculate the missing field based on the other two — solo si la compra es intl
  // y el usuario está completando los campos USD opcionales.
  // En tarjetas duales (MC/Amex) la moneda nativa es USD y valor_cop puede quedar en 0,
  // por lo que NO auto-calculamos COP a partir de USD*tasa (evita pisar el 0 esperado).
  const _frEarly = tarjeta && tarjeta.franquicia ? tarjeta.franquicia.toLowerCase() : '';
  const _isDualEarly = _frEarly.includes('mastercard') || _frEarly.includes('amex') || _frEarly.includes('american express');
  useEffect(() => {
    if (!esInternacional) return;
    if (_isDualEarly) return; // no auto-cálculo recíproco en tarjetas duales
    const field = lastUsdField.current;
    if (!field) return;
    const usd = parseFloat(valorUsd);
    const tasa = parseFloat(tasaUsd);
    const cop = parseFloat(valorCop);
    if (field === 'cop' && usd > 0 && cop > 0) {
      // Editó COP teniendo USD → deriva la tasa (COP/USD).
      const calc = Math.round(cop / usd);
      if (calc !== Math.round(tasa)) setTasaUsd(calc);
    } else if (field === 'usd' && usd > 0) {
      // Editó USD: si ya hay tasa, recalcula COP (USD×tasa). Si NO hay tasa pero sí COP, deriva la
      // tasa (COP/USD) — el caso que faltaba. Tras derivarla marcamos 'cop' como último campo para
      // que la siguiente pasada de este efecto NO vuelva a recalcular COP: evita pisar el valor que
      // el usuario escribió (por el redondeo de ida y vuelta) y corta el posible loop.
      if (tasa > 0) {
        const calc = Math.round(usd * tasa);
        if (calc !== Math.round(cop)) setValorCop(calc);
      } else if (cop > 0) {
        const calc = Math.round(cop / usd);
        if (calc !== Math.round(tasa)) { setTasaUsd(calc); lastUsdField.current = 'cop'; }
      }
    } else if (field === 'tasa' && usd > 0 && tasa > 0) {
      // Editó la tasa → recalcula COP (USD×tasa).
      const calc = Math.round(usd * tasa);
      if (calc !== Math.round(cop)) setValorCop(calc);
    }
  }, [valorUsd, tasaUsd, valorCop, esInternacional, _isDualEarly]);

  async function submit(ev) {
    if (ev) ev.preventDefault(); // ev puede venir undefined cuando lo re-dispara el modal de confirmación
    const totalCop = parseFloat(valorCop) || 0;

    // USD/Tasa son opcionales — solo se guardan si la compra es intl y el usuario los proveyó.
    const usdNum = esInternacional && valorUsd !== '' && !isNaN(parseFloat(valorUsd)) ? parseFloat(valorUsd) : null;
    // Fallback de tasa: si la compra es internacional + tarjeta dual + tasaUsd vacía,
    // usamos la TRM del día (consultada en mount). Se guarda como tasa_usd informativa.
    let tasaNum = esInternacional && tasaUsd !== '' && !isNaN(parseFloat(tasaUsd)) ? parseFloat(tasaUsd) : null;
    if (tasaNum == null && esInternacional && _isDualEarly && trmInfo && trmInfo.trm) {
      tasaNum = Math.round(trmInfo.trm);
    }
    // Tasa de interés intl congelada (snapshot): el usuario la escribe como % (ej. 2.0849) y se guarda
    // como decimal (0.020849). Solo si la compra es internacional y el usuario la proveyó.
    const tasaIntlNum = (esInternacional && tasaIntl !== '' && !isNaN(parseFloat(tasaIntl))) ? (parseFloat(tasaIntl) / 100) : null;

    // Spillover / "canje retrasado": ciclo destino cuando el banco factura la compra en el corte
    // SIGUIENTE (checkbox, al CREAR — Fase 2: aplica a 1 cuota, DIFERIDAS y DIVIDIDAS). Es el ciclo
    // siguiente al natural de la fecha (consciente del corte adelantado). null si no aplica → el ciclo
    // se auto-deriva de la fecha (comportamiento normal). Se reutiliza en la validación, el payload de
    // la compra (ciclo + ciclo_manual) y el fecha_primer_corte de las diferidas (corte del ciclo destino).
    const cicloSpilloverBody = (!item && facturaSiguienteCorte && tarjeta)
      ? cicloSiguiente(cicloDeFecha(tarjeta, fecha))
      : null;

    // Candado de ciclo cerrado al CREAR: si la fecha cae en un ciclo anterior al vigente, el banco
    // ya facturó ese extracto (el backend rechaza el POST con 403). Validar ANTES de crear nada
    // evita dejar una diferida huérfana (en el flujo de cuotas la diferida se crea primero).
    // v5.8.0: se retiraron DOS fricciones que nacían del calendario y no del estado real de la deuda:
    // la validación que impedía CREAR con una fecha de un ciclo ya cortado, y el modal de confirmación
    // al EDITAR una compra de ese mes. Mientras el extracto no esté pagado no hay nada que proteger, y
    // el backend sigue siendo la autoridad: si el mes está pagado responde 403 y el error se muestra.

    // Conversión: grupo dividido con "Dividir" DESMARCADO → fusionar en compra personal.
    // El backend hace el merge transaccional (suma valores + bolsillo, maneja diferidas).
    if (item && item._isGrupo && !dividir) {
      onSave({ _mergePersonal: true, _grupoId: item._grupoId });
      return;
    }

    // ── Validaciones estrictas del modo dividido (blindan la BD contra registros corruptos) ──
    // Aplican tanto al crear como al editar un grupo. NO aplican al merge-personal (dividir=false).
    if (dividir) {
      // 1) Toda fila debe tener un responsable elegido (evita "registros fantasma" sin nombre).
      if (splits.length === 0 || splits.some(sp => !sp.persona_id)) {
        toastErr('Cada fila debe tener un responsable (una persona o "Mi parte (Yo)"); elimina las filas sobrantes o desmarca la casilla de dividir.');
        return;
      }
      // 2) Sin repetidos: ni la misma persona ni "Mi parte" pueden ir en dos filas
      //    (el dropdown ya los excluye; esto es la defensa al guardar).
      const idsSeleccionados = splits.map(sp => String(sp.persona_id));
      if (new Set(idsSeleccionados).size !== idsSeleccionados.length) {
        toastErr('No puedes asignar al mismo responsable varias veces en una compra dividida. Por favor, suma sus montos en una sola fila.');
        return;
      }
    }

    // ── Cuadre del modo dividido (first-class) ──
    // La suma de TODAS las filas (terceros + "Mi parte" si existe) debe ser EXACTAMENTE el
    // Valor COP. Redondeo POR PARTE: cada monto se valida con el valor que realmente se guardará
    // (el payload hace Math.round por parte) — el cuadre nunca falla por decimales. Si no hay
    // fila "Mi parte", el titular no asume nada: el faltante bloquea aquí con error.
    let miParteFinal = 0;
    if (dividir) {
      const hayFilaPersonal = splits.some(sp => sp.persona_id === 'personal');
      miParteFinal = Math.round(parseFloat((splits.find(sp => sp.persona_id === 'personal') || {}).monto) || 0);
      const sumTerceros = splits.reduce((s, sp) => s + (sp.persona_id !== 'personal' ? Math.round(parseFloat(sp.monto) || 0) : 0), 0);
      const diff = Math.round(totalCop) - sumTerceros - miParteFinal;
      if (diff !== 0) {
        toastErr((diff > 0 ? 'Falta asignar ' + fmtCOP(diff) : 'Las partes exceden el total en ' + fmtCOP(Math.abs(diff)))
          + ': las filas suman ' + fmtCOP(sumTerceros + miParteFinal) + ' y el Valor COP es ' + fmtCOP(Math.round(totalCop)) + '. '
          + ((diff > 0 && !hayFilaPersonal) ? 'Ajusta los montos o agrega una fila "Mi parte (Yo)" si vas a asumir lo que falta.' : 'Ajusta los montos de las filas.'));
        return;
      }
    }

    // Edicion de grupo existente: diff splits vs originales, sin crear nuevas diferidas.
    // Desglose first-class → contrato del backend: la fila "Mi parte" viaja como remainder
    // (parte personal) y las demás como splits de terceros.
    if (dividir && splits.length > 0 && item && item._isGrupo) {
      const remainder = miParteFinal;
      onSave({
        _editGrupo: true,
        _grupoId: item._grupoId,
        _partesOriginales: item._partes,
        fecha, descripcion,
        valor_usd: usdNum,
        tasa_usd: tasaNum,
        es_internacional: esInternacional ? 1 : 0,
        splits: splits.filter(sp => sp.persona_id && sp.persona_id !== 'personal' && parseFloat(sp.monto) > 0),
        remainder,
        // Ciclo del grupo. Si el usuario fijó uno a mano en "Ciclo (avanzado)", viaja y se aplica a
        // TODAS las partes; si lo dejó vacío, va null y handleEditGrupo conserva el que ya tenían.
        ciclo: cicloManualVal || null,
        ciclo_manual: cicloManualVal ? 1 : 0
      });
      return;
    }

    // Split purchase: create one compra per persona + personal remainder ("Mi parte")
    if (dividir && splits.length > 0) {
      const remainder = miParteFinal;
      const grupoId = (crypto.randomUUID ? crypto.randomUUID() : 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
      const isDiferida = numCuotas > 1;

      // Si es diferida, crear una diferida por cada parte
      const diferidaIds = {};
      if (isDiferida && tarjeta) {
        const diaCorte = tarjeta.dia_corte || 30;
        // Spillover Fase 2: si el banco factura en el corte SIGUIENTE, cada diferida arranca en el corte
        // del ciclo DESTINO; si no, en el corte natural de la fecha. fecha_compra se conserva en la fecha
        // real (abajo) para que syncData paso 11 no reajuste este primer corte (solo recalcula si
        // fecha_compra != compra.fecha; aquí SIEMPRE coinciden → el desvío del spillover sobrevive).
        let fechaPrimerCorte;
        if (cicloSpilloverBody) {
          fechaPrimerCorte = corteDeCiclo(cicloSpilloverBody, diaCorte);
        } else {
          // Punto unico (cicloDeFecha): el plan arranca en el mes en que cae su compra.
          // El inline propio usaba ">=" y desalineaba el plan del ciclo de su compra el DIA del corte.
          fechaPrimerCorte = corteDeCiclo(cicloDeFecha(tarjeta, fecha), diaCorte);
        }

        const allParts = splits.filter(sp => sp.persona_id && sp.persona_id !== 'personal' && parseFloat(sp.monto) > 0)
          .map(sp => ({ key: sp.persona_id, monto: Math.round(parseFloat(sp.monto)) }));
        if (remainder > 0) allParts.push({ key: 'personal', monto: remainder });

        for (const part of allParts) {
          const dif = await api('/diferidas', { method: 'POST', body: {
            tarjeta_id: tarjeta.id, etiqueta: descripcion, monto: part.monto,
            tasa_mv: cobrarIntereses ? tarjeta.tasa_mv_diferidas : 0,
            num_cuotas: parseInt(numCuotas), fecha_compra: fecha,
            fecha_primer_corte: fechaPrimerCorte, estado: 'activo', notas: 'Creada desde compra dividida'
          }});
          diferidaIds[part.key] = dif.id;
        }
        toast('Diferidas creadas a ' + numCuotas + ' cuotas' + (cobrarIntereses ? '' : ' (sin intereses)'));
      }

      // Spillover Fase 2: cada parte de la compra dividida se registra en el ciclo DESTINO (siguiente)
      // con ciclo_manual=1 (para que syncData paso 5 no la re-derive de la fecha). El backend POST /compras
      // respeta ciclo_manual+ciclo por compra. Sin spillover → ciclo natural, sin ciclo_manual (igual que antes).
      const base = { fecha, descripcion, valor_usd: usdNum, tasa_usd: tasaNum, estado: isDiferida ? 'diferida' : 'pendiente', ciclo: cicloSpilloverBody || ciclo, ciclo_manual: cicloSpilloverBody ? 1 : 0, notas, nota_personal: notaPersonal || null, tasa_intl: tasaIntlNum, grupo_id: grupoId, es_internacional: esInternacional ? 1 : 0 };
      const compras = splits
        .filter(sp => sp.persona_id && sp.persona_id !== 'personal' && parseFloat(sp.monto) > 0)
        .map(sp => ({ ...base, persona_id: parseInt(sp.persona_id), valor_cop: Math.round(parseFloat(sp.monto)), diferida_id: diferidaIds[sp.persona_id] || null }));
      if (remainder > 0) compras.push({ ...base, persona_id: null, valor_cop: remainder, diferida_id: diferidaIds['personal'] || null });
      if (compras.length === 0) { toastErr('Agrega al menos una persona con monto'); return; }
      // Conversión: el usuario abrió una compra individual existente y activó "dividir".
      // Marcamos la compra original para que saveCompra la elimine antes de crear las
      // nuevas, evitando duplicados. (DELETE en cascada limpia diferida_id y bolsillo_cuotas.)
      if (item && !item._isGrupo && item.id) {
        compras._replaceItemId = item.id;
      }
      onSave(compras);
      return;
    }

    // Si tiene cuotas: crear diferida PRIMERO para obtener su id, luego la compra
    let diferida_id = null;
    if (numCuotas > 1 && !item && tarjeta) {
      const diaCorte = tarjeta.dia_corte || 30;
      // Spillover Fase 2: si el banco factura en el corte SIGUIENTE, la diferida arranca en el corte del
      // ciclo DESTINO; si no, en el corte natural de la fecha. fecha_compra se conserva en la fecha real
      // (abajo) para que syncData paso 11 no reajuste este primer corte. La compra vinculada toma el ciclo
      // destino via el payload (ciclo: cicloSpilloverBody || ... , ya existente).
      let fechaPrimerCorte;
      if (cicloSpilloverBody) {
        fechaPrimerCorte = corteDeCiclo(cicloSpilloverBody, diaCorte);
      } else {
        // Punto unico (cicloDeFecha): el plan arranca en el mes en que cae su compra.
        // El inline propio usaba ">=" y desalineaba el plan del ciclo de su compra el DIA del corte.
        fechaPrimerCorte = corteDeCiclo(cicloDeFecha(tarjeta, fecha), diaCorte);
      }
      const dif = await api('/diferidas', { method: 'POST', body: {
        tarjeta_id: tarjeta.id,
        etiqueta: descripcion,
        monto: totalCop,
        tasa_mv: cobrarIntereses ? tarjeta.tasa_mv_diferidas : 0,
        num_cuotas: parseInt(numCuotas),
        fecha_compra: fecha,
        fecha_primer_corte: fechaPrimerCorte,
        estado: 'activo',
        notas: 'Creada desde compra'
      }});
      // Si el plan no se pudo crear (p.ej. el mes ya está pagado), CORTAR aquí: seguir adelante
      // registraría la compra sin su plan de cuotas. El backend es quien decide (v5.8.0).
      if (!dif || dif.error || !dif.id) { toastErr((dif && dif.error) || 'No se pudo crear el plan de cuotas'); return; }
      diferida_id = dif.id;
      toast('Diferida creada a ' + numCuotas + ' cuotas' + (cobrarIntereses ? '' : ' (sin intereses)'));
    }

    // Estado dinámico:
    //  - Diferida (cuotas > 1, o se edita una compra que ya es diferida): siempre 'diferida'.
    //    Nota: al editar una diferida, item.num_cuotas viene undefined (el dato real es
    //    cuotas_total), por eso numCuotas cae a 1 — de ahí el chequeo de item.estado/diferida_id.
    //  - 1 cuota: se DERIVA del bolsillo ya apartado vs el total. Evita el bug de resetear
    //    'bolsillo'/'bolsillo_parcial' a 'pendiente' al editar cualquier detalle de la compra.
    // Libertad total de cuotas: la transición estructural NO la hace el PUT (solo guarda campos)
    // sino el endpoint dedicado que corresponda, después y de forma transaccional:
    //   1→N convertir-a-diferida · N→M reprogramar · N→1 revertir-diferida.
    const nuevasCuotas = parseInt(numCuotas, 10) || 1;
    const esConversion = !!(item && cuotasEditables && cuotasOriginales === 1 && nuevasCuotas > 1);
    const esReprogramacion = !!(item && cuotasEditables && cuotasOriginales > 1 && nuevasCuotas > 1 && nuevasCuotas !== cuotasOriginales && item.diferida_id);
    const esReversion = !!(item && cuotasEditables && cuotasOriginales > 1 && nuevasCuotas === 1);
    const esDiferidaFinal = (!esConversion && numCuotas > 1) || (item && (item.estado === 'diferida' || item.diferida_id));
    let estadoCalculado;
    if (esDiferidaFinal) {
      estadoCalculado = 'diferida';
    } else {
      const mbCop = item ? (item.monto_bolsillo || 0) : 0;
      const mbUsd = item ? (item.monto_bolsillo_usd || 0) : 0;
      const esUsdPura = (usdNum > 0) && !totalCop;
      const target = esUsdPura ? usdNum : totalCop;
      const bol = esUsdPura ? mbUsd : mbCop;
      estadoCalculado = (target > 0 && bol >= target) ? 'bolsillo' : (bol > 0 ? 'bolsillo_parcial' : 'pendiente');
    }

    // Save the compra con diferida_id vinculado
    const compraData = {
      fecha, descripcion, valor_cop: totalCop,
      valor_usd: usdNum,
      tasa_usd: tasaNum,
      persona_id: personaId ? parseInt(personaId) : null,
      estado: estadoCalculado,
      // Ciclo destino: prioridad al spillover ("canje retrasado": el banco facturó en el corte
      // siguiente) → ciclo_manual con el ciclo SIGUIENTE al natural de la fecha; luego el campo
      // "Ciclo (avanzado)" (edición); si ninguno, el backend auto-deriva el ciclo de la fecha.
      ciclo: cicloSpilloverBody || cicloManualVal || ciclo,
      ciclo_manual: (cicloSpilloverBody || cicloManualVal) ? 1 : 0,
      // El sufijo "Diferida a N cuotas" solo se añade al CREAR: en conversión lo pone su endpoint,
      // en reprogramación se sincroniza y en una edición normal de diferida no debe re-añadirse.
      notas: (!item && numCuotas > 1) ? (notas ? notas + ' | ' : '') + 'Diferida a ' + numCuotas + ' cuotas' : notas,
      diferida_id,
      es_internacional: esInternacional ? 1 : 0,
      nota_personal: notaPersonal || null,
      tasa_intl: tasaIntlNum
    };
    if (esConversion) compraData._convertirCuotas = { num_cuotas: nuevasCuotas, cobrar_intereses: !!cobrarIntereses };
    else if (esReprogramacion) compraData._reprogramarCuotas = { diferida_id: item.diferida_id, num_cuotas: nuevasCuotas };
    else if (esReversion) compraData._revertirCuotas = true;
    onSave(compraData);
  }

  const totalCopNum = parseFloat(valorCop) || 0;
  // Suma de TODAS las filas (incluida "Mi parte" si existe) con redondeo POR PARTE (= lo que
  // se guardará), igual que el submit. cuadreDiff: falta (>0) o sobra (<0) para el Valor COP.
  const totalSplits = splits.reduce((s, sp) => s + Math.round(parseFloat(sp.monto) || 0), 0);
  const miParteNum = Math.round(parseFloat((splits.find(sp => sp.persona_id === 'personal') || {}).monto) || 0);
  const cuadreDiff = Math.round(totalCopNum) - totalSplits;

  // ¿La tarjeta de la compra acumula intereses sobre compras intl en COP?
  // Por ahora solo Bancolombia Visa (validado contra extracto real).
  const _frForm = tarjeta && tarjeta.franquicia ? tarjeta.franquicia.toLowerCase() : '';
  const _dualForm = _frForm.includes('mastercard') || _frForm.includes('amex') || _frForm.includes('american express');
  const aplicaIntlForm = !!(tarjeta && tarjeta.banco && tarjeta.banco.toLowerCase().includes('bancolombia') && !_dualForm);
  const intlCheckboxLabel = aplicaIntlForm ? 'Compra internacional (acumula intereses)' : 'Compra internacional';

  // Asistente INTL — el hint solo se muestra si:
  //   1) La tarjeta seleccionada es Bancolombia Visa (candado por tarjeta: aplicaIntlForm).
  //   2) El usuario lleva al menos 3 caracteres en la descripción (evita falsos positivos).
  //   3) Alguna descripción histórica intl coincide (substring case-insensitive bidireccional).
  //   4) El checkbox de intl aún NO está marcado (sino el hint sería redundante).
  const descNorm = (descripcion || '').toLowerCase().trim();
  const intlHistMatch = descNorm.length >= 3 && intlDescripciones.some(d => d.includes(descNorm) || descNorm.includes(d));
  const showIntlHint = aplicaIntlForm && intlHistMatch && !esInternacional;
  // Ciclo destino que verá una compra marcada como "canje retrasado" (spillover al corte siguiente):
  // el ciclo siguiente al natural de la fecha (consciente del corte adelantado). Solo alimenta el hint
  // del checkbox (que ya está gated a crear/1-cuota/no-dividida). null si falta la fecha o es edición.
  const cicloSpilloverDestino = (!item && tarjeta && fecha) ? cicloSiguiente(cicloDeFecha(tarjeta, fecha)) : null;

  // ─── v7: piezas del formulario (prototipo de modales y formularios aprobado el 11-nov) ───
  // "¿De quién es?" sale de dos estados que ya existían: dividir y personaId ('' = mía). No hay estado nuevo.
  const duenio = dividir ? 'dividida' : (personaId ? 'tercero' : 'mia');
  const elegirDuenio = d => {
    if (d === 'dividida') { setDividir(true); return; }
    setDividir(false);
    if (d === 'mia') setPersonaId('');
    else if (!personaId && personas.length) setPersonaId(String(personas[0].id));
  };
  // Al editar una compra dividida solo se puede seguir dividida o fusionarla en una compra tuya.
  const opcionesDuenio = [['mia', 'Mía'], ['tercero', 'De otra persona'], ['dividida', 'Dividida']].filter(([d]) => !(item && item._isGrupo && d === 'tercero'));
  const nota = (texto, tono) => e('span', { className: 'mf-nota' + (tono ? ' ' + tono : '') }, tono === 'aviso' && e(Ico, { name: 'alert', size: 13, color: 'var(--warn)' }), texto);
  const interruptor = (titulo, detalle, marcado, alCambiar, deshabilitado) => e('label', { className: 'mf-opcion' + (deshabilitado ? ' off' : '') },
    e('span', { className: 'mf-opcion-txt' }, e('span', { className: 't' }, titulo), detalle && e('span', { className: 's' }, detalle)),
    e('input', { type: 'checkbox', checked: marcado, onChange: ev => alCambiar(ev.target.checked), disabled: deshabilitado }));
  const nombreCiclo = c => DS.capital(DS.mesLargo(c)) + ' ' + String(c).slice(0, 4);
  // Asignar restante: lo que falta para el Valor COP va a las filas que aun no tienen monto. Una sola:
  // se lleva todo; varias: partes iguales, y el peso que sobra del redondeo va a la primera. Las filas
  // con monto no se tocan, asi que el total queda cuadrado por construccion.
  const montoFila = sp => Math.round(parseFloat(sp.monto) || 0);
  const filasLibres = splits.filter(sp => montoFila(sp) <= 0).length;
  const puedeAsignarRestante = dividir && !isCicloCerrado && cuadreDiff > 0 && filasLibres > 0;
  const asignarRestante = () => setSplits(prev => {
    const resto = Math.round(totalCopNum) - prev.reduce((s, sp) => s + montoFila(sp), 0);
    const libres = prev.map((sp, i) => (montoFila(sp) > 0 ? -1 : i)).filter(i => i >= 0);
    if (resto <= 0 || !libres.length) return prev;
    const parte = Math.floor(resto / libres.length), sobra = resto - parte * libres.length;
    return prev.map((sp, i) => { const k = libres.indexOf(i); return k === -1 ? sp : { ...sp, monto: String(parte + (k === 0 ? sobra : 0)) }; });
  });
  const isDualIntl = _dualForm && esInternacional;
  const enDolares = (props) => e('span', { className: 'mf-dinero usd' }, e('span', { className: 'pre', 'aria-hidden': 'true' }, 'USD'), e('input', props));
  const campoFecha = e('div', { className: 'form-group' },
    e('label', { className: 'form-label' }, 'Fecha'),
    e('input', { type: 'date', className: 'form-input', value: fecha, onChange: ev => setFecha(ev.target.value), required: true, disabled: isCicloCerrado }),
    !item && atajosFecha(fecha, setFecha));
  const pistaTrm = !tasaUsd && trmInfo && trmInfo.trm && nota('Si lo dejas vacío se usa la TRM ' + (trmInfo.de_fecha_compra ? 'de la fecha de la compra' : 'del día') + ': $' + new Intl.NumberFormat('es-CO').format(Math.round(trmInfo.trm)) +
    (trmInfo.fecha ? ' (' + trmInfo.fecha + ')' : '') + (trmInfo.ok === false ? ', valor guardado: sin conexión' : '') +
    (!trmInfo.de_fecha_compra && fecha && fecha < todayISO() ? '. No se encontró la TRM de esa fecha: revisa el valor' : ''));

  return e('form', { onSubmit: submit, className: 'mf-form' },
    // ── Lo esencial: como llega al banco, tu nota, cuanto y cuando ──
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Nombre en el extracto'),
      // Wrapper RELATIVE que envuelve SOLO el input + el dropdown: el menu se ancla al borde del input.
      e('div', { className: 'mf-auto' },
        // Autocompletado: dropdown custom (no <datalist> nativo, que ignora el tema). autoComplete='off'
        // evita que el navegador encime su propio historial del PC.
        e('input', { type: 'text', className: 'form-input', value: descripcion,
          onChange: ev => { setDescripcion(ev.target.value); setDescSugAbierto(true); },
          onFocus: () => setDescSugAbierto(true),
          // setTimeout en el blur: deja que el onMouseDown de una opción registre antes de cerrar.
          onBlur: () => setTimeout(() => setDescSugAbierto(false), 150),
          required: true, placeholder: 'Tal como llega al banco, por ejemplo APPLE.COM/BILL', autoComplete: 'off' }),
        (function() {
          const q = (descripcion || '').trim().toLowerCase();
          const matches = q.length >= 1
            ? nombresUnicos.filter(n => n.toLowerCase().includes(q) && n.toLowerCase() !== q).slice(0, 8)
            : [];
          if (!descSugAbierto || matches.length === 0) return null;
          return e('div', { className: 'autocomplete-dropdown' },
            matches.map(n => e('div', {
              key: n, className: 'autocomplete-option', title: n,
              // onMouseDown + preventDefault: aplica la sugerencia sin que el input pierda el foco.
              onMouseDown: (ev) => { ev.preventDefault(); setDescripcion(n); setDescSugAbierto(false); }
            }, n))
          );
        })()
      ),
      nota('Escríbelo como aparece en el extracto: así la IA lo cruza bien.')
    ),
    // Asistente INTL: aviso proactivo cuando la descripción coincide con compras que cobraron interés intl.
    showIntlHint && e('div', { className: 'mf-aviso' },
      e(Ico, { name: 'bulb', size: 15, color: 'var(--warn)' }),
      e('span', null, 'Compras anteriores con este nombre cobraron interés internacional. Considera marcar «Compra internacional».')),
    // La nota va siempre a la vista: se usa en casi todas las compras para reconocerlas.
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Nota personal ', e('span', { className: 'mf-opc' }, '(opcional)')),
      e('input', { type: 'text', className: 'form-input', value: notaPersonal, onChange: ev => setNotaPersonal(ev.target.value), placeholder: 'Tu recordatorio, por ejemplo iCloud. No se usa para cruzar con el banco.' })),
    // Para tarjetas duales (Mastercard/Amex Bancolombia) + internacional, el VALOR USD es la moneda de la
    // deuda: va primero y es obligatorio; el COP queda opcional. Para las demas, COP obligatorio y USD
    // y tasa opcionales con calculo reciproco.
    isDualIntl
      ? [
        e('div', { key: 'usd-row', className: 'form-row' },
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Valor en dólares'),
            enDolares({ type: 'number', step: '0.01', className: 'form-input', value: valorUsd, onChange: ev => onUsdChange(ev.target.value), placeholder: 'Ej: 9.99', required: true, disabled: isCicloCerrado })),
          campoFecha),
        e('div', { key: 'cop-row', className: 'form-row' },
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Tasa del dólar ', e('span', { className: 'mf-opc' }, '(recomendado)')),
            e(MoneyInput, { value: tasaUsd, onChange: val => onTasaChange(val), disabled: isCicloCerrado, placeholder: trmInfo && trmInfo.trm ? (trmInfo.de_fecha_compra ? 'TRM del ' + trmInfo.fecha + ': ' : 'TRM día: ') + new Intl.NumberFormat('es-CO').format(Math.round(trmInfo.trm)) : 'Ej: 4.150' }),
            pistaTrm),
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Valor en pesos ', e('span', { className: 'mf-opc' }, '(opcional)')),
            e(MoneyInput, { value: valorCop, onChange: val => setValorCop(val), placeholder: '0', disabled: isCicloCerrado }),
            nota('El banco la factura en dólares.')))
      ]
      : [
        e('div', { key: 'cop-row', className: 'form-row' },
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Valor'),
            e(MoneyInput, { value: valorCop, onChange: val => esInternacional ? onCopUsdChange(val) : setValorCop(val), required: true, disabled: isCicloCerrado }),
            esInternacional && lastUsdField.current === 'cop' && tasaUsd && nota('Tasa calculada: ' + fmtCOP(tasaUsd) + ' por dólar')),
          campoFecha),
        esInternacional && e('div', { key: 'usd-row', className: 'form-row' },
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Valor en dólares ', e('span', { className: 'mf-opc' }, '(opcional)')),
            enDolares({ type: 'number', step: '0.01', className: 'form-input', value: valorUsd, onChange: ev => onUsdChange(ev.target.value), placeholder: 'Ej: 9.99', disabled: isCicloCerrado })),
          e('div', { className: 'form-group' },
            e('label', { className: 'form-label' }, 'Tasa del dólar ', e('span', { className: 'mf-opc' }, '(opcional)')),
            e(MoneyInput, { value: tasaUsd, onChange: val => onTasaChange(val), placeholder: 'Ej: 4.150', disabled: isCicloCerrado })))
      ],

    // ── De quien es: mia, de una persona o dividida ──
    e('div', { className: 'form-group' },
      e('span', { className: 'form-label' }, '¿De quién es?'),
      e('div', { className: 'mf-seg', role: 'group', 'aria-label': '¿De quién es?' },
        opcionesDuenio.map(([d, t]) => {
          const sinPersonas = d === 'tercero' && !personas.length;
          return e('button', { key: d, type: 'button', className: duenio === d ? 'activa' : '', 'aria-pressed': duenio === d, disabled: isCicloCerrado || sinPersonas,
            title: sinPersonas ? 'Agrega personas en Configuración' : undefined, onClick: () => elegirDuenio(d) },
            d === 'dividida' && e(Ico, { name: 'users', size: 14 }), t);
        })),
      duenio === 'tercero' && e('div', { className: 'mf-sub' },
        e('label', { className: 'form-label' }, 'Persona'),
        e('select', { className: 'form-select', value: personaId, onChange: ev => setPersonaId(ev.target.value), disabled: isCicloCerrado },
          personas.map(p => e('option', { key: p.id, value: p.id }, p.nombre))),
        nota('Queda en Terceros como deuda de esa persona.')),
      // Conversion: una compra dividida a la que se le quita la division se fusiona en una compra tuya.
      item && item._isGrupo && !dividir && e('div', { className: 'mf-aviso mf-sub' },
        e(Ico, { name: 'alert', size: 15, color: 'var(--warn)' }),
        e('span', null, 'Al guardar, esta compra dividida se fusiona en una sola compra tuya. Las partes de terceros desaparecen.')),
      dividir && e('div', { className: 'mf-sub mf-partes' },
        // Una fila por parte. El titular es una fila mas ("Mi parte (Yo)"); lo ya elegido en OTRAS filas
        // se excluye de los demas selectores. Si el titular no asume nada, simplemente borra su fila.
        splits.map((sp, i) => {
          const usadas = new Set(splits.filter((s, j) => j !== i).map(s => String(s.persona_id)));
          return e('div', { key: i, className: 'mf-parte' },
            e('select', { className: 'form-select', value: sp.persona_id, disabled: isCicloCerrado, 'aria-label': 'Quién asume esta parte',
              onChange: ev => setSplits(prev => prev.map((s, j) => j === i ? { ...s, persona_id: ev.target.value } : s)) },
              e('option', { value: '' }, 'Elegir persona'),
              !usadas.has('personal') && e('option', { value: 'personal' }, 'Mi parte (Yo)'),
              personas.filter(p => !usadas.has(String(p.id))).map(p => e('option', { key: p.id, value: p.id }, p.nombre))),
            e(MoneyInput, { value: sp.monto, placeholder: '0', disabled: isCicloCerrado,
              onChange: val => setSplits(prev => prev.map((s, j) => j === i ? { ...s, monto: val } : s)) }),
            splits.length > 1 && !isCicloCerrado
              ? e('button', { type: 'button', className: 'mf-quitar', title: 'Quitar esta fila', 'aria-label': 'Quitar esta fila', onClick: () => setSplits(prev => prev.filter((_, j) => j !== i)) }, e(Ico, { name: 'trash', size: 15 }))
              : e('span', null));
        }),
        !isCicloCerrado && e('div', { className: 'mf-acciones' },
          e('button', { type: 'button', className: 'mf-link', onClick: () => setSplits(prev => [...prev, { persona_id: '', monto: '' }]) }, e(Ico, { name: 'plus', size: 14 }), 'Agregar persona'),
          totalCopNum > 0 && splits.length > 0 && e('button', { type: 'button', className: 'mf-link',
            onClick: () => {
              // Reparte el Valor COP en partes iguales entre las filas actuales; el residuo del
              // redondeo lo absorbe la primera fila (el total queda cuadrado por construccion).
              const n = splits.length;
              const cuota = Math.floor(Math.round(totalCopNum) / n);
              const resto = Math.round(totalCopNum) - cuota * n;
              setSplits(prev => prev.map((s, i) => ({ ...s, monto: String(i === 0 ? cuota + resto : cuota) })));
            },
            title: 'Divide el valor en partes iguales entre las filas actuales (la primera absorbe el redondeo)'
          }, 'Repartir en partes iguales'),
          puedeAsignarRestante && e('button', { type: 'button', className: 'mf-link mf-restante', onClick: asignarRestante,
            title: filasLibres === 1 ? 'Le asigna lo que falta a la fila sin monto' : 'Divide lo que falta en partes iguales entre las ' + filasLibres + ' filas sin monto'
          }, 'Asignar restante (' + fmtCOP(cuadreDiff) + ')')),
        totalCopNum > 0 && e('div', { className: 'mf-reparto' + (cuadreDiff < 0 ? ' mal' : cuadreDiff > 0 ? ' falta' : ' ok') },
          cuadreDiff === 0 && e(Ico, { name: 'check-circle', size: 14, color: 'var(--good)' }),
          cuadreDiff < 0 ? 'Las partes exceden el total en ' + fmtCOP(Math.abs(cuadreDiff))
            : cuadreDiff > 0 ? 'Falta asignar ' + fmtCOP(cuadreDiff) + ' entre las partes'
            : miParteNum === 0 ? 'Repartido completo: todo lo asumen terceros'
            : 'Repartido completo · tu parte: ' + fmtCOP(miParteNum)),
        nota(item && item._isGrupo
          ? 'Edita los montos o agrega y quita filas. Tu porción es la fila "Mi parte (Yo)". Las cuotas no se modifican aquí.'
          : 'Tu porción es la fila "Mi parte (Yo)"; si no asumes nada, no la agregues. Las filas deben sumar el valor exacto.'))),

    // ── Cuotas ──
    !(item && item._isGrupo) && e('div', { className: 'form-group' },
      // El nombre desambigua de entrada: este campo rehace el PLAN COMPLETO. La otra operacion
      // -"Reprogramar saldo restante"- vive en Diferidas y solo toca el saldo no facturado.
      e('label', { className: 'form-label' }, (item && cuotasOriginales > 1) ? 'Cuotas (plan completo, desde el inicio)' : 'Cuotas'),
      // Libertad total: 1→N convierte, N→M reprograma, N→1 revierte (endpoints dedicados tras el
      // PUT; la fila original queda intacta). Bloqueado solo para grupos, USD o con abono parcial.
      e('div', { className: 'mf-sufijo' },
        e('input', { type: 'number', className: 'form-input', value: numCuotas, onChange: ev => setNumCuotas(ev.target.value), min: 1, max: 60, disabled: !!item && !cuotasEditables }),
        e('span', { className: 'suf', 'aria-hidden': 'true' }, 'cuotas')),
      !item && nota('1 cuota es de contado. Con más, la compra se difiere con la tasa de la tarjeta.'),
      item && !cuotasEditables && yaFacturoCuotas && nota('El banco ya facturó ' + cuotasFacturadas + ' cuota' + (cuotasFacturadas === 1 ? '' : 's') + ' de este plan. Cambiarlas aquí reharía el plan desde el inicio y borraría lo ya cobrado. Para cambiar el plan usa "Reprogramar saldo restante" en la pestaña Diferidas: sella lo facturado y reprograma solo el saldo.', 'aviso'),
      item && !cuotasEditables && !yaFacturoCuotas && nota('Las cuotas no se pueden cambiar aquí: la compra es dividida, tiene un abono parcial o es solo en dólares (sin valor en pesos).'),
      item && cuotasEditables && (parseInt(numCuotas, 10) || 1) !== cuotasOriginales && nota(
        cuotasOriginales === 1
          ? 'Esta compra se convertirá en diferida a ' + numCuotas + ' cuotas conservando su fecha original.'
          : (parseInt(numCuotas, 10) || 1) === 1
            ? 'Esta compra volverá a ser de 1 cuota: se elimina su plan de cuotas y el dinero apartado por cuota se consolida en el bolsillo de la compra.'
            : 'Cambiar plan completo (desde el inicio): el plan pasa de ' + cuotasOriginales + ' a ' + numCuotas + ' cuotas y la proyección se regenera entera con la misma tasa. Si el banco ya te facturó cuotas, lo que necesitas es "Reprogramar saldo restante" en Diferidas.', 'aviso'),
      ((!item && numCuotas > 1) || (item && cuotasEditables && cuotasOriginales === 1 && numCuotas > 1)) && e('div', { className: 'mf-opciones mf-dentro' },
        interruptor('Cobrar intereses', cobrarIntereses ? 'Tasa de compras a cuotas: ' + (tarjeta ? (tarjeta.tasa_mv_diferidas * 100).toFixed(4).replace('.', ',') : '?') + ' % MV' : 'Sin intereses (0 % MV)', cobrarIntereses, setCobrarIntereses))),

    // ── Opciones de si o no ──
    e('div', { className: 'mf-opciones' },
      interruptor(intlCheckboxLabel, aplicaIntlForm
        ? 'El banco cobra interés sobre el saldo. Puedes registrar el valor en dólares y la tasa.'
        : 'Esta tarjeta no genera intereses internacionales; puedes registrar el valor en dólares.', esInternacional, setEsInternacional, isCicloCerrado),
      esInternacional && aplicaIntlForm && e('div', { className: 'form-group mf-dentro' },
        e('label', { className: 'form-label' }, 'Tasa de interés del extracto ', e('span', { className: 'mf-opc' }, '(% mensual, opcional)')),
        e('div', { className: 'mf-sufijo' },
          e('input', { type: 'number', step: '0.0001', className: 'form-input', value: tasaIntl, onChange: ev => setTasaIntl(ev.target.value), disabled: isCicloCerrado,
            placeholder: tarjeta && tarjeta.tasa_mv_avances ? (tarjeta.tasa_mv_avances * 100).toFixed(4) + ' (tasa actual)' : 'Ej: 2.0849' }),
          e('span', { className: 'suf', 'aria-hidden': 'true' }, '% MV')),
        nota('Congela la tasa que el banco aplicó a esta compra (la imprime el extracto). Si la dejas vacía, se usa la que regía en la fecha de la compra.')),
      // Canje retrasado / spillover: al CREAR, para cuando el banco factura una compra cercana al corte en el
      // extracto del mes siguiente. Se registra en el ciclo destino conservando su fecha real.
      !item && interruptor('Facturar en el siguiente corte',
        facturaSiguienteCorte && cicloSpilloverDestino ? 'Se registra en el ciclo de ' + nombreCiclo(cicloSpilloverDestino) + ' y conserva su fecha real.'
          : facturaSiguienteCorte ? 'Ingresa la fecha de la compra para calcular el ciclo destino.'
          : 'Si el banco la cobra en el extracto del mes siguiente al de su fecha.', facturaSiguienteCorte, setFacturaSiguienteCorte)),

    // ── Lo raro, plegado: ciclo fijado a mano y las notas automaticas del sistema ──
    e('details', { className: 'mf-mas', open: !!cicloManualVal },
      e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), 'Más opciones'),
      // Ciclo manual: al editar una compra de 1 cuota, individual o DIVIDIDA (caso real: una compra partida
      // hecha el dia del corte que el banco factura en el ciclo siguiente).
      item && numCuotas <= 1 && e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Ciclo ', e('span', { className: 'mf-opc' }, '(avanzado)')),
        e('input', { type: 'month', className: 'form-input', value: cicloManualVal, onChange: ev => setCicloManualVal(ev.target.value), disabled: isCicloCerrado }),
        nota(isCicloCerrado
          ? 'El ciclo no se puede cambiar: la compra pertenece a un extracto que el banco ya generó.'
          : cicloManualVal
            ? 'Ciclo fijado a mano: esta compra cuenta en ' + nombreCiclo(cicloManualVal) + ' sin importar su fecha.'
            : 'Vacío = el ciclo se calcula solo según la fecha. Llénalo solo si el banco factura esta compra en un mes distinto.', cicloManualVal ? 'aviso' : null)),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Notas del sistema'),
        e('input', { type: 'text', className: 'form-input', value: notas, onChange: ev => setNotas(ev.target.value) }),
        nota('Campo automático (por ejemplo, la marca de una diferida). Para tus descripciones usa la nota personal.'))),

    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary' }, item ? 'Guardar cambios' : 'Guardar compra')
    )
  );
}

function AvanceForm({ item, tarjeta, onSave, onCancel }) {
  const [etiqueta, setEtiqueta] = useState(item ? item.etiqueta : '');
  const [monto, setMonto] = useState(item ? item.monto : '');
  const [tasaMv, setTasaMv] = useState(item ? (item.tasa_mv * 100).toFixed(4) : (tarjeta.tasa_mv_avances * 100).toFixed(4));
  const [fechaDesembolso, setFechaDesembolso] = useState(item ? item.fecha_desembolso : todayISO());
  const [comision, setComision] = useState(item ? (item.comision || '') : '');
  const [notas, setNotas] = useState(item ? (item.notas || '') : '');
  const [fetchingRate, setFetchingRate] = useState(false);
  // En edicion solo se permiten nombre y nota; el resto es fijo (reescribiria la amortizacion).
  const isEdit = !!item;

  async function fetchRate() {
    if (!tarjeta.url_tasas) { toastErr('Esta tarjeta no tiene URL de tasas configurada'); return; }
    setFetchingRate(true);
    try {
      const r = await api('/scrape-tasas?url=' + encodeURIComponent(tarjeta.url_tasas));
      if (r.ok && r.found && r.rates && r.rates.avances_mv) {
        setTasaMv(r.rates.avances_mv.toFixed(4));
        toast('Tasa actualizada: ' + r.rates.avances_mv.toFixed(4) + '%');
      } else if (r.bloqueado) {
        await avisoTasasBloqueadas(tarjeta.url_tasas);
      } else {
        toastErr('No se encontraron tasas en la página. Ingresa la tasa a mano.');
      }
    } catch (err) { toastErr(err.message); }
    setFetchingRate(false);
  }

  function submit(ev) {
    ev.preventDefault();
    if (isEdit) { onSave({ etiqueta, notas }); return; } // edicion restringida: solo nombre + nota
    onSave({ etiqueta, monto: parseFloat(monto), tasa_mv: parseFloat(tasaMv) / 100, plazo: 24, fecha_desembolso: fechaDesembolso, dia_corte: tarjeta.dia_corte, estado: 'activo', notas, comision: parseFloat(comision) || 0 });
  }

  return e('form', { onSubmit: submit },
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Etiqueta'),
      e('input', { type: 'text', className: 'form-input', value: etiqueta, onChange: ev => setEtiqueta(ev.target.value), required: true, placeholder: 'Ej: Avance 5M Marzo' })
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Monto'),
        isEdit
          ? e('input', { type: 'text', className: 'form-input', value: fmtNumInput(monto), disabled: true })
          : e(MoneyInput, { value: monto, onChange: val => setMonto(val), required: true })
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Tasa mensual (MV %)'),
        e('div', { className: 'mf-linea' },
          e('input', { type: 'number', step: '0.0001', className: 'form-input', value: tasaMv, onChange: ev => setTasaMv(ev.target.value), required: true, disabled: isEdit }),
          !isEdit && tarjeta.url_tasas && e('button', { type: 'button', className: 'rate-fetch-btn' + (fetchingRate ? ' loading' : ''), onClick: fetchRate, disabled: fetchingRate, title: 'Consultar tasa actual desde la web' }, e(Ico, { name: 'globe', size: 14, color: 'currentColor' }))
        )
      )
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Fecha de desembolso'),
        e('input', { type: 'date', className: 'form-input', value: fechaDesembolso, onChange: ev => setFechaDesembolso(ev.target.value), required: true, disabled: isEdit }),
        !isEdit && atajosFecha(fechaDesembolso, setFechaDesembolso)
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Plazo'),
        e('div', { className: 'form-input mf-fijo' }, '24 meses (fijo)')
      )
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Comisión del avance'),
        isEdit
          ? e('input', { type: 'text', className: 'form-input', value: fmtNumInput(comision), disabled: true })
          : e(MoneyInput, { value: comision, onChange: val => setComision(val), placeholder: 'Ej: 6840' })
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Notas'),
        e('input', { type: 'text', className: 'form-input', value: notas, onChange: ev => setNotas(ev.target.value) })
      )
    ),
    isEdit && e('div', { className: 'mf-nota' }, 'En una transacción en curso solo se puede cambiar el nombre y la nota; lo demás es fijo.'),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary' }, 'Guardar')
    )
  );
}

function AbonoForm({ onSave, onCancel }) {
  const [fecha, setFecha] = useState(todayISO());
  const [monto, setMonto] = useState('');
  const [notas, setNotas] = useState('');
  function submit(ev) { ev.preventDefault(); onSave({ fecha, monto: parseFloat(monto), notas }); }
  return e('form', { onSubmit: submit },
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Fecha'), e('input', { type: 'date', className: 'form-input', value: fecha, onChange: ev => setFecha(ev.target.value), required: true })),
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Monto'), e(MoneyInput, { value: monto, onChange: val => setMonto(val), required: true }))
    ),
    e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Notas'), e('input', { type: 'text', className: 'form-input', value: notas, onChange: ev => setNotas(ev.target.value) })),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary' }, 'Registrar abono')
    )
  );
}

function DiferidaForm({ item, tarjeta, onSave, onCancel }) {
  const [etiqueta, setEtiqueta] = useState(item ? item.etiqueta : '');
  const [monto, setMonto] = useState(item ? item.monto : '');
  const [tasaMv, setTasaMv] = useState(item ? (item.tasa_mv * 100).toFixed(4) : (tarjeta.tasa_mv_diferidas * 100).toFixed(4));
  const [numCuotas, setNumCuotas] = useState(item ? item.num_cuotas : 12);
  const [fechaCompra, setFechaCompra] = useState(item ? item.fecha_compra : todayISO());
  const [fechaPrimerCorte, setFechaPrimerCorte] = useState(item ? item.fecha_primer_corte : '');
  const [estado, setEstado] = useState(item ? item.estado : 'activo');
  const [notas, setNotas] = useState(item ? (item.notas || '') : '');
  const [fetchingRate, setFetchingRate] = useState(false);
  // En edicion solo se permiten nombre y nota; el resto es fijo (reescribiria la amortizacion).
  const isEdit = !!item;

  useEffect(() => {
    if (fechaCompra && !item) {
      // Punto unico (cicloDeFecha): el plan arranca en el mes en que cae su compra.
      // El inline propio usaba ">=" y desalineaba el plan del ciclo de su compra el DIA del corte.
      setFechaPrimerCorte(corteDeCiclo(cicloDeFecha(tarjeta, fechaCompra), tarjeta.dia_corte));
    }
  }, [fechaCompra]);

  async function fetchRate() {
    if (!tarjeta.url_tasas) { toastErr('Esta tarjeta no tiene URL de tasas configurada'); return; }
    setFetchingRate(true);
    try {
      const r = await api('/scrape-tasas?url=' + encodeURIComponent(tarjeta.url_tasas));
      if (r.ok && r.found && r.rates && r.rates.compras_mv) {
        setTasaMv(r.rates.compras_mv.toFixed(4));
        toast('Tasa actualizada: ' + r.rates.compras_mv.toFixed(4) + '%');
      } else if (r.bloqueado) {
        await avisoTasasBloqueadas(tarjeta.url_tasas);
      } else { toastErr('No se encontraron tasas en la página. Ingresa la tasa a mano.'); }
    } catch (err) { toastErr(err.message); }
    setFetchingRate(false);
  }

  function submit(ev) {
    ev.preventDefault();
    if (isEdit) { onSave({ etiqueta, notas }); return; } // edicion restringida: solo nombre + nota
    onSave({ etiqueta, monto: parseFloat(monto), tasa_mv: parseFloat(tasaMv) / 100, num_cuotas: parseInt(numCuotas), fecha_compra: fechaCompra, fecha_primer_corte: fechaPrimerCorte, estado, notas });
  }

  return e('form', { onSubmit: submit },
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Etiqueta'),
      e('input', { type: 'text', className: 'form-input', value: etiqueta, onChange: ev => setEtiqueta(ev.target.value), required: true })
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Monto'),
        isEdit
          ? e('input', { type: 'text', className: 'form-input', value: fmtNumInput(monto), disabled: true })
          : e(MoneyInput, { value: monto, onChange: val => setMonto(val), required: true })
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Tasa mensual (MV %)'),
        e('div', { className: 'mf-linea' },
          e('input', { type: 'number', step: '0.0001', className: 'form-input', value: tasaMv, onChange: ev => setTasaMv(ev.target.value), required: true, disabled: isEdit }),
          !isEdit && tarjeta.url_tasas && e('button', { type: 'button', className: 'rate-fetch-btn' + (fetchingRate ? ' loading' : ''), onClick: fetchRate, disabled: fetchingRate, title: 'Consultar tasa actual' }, e(Ico, { name: 'globe', size: 14, color: 'currentColor' }))
        )
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Número de cuotas'),
        e('input', { type: 'number', className: 'form-input', value: numCuotas, onChange: ev => setNumCuotas(ev.target.value), required: true, disabled: isEdit })
      )
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Fecha de compra'),
        e('input', { type: 'date', className: 'form-input', value: fechaCompra, onChange: ev => setFechaCompra(ev.target.value), required: true, disabled: isEdit })
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Fecha del primer corte'),
        e('input', { type: 'date', className: 'form-input', value: fechaPrimerCorte, onChange: ev => setFechaPrimerCorte(ev.target.value), required: true, disabled: isEdit })
      ),
      e('div', { className: 'form-group' },
        e('label', { className: 'form-label' }, 'Estado'),
        e('select', { className: 'form-select', value: estado, onChange: ev => setEstado(ev.target.value), disabled: isEdit },
          e('option', { value: 'activo' }, 'Activo'), e('option', { value: 'liquidado' }, 'Liquidado')
        )
      )
    ),
    e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Notas'), e('input', { type: 'text', className: 'form-input', value: notas, onChange: ev => setNotas(ev.target.value) })),
    isEdit && e('div', { className: 'mf-nota' }, 'En una transacción en curso solo se puede cambiar el nombre y la nota; lo demás es fijo.'),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary' }, 'Guardar')
    )
  );
}

// Reprogramacion RETROACTIVA de saldo ("Sellar y Renacer"). item = diferidaDetail (trae amortizacion,
// monto, num_cuotas, tasa_mv, etiqueta, compra_id). El preview se calcula en el cliente desde la
// amortizacion ya cargada + el ciclo vigente de la tarjeta (el POST del backend es la fuente de verdad).
// Cambio de plan COMPLETO de una diferida SIN compra vinculada (standalone). Regenera la
// amortizacion desde el origen, que es lo correcto justo cuando el banco no ha facturado ninguna
// cuota — y es el unico caso en que RappiCard lo permite. NO sella nada: para eso esta
// ReprogramarForm, que opera sobre la compra y solo existe donde hay compra que reusar.
function ReprogramarPlanForm({ item, onSave, onCancel }) {
  const [numCuotas, setNumCuotas] = useState(item.num_cuotas || 1);
  const [confirmando, setConfirmando] = useState(false);
  const M = parseInt(numCuotas, 10);
  const monto = Math.round(item.monto || 0);
  const capitalPorCuota = (M && M > 0) ? Math.round(monto / M) : 0;

  let err = null;
  if (!M || M < 1 || M > 120) err = 'Indica un número de cuotas entre 1 y 120.';
  else if (M === item.num_cuotas) err = 'Ese ya es el número de cuotas actual.';
  const valido = !err;

  if (confirmando && valido) {
    return e('div', null,
      e('div', { className: 'mf-intro' },
        e('div', { className: 'mf-titulo' }, e(Ico, { name: 'alert', size: 18, color: 'var(--warn)' }), 'Confirmar cambio de plan'),
        e('div', null, item.etiqueta, ':'),
        e('ul', { className: 'mf-lista' },
          e('li', null, 'El plan pasa de ', e('strong', null, String(item.num_cuotas)), ' a ', e('strong', null, String(M)), ' cuotas.'),
          e('li', null, 'La proyección se regenera ENTERA desde el inicio, con la misma tasa.'),
          e('li', { className: 'tenue' }, 'Solo es seguro si el banco aún no te ha facturado ninguna cuota de este plan.')
        )
      ),
      e('div', { className: 'modal-actions' },
        e('button', { type: 'button', className: 'btn', onClick: () => setConfirmando(false) }, 'Volver'),
        e('button', { type: 'button', className: 'btn btn-primary', onClick: () => onSave({ num_cuotas: M }) }, 'Confirmar cambio')
      )
    );
  }

  return e('form', { onSubmit: (ev) => { ev.preventDefault(); if (valido) setConfirmando(true); } },
    e('p', { className: 'mf-contexto' },
      'Plan actual: ' + (item.num_cuotas || '?') + ' cuotas por ' + fmtCOP(monto) + '.'),
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Nuevo número de cuotas'),
      e('input', { type: 'number', className: 'form-input', value: numCuotas, min: 1, max: 120, onChange: ev => setNumCuotas(ev.target.value) }),
      valido && e('div', { className: 'form-hint' }, 'Quedaría en ' + M + ' cuota(s) de ~' + fmtCOP(capitalPorCuota) + ' de capital, más sus intereses.'),
      err && e('div', { className: 'form-hint error' }, err)
    ),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary', disabled: !valido }, 'Continuar')
    )
  );
}

function ReprogramarForm({ item, tarjeta, onSave, onCancel }) {
  const vigente = tarjeta.ciclo_vigente || cicloVigente(tarjeta.dia_corte);
  const anterior = cicloAnterior(vigente);
  const tabla = item.amortizacion || [];
  const montoR = Math.round((item.monto || 0) * 100) / 100;
  // Si la compra ya se había reprogramado, este plan solo trae lo que faltaba. El total se cuenta como el banco (con
  // las cuotas que se sellaron antes) y la cuota base sale del valor de la COMPRA, no del saldo.
  const selladas = item.cuotas_selladas || 0;
  const valorCompra = selladas && item.valor_compra > 0 ? item.valor_compra : montoR;
  // Solo para el valor inicial del campo: un hook no puede depender de un estado que aun no existe.
  // El k que se manda es el de abajo, atado al ciclo EFECTIVO que elija el usuario.
  const kVigente = tabla.filter(q => q.fechaCorte.slice(0, 7) < vigente).length;

  const [numCuotas, setNumCuotas] = useState(item.num_cuotas ? item.num_cuotas + selladas : kVigente + 1);
  const [cobrarInt, setCobrarInt] = useState(true);
  const [tasaMv, setTasaMv] = useState(((item.tasa_mv || 0) * 100).toFixed(4)); // hereda la tasa del plan
  const [confirmando, setConfirmando] = useState(false);
  // Los DOS hooks nuevos van al FINAL a proposito: las ranuras de useState son posicionales y los
  // detectores que montan un formulario las localizan por orden.
  // Plan ORIGINAL del banco. Puede NO ser el que la app tiene hoy (una reprogramacion anterior desde
  // este mismo formulario re-planifico la fila desde el origen). De el sale la CUOTA BASE con la que
  // el banco comprime; vaciar el campo = repartir el saldo en partes iguales, como se hacia antes.
  const [numOriginal, setNumOriginal] = useState(String((selladas ? item.plan_original : item.num_cuotas) || ''));
  // Un extracto llega SIEMPRE despues de su corte: si estas conciliando el papel, la reprogramacion
  // ya fue efectiva en el ciclo que factura, no en el que corre. Sin declararlo se sella un mes de
  // mas y la compresion se corre (medido con NETFLIX en agosto-2026).
  const [cicloEfectivo, setCicloEfectivo] = useState(vigente);
  const [sim, setSim] = useState(null);   // { clave, datos } o { clave, error }: la última simulación

  // k = cuotas ya facturadas antes del ciclo EFECTIVO. Saldo = monto - Σ capital(k).
  const nOrig = parseInt(numOriginal, 10) > 0 ? parseInt(numOriginal, 10) : 0;
  const kBruto = tabla.filter(q => q.fechaCorte.slice(0, 7) < cicloEfectivo).length;
  const kPlan = nOrig > 0 && !selladas ? Math.min(nOrig, kBruto) : kBruto;   // las de ESTE plan
  const k = selladas + kPlan;
  const cuotaBase = nOrig > 0 ? Math.round((valorCompra / nOrig) * 100) / 100 : 0;
  // Con el plan original declarado, la cuota sellada es la del BANCO (monto/original) y no la que la
  // app proyecta hoy. Solo sirve para el encabezado; las cuotas nuevas las da la simulación.
  let sumSellado = 0;
  if (nOrig > 0 && !selladas && nOrig !== (item.num_cuotas || 0)) sumSellado = Math.round(cuotaBase) * kPlan;
  else for (let i = 0; i < kPlan; i++) sumSellado += Math.round(tabla[i].cuotaCapital);
  const saldoRestante = Math.round((montoR - sumSellado) * 100) / 100;

  const M = parseInt(numCuotas, 10);
  const remanente = (M && M > k) ? (M - k) : 0;
  const tasaNum = cobrarInt ? (parseFloat(tasaMv) / 100) : 0;

  let err = null;
  if (!M || M < 1 || M > 120) err = 'Indica un total de cuotas entre 1 y 120.';
  else if (M <= k) err = 'El nuevo total debe ser MAYOR que las ' + k + ' cuota(s) ya facturada(s).';
  else if (!(saldoRestante > 0)) err = 'No queda saldo por reprogramar en esta diferida.';
  else if (cobrarInt && !(tasaNum >= 0 && tasaNum < 1)) err = 'Tasa invalida (entre 0 y 100% MV).';
  const valido = !err;

  // El cuerpo del cambio: el MISMO para simular y para aplicar.
  function cuerpoDelCambio() {
    const data = { tasa_mv: tasaNum, cobrar_intereses: cobrarInt };
    // Los dos parametros nuevos solo viajan cuando dicen algo: sin ellos el endpoint se comporta
    // EXACTAMENTE como antes (reparto uniforme, ciclo vigente).
    if (nOrig > 0) data.num_cuotas_original = nOrig;
    if (cicloEfectivo && cicloEfectivo !== vigente) data.ciclo_efectivo = cicloEfectivo;
    return data;
  }
  function aplicar() { onSave(Object.assign({ num_cuotas_nuevas: M }, cuerpoDelCambio())); }

  // ── SIMULACIÓN (v7.1.4): cuánto pagarías con cada número de cuotas ──
  // Aquí no se calcula nada: el backend ejecuta la reprogramación de verdad sobre una copia en memoria y
  // devuelve cuota por cuota lo que quedaría (helpers/simulacionCuotas.js). Antes este formulario estimaba
  // el reparto y el interés por su cuenta, y no coincidían con lo que después se aplicaba.
  const actualN = (item.num_cuotas || 0) + selladas;   // el mismo total que espera el campo: el del plan que se reprograma
  const sugeridas = [k + 1, k + 2, k + 3, k + 5].filter(n => n < actualN);
  const opciones = (valido && sugeridas.indexOf(M) === -1 ? sugeridas.concat(M) : sugeridas).sort((a, b) => a - b);
  const pedido = item.compra_id && opciones.length && tasaNum >= 0 && tasaNum < 1 && saldoRestante > 0
    ? Object.assign({ opciones }, cuerpoDelCambio()) : null;
  const claveSim = pedido ? JSON.stringify(pedido) : null;
  // Recalculo en vivo: espera a que se deje de escribir y descarta respuestas de datos que ya cambiaron.
  useEffect(() => {
    if (!pedido) return undefined;
    let vivo = true;
    const espera = setTimeout(() => {
      api('/compras/' + item.compra_id + '/reprogramar-saldo/simular', { method: 'POST', body: pedido })
        .then(r => { if (vivo) setSim(r && Array.isArray(r.opciones) ? { clave: claveSim, datos: r } : { clave: claveSim, error: (r && r.error) || 'No se pudo simular.' }); })
        .catch(() => { if (vivo) setSim({ clave: claveSim, error: 'No hay conexión con el motor de cálculo.' }); });
    }, 220);
    return () => { vivo = false; clearTimeout(espera); };
  }, [claveSim]);
  const simAlDia = sim && sim.clave === claveSim ? sim : null;
  const datosSim = simAlDia && simAlDia.datos;
  const elegida = datosSim ? datosSim.opciones.find(o => o.cuotas === M) : null;
  // Lo que el backend rechazaría al aplicar se dice aquí, antes de confirmar.
  const rechazo = elegida && elegida.error ? elegida.error : null;
  const plan = elegida && !elegida.error ? elegida : null;

  if (confirmando && valido) {
    return e('div', null,
      e('div', { className: 'mf-intro' },
        e('div', { className: 'mf-titulo' }, e(Ico, { name: 'alert', size: 18, color: 'var(--warn)' }), 'Confirmar reprogramación'),
        e('div', null, item.etiqueta, ':'),
        e('ul', { className: 'mf-lista' },
          e('li', null, 'Se sellarán ', e('strong', null, String(kPlan)), ' cuota(s) ya facturada(s) como registro histórico (intocables).'),
          e('li', null, 'El saldo de ', e('strong', null, fmtCOP(saldoRestante)), ' se reprograma a ', e('strong', null, String(remanente)), ' cuota(s)', cobrarInt ? (' al ' + parseFloat(tasaMv).toFixed(4) + '% MV.') : ' sin intereses.'),
          plan && e('li', null, 'Pagarías ', plan.filas.map((f, i) => e('span', { key: i }, i > 0 && (i === plan.filas.length - 1 ? ' y ' : ', '), e('strong', null, fmtCOP(f.total)), f.limite ? ' el ' + DS.fechaCorta(f.limite) : '')), '.'),
          e('li', null, 'Reprogramación efectiva en el ciclo ', e('strong', null, cicloEfectivo), cicloEfectivo !== vigente ? ' (el del extracto que estás conciliando).' : ' (el vigente).'),
          nOrig > 0
            ? e('li', null, 'Plan original del banco: ', e('strong', null, String(nOrig)), ' cuota(s) de ', e('strong', null, fmtCOP(cuotaBase)), '. El saldo se reparte como lo hace el banco: en unidades de esa cuota, y las que sobran van en las primeras.')
            : e('li', null, 'Sin plan original declarado: el saldo se reparte en partes ', e('strong', null, 'iguales'), '.'),
          e('li', { className: 'tenue' }, 'Crea un plan nuevo y elimina el actual. No es fácilmente reversible.')
        )
      ),
      e('div', { className: 'modal-actions' },
        e('button', { type: 'button', className: 'btn', onClick: () => setConfirmando(false) }, 'Volver'),
        e('button', { type: 'button', className: 'btn btn-primary', onClick: aplicar }, 'Confirmar reprogramación')
      )
    );
  }

  const cabeceraMes = 'Tu ' + (tarjeta.franquicia || 'tarjeta') + ' ese mes';
  const opcion = n => {
    const o = datosSim && datosSim.opciones.find(x => x.cuotas === n);
    const bien = o && !o.error;
    return e('button', { key: n, type: 'button', className: 'rp-op' + (n === M ? ' activa' : ''), 'aria-pressed': n === M, onClick: () => setNumCuotas(n) },
      e('span', { className: 'n' }, n + (n === 1 ? ' cuota' : ' cuotas') + (n === actualN ? ' (hoy)' : '')),
      e('span', { className: 's ds-num' }, bien ? 'Primer pago ' + fmtCOP(o.filas[0].total) : o ? 'No disponible' : 'Calculando…'),
      e('span', { className: 's ds-num' }, bien ? 'Interés ' + fmtCOP(o.interes) : '\u00a0'));
  };
  const filaPlan = (f, i) => e('tr', { key: i },
    e('td', null, e('span', { className: 'rp-c' }, f.interes_final ? 'Interés final' : f.num + ' de ' + f.de),
      e('span', { className: 'rp-s' }, 'corte ' + DS.fechaCorta(f.corte) + (f.limite ? ' · pagas hasta el ' + DS.fechaCorta(f.limite) : ''))),
    e('td', { className: 'r ds-num' }, f.capital > 0 ? fmtCOP(f.capital) : '–'),
    e('td', { className: 'r ds-num' }, fmtCOP(f.interes),
      f.detalle && f.detalle.aplazado_cuota1 > 0 && e('span', { className: 'rp-s' }, 'incluye ' + fmtCOP(f.detalle.aplazado_cuota1) + ' aplazados de la cuota 1')),
    e('td', { className: 'r ds-num fuerte' }, fmtCOP(f.total)),
    e('td', { className: 'r ds-num' }, fmtCOP(f.minimo_despues), e('span', { className: 'rp-s' }, 'hoy ' + fmtCOP(f.minimo_antes))));
  const ficha = (nombre, valor, clase) => e('div', { className: 'rp-ficha' }, e('span', { className: 'k' }, nombre), e('span', { className: 'v ds-num' + (clase ? ' ' + clase : '') }, valor));
  const nota = (clave, texto, aviso) => e('div', { key: clave, className: 'mf-nota' + (aviso ? ' aviso' : '') }, e(Ico, { name: aviso ? 'alert' : 'info', size: 14, color: aviso ? 'var(--warn)' : undefined }), e('span', null, texto));
  const corteVigente = plan && cicloEfectivo === vigente && plan.filas[0] ? plan.filas[0].corte : null;

  const ejemplo = actualN > k + 1 ? k + 1 : actualN + 1;   // un cambio de verdad: "de 3 a 3" no lo es
  return e('form', { onSubmit: (ev) => { ev.preventDefault(); if (valido && !rechazo) setConfirmando(true); } },
    e('p', { className: 'mf-contexto' },
      item.etiqueta + ' · ' + actualN + ' cuotas, ' + k + ' ya facturada' + (k === 1 ? '' : 's') + ' · saldo a reprogramar ' + fmtCOP(saldoRestante) + '.'),
    e('div', { className: 'form-group' },
      e('label', { className: 'form-label' }, 'Nuevo total de cuotas'),
      e('div', { className: 'rp-elegir' },
        opciones.length > 0 && e('div', { className: 'rp-ops', role: 'group', 'aria-label': 'Comparar número de cuotas' }, opciones.map(opcion)),
        e('input', { type: 'number', className: 'form-input rp-otro', 'aria-label': 'Otro número de cuotas', min: k + 1, max: 120, value: numCuotas, onChange: ev => setNumCuotas(ev.target.value), required: true })),
      e('div', { className: 'form-hint' }, k > 0 ? 'Cuenta también la' + (k === 1 ? '' : 's') + ' ya facturada' + (k === 1 ? '' : 's') + '. Si el banco pasa de ' + actualN + ' a ' + ejemplo + ', escribe ' + ejemplo + '.' : 'Es el total que verás en el banco.')
    ),
    (() => {
      if (err) return e('div', { className: 'mf-error' }, err);
      if (rechazo) return e('div', { className: 'mf-error' }, rechazo);
      if (simAlDia && simAlDia.error) return e('div', { className: 'mf-error' }, 'No se pudo calcular la proyección: ' + simAlDia.error);
      if (!plan) return e('div', { className: 'mf-vista', 'aria-live': 'polite' }, e('div', { className: 'tenue' }, 'Calculando cuánto pagarías en cada cuota…'));
      const igual = M === actualN;
      return e('div', { className: 'rp-plan', 'aria-live': 'polite' },
        e('div', { className: 'rp-tabla' }, e('table', { className: 'mf-tabla', 'aria-label': 'Lo que pagarías en cada cuota' },
          e('thead', null, e('tr', null, e('th', null, 'Cuota'), e('th', { className: 'r' }, 'Capital'), e('th', { className: 'r' }, 'Interés'), e('th', { className: 'r' }, 'Pagas'), e('th', { className: 'r' }, cabeceraMes))),
          e('tbody', null, plan.filas.map(filaPlan)))),
        e('div', { className: 'rp-fichas' },
          ficha('Total que falta pagar', fmtCOP(plan.total)),
          ficha('Interés que falta', fmtCOP(plan.interes)),
          !igual && plan.ahorro != null && ficha((plan.ahorro >= 0 ? 'Ahorro' : 'Interés de más') + ' frente a ' + actualN + ' cuotas', fmtCOP(Math.abs(plan.ahorro)), plan.ahorro > 0 ? 'ok' : '')),
        e('div', { className: 'rp-notas' },
          plan.reparto !== 'confirmado' && nota('reparto', plan.reparto === 'iguales'
            ? 'Reparto sin confirmar: aquí el saldo va en partes iguales, y ningún extracto muestra todavía cómo lo reparte el banco en este caso. El primer pago puede cambiar.'
            : 'Reparto sin confirmar: con ' + M + ' cuotas, los extractos que tenemos no alcanzan a decir cómo reparte el banco el capital entre las cuotas. El primer pago puede cambiar.', true),
          plan.cifra_del_banco && !igual && nota('banco', 'El banco te mostrará ' + fmtCOP(plan.cifra_del_banco) + ' al mes: solo divide el valor de la compra entre ' + M + '. No incluye intereses' + (k > 0 ? ' ni descuenta lo ya facturado' : '') + '. El primer pago sería de ' + fmtCOP(plan.filas[0].total) + '.'),
          corteVigente && nota('corte', 'Vale si haces el cambio en el banco antes del corte del ' + DS.fechaCorta(corteVigente) + '. El interés es aproximado: cambia con el día en que pagues y con el día real del corte.'),
          plan.filas.some(f => f.interes_final) && nota('final', 'El interés final es el de la última cuota entre su corte y tu pago; el banco lo cobra un mes después.'),
          datosSim.tercero && nota('tercero', 'La compra es de ' + datosSim.tercero + ': estas cuotas, con su interés final, son lo que te debería.'),
          plan.saldo_favor_creado > 0 && nota('favor', 'Ya te adelantó ' + fmtCOP(plan.saldo_favor_creado) + ' de cuotas que desaparecen: quedarían como saldo a su favor.'),
          plan.bolsillo_liberado > 0 && nota('bolsillo', 'Se liberarían ' + fmtCOP(plan.bolsillo_liberado) + ' de tu bolsillo.')));
    })(),
    e('details', { className: 'mf-mas rp-mas' },
      e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), 'Más opciones'),
      e('div', { className: 'form-row' },
        e('div', { className: 'form-group' },
          e('label', { className: 'form-label' }, 'Cuotas del plan original del banco'),
          e('input', { type: 'number', className: 'form-input', min: 1, max: 120, value: numOriginal, onChange: ev => setNumOriginal(ev.target.value), placeholder: 'Vacío: partes iguales' }),
          e('div', { className: 'form-hint' }, nOrig > 0
            ? ('Cuota base ' + fmtCOP(cuotaBase) + '. El banco reparte el saldo en unidades de esa cuota y pone las que sobran en las primeras.')
            : 'Vacío: el saldo se reparte en partes iguales.')
        ),
        e('div', { className: 'form-group' },
          e('label', { className: 'form-label' }, 'Ciclo en que fue efectiva'),
          e('select', { className: 'form-input', value: cicloEfectivo, onChange: ev => setCicloEfectivo(ev.target.value) },
            e('option', { value: vigente }, vigente + ' (ciclo vigente)'),
            e('option', { value: anterior }, anterior + ' (el extracto que estoy conciliando)')),
          e('div', { className: 'form-hint' }, 'El extracto llega después del corte: si lo estás conciliando, la reprogramación ya fue efectiva en ese mes.')
        )
      ),
      e('div', { className: 'form-row' },
        e('div', { className: 'form-group' },
          e('label', { className: 'form-label' }, 'Tasa mensual (MV %)'),
          e('input', { type: 'number', step: '0.0001', className: 'form-input', value: tasaMv, onChange: ev => setTasaMv(ev.target.value), disabled: !cobrarInt })
        ),
        e('div', { className: 'form-group' },
          e('div', { className: 'mf-opciones rp-interes' },
            e('label', { className: 'mf-opcion' },
              e('span', { className: 'mf-opcion-txt' }, e('span', { className: 't' }, 'Cobrar intereses')),
              e('input', { type: 'checkbox', checked: cobrarInt, onChange: ev => setCobrarInt(ev.target.checked) })))
        )
      )
    ),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary', disabled: !valido || !!rechazo }, 'Reprogramar')
    )
  );
}

function PersonaForm({ item, onSave, onCancel }) {
  const [nombre, setNombre] = useState(item ? item.nombre : '');
  const [color, setColor] = useState(item ? item.color : '#4f8cff');
  const [telefono, setTelefono] = useState(item ? (item.telefono || '') : '');
  const [notas, setNotas] = useState(item ? (item.notas || '') : '');
  function submit(ev) { ev.preventDefault(); onSave({ nombre, color, orden: 0, telefono, notas }); }
  return e('form', { onSubmit: submit },
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Nombre'), e('input', { type: 'text', className: 'form-input', value: nombre, onChange: ev => setNombre(ev.target.value), required: true })),
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Color'), e('input', { type: 'color', className: 'form-input mf-color', value: color, onChange: ev => setColor(ev.target.value) }))
    ),
    e('div', { className: 'form-row' },
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Teléfono'), e('input', { type: 'text', className: 'form-input', value: telefono, onChange: ev => setTelefono(ev.target.value) })),
      e('div', { className: 'form-group' }, e('label', { className: 'form-label' }, 'Notas'), e('input', { type: 'text', className: 'form-input', value: notas, onChange: ev => setNotas(ev.target.value) }))
    ),
    e('div', { className: 'modal-actions' },
      e('button', { type: 'button', className: 'btn', onClick: onCancel }, 'Cancelar'),
      e('button', { type: 'submit', className: 'btn btn-primary' }, 'Guardar')
    )
  );
}
