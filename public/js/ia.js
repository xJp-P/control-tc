// public/js/ia.js — Asistente de conciliacion de extractos: proveedores, analisis y las
// acciones de 1 clic sobre el resultado.
//
// La IA NUNCA escribe en la base: propone, y cada accion la aplica el usuario con un clic.


// Proveedores de IA soportados por el Asistente de Conciliación.
// 'mock' = Demo sin conexión (no requiere key; valida la UI sin gastar créditos).
// Cada modelo es { id, label }: el `id` es el string EXACTO que acepta la API y el `label` es el
// nombre corto que ve el usuario en el desplegable.
//
// Lista auditada el 21-dic-2026 contra la documentacion OFICIAL de cada proveedor (la anterior, del
// 3-ago). Se ofrece la generacion vigente; salio lo que ya se apago o tiene fecha de apagado:
//   - gpt-4o / gpt-4o-mini / gpt-4.1    se apagan el 14-ene-2027 (gpt-4o era el default)
//   - claude-opus-4-5-20251101          se retira el 22-ene-2027
//   - gemini-2.5-pro / -flash, 3.5-flash apagados: Google desvia la peticion a otro modelo
//   - deepseek-v4-flash                 apagado: DeepSeek lo desvia a deepseek-flash
// Quien tuviera guardado uno que ya no esta aqui lo sigue viendo en Configuracion ("no listado").
//
// OJO con la convencion de Anthropic: desde la generacion 4.6 los IDs van SIN fecha y cada uno es un
// snapshot fijo, no un alias. Anadirles un sufijo de fecha produce un ID que no existe.
//
// El defaultModel de cada proveedor tiene que ser el mismo de MODELO_DEFECTO en
// backend/services/aiProvider.js (lo vigila R29).
const IA_PROVIDERS = [
  { id: 'mock', label: 'Demo (sin conexión)', defaultModel: '', models: [] },

  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-6.2-sol', models: [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
    { id: 'gpt-6.2-sol',   label: 'GPT-6.2 Sol' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6-luna',    label: 'GPT-6 Luna' },
  ] },

  // Sonnet 5 y Sonnet 4.6 se quedan aunque haya sucesores: son los que ya respondieron a esta app
  // (4.6, con una conciliacion completa de principio a fin). A 4.6 no lo retiran antes del 17-feb-2027.
  { id: 'anthropic', label: 'Anthropic (Claude)', defaultModel: 'claude-sonnet-5-6', models: [
    { id: 'claude-fable-5-2',   label: 'Fable 5.2' },
    { id: 'claude-opus-5-6',    label: 'Opus 5.6' },
    { id: 'claude-sonnet-5-6',  label: 'Sonnet 5.6' },
    { id: 'claude-haiku-5-5',   label: 'Haiku 5.5' },
    { id: 'claude-sonnet-5',    label: 'Sonnet 5' },
    { id: 'claude-sonnet-4-6',  label: 'Sonnet 4.6' },
  ] },

  // Carbon y Neon no entran en el plan gratuito de Google; los otros tres si.
  { id: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-helium', models: [
    { id: 'gemini-4-carbon',       label: 'Gemini Carbon' },
    { id: 'gemini-4-neon',         label: 'Gemini Neon' },
    { id: 'gemini-helium',         label: 'Gemini Helium' },
    { id: 'gemini-3.8-flash',      label: 'Gemini 3.8 Flash' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
  ] },

  { id: 'deepseek', label: 'DeepSeek', defaultModel: 'deepseek-flash', models: [
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
    { id: 'deepseek-flash',  label: 'DeepSeek V4.1 Flash' },
  ] },
];
const IA_LINKS = {
  openai:    'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  gemini:    'https://aistudio.google.com/app/apikey',
  deepseek:  'https://platform.deepseek.com/api_keys',
};
function iaProviderDefaultModel(pid) {
  const p = IA_PROVIDERS.find(x => x.id === pid);
  return p ? p.defaultModel : '';
}
function iaProviderLabel(pid) {
  const p = IA_PROVIDERS.find(x => x.id === pid);
  return p ? p.label : pid;
}
function iaProviderModels(pid) {
  const p = IA_PROVIDERS.find(x => x.id === pid);
  return (p && p.models) ? p.models : [];
}

// Cuotas del plan que el banco YA facturo antes del ciclo que se esta conciliando. Se cuenta sobre
// la amortizacion REAL que devuelve GET /diferidas/:id -el calendario de cortes es del backend, no se
// reimplementa aqui-. Es el mismo criterio que usa reprogramar-saldo para decidir que sella.
function cuotasFacturadasAntesDe(dif, ciclo) {
  const tabla = (dif && Array.isArray(dif.amortizacion)) ? dif.amortizacion : [];
  return tabla.filter(q => q && q.fechaCorte && String(q.fechaCorte).slice(0, 7) < String(ciclo)).length;
}

// Ciclo de la compra que crea "Crear compra" desde la conciliación (v7.1.1). Antes se forzaba SIEMPRE el
// ciclo del extracto (ciclo_manual=1), aunque la fecha dijera otro mes: una línea fechada semanas antes
// caía en el mes conciliado. Ahora manda la FECHA, como en una compra registrada a mano, salvo el
// DESFASE DE CORTE: la compra se hizo en los últimos días antes del corte del mes anterior (o justo
// después del corte de este) y el banco la facturó en este extracto. Esa ventana es la misma de 1 a 5
// días que usa el cruce de fechas de corte (routes/ia/analizar.js). Sin fecha legible no hay nada que
// respetar: se queda en el ciclo del extracto, como antes.
// tarjeta: { dia_corte, cortes_custom } (GET /tarjetas/:id). Devuelve { ciclo, fijar, motivo, cicloFecha }:
// fijar=true → se envía ciclo + ciclo_manual=1; si no, el backend deriva el ciclo de la fecha.
const DIAS_DESFASE_CORTE = 5;
function cicloCompraConciliada(fecha, cicloExtracto, tarjeta) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || '')) || !tarjeta) return { ciclo: cicloExtracto, fijar: true, motivo: 'sin_fecha', cicloFecha: null };
  const dc = tarjeta.dia_corte || 30, cortes = tarjeta.cortes_custom || {};
  const cf = cicloDeFecha(tarjeta, fecha);
  if (cf === cicloExtracto) return { ciclo: cf, fijar: false, motivo: 'fecha', cicloFecha: cf };
  // Corte efectivo de un ciclo: el real si el extracto lo fijó (cortes_custom), si no el teórico. Por
  // string, sin toISOString, para no depender de la zona horaria.
  const corte = (c) => {
    if (cortes[c]) return cortes[c];
    const y = Number(c.slice(0, 4)), m = Number(c.slice(5, 7)), d = Math.min(dc, new Date(y, m, 0).getDate());
    return c + '-' + String(d).padStart(2, '0');
  };
  const dias = (a, b) => Math.round((Date.parse(a + 'T12:00:00') - Date.parse(b + 'T12:00:00')) / 86400000);
  const desfase = (cf === cicloAnterior(cicloExtracto) && dias(corte(cf), fecha) <= DIAS_DESFASE_CORTE)
    || (cf === cicloSiguiente(cicloExtracto) && dias(fecha, corte(cicloExtracto)) <= DIAS_DESFASE_CORTE);
  return desfase ? { ciclo: cicloExtracto, fijar: true, motivo: 'desfase', cicloFecha: cf } : { ciclo: cf, fijar: false, motivo: 'fecha', cicloFecha: cf };
}

// ── Render del resultado de conciliación + aplicar acciones con 1 clic (Fase 4) ──
function IaResultado({ resultado, isMock, tarjetaId, ciclo, onAplicada, onReanalizar, reanalizando }) {
  const c = (resultado && resultado.conciliacion_pago_minimo) || {};
  const disc = Array.isArray(resultado && resultado.discrepancias) ? resultado.discrepancias : [];
  const pagos = Array.isArray(resultado && resultado.pagos_detectados) ? resultado.pagos_detectados : [];
  const [accionSel, setAccionSel] = useState(null);   // { d, idx }
  const [aplicando, setAplicando] = useState(false);
  const [aplicadas, setAplicadas] = useState({});
  // Discrepancias que el usuario marca como revisadas SIN aplicarlas (falso positivo de la IA, o algo
  // que ya resolvio a mano). Es la salida del bloqueo de "fijar la cifra oficial": sin ella, un
  // hallazgo estructural erroneo dejaria el sellado del mes bloqueado para siempre. Estado LOCAL: no
  // se persiste, se pierde al re-analizar (que es lo correcto: el analisis nuevo trae otra lista).
  const [descartadas, setDescartadas] = useState({});
  const [errAplicar, setErrAplicar] = useState('');
  const [contextoUser, setContextoUser] = useState('');
  // Las marcas de estado (aplicada / descartada) se guardan por INDICE de la lista de discrepancias, y
  // el re-analisis devuelve una lista distinta sin remontar este componente (no lleva key). Sin este
  // reset, el indice 0 del analisis nuevo heredaba la marca del indice 0 del anterior: cosmetico en
  // "Aplicada", pero en "Descartada" DESBLOQUEA en silencio el candado de la cifra oficial, que es
  // justo lo que ese candado debe impedir. Se limpian ambas cuando llega un resultado nuevo.
  useEffect(() => { setAplicadas({}); setDescartadas({}); }, [resultado]);
  // Contexto VIVO de la tarjeta, leido de la BD: las compras (para detectar si una discrepancia apunta
  // a una compra DIVIDIDA; una accion por compra_id no puede operar sobre un grupo — causaba
  // PUT /api/compras/null) y el pago minimo que CALCULA la app para el ciclo.
  // Se recarga TRAS CADA ACCION APLICADA: el analisis de la IA es una FOTO, y sus cifras dejan de
  // describir la BD en cuanto se aplica la primera correccion. Sin esto, el modal de "fijar la cifra
  // oficial" mostraba como "Estimado de la app" el valor de ANTES de mover las compras — y como la
  // jerarquia obliga a mover primero y fijar despues, esa cifra estaba obsoleta practicamente siempre.
  const [comprasTj, setComprasTj] = useState([]);
  const [minimoAppVivo, setMinimoAppVivo] = useState(null);
  // Día de corte y cortes reales (cortes_custom) de la tarjeta: con ellos "Crear compra" decide el ciclo
  // por la fecha. Se relee tras cada acción porque "Aplicar el corte real" cambia esos cortes.
  const [tarjetaViva, setTarjetaViva] = useState(null);
  function recargarContexto() {
    if (!tarjetaId) { setComprasTj([]); setMinimoAppVivo(null); setTarjetaViva(null); return; }
    api('/tarjetas/' + Number(tarjetaId)).then(t => setTarjetaViva(t && !t.error ? t : null)).catch(() => setTarjetaViva(null));
    api('/compras?tarjeta_id=' + Number(tarjetaId)).then(l => setComprasTj(Array.isArray(l) ? l : [])).catch(() => setComprasTj([]));
    api('/extractos?tarjeta_id=' + Number(tarjetaId)).then(rows => {
      const ex = Array.isArray(rows) ? rows.find(x => x.ciclo === ciclo) : null;
      // Con una cifra oficial ya fijada, `pago_minimo` ES la del banco y el calculo propio queda en
      // `pago_minimo_calculado`; sin ella, `pago_minimo` ya es el calculo propio.
      setMinimoAppVivo(ex ? (ex.pago_minimo_calculado != null ? ex.pago_minimo_calculado : ex.pago_minimo) : null);
    }).catch(() => setMinimoAppVivo(null));
  }
  useEffect(() => { recargarContexto(); }, [tarjetaId, ciclo]);
  // Operaciones que la app puede aplicar automaticamente (mapean a endpoints existentes).
  const AUTO = { crear_compra: 1, eliminar_compra: 1, fijar_pago_minimo_oficial: 1, editar_valor: 1, mover_ciclo: 1, reprogramar_cuotas: 1, convertir_a_diferida: 1, crear_diferida_omitida: 1, actualizar_tasa_intl: 1, actualizar_fecha_pago: 1, reversar_compra: 1, anular_plan: 1, registrar_pago: 1, marcar_nacional: 1, marcar_internacional: 1 };
  // Operaciones ESTRUCTURALES: cambian QUE compras forman el ciclo y por cuanto. Fijar la cifra oficial
  // del extracto tiene que ir DESPUES de estas, porque es lo que convierte un pago parcial inofensivo en
  // un SELLADO del mes: sin cifra oficial, pagar menos que el estimado del motor queda como abono y no
  // cierra el ciclo; con ella, ese mismo pago sella, y sellar marca `estado='pagado'` +
  // `monto_abonado=valor_cop` en TODAS las compras del ciclo (syncData paso 6) — incluidas las que
  // todavia habria que mover a otro mes, que quedan tras el 403 de ciclos pagados y sin reversa.
  // NO estructurales a proposito: actualizar_fecha_pago (solo cambia lo que se ve) y registrar_pago
  // (opera sobre el ciclo ANTERIOR, no sobre la composicion de este).
  const ESTRUCTURAL = { crear_compra: 1, eliminar_compra: 1, editar_valor: 1, mover_ciclo: 1, reprogramar_cuotas: 1, convertir_a_diferida: 1, crear_diferida_omitida: 1, actualizar_tasa_intl: 1, reversar_compra: 1, anular_plan: 1, fecha_corte_movida: 1, marcar_nacional: 1, marcar_internacional: 1 };

  // Formatea una tasa mensual decimal a porcentaje colombiano (0.020849 -> "2,0849%").
  const fmtPct = (x) => (x == null || x === '') ? '—' : (Number(x) * 100).toFixed(4).replace('.', ',') + '%';
  // Título legible del tipo de discrepancia (no mostrar el slug crudo del JSON). Mapa para los
  // tipos conocidos (con tildes/palabras de enlace) + fallback genérico: "_" → espacio y mayúscula inicial.
  const fmtTipoDiscrepancia = (tipo) => {
    if (!tipo) return 'Discrepancia';
    const map = {
      compra_omitida: 'Compra omitida', monto_erroneo: 'Monto erróneo', compra_anulada: 'Compra anulada por el banco',
      clasificacion_incorrecta: 'Clasificación incorrecta', cuota_reprogramada: 'Cuota reprogramada',
      tasa_intl_incorrecta: 'Tasa internacional incorrecta', fecha_pago_movida: 'Fecha de pago movida',
      reverso_detectado: 'Reverso detectado', mover_ciclo: 'Mover de ciclo', diferida_omitida: 'Diferida omitida',
      pago_omitido: 'Pago no registrado', compra_no_facturada: 'Compra que el banco no facturó',
      pago_minimo_oficial: 'Pago mínimo del extracto', intereses_corrientes: 'Intereses del extracto', corte_desfasado: 'Desfase de la fecha de corte',
      fecha_corrida: 'Fecha corrida junto al corte', otro: 'Otra discrepancia',
      abono_reversado: 'Pago reversado por el banco', reverso_sin_compra: 'Crédito sin compra', saldo_plan_distinto: 'Saldo pendiente distinto',
      tasa_plan_distinta: 'Tasa distinta en una compra a cuotas', interes_plan_distinto: 'Interés distinto en una compra a cuotas'
    };
    if (map[tipo]) return map[tipo];
    const s = String(tipo).replace(/_/g, ' ').trim();
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  // Título legible de la operación de la acción sugerida (mismo criterio que los tipos).
  const fmtOperacion = (op) => {
    if (!op) return '';
    const map = {
      crear_compra: 'Crear compra', eliminar_compra: 'Eliminar compra', editar_valor: 'Editar valor', mover_ciclo: 'Mover de ciclo',
      reprogramar_cuotas: 'Reprogramar cuotas', actualizar_tasa_intl: 'Actualizar tasa internacional',
      actualizar_fecha_pago: 'Actualizar fecha de pago', fecha_corte_movida: 'Aplicar el corte real',
      convertir_a_diferida: 'Convertir a diferida', crear_diferida_omitida: 'Crear diferida omitida', reversar_compra: 'Reversar compra', anular_plan: 'Anular compra',
      registrar_pago: 'Registrar pago', fijar_pago_minimo_oficial: 'Usar el pago mínimo del extracto', ninguna: 'Sin acción',
      marcar_nacional: 'Marcar como nacional (0%)', marcar_internacional: 'Marcar como internacional'
    };
    if (map[op]) return map[op];
    const s = String(op).replace(/_/g, ' ').trim();
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  function paramsDe(d) { return (d.accion_sugerida && d.accion_sugerida.parametros) || {}; }
  // Compra objetivo de una discrepancia, resuelta contra la tabla real por compra_id (de los
  // parametros o del nivel raiz). null si la IA no dio id o el id no existe en esta tarjeta.
  function compraDe(d) {
    const p = paramsDe(d);
    const cid = p.compra_id != null ? p.compra_id : d.compra_id;
    if (cid == null || String(cid) === 'null') return null;
    return comprasTj.find(x => String(x.id) === String(cid)) || null;
  }
  // Partes de la compra dividida a la que pertenece `compra` (ella incluida), buscadas en `lista`.
  // Devuelve [compra] si no es un grupo, para que quien la use no tenga que bifurcar.
  function partesDeGrupo(lista, compra) {
    if (!compra) return [];
    if (!compra.grupo_id) return [compra];
    return lista.filter(x => x.grupo_id && String(x.grupo_id) === String(compra.grupo_id));
  }
  // ¿La discrepancia apunta a una compra DIVIDIDA (grupo) de forma que NO se pueda aplicar? Las
  // acciones por compra_id (editar_valor, reprogramar, convertir, eliminar, reversar) no pueden operar
  // sobre un grupo: cada parte es una compra distinta, con su propio valor y responsable, y el backend
  // ademas responde 403 por grupo_id en varias de ellas.
  // EXCEPCION mover_ciclo (v5.9.1): es la unica operacion semanticamente GRUPAL — "una compra dividida
  // vive entera en un solo ciclo" (mismo criterio que handleEditGrupo, el camino manual). Si el objetivo
  // esta identificado por id, ejecutarAccion mueve TODAS las partes y no hay razon para bloquearlo.
  // Sin id resoluble se sigue bloqueando: ahi no se puede saber de que grupo se habla, que es
  // precisamente el caso que origino este guard (la IA devolvia compra_id null → PUT /api/compras/null).
  // Deteccion: (a) la compra objetivo tiene grupo_id, o (b) su descripcion cruza con compras agrupadas.
  function afectaGrupo(d) {
    // Las acciones que CREAN un recurso nuevo (no operan sobre una compra existente por id) nunca
    // afectan un grupo: crear_diferida_omitida (diferida standalone) y crear_compra (compra nueva). Sin
    // este corte, la rama por descripción bloquearía de más si el nombre coincide con un grupo de otro ciclo.
    const opAG = d.accion_sugerida ? d.accion_sugerida.operacion : '';
    if (opAG === 'crear_diferida_omitida' || opAG === 'crear_compra' || opAG === 'registrar_pago' || opAG === 'fijar_pago_minimo_oficial') return false;
    // La clasificacion intl viaja con TODAS las partes de la compra dividida (compra_ids): no hay grupo que romper.
    if (opAG === 'marcar_nacional' || opAG === 'marcar_internacional') return false;
    const t = compraDe(d);
    if (opAG === 'mover_ciclo' && t) return false;
    if (t && t.grupo_id) return true;
    const p = paramsDe(d);
    const desc = String((p.descripcion != null ? p.descripcion : d.descripcion) || '').toLowerCase().trim();
    if (desc.length >= 3 && comprasTj.some(x => x.grupo_id && String(x.descripcion || '').toLowerCase().trim() === desc)) return true;
    return false;
  }
  function resumenAccion(d) {
    const op = d.accion_sugerida ? d.accion_sugerida.operacion : 'ninguna';
    const p = paramsDe(d);
    const cid = p.compra_id != null ? p.compra_id : d.compra_id;
    if (op === 'crear_compra') {
      // El ciclo lo decide la FECHA (cicloCompraConciliada); la fila dice por qué cuando no es el del extracto.
      const dest = cicloCompraConciliada(p.fecha, ciclo, tarjetaViva);
      const mesTx = (c) => DS.mesLargo(c) + ' ' + String(c).slice(0, 4);
      const porque = !tarjetaViva ? 'se confirma al crearla, con la fecha de la compra'
        : dest.motivo === 'sin_fecha' ? 'el extracto no trae la fecha: se usa el día 15 del ciclo'
        : dest.motivo === 'desfase' ? 'su fecha es de ' + mesTx(dest.cicloFecha) + ', pero el banco la facturó en este extracto por el desfase del corte'
        : dest.ciclo !== ciclo ? 'es el mes de su fecha; este extracto es de ' + mesTx(ciclo) : null;
      const filas = [['Descripción', p.descripcion || d.descripcion || ''], ['Valor', fmtCOP(p.valor_cop != null ? p.valor_cop : d.valor_extracto)], ['Fecha', p.fecha || (ciclo + '-15')], ['Ciclo', tarjetaViva ? dest.ciclo : ciclo]];
      if (porque) filas.push(['Por qué', porque]);
      return { titulo: 'Crear la compra', endpoint: 'POST /api/compras', filas };
    }
    if (op === 'eliminar_compra') {
      // Accion DESTRUCTIVA e irreversible: el resumen se arma con los datos REALES de la compra tomados
      // de la tabla (no los que reporta la IA), para que la confirmacion no sea a ciegas.
      const t = comprasTj.find(x => String(x.id) === String(cid));
      if (!t) return { titulo: 'Eliminar la compra de la app', endpoint: 'DELETE /api/compras/' + cid, filas: [
        ['Compra', '#' + cid],
        ['ATENCION', 'no se encontró esa compra en esta tarjeta: no se eliminará nada']
      ] };
      const filas = [
        ['Compra', '#' + t.id + ' - ' + (t.descripcion || '')],
        ['Valor', fmtCOP(t.valor_cop)],
        ['Fecha', t.fecha || ''],
        ['Motivo', 'el banco no la facturó en este extracto']
      ];
      if (t.persona_nombre || t.persona_id) filas.push(['Responsable', t.persona_nombre || ('persona #' + t.persona_id)]);
      if (t.monto_bolsillo > 0) filas.push(['Dinero apartado', fmtCOP(t.monto_bolsillo)]);
      // Borrar la ultima compra que referencia una diferida borra TAMBIEN la diferida: el usuario debe
      // saber que se lleva por delante la tabla de amortizacion completa, no una sola cuota.
      if (t.diferida_id) filas.push(['OJO', 'es una compra a cuotas: se elimina también su plan de amortización']);
      filas.push(['ATENCION', 'se borra de forma definitiva y no se puede deshacer']);
      return { titulo: 'Eliminar la compra de la app', endpoint: 'DELETE /api/compras/' + cid, filas };
    }
    if (op === 'editar_valor') return { titulo: 'Cambiar el valor de la compra', endpoint: 'PUT /api/compras/' + cid, filas: [['Compra', '#' + cid], ['Valor actual (app)', fmtCOP(d.valor_app)], ['Nuevo valor (extracto)', fmtCOP(p.valor_cop != null ? p.valor_cop : d.valor_extracto)]] };
    if (op === 'mover_ciclo') {
      // El resumen se arma con los datos REALES de la tabla, no con los que reporta la IA. En una compra
      // DIVIDIDA se listan todas las partes: el usuario tiene que ver que se mueven juntas y por cuanto.
      const t = compraDe(d);
      const destino = p.ciclo || ciclo;
      const partes = partesDeGrupo(comprasTj, t);
      if (partes.length > 1) {
        return { titulo: 'Mover la compra dividida de ciclo', endpoint: 'PUT /api/compras/:id  (x' + partes.length + ')', filas: [
          ['Compra', (t.descripcion || '') + '  ·  ' + partes.length + ' partes'],
          ['Partes', partes.map(x => '#' + x.id + ' ' + fmtCOP(x.valor_cop)).join('   |   ')],
          ['Total', fmtCOP(partes.reduce((s, x) => s + (Number(x.valor_cop) || 0), 0))],
          ['Ciclo actual', t.ciclo],
          ['Nuevo ciclo', destino],
          ['Alcance', 'se mueven todas las partes juntas: una compra dividida vive entera en un solo ciclo'],
          ['Dinero apartado', 'se conserva en cada parte'],
          ['Conserva su fecha real', 'sí']
        ] };
      }
      return { titulo: 'Mover la compra de ciclo', endpoint: 'PUT /api/compras/' + cid, filas: [
        ['Compra', '#' + cid + (t ? '  ' + (t.descripcion || '') : '')],
        ['Ciclo actual', t ? t.ciclo : '(no se pudo leer)'],
        ['Nuevo ciclo', destino],
        ['Conserva su fecha real', 'sí']
      ] };
    }
    if (op === 'reprogramar_cuotas') {
      const esDividir = Array.isArray(p.cuotas) && p.cuotas.length > 0;
      if (esDividir) return { titulo: 'Reprogramar dividiendo en cuotas', endpoint: 'POST /api/compras/' + cid + '/dividir-cuotas', filas: [['Compra', '#' + cid], ['Cuotas (irregulares)', String(p.cuotas.length)], ['Detalle', p.cuotas.map(q => q.ciclo + ': ' + fmtCOP(q.monto)).join('   |   ')]] };
      const plan = d.plan || {}, cuotaDe = c => 'cuota ' + String(c).replace('/', ' de ');
      const filasRepro = [['Compra', plan.etiqueta || ('#' + cid)]];
      if (plan.cuota_app && plan.cuota_extracto) filasRepro.push(['En la app', cuotaDe(plan.cuota_app)], ['En el extracto', cuotaDe(plan.cuota_extracto)]);
      filasRepro.push(['Nuevo total de cuotas', String(p.num_cuotas || '')], ['Ciclo efectivo de la reprogramación', ciclo]);
      const capExtR = Number(p.capital_cuota != null ? p.capital_cuota : d.valor_extracto);
      if (capExtR > 0) filasRepro.push(['Capital que factura el extracto', fmtCOP(capExtR) + ' — el reparto del saldo debe reproducirlo']);
      if (Number(p.num_cuotas_original) > 0) filasRepro.push(['Plan original del banco', String(p.num_cuotas_original) + ' cuota(s)']);
      filasRepro.push(['Cuotas ya facturadas', 'se sellan como registro histórico; solo el saldo vivo recibe el plan nuevo']);
      return { titulo: 'Reprogramar número de cuotas', endpoint: 'POST /api/compras/' + cid + '/reprogramar-saldo (si el plan ya facturó cuotas) · POST /api/diferidas/(de #' + cid + ')/reprogramar (si no)', filas: filasRepro };
    }
    if (op === 'convertir_a_diferida') return { titulo: 'Pasar la compra de contado a cuotas', endpoint: 'POST /api/compras/' + cid + '/convertir-a-diferida', filas: [['Compra', '#' + cid], ['Pasa de', '1 cuota (contado)'], ['Nuevo total de cuotas', String(p.num_cuotas || '')], ['Cobra intereses', (p.cobrar_intereses === false ? 'no' : 'sí')], ['Conserva su fecha real', 'sí']] };
    if (op === 'actualizar_tasa_intl') {
      const grupos = Array.isArray(p.grupos) ? p.grupos : (p.tasa_intl != null ? [{ tasa_intl: p.tasa_intl, compra_ids: p.compra_ids || [] }] : []);
      const nTotal = grupos.reduce((s, g) => s + ((g.compra_ids || []).length), 0);
      const filas = [['Tasas a aplicar (una por mes)', String(grupos.length)], ['Compras a actualizar', String(nTotal)], ['Ciclo', ciclo]];
      grupos.forEach((g, i) => filas.push(['Tasa ' + (i + 1), fmtPct(g.tasa_intl) + ' · ' + ((g.compra_ids || []).length) + ' compra(s)']));
      return { titulo: 'Sincronizar tasa internacional con el extracto', endpoint: 'POST /api/compras/aplicar-tasa-intl', filas };
    }
    if (op === 'marcar_nacional' || op === 'marcar_internacional') {
      const ids = Array.isArray(p.compra_ids) ? p.compra_ids : (cid != null ? [cid] : []);
      const filas = [['Compra', ((/"([^"]+)"/.exec(d.descripcion || '') || [])[1]) || ('#' + ids[0])], ['Partes', String(ids.length)], ['Ciclo', ciclo]];
      if (op === 'marcar_internacional') filas.push(['Tasa del extracto', fmtPct(p.tasa_intl)]);
      filas.push(['Efecto', op === 'marcar_nacional' ? 'deja de sumarle interés internacional (el banco la cobra al 0%)' : 'empieza a sumarle interés internacional con la tasa del extracto']);
      return { titulo: op === 'marcar_nacional' ? 'Marcar como compra nacional' : 'Marcar como compra internacional', endpoint: 'POST /api/compras/clasificar-intl', filas };
    }
    if (op === 'actualizar_fecha_pago') {
      const fp = p.fecha_pago != null ? p.fecha_pago : d.fecha_extracto;
      return { titulo: 'Ajustar la fecha de pago de este ciclo', endpoint: 'PUT /api/extractos/fecha-pago-custom',
        filas: [['Fecha en la app', fmtDate(d.fecha_app)], ['Fecha del extracto', fmtDate(fp)], ['Ciclo', ciclo], ['Alcance', 'solo cambia lo que ves; no afecta intereses ni el pago mínimo']] };
    }
    if (op === 'fecha_corte_movida') {
      const fc = p.fecha_corte != null ? p.fecha_corte : d.fecha_extracto;
      return { titulo: 'Fijar el corte real de este ciclo', endpoint: 'POST /api/compras/aplicar-corte-ciclo',
        filas: [['Corte que calculó la app', fmtDate(d.fecha_app)], ['Corte real del extracto', fmtDate(fc)], ['Ciclo', p.ciclo || ciclo], ['Efecto', 'cada compra queda en el ciclo que le toca según ese corte (ahora y a futuro)']] };
    }
    if (op === 'anular_plan') {
      // ANULACION: el banco cargo y anulo el mismo dia con la misma autorizacion, asi que nunca entro
      // al extracto. Distinto de un reverso, donde el cargo SI se facturo.
      return { titulo: 'Anular la compra (el banco la anuló y no entró al extracto)',
        endpoint: 'POST /api/compras/' + cid + '/anular-plan',
        filas: [['Compra', '#' + cid + '  ' + (d.descripcion || '')],
          ['Efecto', 'deja de proyectar cuotas y de contar como deuda; la fila se conserva para auditoría'],
          ['Si es de un tercero', 'lo que ya te haya adelantado queda como saldo a favor suyo']] };
    }
    if (op === 'reversar_compra') {
      const rv = d.reverso || {};
      const filas = [['Compra', '#' + cid + '  ' + (rv.compra_descripcion || '')],
        ['Movimiento del extracto', (rv.concepto_extracto || '') + '  ' + fmtCOP(rv.monto != null ? rv.monto : Math.abs(Number(d.valor_extracto) || 0))],
        ['Efecto', 'el cargo sigue en su mes y lo devuelto rebaja el pago del mes anterior (o el de la compra, si ese ya está pagado)']];
      if (rv.parcial) filas.splice(2, 0, ['Devolución', 'parcial: quedan ' + fmtCOP(rv.queda) + ' a cargo' + (rv.misma_autorizacion ? ' (misma autorización que el cargo)' : '')]);
      if (rv.es_tercero) filas.push(['Tercero', rv.parcial
        ? 'solo te debe lo que el banco no devolvió; si ya te había pagado más, el excedente queda como saldo a favor suyo'
        : rv.reembolso > 0 ? 'lo que ya te había reembolsado queda como saldo a favor suyo' : 'deja de deberte esta compra']);
      return { titulo: 'Reversar compra (devolución del banco)', endpoint: 'POST /api/compras/' + cid + '/reversar', filas };
    }
    if (op === 'crear_diferida_omitida') {
      const M = Number(p.num_cuotas) || 0, N = Number(p.cuota_actual) || 1, cap = Number(p.capital) || 0;
      const total = Math.round(cap * M);
      // Ciclo de origen = ciclo conciliado - (N-1) meses (solo para el preview; el backend re-deriva).
      let co = ciclo;
      try { const pr = String(ciclo).split('-'); let y = Number(pr[0]), mm = Number(pr[1]) - (N - 1); while (mm < 1) { mm += 12; y -= 1; } co = y + '-' + String(mm).padStart(2, '0'); } catch (e) {}
      return { titulo: 'Crear diferida omitida (compra a cuotas que la app no tiene)', endpoint: 'POST /api/diferidas/crear-omitida', filas: [
        ['Descripción', p.descripcion || d.descripcion || ''],
        ['Capital por cuota (extracto)', fmtCOP(cap)],
        ['Número de cuotas', String(M)],
        ['Valor total (capital x cuotas)', fmtCOP(total)],
        ['Ciclo de origen (calculado)', co],
        ['Cobra intereses', (p.cobrar_intereses === false ? 'no' : 'sí')]
      ] };
    }
    if (op === 'fijar_pago_minimo_oficial') {
      // El estimado se lee VIVO de la BD (minimoAppVivo), no del analisis: si el usuario acaba de mover
      // compras de ciclo —que es lo que la jerarquia le obliga a hacer ANTES de llegar aqui—, la cifra
      // del analisis ya no describe nada. Se cae a la del analisis solo si la lectura viva fallo, y en
      // ese caso se rotula como tal en vez de presentarla como el estado actual.
      const pmExtracto = (p.pago_minimo != null ? p.pago_minimo : d.valor_extracto);
      const estimadoVivo = (minimoAppVivo != null ? minimoAppVivo : d.valor_app);
      const filasPmo = [
        ['Ciclo', p.ciclo || ciclo],
        ['Pago mínimo del extracto', fmtCOP(pmExtracto)],
        ['Estimado de la app', fmtCOP(estimadoVivo) + (minimoAppVivo != null ? '' : ' (del análisis: no se pudo leer el actual)')]
      ];
      if (Number.isFinite(Number(pmExtracto)) && Number.isFinite(Number(estimadoVivo))) {
        filasPmo.push(['Diferencia', fmtCOP(Number(pmExtracto) - Number(estimadoVivo))]);
      }
      filasPmo.push(
        ['Efecto', 'al pagar, la app propondrá el valor exacto del banco (no hay que copiarlo a mano)'],
        ['No cambia', 'la deuda, el cupo y las proyecciones siguen saliendo del cálculo de la app']
      );
      return { titulo: 'Usar el pago mínimo que exige el extracto', endpoint: 'POST /api/extractos/pago-oficial', filas: filasPmo };
    }
    if (op === 'registrar_pago') {
      const pg = d.pago || {};
      const mo = p.monto != null ? p.monto : pg.monto;
      return { titulo: 'Registrar el pago del extracto anterior', endpoint: 'POST /api/extractos/registrar-pago', filas: [
        ['Ciclo que se salda', p.ciclo || pg.ciclo || ''],
        ['Monto del pago', fmtCOP(mo)],
        ['Tipo', pg.tipo_pago === 'total' ? 'Pago total' : 'Pago mínimo'],
        ['Fecha', p.fecha || pg.fecha || 'hoy'],
        ['Efecto', 'marca ese extracto como pagado y lo asienta en el historial de Pagos']
      ] };
    }
    return { titulo: op, endpoint: '', filas: [] };
  }

  async function ejecutarAccion() {
    if (!accionSel) return;
    const d = accionSel.d, idx = accionSel.idx;
    const op = d.accion_sugerida ? d.accion_sugerida.operacion : '';
    const p = paramsDe(d);
    // Modo Demo: el análisis es un EJEMPLO fabricado (mock, sin API key). NUNCA escribir en la BD real
    // aunque el usuario confirme (evita sembrar datos de ejemplo como "SUSCRIPCION DEMO" en su tarjeta).
    if (isMock) { toast('Modo demo: es un resultado de ejemplo; las acciones no se aplican.'); setAccionSel(null); return; }
    setAplicando(true); setErrAplicar('');
    let hecho = 'Acción aplicada.';
    try {
      if (!tarjetaId) throw new Error('No hay tarjeta seleccionada.');
      if (op === 'crear_compra') {
        // desde_conciliacion: exime del candado de "ciclo cerrado" del POST (la IA registra compras
        // que el extracto YA facturado trae y la app no tiene); el de ciclos PAGADOS sigue aplicando.
        // Ciclo (v7.1.1): manda la fecha; solo el desfase de corte (o la falta de fecha) fija el del
        // extracto con ciclo_manual. Sin la tarjeta en memoria se pide aquí: nunca se decide a ciegas.
        let tj = tarjetaViva;
        if (!tj) { const t = await api('/tarjetas/' + Number(tarjetaId)); tj = t && !t.error ? t : null; }
        const dest = cicloCompraConciliada(p.fecha, ciclo, tj);
        const body = { tarjeta_id: Number(tarjetaId), fecha: p.fecha || (ciclo + '-15'), descripcion: p.descripcion || d.descripcion || 'Compra (conciliacion)', valor_cop: Number(p.valor_cop != null ? p.valor_cop : d.valor_extracto) || 0, es_internacional: p.es_internacional ? 1 : 0, desde_conciliacion: true };
        if (dest.fijar) { body.ciclo = dest.ciclo; body.ciclo_manual = 1; }
        const r = await api('/compras', { method: 'POST', body });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'eliminar_compra') {
        // Caso INVERSO de crear_compra: la app tiene una compra que el banco NUNCA facturo (tipicamente
        // un doble registro del usuario). desde_conciliacion exime del candado de "ciclo cerrado" — sin
        // el flag el DELETE responde 403 en cuanto el ciclo cierra, que es justo cuando llega el extracto
        // y se concilia; el candado de ciclos PAGADOS sigue aplicando y no se puede saltar.
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a eliminar.');
        // Verificar contra la BD que la compra EXISTE y es de ESTA tarjeta antes de borrar (mismo patron
        // que editar_valor/mover_ciclo). Sin esto, un compra_id equivocado del modelo podia borrar una
        // compra de otra tarjeta; el backend tambien lo blinda (404 + guards de contenido).
        const lista = await api('/compras?tarjeta_id=' + Number(tarjetaId));
        const a = Array.isArray(lista) ? lista.find(x => String(x.id) === String(cid)) : null;
        if (!a) throw new Error('No se encontro la compra #' + cid + ' en la tarjeta. No se elimino nada.');
        const r = await api('/compras/' + cid, { method: 'DELETE', body: { desde_conciliacion: true } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'editar_valor' || op === 'mover_ciclo') {
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a modificar.');
        // Traer la compra actual completa: el PUT reemplaza TODOS los campos, asi que mergeamos.
        const lista = await api('/compras?tarjeta_id=' + Number(tarjetaId));
        const a = Array.isArray(lista) ? lista.find(x => String(x.id) === String(cid)) : null;
        if (!a) throw new Error('No se encontro la compra #' + cid + ' en la tarjeta.');
        // Cuerpo POR FILA: el PUT reemplaza TODOS los campos, asi que cada compra viaja con los suyos.
        // Incluye monto_bolsillo explicito (el endpoint tambien lo conserva si va ausente, pero mandarlo
        // hace evidente que mover de ciclo no toca el dinero apartado).
        // desde_conciliacion: exime del candado de "ciclo cerrado" del PUT (la IA corrige valores y
        // ciclos de extractos YA facturados); el candado de ciclos PAGADOS sigue aplicando.
        const cuerpoDe = (x) => ({ tarjeta_id: x.tarjeta_id, fecha: x.fecha, descripcion: x.descripcion, valor_cop: x.valor_cop, valor_usd: x.valor_usd, tasa_usd: x.tasa_usd, persona_id: x.persona_id, estado: x.estado, notas: x.notas, monto_bolsillo: x.monto_bolsillo, es_internacional: x.es_internacional, ciclo: x.ciclo, ciclo_manual: x.ciclo_manual, desde_conciliacion: true });
        if (op === 'editar_valor') {
          const body = cuerpoDe(a);
          body.valor_cop = Number(p.valor_cop != null ? p.valor_cop : d.valor_extracto) || a.valor_cop;
          const r = await api('/compras/' + cid, { method: 'PUT', body });
          if (r && r.error) throw new Error(r.error);
        } else {
          // GUARD DEL NO-OP (v5.9.1): el fallback `|| ciclo` (el ciclo que se esta conciliando) es
          // LEGITIMO para la cascada INVERSA (v4.3.2: el banco facturo en ESTE ciclo una compra que la
          // app puso en el siguiente), asi que no se puede exigir que el destino sea distinto del ciclo
          // conciliado. Lo que si es siempre un error es que el destino coincida con el ciclo ACTUAL de
          // la compra: el PUT la reescribia con su mismo ciclo, no movia nada, y la UI reportaba
          // "Accion aplicada correctamente". Un no-op vendido como exito es peor que un fallo.
          const destino = p.ciclo || ciclo;
          if (!/^\d{4}-\d{2}$/.test(String(destino))) throw new Error('El ciclo destino no es válido: "' + destino + '".');
          if (String(destino) === String(a.ciclo)) throw new Error('La compra #' + cid + ' ya esta en el ciclo ' + destino + ': no hay nada que mover. Si el extracto la factura en otro mes, re-analiza indicando el ciclo destino.');
          // Compra DIVIDIDA: una compra partida entre personas vive ENTERA en un solo ciclo (mismo
          // criterio que handleEditGrupo). Se mueven TODAS sus partes, no solo la que reporto la IA:
          // dejar el grupo repartido entre dos meses es peor que no moverlo. Secuencial y no en paralelo
          // para poder decir exactamente cuales quedaron movidas si una falla.
          const partes = a.grupo_id ? lista.filter(x => x.grupo_id && String(x.grupo_id) === String(a.grupo_id)) : [a];
          const movidas = [];
          for (const parte of partes) {
            const body = cuerpoDe(parte);
            body.ciclo = destino; body.ciclo_manual = 1;
            const r = await api('/compras/' + parte.id, { method: 'PUT', body });
            if (r && r.error) {
              throw new Error(partes.length > 1
                ? ('Se movieron ' + movidas.length + ' de ' + partes.length + ' partes' + (movidas.length ? ' (#' + movidas.join(', #') + ')' : '') + '. La parte #' + parte.id + ' fallo: ' + r.error + '. Revisa la tabla: el grupo puede haber quedado repartido entre dos ciclos.')
                : r.error);
            }
            movidas.push(parte.id);
          }
          // Discrepancias HERMANAS: las otras partes del mismo grupo ya quedaron resueltas por este
          // movimiento. Se marcan aplicadas para no pedir un clic que no hace nada (y que ademas
          // chocaria con el guard del no-op de arriba, porque ya estarian en el ciclo destino).
          if (partes.length > 1) {
            const ids = new Set(partes.map(x => String(x.id)));
            const hermanas = {};
            disc.forEach((dd, j) => {
              if (j === idx) return;
              const opj = dd.accion_sugerida ? dd.accion_sugerida.operacion : '';
              const pj = paramsDe(dd);
              const cj = pj.compra_id != null ? pj.compra_id : dd.compra_id;
              if (opj === 'mover_ciclo' && cj != null && ids.has(String(cj))) hermanas[j] = true;
            });
            if (Object.keys(hermanas).length) setAplicadas(prev => Object.assign({}, prev, hermanas));
          }
        }
      } else if (op === 'reprogramar_cuotas') {
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a reprogramar.');
        if (Array.isArray(p.cuotas) && p.cuotas.length > 0) {
          // Ruta C: cuotas irregulares → dividir en compras de 1 cuota. desde_conciliacion exime
          // del candado de "ciclo cerrado" (reprogramaciones que el banco hizo en extractos pasados).
          const r = await api('/compras/' + cid + '/dividir-cuotas', { method: 'POST', body: { cuotas: p.cuotas, desde_conciliacion: true } });
          if (r && r.error) throw new Error(r.error);
        } else {
          // Ruta A: el banco cambio el TOTAL de cuotas del plan. DOS destinos, y elegir mal es lo que
          // devolvia "la diferida ya tiene cuotas facturadas en ciclos pagados": regenerar el plan
          // desde el origen reescribe las cuotas que el banco YA facturo, asi que el backend lo
          // rechaza en cuanto una cayo en un mes pagado. Cuando las hay, esto es "Sellar y Renacer".
          if (!(Number(p.num_cuotas) > 0)) throw new Error('Falta el nuevo número de cuotas.');
          const lista = await api('/compras?tarjeta_id=' + Number(tarjetaId));
          const a = Array.isArray(lista) ? lista.find(x => String(x.id) === String(cid)) : null;
          if (!a) throw new Error('No se encontro la compra #' + cid + ' en la tarjeta.');
          if (!a.diferida_id) throw new Error('La compra #' + cid + ' no es una compra a cuotas (diferida).');
          const dif = await api('/diferidas/' + a.diferida_id);
          if (!dif || dif.error) throw new Error((dif && dif.error) || 'No se pudo leer el plan de cuotas de la compra #' + cid + '.');
          // Lo mismo si la compra YA se habia reprogramado (sin_gracia_cuota1): num_cuotas es el total del
          // banco, con las cuotas que la app sello antes, y el otro destino lo tomaria como cuotas por pagar.
          if (cuotasFacturadasAntesDe(dif, ciclo) > 0 || dif.sin_gracia_cuota1) {
            // ciclo_efectivo = el ciclo del EXTRACTO que se concilia, NUNCA el vigente: el papel llega
            // despues de su corte, asi que la reprogramacion ya fue efectiva ahi. Sin declararlo el
            // backend sella un mes de mas y corre la compresion (medido con NETFLIX en agosto-2026:
            // sellaba agosto a 11.525 y mandaba los 23.050 a septiembre, al reves que el banco).
            // capital_cuota_extracto = lo que el extracto factura ESTE ciclo; con eso el backend
            // deduce el plan ORIGINAL del banco, que puede no ser el que la fila tiene hoy.
            const body = { num_cuotas_nuevas: Number(p.num_cuotas), ciclo_efectivo: ciclo };
            const nOrig = Number(p.num_cuotas_original);
            if (nOrig > 0) body.num_cuotas_original = nOrig;
            const capExt = Number(p.capital_cuota != null ? p.capital_cuota : d.valor_extracto);
            if (capExt > 0) body.capital_cuota_extracto = capExt;
            if (p.tasa_mv != null && p.tasa_mv !== '') body.tasa_mv = Number(p.tasa_mv);
            if (p.cobrar_intereses === false) body.cobrar_intereses = false;
            const r = await api('/compras/' + cid + '/reprogramar-saldo', { method: 'POST', body });
            if (r && r.error) throw new Error(r.error);
            // Lo que un tercero ya habia adelantado de cuotas que desaparecen no puede pasar en silencio.
            if (r && r.saldo_favor_creado > 0) hecho = 'Cuotas reprogramadas. Lo que ya te había adelantado (' + fmtCOP(r.saldo_favor_creado) + ') pasó a saldo a su favor, en Terceros.';
          } else {
            // Nada facturado todavia: el plan se regenera entero desde el origen, que es mas simple y
            // no crea una diferida hija. desde_conciliacion exime del candado de "ciclo cerrado" (la IA
            // corrige planes que el banco YA reprogramo en extractos pasados); el de ciclos PAGADOS no.
            const r = await api('/diferidas/' + a.diferida_id + '/reprogramar', { method: 'POST', body: { num_cuotas: Number(p.num_cuotas), desde_conciliacion: true } });
            if (r && r.error) throw new Error(r.error);
          }
        }
      } else if (op === 'convertir_a_diferida') {
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a convertir.');
        if (!(Number(p.num_cuotas) >= 2)) throw new Error('Falta el número de cuotas (2 o más).');
        // desde_conciliacion: exime del candado de "ciclo cerrado" (la IA convierte a cuotas una compra
        // que el banco diferio en un extracto YA facturado); el candado de ciclos PAGADOS sigue aplicando.
        const r = await api('/compras/' + cid + '/convertir-a-diferida', { method: 'POST', body: { num_cuotas: Number(p.num_cuotas), cobrar_intereses: p.cobrar_intereses !== false, desde_conciliacion: true } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'actualizar_tasa_intl') {
        const grupos = Array.isArray(p.grupos) ? p.grupos : (p.tasa_intl != null ? [{ tasa_intl: p.tasa_intl, compra_ids: p.compra_ids || [] }] : []);
        const limpios = grupos.filter(g => Number(g.tasa_intl) > 0 && Array.isArray(g.compra_ids) && g.compra_ids.length);
        if (!limpios.length) throw new Error('No hay tasas internacionales validas para aplicar.');
        const r = await api('/compras/aplicar-tasa-intl', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), ciclo: ciclo, grupos: limpios } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'marcar_nacional' || op === 'marcar_internacional') {
        const ids = (Array.isArray(p.compra_ids) ? p.compra_ids : [p.compra_id != null ? p.compra_id : d.compra_id]).map(Number).filter(n => n > 0);
        if (!ids.length) throw new Error('No se identifico la compra a clasificar.');
        const r = await api('/compras/clasificar-intl', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), ciclo: ciclo, compra_ids: ids,
          es_internacional: op === 'marcar_internacional' ? 1 : 0, tasa_intl: op === 'marcar_internacional' ? p.tasa_intl : null } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'actualizar_fecha_pago') {
        const fp = p.fecha_pago != null ? p.fecha_pago : d.fecha_extracto;
        if (!fp) throw new Error('No hay una fecha de pago para aplicar.');
        const r = await api('/extractos/fecha-pago-custom', { method: 'PUT', body: { tarjeta_id: Number(tarjetaId), ciclo: ciclo, fecha_pago: fp } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'fecha_corte_movida') {
        // Persiste el corte real (cortes_custom) y reubica las compras de la ventana.
        const fc = p.fecha_corte != null ? p.fecha_corte : d.fecha_extracto;
        if (!fc) throw new Error('No hay una fecha de corte para aplicar.');
        const r = await api('/compras/aplicar-corte-ciclo', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), ciclo: (p.ciclo || ciclo), fecha_corte: fc } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'anular_plan') {
        // El endpoint es idempotente (409 si ya esta anulada) y rechaza ciclos ya pagados.
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a anular.');
        const r = await api('/compras/' + cid + '/anular-plan', { method: 'POST' });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'reversar_compra') {
        // Reverso (devolución del banco): neutraliza la compra y, si es de un tercero que ya reembolsó,
        // crea el saldo a favor. El endpoint es idempotente (409 si ya está reversada).
        const cid = p.compra_id != null ? p.compra_id : d.compra_id;
        if (!cid) throw new Error('No se identifico la compra a reversar.');
        const r = await api('/compras/' + cid + '/reversar', { method: 'POST', body: p.monto ? { monto: Math.round(Number(p.monto)) } : {} });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'crear_diferida_omitida') {
        // Diferida OMITIDA: crea una diferida standalone. El backend deriva total (capital x cuotas),
        // ciclo y fechas de origen; desde_conciliacion por consistencia (no hay candado que eximir).
        const cap = Number(p.capital);
        if (!(Number(p.num_cuotas) >= 2)) throw new Error('Falta el número de cuotas (2 o más).');
        if (!(Number(p.cuota_actual) >= 1)) throw new Error('Falta la cuota actual (N de M).');
        if (!(cap > 0)) throw new Error('Falta el capital de la cuota.');
        const r = await api('/diferidas/crear-omitida', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), descripcion: p.descripcion || d.descripcion || 'Diferida (conciliacion)', capital: cap, num_cuotas: Number(p.num_cuotas), cuota_actual: Number(p.cuota_actual), ciclo: ciclo, cobrar_intereses: p.cobrar_intereses !== false, desde_conciliacion: true } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'fijar_pago_minimo_oficial') {
        // Guarda la cifra impresa en el PDF para ese ciclo. No edita compras ni el extracto: solo
        // alimenta el valor que la app propone al pagar (el calculo del motor queda intacto).
        const pmo = Number(p.pago_minimo != null ? p.pago_minimo : d.valor_extracto);
        if (!(pmo > 0)) throw new Error('No se identificó el pago mínimo del extracto.');
        const r = await api('/extractos/pago-oficial', { method: 'POST', body: {
          tarjeta_id: Number(tarjetaId), ciclo: p.ciclo || ciclo, pago_minimo: pmo,
          pago_total: (p.pago_total != null ? Number(p.pago_total) : null), fuente: 'conciliacion' } });
        if (r && r.error) throw new Error(r.error);
      } else if (op === 'registrar_pago') {
        // Registra el pago que saldó el extracto ANTERIOR (detectado en el PDF). El endpoint resuelve/crea
        // ese extracto y es idempotente (409 si ya está registrado). No usa desde_conciliacion: crea un
        // registro de pago nuevo, no edita una compra con candado de ciclo cerrado.
        const pg = d.pago || {};
        const mo = p.monto != null ? p.monto : pg.monto;
        const cicloPago = p.ciclo || pg.ciclo;
        if (!(Number(mo) > 0)) throw new Error('No hay un monto de pago válido.');
        if (!cicloPago) throw new Error('No se identifico el ciclo del pago.');
        const r = await api('/extractos/registrar-pago', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), ciclo: cicloPago, monto: Number(mo), fecha: (p.fecha || pg.fecha || null), moneda: (p.moneda || 'COP') } });
        if (r && r.error) throw new Error(r.error);
      } else {
        throw new Error('Operación no aplicable automáticamente.');
      }
      setAplicadas(prev => Object.assign({}, prev, { [idx]: true }));
      setAccionSel(null);
      toast(hecho);
      // Releer compras y pago minimo: lo que este panel muestre a partir de ahora debe describir la BD
      // DESPUES de esta accion, no la foto del analisis.
      recargarContexto();
      if (onAplicada) onAplicada();
    } catch (err) {
      setErrAplicar((err && err.message) || 'No se pudo aplicar la acción.');
    }
    setAplicando(false);
  }

  // Cambios de ESTRUCTURA todavia sin resolver (ni aplicados ni descartados). Mientras haya alguno,
  // "fijar la cifra oficial del extracto" queda bloqueado: ver el comentario de ESTRUCTURAL. Se excluyen
  // los que ya vienen marcados como ruido (posible_falso_positivo) o ya hechos (ya_aplicado), porque
  // esos no muestran boton y bloquearian sin que el usuario pueda hacer nada al respecto.
  const pendientesEstructurales = disc.reduce((n, dd, j) => {
    const opj = dd.accion_sugerida ? dd.accion_sugerida.operacion : '';
    if (!ESTRUCTURAL[opj] || dd.posible_falso_positivo || dd.ya_aplicado) return n;
    return (aplicadas[j] || descartadas[j]) ? n : n + 1;
  }, 0);
  // ── Render v7: la diferencia arriba, la lista por impacto y la cifra oficial como cierre ──
  // Un numero o null. Number(null) es 0, y "no vino" no es lo mismo que "vino en cero".
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
  const opDe = (dd) => (dd.accion_sugerida ? dd.accion_sugerida.operacion : 'ninguna');
  const mesTxt = DS.mesLargo(ciclo);
  const fCorta = (f) => /^\d{4}-\d{2}-\d{2}/.test(String(f || '')) ? DS.fechaCorta(String(f).slice(0, 10)) : (f ? String(f) : '');
  const conSigno = (v) => (v > 0 ? '+' : '−') + fmtCOP(Math.abs(v));
  const pmExt = num(c.pago_minimo_extracto), pmApp = num(c.pago_minimo_app);
  // La direccion de la diferencia sale de las dos cifras, no de `diferencia`: la IA la manda a veces
  // en valor absoluto y entonces no dice quien pide mas.
  const dif = (pmExt != null && pmApp != null) ? pmExt - pmApp : num(c.diferencia);
  const difAbs = dif != null ? Math.abs(Math.round(dif)) : null;
  const impactoDe = (dd) => { const v = num(dd.impacto_pago_minimo); return (v != null && Math.round(v) !== 0) ? v : null; };

  // La lista es todo menos la cifra oficial, que va aparte como CIERRE. Orden: impacto ABSOLUTO en el
  // pago minimo, de mayor a menor; a igual impacto, el del analisis. Cada fila conserva su indice
  // ORIGINAL: aplicadas y descartadas se guardan por ese indice, y el candado de abajo tambien.
  const fijarIdx = disc.findIndex(dd => opDe(dd) === 'fijar_pago_minimo_oficial');
  const filasDisc = disc.map((dd, i) => ({ d: dd, i: i }))
    .filter(x => opDe(x.d) !== 'fijar_pago_minimo_oficial')
    .sort((a, b) => (Math.abs(impactoDe(b.d) || 0) - Math.abs(impactoDe(a.d) || 0)) || (a.i - b.i));
  const resueltaDe = (x) => !!aplicadas[x.i] || !!descartadas[x.i] || !!x.d.ya_aplicado;
  const pendientesLista = filasDisc.filter(x => !resueltaDe(x));
  const resueltasLista = filasDisc.filter(resueltaDe);

  // El nombre de la fila: la compra REAL de la tabla si se identifica; si no, la que nombra la IA.
  const nombreDe = (dd) => {
    const t = compraDe(dd), p = paramsDe(dd);
    return String((t && t.descripcion) || p.descripcion || ((/"([^"]+)"/.exec(dd.descripcion || '') || [])[1]) || (dd.reverso && dd.reverso.compra_descripcion) || '').trim();
  };
  const textoDe = (dd) => {
    // Las fechas salen cortas ("24 oct") tambien dentro del texto, lo haya escrito la app o la IA.
    if (dd.tipo !== 'corte_desfasado') return String(dd.descripcion || '').replace(/\b20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g, fCorta);
    return dd.sentido === 'inverso'
      ? 'El banco cerró el ' + fCorta(dd.fecha_extracto) + ', después del corte que calculó la app (' + fCorta(dd.fecha_app) + ').'
      : 'El banco cortó el ' + fCorta(dd.fecha_extracto) + ', pero la app calculó el ' + fCorta(dd.fecha_app) + '.';
  };
  // Lo que una fila necesita decir de mas: las compras que mueve un corte desfasado y el detalle de
  // la tasa internacional (cuanto interes tiene cada compra hoy y cuanto tendria con la del extracto).
  const extrasDe = (dd) => {
    const out = [];
    if (dd.tipo === 'corte_desfasado') {
      const afc = Array.isArray(dd.compras_afectadas) ? dd.compras_afectadas : [];
      const inverso = dd.sentido === 'inverso', fijable = opDe(dd) === 'fecha_corte_movida';
      if (afc.length) {
        out.push(inverso
          ? 'Estas compras que la app puso en ' + (dd.ciclo_origen || 'el próximo ciclo') + ' el banco las facturó en este ciclo' + (fijable ? '. Al aplicar el corte pasan solas:' : '; aparecen en la lista como acciones para traerlas:')
          : 'Estas compras quedaron después del corte real y el banco las cobra en ' + (afc[0].ciclo_destino || 'el próximo ciclo') + '. Al aplicar el corte pasan solas:');
        afc.forEach(cc => out.push('· ' + (cc.descripcion || ('#' + cc.compra_id)) + ' (' + fCorta(cc.fecha) + ')'));
      } else {
        out.push(inverso
          ? (fijable ? 'No hay compras en la ventana del desfase. Aplica el corte para que los días de interés queden como los del banco.' : 'No hay compras del mes siguiente en la ventana del desfase: es solo informativo.')
          : (dd.hay_compras_ventana
            ? 'Hay compras en la ventana del desfase: al aplicar el corte pasan solas al ciclo siguiente.'
            : 'No hay compras en la ventana por ahora. Aplica el corte para que las próximas entren al ciclo correcto.'));
      }
    }
    if (dd.tipo === 'tasa_intl_incorrecta') {
      const grupos = Array.isArray(dd.grupos) ? dd.grupos : (Array.isArray(dd.compras_afectadas) ? [{ tasa_intl: dd.tasa_extracto, meses: [], compras_afectadas: dd.compras_afectadas }] : []);
      grupos.forEach(g => {
        out.push((Array.isArray(g.meses) && g.meses.length ? g.meses.join(', ') + ' · ' : '') + 'tasa del extracto: ' + fmtPct(g.tasa_intl));
        (g.compras_afectadas || []).forEach(cc => out.push('· ' + (cc.descripcion || ('#' + cc.id)) + ': ' + fmtCOP(cc.interes_actual) + ' → ' + fmtCOP(cc.interes_nuevo) + (cc.tasa_actual == null ? ' (sin tasa fijada)' : '')));
      });
    }
    return out;
  };
  // Hay algo que aplicar en esa fila (el boton puede salir deshabilitado si la compra esta dividida).
  const accionableDe = (dd) => { const op = opDe(dd); return !!(AUTO[op] || op === 'fecha_corte_movida') && !dd.posible_falso_positivo && !dd.ya_aplicado; };
  const celda = (v, f) => { const n = num(v); return n != null ? fmtCOP(n) : (f ? fCorta(f) : null); };
  const nada = (t) => e('span', { className: 'nada' }, t || '—');

  const filaDisc = (x) => {
    const d = x.d, i = x.i, op = opDe(d);
    const nombre = nombreDe(d);
    const tipoTxt = fmtTipoDiscrepancia(d.tipo) + (d.motivo === 'corte_desfasado' ? ' · por desfase de corte' : '');
    const texto = textoDe(d);
    const imp = impactoDe(d);
    const accionable = accionableDe(d);
    const bloqGrupo = !!(AUTO[op] && afectaGrupo(d));
    // Una tasa no es plata: 2,1103% y no $0.
    const esTasa = d.tipo === 'tasa_plan_distinta';
    const ext = esTasa ? fmtPct(d.valor_extracto) : celda(d.valor_extracto, d.fecha_extracto), app = esTasa ? fmtPct(d.valor_app) : celda(d.valor_app, d.fecha_app);
    const extras = extrasDe(d);
    return e('div', { key: i, className: 'ia-dif', role: 'row' },
      e('div', { className: 'ia-dif-txt', role: 'cell' },
        e('span', { className: 'n' }, nombre || tipoTxt),
        e('span', { className: 'desc' }, nombre ? e('b', null, tipoTxt) : null, nombre && texto ? ' · ' : null, texto),
        (ext || app) && e('span', { className: 'en-linea' }, 'Extracto ' + (ext || '—') + ' · En la app ' + (app || '—')),
        extras.length > 0 && e('span', { className: 'ia-extra' }, extras.map((t, k) => e('span', { key: k }, t))),
        d.posible_falso_positivo && e('span', { className: 'ia-nota-fila' }, e(Ico, { name: 'alert', size: 14, color: 'var(--warn)' }),
          e('span', null, e('b', null, 'Posible falso positivo. '), 'Tu app ya tiene una compra de este monto bien clasificada; la IA pudo confundir estas: ' +
            (d.candidatas || []).map(cc => (cc.descripcion || ('#' + cc.id)) + ' (' + ((cc.es_internacional || cc.interes_intl > 0) ? 'internacional' : 'nacional') + ')').join(', ') + '.')),
        bloqGrupo && e('span', { className: 'ia-nota-fila' }, e(Ico, { name: 'users', size: 14 }), e('span', null, 'Compra dividida: edítala a mano en la tabla.'))),
      e('span', { className: 'r m col-ext', role: 'cell' }, ext || nada()),
      e('span', { className: 'r m col-app', role: 'cell' }, app || nada()),
      e('span', { className: 'r imp', role: 'cell' }, imp != null
        ? e(Fragment, null, conSigno(imp), e('span', { className: 'imp-s' }, d.dentro_de_intereses ? 'ya está en los intereses' : imp < 0 ? 'de menos en la app' : 'de más en la app'))
        : nada(num(d.impacto_pago_minimo) !== 0 ? '—' : d.dentro_de_intereses ? 'Ya está en los intereses' : num(d.efecto_mes_siguiente) ? 'Afecta a ' + DS.mesLargo(cicloSiguiente(ciclo)) : 'Sin impacto')),
      e('span', { className: 'acc', role: 'cell' },
        accionable && e('button', {
          type: 'button', className: 'ia-accion', disabled: bloqGrupo,
          onClick: bloqGrupo ? undefined : () => { setErrAplicar(''); setAccionSel({ d: d, idx: i }); }
        }, fmtOperacion(op)),
        e('button', {
          type: 'button', className: 'ia-descartar b',
          title: 'Marcar como revisada sin aplicarla (deja de bloquear la cifra del extracto)',
          onClick: () => setDescartadas(prev => Object.assign({}, prev, { [i]: true }))
        }, 'Descartar')));
  };
  const filaResuelta = (x) => {
    const d = x.d, i = x.i, op = opDe(d);
    const estado = aplicadas[i] ? 'aplicada' : (d.ya_aplicado ? 'ya' : 'descartada');
    const detalle = estado === 'aplicada'
      ? (op === 'fecha_corte_movida' ? 'Corte aplicado: las compras de la ventana pasaron a su ciclo.' : 'Se aplicó: ' + fmtOperacion(op).toLowerCase())
      : estado === 'ya' ? 'Ya estaba aplicada en la app.' : fmtTipoDiscrepancia(d.tipo) + ' · no se cambió nada';
    return e('div', { key: i, className: 'ia-res-fila' },
      e('span', null, e('span', { className: 'n' }, nombreDe(d) || fmtTipoDiscrepancia(d.tipo)), e('span', { className: 's' }, detalle)),
      estado === 'descartada'
        ? e('span', { className: 'ok' }, 'Descartada', e('button', {
            type: 'button', className: 'ia-descartar',
            onClick: () => setDescartadas(prev => { const n = Object.assign({}, prev); delete n[i]; return n; })
          }, 'Deshacer'))
        : e('span', { className: 'ok' }, e(Ico, { name: 'check-circle', size: 14, color: 'var(--good)' }), estado === 'ya' ? 'Ya aplicada' : 'Aplicada'));
  };

  // Arriba: la diferencia en grande y las dos cifras en barras; al lado, lo que dejo el analisis.
  const comparacion = (pmExt != null && pmApp != null && Math.max(pmExt, pmApp) > 0) ? (function () {
    const max = Math.max(pmExt, pmApp), base = (Math.min(pmExt, pmApp) / max * 100).toFixed(2) + '%';
    const fila = (k, v, mayor) => e('div', { className: 'ia-comp-fila' },
      e('span', { className: 'k' }, k),
      e('span', { className: 'ia-comp-barra', 'aria-hidden': 'true' },
        e('i', { className: 'base', style: { flex: '0 0 ' + base } }),
        e('i', { className: mayor ? 'dif' : 'vacio', style: { flex: '1 1 auto' } })),
      e('span', { className: 'v' }, fmtCOP(v)));
    return e('div', { className: 'ia-comp' }, fila('Extracto del banco', pmExt, pmExt > pmApp), fila('Calculado por la app', pmApp, pmApp > pmExt));
  })() : null;
  // ¿La lista explica la diferencia? Se SUMAN los renglones que se ven (mismo signo: + la app cobra de mas), no se
  // le pregunta a la IA. Lo que ya va dentro de los intereses no se suma otra vez.
  const explica = (difAbs && dif != null && !isMock) ? (function () {
    const objetivo = -Math.round(dif), suman = filasDisc.filter(x => !x.d.dentro_de_intereses);
    const suma = Math.round(suman.reduce((s, x) => s + (impactoDe(x.d) || 0), 0)), resto = Math.abs(objetivo - suma);
    const cuadra = resto <= Math.max(2, suman.length);
    const mudas = suman.filter(x => num(x.d.impacto_pago_minimo) == null).length;
    const texto = cuadra ? 'Las diferencias de abajo explican los ' + fmtCOP(difAbs) + ' completos.'
      : suma * objetivo <= 0 ? 'Las diferencias de abajo no explican los ' + fmtCOP(difAbs) + '. Puede faltar una causa que la IA no encontró.'
        : Math.abs(suma) < Math.abs(objetivo) ? 'Las diferencias de abajo explican ' + fmtCOP(Math.abs(suma)) + ' de los ' + fmtCOP(difAbs) + ': faltan ' + fmtCOP(resto) + '.'
          : 'Las diferencias de abajo suman ' + fmtCOP(Math.abs(suma)) + ', ' + fmtCOP(resto) + ' más que la diferencia: alguna puede sobrar o estar repetida.';
    return e('div', { className: 'ia-explica' }, e(Ico, { name: cuadra ? 'check-circle' : 'alert', size: 15, color: cuadra ? 'var(--good)' : 'var(--warn)' }),
      texto + (!cuadra && mudas ? (mudas === 1 ? ' Una no dice' : ' ' + mudas + ' no dicen') + ' cuánto pesa en el pago mínimo.' : ''));
  })() : null;
  const hero = e('article', { className: 'ds-panel dash-hero ia-hero' },
    e('div', { className: 'ds-panel-head' },
      e('h2', { className: 'ds-panel-title' }, 'Pago mínimo de ' + mesTxt),
      difAbs == null ? null : difAbs === 0
        ? e('span', { className: 'ds-chip ds-chip-good' }, e(Ico, { name: 'check-circle', size: 14 }), 'Cuadra')
        : e('span', { className: 'ds-chip ds-chip-neutral' }, e('i', { className: 'ia-chip-dot', 'aria-hidden': 'true' }), 'Difiere')),
    e('div', { className: 'dash-hero-figure' }, e('span', { className: 'cur' }, '$'),
      difAbs == null ? '—' : fmtCOP(difAbs === 0 ? pmExt : difAbs).replace('$', '')),
    e('p', { className: 'ia-dif-sub' }, difAbs == null
      ? 'El análisis no trajo las dos cifras del pago mínimo.'
      : difAbs === 0 ? 'El extracto y la app coinciden.'
        : 'El banco pide ' + fmtCOP(difAbs) + (dif > 0 ? ' más' : ' menos') + ' de lo que calculó la app.'),
    comparacion,
    Array.isArray(c.explicacion) && c.explicacion.length > 0 && e('details', { className: 'ia-explicacion' },
      e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), 'Cómo lo explica la IA'),
      e('ul', null, c.explicacion.map((x, k) => e('li', { key: k }, String(x))))),
    explica);
  const cruce = resultado && resultado.cruce_determinista;
  const filasAnalisis = [];
  if (cruce && cruce.conciliadas > 0) filasAnalisis.push(['Cuadraron solas, por valor, fecha y nombre', cruce.conciliadas + (cruce.conciliadas === 1 ? ' compra' : ' compras')]);
  filasAnalisis.push(['Diferencias encontradas', String(filasDisc.length)]);
  // Un pago que suma un abono que el banco reverso NO coincide con nada: se dice, con lo efectivo (v7.1.0).
  pagos.forEach(pg => filasAnalisis.push([
    'Pago' + (pg.fecha ? ' del ' + fCorta(pg.fecha) : '') + (pg.reversado
      ? ': incluye un abono que el banco reversó' + (pg.monto_efectivo != null ? ' (efectivo ' + fmtCOP(pg.monto_efectivo) + ')' : '')
      : pg.coincide_con_pago_app ? ': coincide con uno tuyo' : ': no es una compra faltante'),
    fmtCOP(pg.monto)]));
  if (resultado && resultado.discrepancias_omitidas) filasAnalisis.push(['Diferencias de redondeo omitidas', String(resultado.discrepancias_omitidas)]);
  const delAnalisis = e('article', { className: 'ds-panel ia-del-analisis' },
    e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Del análisis'), isMock && e('span', { className: 'ds-panel-aside' }, 'De ejemplo')),
    e('div', { className: 'ds-rows' }, filasAnalisis.map((f, k) => e('div', { key: k, className: 'ds-row' }, e('span', { className: 'k' }, f[0]), e('span', { className: 'v' }, f[1])))));

  const hayQueAplicar = pendientesLista.some(x => accionableDe(x.d));
  const lista = e('section', { className: 'ia-lista-sec', 'aria-label': 'Diferencias' },
    e('div', { className: 'res-section-head' }, e('div', null,
      e('h2', null, 'Diferencias por revisar'),
      e('p', { className: 'res-sub' }, !filasDisc.length ? 'La IA no encontró nada que corregir en la lista de compras.'
        : 'De mayor a menor impacto en el pago mínimo.' + (hayQueAplicar ? ' Aplica la que corresponda o descártala si la IA se equivocó.'
          : pendientesLista.length ? ' Son informativas: no hay nada que aplicar ni que corregir en tus compras.' : '')))),
    filasDisc.length > 0 && e('div', { className: 'ia-lista', role: 'table', 'aria-label': 'Diferencias por revisar' },
      e('div', { className: 'ia-lista-cab', role: 'row' },
        e('span', { role: 'columnheader' }, 'Diferencia'),
        e('span', { className: 'r col-ext', role: 'columnheader' }, 'Extracto'),
        e('span', { className: 'r col-app', role: 'columnheader' }, 'En la app'),
        e('span', { className: 'r', role: 'columnheader' }, 'Impacto'),
        e('span', { role: 'columnheader' }, e('span', { className: 'sr-only' }, 'Acciones'))),
      pendientesLista.map(filaDisc),
      pendientesLista.length === 0 && e('div', { className: 'ia-lista-vacia' }, e(Ico, { name: 'check-circle', size: 16, color: 'var(--good)' }), 'No quedan diferencias por revisar.'),
      e('div', { className: 'ia-quedan' },
        e('span', null, pendientesLista.length ? 'Por revisar: ' + pendientesLista.length : ''),
        e('span', null, isMock ? 'En modo demo las acciones no cambian tus datos.' : hayQueAplicar ? 'Las acciones usan las mismas validaciones de la app.' : ''))),
    resueltasLista.length > 0 && e('details', { className: 'ia-resueltas', open: true },
      e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), e('span', null, 'Resueltas (' + resueltasLista.length + ')')),
      e('div', { className: 'ia-res-lista' }, resueltasLista.map(filaResuelta))));

  // El CIERRE: fijar la cifra del extracto es lo ultimo. Es lo que habilita sellar el mes, y sellar da
  // por pagadas TODAS las compras del ciclo (ver ESTRUCTURAL): mientras quede un cambio de estructura
  // sin resolver, el boton esta deshabilitado y sin onClick, y el texto dice cuantos faltan.
  const cierre = fijarIdx >= 0 && (function () {
    const dF = disc[fijarIdx], pF = paramsDe(dF);
    const pm = num(pF.pago_minimo != null ? pF.pago_minimo : dF.valor_extracto);
    const hecha = !!aplicadas[fijarIdx];
    const bloqJerarquia = pendientesEstructurales > 0;
    const sinBoton = !!dF.posible_falso_positivo;
    const bloqueado = bloqJerarquia || sinBoton;
    return e('article', { className: 'ds-panel ia-cierre' + (hecha ? ' hecho' : '') },
      e('div', { className: 'txt' },
        e('div', { className: 't' }, 'Usar ' + (pm != null ? fmtCOP(pm) : 'la cifra del extracto') + ' como pago mínimo de ' + mesTxt),
        e('p', { className: 's' }, hecha
          ? 'Listo: al pagar ' + mesTxt + ', la app te propone ' + (pm != null ? fmtCOP(pm) : 'la cifra del banco') + '.'
          : bloqJerarquia
            ? 'Es el último paso. Primero resuelve la lista (' + pendientesEstructurales + (pendientesEstructurales === 1 ? ' cambio pendiente que toca compras' : ' cambios pendientes que tocan compras') +
              '): fijar la cifra del banco permite cerrar el mes, y al cerrarlo se dan por pagadas todas las compras del ciclo. Si alguno es un error de la IA, usa «Descartar».'
            : 'Al pagar, la app te propondrá el valor exacto del banco. La deuda, el cupo y las proyecciones siguen saliendo de su propio cálculo.')),
      hecha
        ? e('span', { className: 'ia-cierre-ok' }, e(Ico, { name: 'check-circle', size: 15, color: 'var(--good)' }), 'Cifra del extracto fijada')
        : e('button', {
            type: 'button', className: 'btn-v7 ia-fijar' + (bloqueado ? ' off' : ''), disabled: bloqueado,
            onClick: bloqueado ? undefined : () => { setErrAplicar(''); setAccionSel({ d: dF, idx: fijarIdx }); }
          }, bloqJerarquia && e(Ico, { name: 'lock', size: 15 }), 'Usar la cifra del extracto'));
  })();

  // Reanalisis iterativo: el usuario aclara y la IA vuelve a analizar (mismo PDF y movimientos, mas
  // contexto_usuario). El resultado anterior sigue visible mientras corre.
  const reanalizar = onReanalizar && e('details', { className: 'ia-reanalizar', open: reanalizando || undefined },
    e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), 'Aclararle algo a la IA y volver a analizar'),
    e('div', { className: 'ia-reanalizar-cuerpo' },
      e('p', { className: 'ia-nota' }, 'Si algo no cuadra, dale una aclaración y vuelve a analizar con el mismo PDF y tus datos: no hay que subir nada de nuevo.'),
      e('textarea', {
        className: 'ia-input ia-area', id: 'ia-contexto', 'aria-label': 'Tu aclaración para la IA', rows: 3, disabled: reanalizando,
        value: contextoUser, onChange: ev => setContextoUser(ev.target.value),
        placeholder: 'Por ejemplo: «La compra de Apple la pasé a 2 cuotas en el banco»'
      }),
      e('div', { className: 'ia-acciones' },
        e('button', { type: 'button', className: 'btn-ghost alto', disabled: reanalizando || !contextoUser.trim(), onClick: () => onReanalizar(contextoUser.trim()) },
          reanalizando ? e('span', { className: 'ia-girando tenue', 'aria-hidden': 'true' }) : e(Ico, { name: 'refresh', size: 15 }),
          reanalizando ? 'Analizando…' : 'Volver a analizar'),
        contextoUser.trim() && !reanalizando && e('button', { type: 'button', className: 'btn-ghost alto', onClick: () => setContextoUser('') }, 'Limpiar'),
        !isMock && e('span', { className: 'nota' }, 'Consume créditos de tu cuenta.'))));

  // Confirmacion: el modal base v7, con exactamente lo que se va a cambiar.
  const modal = accionSel && (function () {
    const rs = resumenAccion(accionSel.d);
    const opSel = accionSel.d.accion_sugerida ? accionSel.d.accion_sugerida.operacion : '';
    const esAviso = (f) => f[0] === 'ATENCION' || f[0] === 'OJO';
    const legible = (v) => {
      const t = String(v);
      if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return DS.fechaCorta(t) + ' ' + t.slice(0, 4);
      if (/^\d{4}-\d{2}$/.test(t)) return DS.capital(DS.mesLargo(t)) + ' ' + t.slice(0, 4);
      return t;
    };
    return e(Modal, {
      show: true, onClose: () => { if (!aplicando) setAccionSel(null); },
      title: rs.titulo, subtitulo: 'Ciclo de ' + mesTxt + (isMock ? ' · modo demo' : '')
    },
      e('div', { className: 'ia-confirmar' },
        e('p', { className: 'ia-confirmar-txt' }, isMock
          ? 'Es un resultado de ejemplo: en modo demo las acciones no cambian tus datos.'
          : 'Se aplica sobre tus datos con las mismas validaciones de la app. Si el extracto de este ciclo ya está pagado, no se aplica.'),
        rs.filas.some(f => !esAviso(f)) && e('div', { className: 'ia-filas' },
          rs.filas.filter(f => !esAviso(f)).map((f, k) => e('div', { key: k }, e('span', { className: 'k' }, f[0]), e('span', { className: 'v' }, legible(f[1]))))),
        rs.filas.filter(esAviso).map((f, k) => e('div', { key: 'a' + k, className: 'ia-aviso' }, e(Ico, { name: 'alert', size: 15, color: 'var(--warn)' }), e('span', null, String(f[1])))),
        errAplicar && e('div', { className: 'ia-error', role: 'alert' }, e(Ico, { name: 'alert', size: 15, color: 'var(--crit-text)' }), e('span', null, errAplicar)),
        e('div', { className: 'modal-actions' },
          e('button', { type: 'button', className: 'btn', onClick: () => setAccionSel(null), disabled: aplicando }, 'Cancelar'),
          e('button', {
            type: 'button', className: 'btn ' + (opSel === 'eliminar_compra' ? 'btn-danger' : 'btn-primary') + ' ia-confirmar-btn',
            onClick: ejecutarAccion, disabled: aplicando
          }, aplicando ? 'Aplicando…' : fmtOperacion(opSel)))));
  })();

  return e('div', { className: 'ia-resultado' },
    isMock && e('div', { className: 'ia-aviso ia-demo' }, e(Ico, { name: 'sparkles', size: 15 }),
      e('span', null, e('b', null, 'Resultado de ejemplo (modo demo). '), 'Sirve para conocer la pantalla: las acciones no cambian tus datos.')),
    e('section', { className: 'res-top ia-top' }, hero, delAnalisis),
    lista,
    cierre,
    reanalizar,
    modal);
}

// ── IA Asistente — Conciliación de extractos (config, extracción y análisis) ──
function IaAsistente({ iaConfig, onIaConfigChange, tarjetas, onGoConfig, demoMode, onActivarDemo, onSalirDemo, onRefrescarTarjetas }) {
  const cfg = iaConfig || { provider: null, model: '', hasKey: false };
  const hasKey = !!cfg.hasKey;
  const isMock = !!demoMode && !hasKey;            // Demo solo aplica si no hay key real
  const operativo = hasKey || isMock;
  const MESES_IA = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const cicloLabel = (c) => { const a = String(c).split('-'); return (MESES_IA[Number(a[1]) - 1] || a[1]) + ' ' + a[0]; };
  const cicloAnterior = (c) => { const a = String(c).split('-'); let y = Number(a[0]); let m = Number(a[1]) - 1; if (m < 1) { m = 12; y -= 1; } return y + '-' + String(m).padStart(2, '0'); };
  const activas = (tarjetas || []).filter(t => t.estado === 'activa');

  const [tarjetaId, setTarjetaId] = useState('');
  const [ciclo, setCiclo] = useState('');
  const [ciclosTarjeta, setCiclosTarjeta] = useState([]);
  const [loadingCiclos, setLoadingCiclos] = useState(false);
  const [pdfName, setPdfName] = useState('');
  const [pdfFile, setPdfFile] = useState(null);
  const fileRef = useRef(null);
  const fetchSeq = useRef(0);
  const [analizando, setAnalizando] = useState(false);
  const [preview, setPreview] = useState(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [passwordError, setPasswordError] = useState(false);
  const [extraerError, setExtraerError] = useState('');
  const [analizandoIA, setAnalizandoIA] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorIA, setErrorIA] = useState('');
  // Modelo seleccionable para este análisis (default = el configurado o el por defecto del proveedor).
  const [modeloSel, setModeloSel] = useState('');
  useEffect(() => { setModeloSel(cfg.model || iaProviderDefaultModel(cfg.provider)); }, [cfg.provider, cfg.model]);
  // Paso abierto a mano desde los tres de arriba (null = el ultimo alcanzado).
  const [pasoVer, setPasoVer] = useState(null);
  // Hay un archivo encima de la zona para soltar el PDF.
  const [arrastrando, setArrastrando] = useState(false);
  // Un archivo soltado FUERA de la zona haria que la ventana navegara al PDF y se perdiera la app:
  // mientras el Asistente este montado (no se desmonta al cambiar de vista), la ventana lo ignora.
  useEffect(() => {
    const ignorar = (ev) => { if (ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') !== -1) ev.preventDefault(); };
    window.addEventListener('dragover', ignorar);
    window.addEventListener('drop', ignorar);
    return () => { window.removeEventListener('dragover', ignorar); window.removeEventListener('drop', ignorar); };
  }, []);

  // Dep estable: solo cambia si cambia el conjunto de tarjetas activas (no en cada
  // render de App, que recrearia el array y dispararia el efecto de mas).
  const activasIds = activas.map(t => t.id).join(',');

  // Auto-selecciona la primera tarjeta activa; respeta una seleccion manual valida.
  useEffect(() => {
    if (activas.length && !activas.some(t => String(t.id) === String(tarjetaId))) {
      setTarjetaId(String(activas[0].id));
    }
  }, [activasIds]);

  // Periodos = historial REAL de la tarjeta seleccionada (sus extractos hasta el ciclo
  // vigente) + el ciclo vigente. Al cambiar de tarjeta se LIMPIA de inmediato y se
  // refetchea solo para ese tarjeta_id. fetchSeq descarta respuestas obsoletas (sin mezclas).
  useEffect(() => {
    const card = (tarjetas || []).find(t => String(t.id) === String(tarjetaId));
    if (!card) { setCiclosTarjeta([]); setCiclo(''); setLoadingCiclos(false); return; }
    // Vigente consciente del corte (del backend): si el banco ya cortó, avanza al mes siguiente y
    // el mes que cerró pasa a ser un "cerrado" más en la lista (sin rótulo de "en curso").
    const vig = card.ciclo_vigente || cicloVigente(card.dia_corte);
    const seq = ++fetchSeq.current;
    setLoadingCiclos(true);
    setCiclosTarjeta([]);   // limpia ya: nunca quedan visibles los de otra tarjeta
    setCiclo('');
    // Ciclos cerrados (r.ciclo < vig) + SIEMPRE el ciclo vigente (en curso) como primera opción:
    // el banco puede ADELANTAR el corte (fin de semana/festivo) y emitir el extracto antes de la
    // fecha teórica, así que el usuario debe poder conciliar el mes en curso aunque "matemáticamente"
    // no haya cerrado. El default sigue siendo el último cerrado (caso normal); el vigente queda
    // disponible y rotulado aparte. La conciliación confía en las fechas REALES del PDF.
    api('/extractos?tarjeta_id=' + card.id).then(rows => {
      if (seq !== fetchSeq.current) return;   // respuesta de una tarjeta anterior → descartar
      const set = {};
      (Array.isArray(rows) ? rows : []).forEach(r => { if (r && r.ciclo && r.ciclo < vig) set[r.ciclo] = 1; });
      const cerrados = Object.keys(set).sort().reverse();
      const ciclos = [vig, ...cerrados];
      setCiclosTarjeta(ciclos);
      setCiclo(cerrados[0] || vig);   // default: último cerrado; si no hay ninguno, el vigente
      setLoadingCiclos(false);
    }).catch(() => {
      if (seq !== fetchSeq.current) return;
      const prev = cicloAnterior(vig);   // fallback offline: ultimo cerrado por calendario
      setCiclosTarjeta([vig, prev]); setCiclo(prev); setLoadingCiclos(false);
    });
  }, [tarjetaId]);

  // Al cambiar tarjeta / periodo / archivo, descarta cualquier vista previa o estado de contraseña previos.
  useEffect(() => { setPreview(null); setNeedPassword(false); setPasswordError(false); setExtraerError(''); setPdfPassword(''); setResultado(null); setErrorIA(''); }, [tarjetaId, ciclo, pdfName]);

  function openLink(url) { if (window.electronAPI && window.electronAPI.openExternal) window.electronAPI.openExternal(url); }
  // Un PDF elegido en el selector o soltado en la zona. Lo que no es PDF se rechaza aqui, antes de leerlo.
  function tomarArchivo(f) {
    if (!f) return;
    if (!/pdf$/i.test(f.type || '') && !/\.pdf$/i.test(f.name || '')) { toastErr('Solo se aceptan archivos PDF.'); return; }
    setPdfFile(f); setPdfName(f.name);
  }
  function onPickFile(ev) { tomarArchivo(ev.target.files && ev.target.files[0]); }
  function quitarPdf() { setPdfFile(null); setPdfName(''); if (fileRef.current) fileRef.current.value = ''; }
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => { const s = String(reader.result || ''); const i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : s); };
      reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
      reader.readAsDataURL(file);
    });
  }
  async function analizar() {
    if (!pdfFile || !tarjetaId || !ciclo) return;
    setAnalizando(true); setExtraerError('');
    try {
      const b64 = await fileToBase64(pdfFile);
      const r = await api('/ia/extraer', { method: 'POST', body: { tarjeta_id: Number(tarjetaId), ciclo: ciclo, pdf_base64: b64, password: pdfPassword || undefined } });
      if (r && r.necesita_password) { setNeedPassword(true); setPasswordError(!!r.password_incorrecta); setPreview(null); setAnalizando(false); return; }
      if (r && r.sin_texto) { setExtraerError('Parece una imagen escaneada y no tiene texto que se pueda leer. Descarga el extracto original desde la banca virtual del banco.'); setAnalizando(false); return; }
      if (r && r.error) { setExtraerError(r.error); setAnalizando(false); return; }
      setNeedPassword(false); setPasswordError(false); setPreview(r); setPasoVer(null); setAnalizando(false);
    } catch (err) { setExtraerError('Ocurrió un error al procesar el PDF.'); setAnalizando(false); }
  }
  // Los datos personales que se ocultaron, contados y dichos en castellano ("1 nombre y 2 tarjetas").
  function datosOcultos(c) {
    const NOM = [['nombres', 'nombre', 'nombres'], ['documentos', 'documento', 'documentos'], ['direcciones', 'dirección', 'direcciones'],
      ['telefonos', 'teléfono', 'teléfonos'], ['emails', 'correo', 'correos'], ['tarjetas', 'número de tarjeta', 'números de tarjeta']];
    const partes = [];
    let n = 0;
    NOM.forEach(([k, uno, varios]) => { const v = Number(c && c[k]) || 0; if (v > 0) { n += v; partes.push(v + ' ' + (v === 1 ? uno : varios)); } });
    const texto = partes.length > 1 ? partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1] : (partes[0] || 'ninguno');
    return { n: n, texto: texto };
  }
  function construirPromptManual(pv) {
    if (!pv) return '';
    const mv = pv.movimientos || {};
    const NL = String.fromCharCode(10);
    const datos = JSON.stringify({ compras: mv.compras, diferidas: mv.diferidas, avances: mv.avances, intereses_intl: mv.intereses_intl, pago_minimo_app: mv.pago_minimo_app }, null, 2);
    return [
      'Actua como un conciliador experto de extractos de tarjeta de credito. Responde en espanol, claro y conciso.',
      'Tengo el extracto oficial del banco y los movimientos de mi app. Concilia el PAGO MINIMO y explica cualquier diferencia.',
      '',
      'REGLAS:',
      '- Los "ABONO SUCURSAL VIRTUAL" o similares NO son compras faltantes: por defecto son el pago del extracto anterior. No los marques como discrepancia.',
      '- Si una diferencia no se explica con los movimientos, reportala como "residual no explicado"; no inventes.',
      '',
      'MIS MOVIMIENTOS (' + (mv.tarjeta ? (mv.tarjeta.banco + ' ' + (mv.tarjeta.franquicia || '')) : '') + ', ciclo ' + (mv.ciclo || '') + '):',
      datos,
      '',
      'TEXTO DEL EXTRACTO (datos personales ya ocultados):',
      (pv.texto_redactado || ''),
      '',
      'Entrega: 1) pago minimo del extracto, 2) diferencia con mi app, 3) a que se debe cada parte, 4) compras faltantes o mal registradas.'
    ].join(NL);
  }
  function copiarPrompt() {
    const txt = construirPromptManual(preview);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('Mensaje copiado. Pégalo en tu IA preferida.'); }, function () { toastErr('No se pudo copiar al portapapeles'); });
    } else { toastErr('Portapapeles no disponible'); }
  }
  async function analizarConIA(contextoUsuario) {
    if (!preview) return;
    const prov = isMock ? 'mock' : cfg.provider;
    const esReanalisis = typeof contextoUsuario === 'string' && contextoUsuario.trim().length > 0;
    setAnalizandoIA(true); setErrorIA('');
    // En re-análisis mantenemos el resultado anterior visible hasta tener el nuevo.
    if (!esReanalisis) setResultado(null);
    try {
      const body = { provider: prov, model: modeloSel || cfg.model || undefined, texto_redactado: preview.texto_redactado, movimientos: preview.movimientos };
      if (esReanalisis) body.contexto_usuario = contextoUsuario.trim();
      const r = await api('/ia/analizar', { method: 'POST', body });
      if (r && r.ok && r.resultado) { setResultado(r.resultado); setPasoVer(null); }
      else setErrorIA((r && r.error) || 'No se pudo completar el análisis.');
      setAnalizandoIA(false);
    } catch (err) { setErrorIA('Error de conexión con el análisis.'); setAnalizandoIA(false); }
  }
  // Refresh tras aplicar una accion: recarga los movimientos del ciclo (nuevo pago minimo de
  // la app) y los agregados globales, para ver el impacto sin re-subir el PDF.
  async function recargarMovimientos() {
    if (tarjetaId && ciclo) {
      try {
        const mv = await api('/ia/movimientos?tarjeta_id=' + Number(tarjetaId) + '&ciclo=' + encodeURIComponent(ciclo));
        if (mv && !mv.error) setPreview(prev => prev ? Object.assign({}, prev, { movimientos: mv }) : prev);
      } catch (_) { /* noop */ }
    }
    if (onRefrescarTarjetas) onRefrescarTarjetas();
  }

  // ── Render v7: tres pasos arriba y, debajo, solo el paso que se esta viendo ──
  // El paso MAXIMO lo decide el estado (sin vista previa, el 1; con ella, el 2; con resultado, el 3).
  // Los pasos ya alcanzados se pueden volver a abrir desde arriba sin perder nada: lo unico que
  // descarta la lectura o el analisis es cambiar la tarjeta, el periodo o el PDF (efecto de arriba).
  const pasoMax = resultado ? 3 : (preview ? 2 : 1);
  const paso = (pasoVer && pasoVer <= pasoMax) ? pasoVer : pasoMax;
  const provLabel = iaProviderLabel(cfg.provider);
  const tarjetaSel = activas.find(t => String(t.id) === String(tarjetaId));
  const mesAnio = (c) => c ? DS.mesLargo(c) + ' ' + String(c).slice(0, 4) : '';
  const plural = (n, uno, varios) => n + ' ' + (n === 1 ? uno : varios);
  const ocultos = datosOcultos(preview && preview.redaccion);
  const modeloLabel = (iaProviderModels(cfg.provider).find(m => m.id === modeloSel) || {}).label || modeloSel;
  const cpm = (resultado && resultado.conciliacion_pago_minimo) || {};
  const difRes = (cpm.pago_minimo_extracto != null && cpm.pago_minimo_app != null && Number.isFinite(Number(cpm.pago_minimo_extracto)) && Number.isFinite(Number(cpm.pago_minimo_app)))
    ? Math.abs(Math.round(Number(cpm.pago_minimo_extracto) - Number(cpm.pago_minimo_app))) : null;
  const nDif = resultado && Array.isArray(resultado.discrepancias)
    ? resultado.discrepancias.filter(dd => !(dd.accion_sugerida && dd.accion_sugerida.operacion === 'fijar_pago_minimo_oficial')).length : 0;

  function pasos(subs, activos) {
    return e('ol', { className: 'ia-pasos', 'aria-label': 'Pasos de la conciliación' },
      ['Documento', 'Revisión', 'Conciliación'].map((t, k) => {
        const n = k + 1;
        const est = !activos ? '' : (n === paso ? 'actual' : (n <= pasoMax ? 'hecho' : ''));
        const dentro = [
          e('span', { key: 'n', className: 'num' }, est === 'hecho' ? e(Ico, { name: 'check', size: 14 }) : n),
          e('span', { key: 't', className: 'txt' }, e('span', { className: 't' }, t), e('span', { className: 's' }, subs[k]))];
        return e('li', { key: t, className: 'ia-paso' + (est ? ' ' + est : ''), 'aria-current': est === 'actual' ? 'step' : undefined },
          est === 'hecho'
            ? e('button', { type: 'button', className: 'ia-paso-ir', title: 'Ir a este paso', onClick: () => setPasoVer(n) }, dentro)
            : e('span', { className: 'ia-paso-ir' }, dentro));
      }));
  }
  const cabecera = e('div', { className: 'res-head' },
    e('div', { className: 'res-title' },
      e('h1', null, 'IA Asistente'),
      e('p', null, 'Compara el extracto del banco con lo que registraste y te explica por qué no cuadra el pago mínimo.')),
    !operativo
      ? e('span', { className: 'ds-chip ds-chip-neutral' }, e('i', { className: 'ia-punto off', 'aria-hidden': 'true' }), 'Sin IA conectada')
      : isMock
        ? e('div', { className: 'ia-hd' },
            e('span', { className: 'ds-chip ds-chip-neutral' }, e('i', { className: 'ia-punto demo', 'aria-hidden': 'true' }), 'Modo demo'),
            e('button', { type: 'button', className: 'btn-ghost', onClick: onSalirDemo }, 'Salir del demo'))
        : e('span', { className: 'ds-chip ds-chip-neutral' }, e('i', { className: 'ia-punto', 'aria-hidden': 'true' }), provLabel + ' conectado'));
  // Que pasa con el extracto: lo local, lo que se oculta y lo que sale (y a quien).
  const viaje = e('article', { className: 'ds-panel ia-viaje-panel' },
    e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Qué pasa con tu extracto')),
    e('ol', { className: 'ia-viaje' }, [
      ['monitor', 'Se lee en este equipo', 'Abrir el PDF y sacar su texto no envía nada a ninguna parte.'],
      ['eye-off', 'Se ocultan tus datos', 'Antes de seguir se reemplazan el número de la tarjeta y tus datos personales (los de Privacidad, en Configuración).'],
      isMock
        ? ['send', 'En modo demo no sale nada', 'El análisis es un ejemplo hecho en la app: no gasta créditos ni envía datos.']
        : ['send', 'Solo al pulsar Analizar', 'se envían a ' + (operativo ? provLabel : 'la IA que conectes') + ' el texto ya limpio y tus movimientos del ciclo.'],
    ].map(([ic, b, t]) => e('li', { key: ic }, e('span', { className: 'ic' }, e(Ico, { name: ic, size: 15 })), e('span', null, e('b', null, b), t)))));

  if (!operativo) {
    const provInfo = [
      { id: 'openai', como: 'Crea una cuenta y genera una clave en la sección API keys.' },
      { id: 'anthropic', como: 'Entra a la consola de Anthropic y crea una clave de API.' },
      { id: 'gemini', como: 'Abre Google AI Studio y genera tu clave de Gemini.' },
      { id: 'deepseek', como: 'Crea una cuenta en DeepSeek y genera la clave en su plataforma.' },
    ];
    return e('div', { className: 'res ia' }, cabecera,
      pasos(['Subes el PDF del extracto', 'Ves qué se leyó y qué se oculta', 'La IA explica qué no cuadra'], false),
      e('section', { className: 'res-top ia-top' },
        e('article', { className: 'ds-panel ia-conectar' },
          e('h2', { className: 'ia-h2' }, 'Conecta una IA para conciliar tus extractos'),
          e('p', { className: 'ia-p' }, 'Subes el PDF del extracto y la IA lo compara con lo que registraste para explicarte por qué no cuadra el pago mínimo. Necesitas una clave de API de alguno de estos proveedores.'),
          e('div', { className: 'ia-provs' }, provInfo.map(pi => e('div', { key: pi.id, className: 'ia-prov' },
            e('span', { className: 'txt' },
              e('span', { className: 'n' }, iaProviderLabel(pi.id)),
              e('span', { className: 's' }, pi.como + ' ', e('span', { className: 'dom' }, String(IA_LINKS[pi.id] || '').replace(/^https?:\/\//, '').split('/')[0]))),
            e('button', { type: 'button', className: 'ia-btn', onClick: () => openLink(IA_LINKS[pi.id]) }, e(Ico, { name: 'external', size: 14 }), 'Abrir')))),
          e('div', { className: 'ia-acciones' },
            e('button', { type: 'button', className: 'btn-v7', onClick: onGoConfig }, e(Ico, { name: 'settings', size: 15 }), 'Ir a Configuración'),
            e('button', { type: 'button', className: 'btn-ghost alto', onClick: onActivarDemo }, e(Ico, { name: 'sparkles', size: 15 }), 'Probar modo demo')),
          e('p', { className: 'ia-nota ia-nota-demo' }, 'El modo demo muestra un análisis de ejemplo, sin gastar créditos ni enviar datos. Dura solo esta sesión.')),
        viaje));
  }

  // ── Paso 1: Documento ──
  const campo = (id, etiqueta, control, nota, error) => e('div', { className: 'ia-campo' + (error ? ' error' : '') },
    e('label', { htmlFor: id }, etiqueta), control,
    error ? e('span', { className: 'ia-error-linea' }, e(Ico, { name: 'alert', size: 13 }), error) : null,
    nota ? e('span', { className: 'ia-nota' }, nota) : null);
  const selectIa = (id, value, onChange, opciones, dis) => e('div', { className: 'ia-control' },
    e('select', { id: id, className: 'ia-input', value: value, onChange: onChange, disabled: !!dis }, opciones),
    e(Ico, { name: 'chevron-down', size: 16, className: 'ia-flecha' }));
  const vigLocal = tarjetaSel ? cicloVigente(tarjetaSel.dia_corte) : null;
  const vigSel = tarjetaSel ? (tarjetaSel.ciclo_vigente || vigLocal) : null;
  const vigAvanzo = !!(vigSel && vigLocal && vigSel !== vigLocal);
  const primerCerrado = ciclosTarjeta.find(c => c !== vigSel);
  const controlPeriodo = loadingCiclos
    ? selectIa('ia-periodo', '', () => {}, [e('option', { key: 'c', value: '' }, 'Cargando periodos…')], true)
    : ciclosTarjeta.length
      ? selectIa('ia-periodo', ciclo, ev => setCiclo(ev.target.value), ciclosTarjeta.map(c => e('option', { key: c, value: c },
          cicloLabel(c) + (c === vigSel ? ' · en curso' : ''))))
      : selectIa('ia-periodo', '', () => {}, [e('option', { key: 'n', value: '' }, 'Sin periodos disponibles')], true);
  const notaPeriodo = !ciclo ? null : ciclo === primerCerrado ? 'Es el último extracto que cerró.'
    : ciclo === vigSel ? (vigAvanzo ? 'El ciclo en curso.' : 'El ciclo en curso: úsalo solo si el banco cortó antes de lo previsto (corte adelantado).') : null;
  const tamano = pdfFile && pdfFile.size
    ? (pdfFile.size >= 1048576 ? (pdfFile.size / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(pdfFile.size / 1024)) + ' KB') : '';
  const puedeLeer = !!pdfFile && !analizando && !!ciclo;
  const abrirSelector = () => { if (fileRef.current) fileRef.current.click(); };
  const zona = !pdfName
    ? e('button', {
        type: 'button', className: 'ia-soltar' + (arrastrando ? ' encima' : ''), onClick: abrirSelector,
        onDragOver: ev => { ev.preventDefault(); if (!arrastrando) setArrastrando(true); },
        onDragLeave: () => setArrastrando(false),
        onDrop: ev => { ev.preventDefault(); setArrastrando(false); tomarArchivo(ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]); }
      },
        e('span', { className: 'circ' }, e(Ico, { name: 'upload', size: 20 })),
        e('span', { className: 't' }, arrastrando ? 'Suéltalo para cargarlo' : 'Suelta aquí el PDF del extracto'),
        e('span', { className: 's' }, 'o ', e('u', null, 'elígelo en tu equipo')),
        e('span', { className: 'm' }, 'El que descargas de la banca virtual. Si tiene contraseña, te la pedimos aquí mismo.'))
    : e('div', { className: 'ia-archivo' },
        e('div', { className: 'ia-archivo-fila' },
          e('span', { className: 'doc' }, e(Ico, { name: 'file', size: 18 })),
          e('span', { className: 'txt' },
            e('span', { className: 'n', title: pdfName }, pdfName),
            e('span', { className: 's' }, needPassword ? [e(Ico, { key: 'i', name: 'lock', size: 13 }), (tamano ? tamano + ' · ' : '') + 'protegido con contraseña'] : (preview ? 'Leído' + (tamano ? ' · ' + tamano : '') : tamano))),
          e('button', { type: 'button', className: 'ia-ib', title: 'Cambiar el PDF', 'aria-label': 'Cambiar el PDF', onClick: abrirSelector }, e(Ico, { name: 'refresh', size: 15 })),
          e('button', { type: 'button', className: 'ia-ib peligro', title: 'Quitar el PDF', 'aria-label': 'Quitar el PDF', onClick: quitarPdf }, e(Ico, { name: 'trash', size: 15 }))),
        needPassword && e('div', { className: 'ia-clave' },
          campo('ia-clave-pdf', 'Contraseña del PDF',
            e('div', { className: 'ia-control con-izq' },
              e(Ico, { name: 'lock', size: 16, className: 'ia-izq' }),
              e('input', {
                id: 'ia-clave-pdf', type: 'password', className: 'ia-input', value: pdfPassword, autoFocus: true,
                onChange: ev => setPdfPassword(ev.target.value), placeholder: 'La que te indicó el banco', autoComplete: 'off', spellCheck: false,
                onKeyDown: ev => { if (ev.key === 'Enter') analizar(); }
              })),
            'Solo se usa para abrir el archivo en este equipo. No se guarda ni se envía a la IA.',
            passwordError ? 'Esa contraseña no abre el PDF. Revísala e intenta de nuevo.' : null)),
        extraerError && e('div', { className: 'ia-aviso-pdf', role: 'alert' },
          e(Ico, { name: 'alert', size: 15, color: 'var(--text-3)' }),
          e('span', null, e('b', null, 'No se pudo leer el PDF'), extraerError)));
  const paso1 = e('section', { className: 'res-top ia-top' },
    e('article', { className: 'ds-panel ia-doc' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Extracto a conciliar')),
      activas.length === 0
        ? e('p', { className: 'tb-vacio' }, 'No hay tarjetas activas para conciliar.')
        : e(Fragment, null,
            e('div', { className: 'ia-fila2' },
              campo('ia-tarjeta', 'Tarjeta', selectIa('ia-tarjeta', tarjetaId, ev => setTarjetaId(ev.target.value),
                activas.map(t => e('option', { key: t.id, value: String(t.id) }, t.nombre)))),
              campo('ia-periodo', 'Periodo a conciliar', controlPeriodo, notaPeriodo)),
            zona,
            e('div', { className: 'ia-acciones' },
              preview
                ? e('button', { type: 'button', className: 'btn-v7', onClick: () => setPasoVer(2) }, 'Continuar')
                : e('button', { type: 'button', className: 'btn-v7' + (puedeLeer ? '' : ' off'), disabled: !puedeLeer, onClick: analizar },
                    analizando && e('span', { className: 'ia-girando', 'aria-hidden': 'true' }),
                    analizando ? 'Leyendo…' : (needPassword ? 'Abrir y leer extracto' : 'Leer extracto')),
              e('span', { className: 'nota' }, !pdfFile ? 'Elige el PDF para continuar.' : 'Se lee en este equipo: todavía no se envía nada.')))),
    viaje);

  // ── Paso 2: Revision ──
  const paso2 = preview && (function () {
    const mv = preview.movimientos || {};
    const largo = (a) => Array.isArray(a) ? a.length : 0;
    const kv = (k, v, s) => e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, k), e('span', { className: 'v' }, v), s ? e('span', { className: 'ia-kv-s' }, s) : null);
    const paginas = Number(preview.paginas) || 0;
    const reglas = mv.banco_doc && mv.banco_doc_existe !== false ? String(mv.banco_doc).replace(/_/g, ' ') : null;
    const lectura = e('article', { className: 'ds-panel ia-lectura' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Lo que se leyó'), e('span', { className: 'ds-panel-aside ia-archivo-nombre', title: pdfName }, pdfName)),
      e('div', { className: 'ia-bloque' }, e('div', { className: 'ia-kvs tres' },
        kv('Páginas', String(paginas), 'con texto que se puede leer'),
        kv('Datos ocultos', String(ocultos.n), ocultos.texto),
        kv('Reglas del banco', reglas || 'Generales', reglas ? 'guían a la IA al leer este extracto' : 'no hay reglas propias para este banco'))),
      preview.perfil_configurado === false && e('div', { className: 'ia-aviso' },
        e(Ico, { name: 'alert', size: 15, color: 'var(--warn)' }),
        e('span', null, e('b', null, 'No has configurado qué datos ocultar'),
          'Tu nombre, ciudad o dirección pueden viajar a la IA tal como salen en el extracto. Configúralos una vez y se ocultan en cada análisis; mientras tanto, revisa el texto extraído.',
          e('button', { type: 'button', className: 'ia-link', onClick: onGoConfig }, e(Ico, { name: 'settings', size: 14 }), 'Configurar datos a ocultar'))),
      e('div', { className: 'ia-bloque' },
        e('div', { className: 'ia-bloque-t' }, 'Se compara con ', e('b', null, 'tus movimientos de ' + DS.mesLargo(ciclo)), tarjetaSel ? ' en ' + tarjetaSel.nombre : ''),
        e('div', { className: 'ia-kvs' },
          kv('Compras', String(largo(mv.compras))), kv('Cuotas diferidas', String(largo(mv.diferidas))),
          kv('Avances', String(largo(mv.avances))), kv('Pago mínimo (app)', fmtCOP(mv.pago_minimo_app || 0)))));
    const opcionesModelo = (function () {
      const opts = iaProviderModels(cfg.provider).slice();
      if (modeloSel && !opts.some(m => m.id === modeloSel)) opts.unshift({ id: modeloSel, label: modeloSel });
      if (opts.length === 0) { const d = iaProviderDefaultModel(cfg.provider) || ''; opts.push({ id: d, label: d }); }
      return opts.map(m => e('option', { key: m.id, value: m.id }, m.label));
    })();
    const analizarPanel = e('article', { className: 'ds-panel ia-analizar' },
      e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Análisis con IA'), e('span', { className: 'ds-panel-aside' }, isMock ? 'Modo demo' : provLabel)),
      !isMock && campo('ia-modelo', 'Modelo', selectIa('ia-modelo', modeloSel, ev => setModeloSel(ev.target.value), opcionesModelo, analizandoIA),
        'Los más avanzados razonan mejor, tardan más y gastan más créditos.'),
      errorIA && !analizandoIA && e('div', { className: 'ia-error', role: 'alert' },
        e(Ico, { name: 'alert', size: 15, color: 'var(--crit-text)' }),
        e('span', null, e('b', null, 'El análisis no terminó'), errorIA,
          !isMock && e('button', { type: 'button', className: 'ia-link', onClick: onGoConfig }, e(Ico, { name: 'settings', size: 14 }), 'Revisar la clave en Configuración'))),
      analizandoIA
        ? e(Fragment, null,
            e('button', { type: 'button', className: 'btn-v7 ancho ocupado', disabled: true }, e('span', { className: 'ia-girando', 'aria-hidden': 'true' }), 'Analizando…'),
            e('div', { className: 'ia-barra', role: 'progressbar', 'aria-label': 'Análisis en curso' }),
            e('p', { className: 'ia-espera' }, isMock
              ? 'Armando el resultado de ejemplo…'
              : 'Con ' + (modeloLabel || 'este modelo') + ' puede tardar uno o dos minutos. No cierres esta vista: el resultado aparece aquí.'))
        : e(Fragment, null,
            e('div', { className: 'ia-aviso' }, e(Ico, { name: 'info', size: 15, color: 'var(--text-3)' }), e('span', null, isMock
              ? 'En modo demo el resultado es un ejemplo: no se envía nada ni se gastan créditos.'
              : 'Al analizar se envían a ' + provLabel + ' el texto del extracto, ya sin tus datos, y tus movimientos de ' + DS.mesLargo(ciclo) + '. Cada análisis consume créditos de tu cuenta.')),
            e('button', { type: 'button', className: 'btn-v7 ancho', onClick: () => analizarConIA() },
              e(Ico, { name: errorIA ? 'refresh' : 'sparkles', size: 15 }),
              errorIA ? 'Intentar de nuevo' : (isMock ? 'Analizar (demo)' : 'Analizar con IA')),
            e('button', { type: 'button', className: 'ia-link', onClick: copiarPrompt }, e(Ico, { name: 'clipboard', size: 14 }), 'Copiar el mensaje para otra IA'),
            e('span', { className: 'ia-link-s' }, 'Para pegarlo en un chat de IA sin gastar créditos de la app.')));
    const trozos = String(preview.texto_redactado || '').split('[DATO_OCULTO]');
    return e(Fragment, null,
      e('section', { className: 'res-top ia-top' }, lectura, analizarPanel),
      e('details', { className: 'ia-texto' },
        e('summary', null, e(Ico, { name: 'chevron-right', size: 14 }), 'Ver texto extraído',
          e('span', { className: 's' }, ' · ' + plural(paginas, 'página', 'páginas') + ', con tus datos ya ocultos')),
        e('pre', { className: 'ia-crudo' }, trozos.map((t, k) => k === 0 ? t : e(Fragment, { key: k }, e('mark', null, 'DATO OCULTO'), t)))));
  })();

  // ── Paso 3: Conciliacion ──
  const paso3 = resultado && e(Fragment, null,
    errorIA && !analizandoIA && e('div', { className: 'ia-error ia-error-suelto', role: 'alert' },
      e(Ico, { name: 'alert', size: 15, color: 'var(--crit-text)' }),
      e('span', null, e('b', null, 'El nuevo análisis no terminó; sigue a la vista el anterior.'), errorIA)),
    e(IaResultado, { resultado: resultado, isMock: isMock, tarjetaId: tarjetaId, ciclo: ciclo, onAplicada: recargarMovimientos, onReanalizar: analizarConIA, reanalizando: analizandoIA }));

  const subs = [
    preview ? (tarjetaSel ? tarjetaSel.nombre + ' · ' : '') + mesAnio(ciclo) : (needPassword ? 'Falta la contraseña del PDF' : 'Elige la tarjeta, el periodo y el PDF'),
    (analizandoIA && !resultado) ? 'Analizando' + (isMock ? ' el ejemplo' : (modeloLabel ? ' con ' + modeloLabel : ''))
      : (errorIA && !resultado) ? 'El análisis no terminó'
        : preview ? plural(Number(preview.paginas) || 0, 'página', 'páginas') + ' · ' + plural(ocultos.n, 'dato oculto', 'datos ocultos') : 'Lo que se leyó del extracto',
    resultado
      ? (difRes == null ? plural(nDif, 'diferencia', 'diferencias') : difRes === 0 ? 'Cuadra' : 'Difiere ' + fmtCOP(difRes) + ' · ' + plural(nDif, 'diferencia', 'diferencias'))
      : 'Qué no cuadra y cómo arreglarlo',
  ];
  return e('div', { className: 'res ia' }, cabecera, pasos(subs, true),
    e('input', { ref: fileRef, type: 'file', accept: 'application/pdf,.pdf', hidden: true, onChange: onPickFile }),
    paso === 1 && paso1,
    paso === 2 && paso2,
    // El resultado NO se desmonta al abrir otro paso: guarda lo aplicado y lo descartado. Desmontarlo
    // y volver dejaria pulsar otra vez una accion ya aplicada (crear dos veces la misma compra).
    resultado && e('div', { className: 'ia-paso3', hidden: paso !== 3 }, paso3));
}
