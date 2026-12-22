// backend/services/aiProvider.js
// Adaptador AGNÓSTICO de proveedor de IA. Usa fetch nativo (Node 18+/Electron) contra los
// REST oficiales; NO instala SDKs. Devuelve { resultado, raw, modelo } donde `resultado` es
// el JSON parseado del esquema de conciliación. Maneja errores tipados (sin_key, http, timeout).
//
// Proveedores: 'mock' (Demo, sin red), 'openai', 'anthropic', 'gemini', 'deepseek'.

// Modelo cuando la peticion no trae uno. Es el mismo defaultModel de IA_PROVIDERS (public/js/ia.js).
const MODELO_DEFECTO = {
  openai: 'gpt-6.2-sol',
  anthropic: 'claude-sonnet-5-6',
  gemini: 'gemini-helium',
  deepseek: 'deepseek-flash'
};

// NINGUNA peticion lleva temperature, top_p ni top_k. Hasta dic-2026 se enviaba temperature 0.1 a
// OpenAI, Gemini y DeepSeek; los modelos que razonan la rechazan con un 400 (OpenAI, Anthropic) o la
// ignoran (Gemini, DeepSeek), y los cuatro proveedores piden omitirla.

// 60s se quedaron cortos en cuanto entraron dos cosas a la vez: max_tokens de 8192 y los modelos
// que razonan antes de responder (familia Claude 5). Con ~11.000 tokens de entrada, una
// conciliacion completa tarda mas de un minuto y el backend abortaba su propia peticion: el log
// decia "HTTP 504 (timeout)" y parecia que el modelo no existia, cuando la API lo habia aceptado
// sin problema. Conciliar no es una operacion interactiva -el usuario sube un PDF y espera-, asi
// que el limite se sube a 5 minutos, que cubre a los modelos lentos sin dejar la peticion colgada
// para siempre si la red se cae de verdad.
const TIMEOUT_MS = 300000;

function fetchConTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms || TIMEOUT_MS);
  return fetch(url, Object.assign({}, opts, { signal: ctrl.signal })).finally(() => clearTimeout(t));
}

async function safeText(res) { try { return await res.text(); } catch (_) { return ''; } }

// Junta el texto de una respuesta que viene por BLOQUES. Anthropic devuelve `content` como un
// array y Gemini `parts` igual, y con los modelos que razonan el PRIMER bloque puede ser el
// razonamiento, no la respuesta:
//     content: [ { type:'thinking', thinking:'...' }, { type:'text', text:'{...}' } ]
// Leer bloques[0].text a ciegas devolvia undefined en ese caso, y el analisis moria con "formato
// inesperado" pese a que la IA habia respondido bien y completa. Se filtran los bloques que
// llevan texto de verdad -descartando los de razonamiento- y se concatenan, que ademas cubre el
// caso de una respuesta partida en varios bloques.
function textoDeBloques(bloques) {
  if (!Array.isArray(bloques)) return null;
  const trozos = bloques
    .filter(b => b && typeof b.text === 'string' && b.type !== 'thinking' && b.thought !== true)
    .map(b => b.text);
  return trozos.length ? trozos.join('') : null;
}

// Diagnostico cuando el texto llega pero no se puede parsear. Sin esto el fallo es mudo: el log
// decia que la IA habia respondido y la interfaz decia "formato inesperado", sin forma de saber
// que habia contestado en realidad.
function avisarNoParseable(provider, modelo, txt, bloques) {
  const s = String(txt == null ? '' : txt);
  const forma = Array.isArray(bloques)
    ? bloques.map(b => (b && b.type) || (b && b.thought ? 'thought' : 'sin-tipo')).join(',')
    : '(no vino por bloques)';
  console.log('[IA] NO SE PUDO PARSEAR la respuesta de ' + provider + ' (' + (modelo || 'default') + ').' +
    ' Longitud: ' + s.length + ' chars. Bloques recibidos: [' + forma + '].');
  if (!s) { console.log('[IA]   el texto llego VACIO: ningun bloque de la respuesta traia texto.'); return; }
  console.log('[IA]   primeros 200: ' + JSON.stringify(s.slice(0, 200)));
  console.log('[IA]   ultimos  200: ' + JSON.stringify(s.slice(-200)));
  try { JSON.parse(s); } catch (e) { console.log('[IA]   JSON.parse dice: ' + e.message); }
}

function errorProveedor(status, body) {
  let msg = 'Error del proveedor de IA (HTTP ' + status + ').';
  if (status === 401 || status === 403) msg = 'API key invalida o sin permisos.';
  else if (status === 404) msg = 'Ese modelo ya no esta disponible o tu cuenta no tiene acceso. Elige otro modelo de la lista.';
  else if (status === 429) msg = 'Limite de uso alcanzado (rate limit) o sin credito disponible.';
  else if (status >= 500) msg = 'El proveedor de IA tuvo un error temporal. Intenta de nuevo en un momento.';
  const e = new Error(msg); e.tipo = 'http'; e.status = status; e.body = String(body || '').slice(0, 300);
  return e;
}

// La respuesta llego con HTTP 200 pero incompleta. Se dice por su nombre: sin esto el JSON a medias
// acababa en un "formato inesperado" que manda a buscar el problema donde no esta.
function errorCorte() {
  const e = new Error('La respuesta de la IA se corto por longitud. Vuelve a intentarlo o elige otro modelo.');
  e.tipo = 'truncado'; return e;
}
function errorRechazo() {
  const e = new Error('El modelo se nego a responder a este extracto. Vuelve a intentarlo o elige otro modelo.');
  e.tipo = 'rechazo'; return e;
}

// Texto de una respuesta con la forma de OpenAI (la comparte DeepSeek).
function textoDeChat(data) {
  const op = (data && data.choices && data.choices[0]) || {};
  if (op.finish_reason === 'length') throw errorCorte();
  if (op.finish_reason === 'content_filter') throw errorRechazo();
  return op.message && op.message.content;
}

// Extrae el primer objeto JSON de la respuesta del modelo (tolera ```json ... ``` o texto extra).
// Recorre el texto contando llaves y devuelve el primer objeto BALANCEADO que ademas parsea.
// Cuenta solo las llaves que estan fuera de una cadena, y respeta los escapes: un modelo que
// escriba {"descripcion": "compra {raro}"} tiene llaves dentro de un string y no deben contar.
function objetosBalanceados(s, maximo) {
  const out = [];
  const tope = maximo || 20;
  let ini = s.indexOf('{');
  while (ini !== -1 && out.length < tope) {
    let prof = 0, enCadena = false, escape = false, cierre = -1;
    for (let k = ini; k < s.length; k++) {
      const ch = s[k];
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') { enCadena = !enCadena; continue; }
      if (enCadena) continue;
      if (ch === '{') prof++;
      else if (ch === '}') {
        prof--;
        if (prof === 0) { cierre = k; break; }
      }
    }
    if (cierre === -1) break;                      // no cierra: no hay mas candidatos completos
    out.push(s.slice(ini, cierre + 1));
    // NO se corta en el primero: un preambulo como "revise el bloque {pago minimo}" produce un
    // objeto balanceado que no es JSON, y quedarse con el descartaba la respuesta buena que venia
    // detras. Se siguen recolectando los hermanos de nivel superior y los prueba quien llama.
    ini = s.indexOf('{', cierre + 1);
  }
  return out;
}

// Extrae el JSON de la respuesta del modelo tolerando lo que los modelos hacen de verdad:
// vallas ```json, un preambulo conversacional ("Claro, aqui tienes el analisis:"), y texto DESPUES
// del objeto. La version anterior usaba indexOf('{') + lastIndexOf('}'), que se rompe en cuanto el
// preambulo o el epilogo traen una llave suelta: el recorte incluia texto que no es JSON y el
// usuario recibia "La IA respondio en un formato inesperado" con una respuesta que era correcta.
function extraerJson(texto) {
  if (!texto) return null;
  let s = String(texto).trim();
  // 1. Valla de codigo: si la hay, el contenido de la PRIMERA es el candidato preferente.
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) {
    const dentro = fence[1].trim();
    try { return JSON.parse(dentro); } catch (_) { /* sigue: puede traer preambulo dentro */ }
    for (const cand of objetosBalanceados(dentro)) {
      try { return JSON.parse(cand); } catch (_) { /* sigue */ }
    }
  }
  // 2. El texto entero ya es JSON.
  try { return JSON.parse(s); } catch (_) { /* sigue */ }
  // 3. Primer objeto balanceado dentro del texto (salta preambulo y epilogo).
  for (const cand of objetosBalanceados(s)) {
    try { return JSON.parse(cand); } catch (_) { /* sigue */ }
  }
  // 4. Ultimo recurso: el recorte amplio de siempre, por si el objeto quedo desbalanceado por un
  //    detalle menor pero JSON.parse aun puede con el.
  const i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch (_) { /* sigue */ } }
  return null;
}

// Resultado Demo (sin red): coherente con los movimientos recibidos, para validar la UI.
function mockResultado(mockContexto) {
  const mv = (mockContexto && mockContexto.movimientos) || {};
  const pmApp = Number(mv.pago_minimo_app || 0);
  const pmExtracto = pmApp ? Math.round(pmApp * 1.018) : 250000; // simula ~1.8% mas
  const dif = pmExtracto - pmApp;
  const compras = Array.isArray(mv.compras) ? mv.compras : [];
  const ej = compras[0] || null;
  // Demo: simula que el extracto trae una tasa intl ~3% menor a la registrada en la app, para que
  // se vea la discrepancia de tasa internacional en la UI sin gastar tokens. Si no hay compras
  // intl en el ciclo, devuelve null (no aplica).
  const intlEj = compras.find(c => c && (c.es_internacional || Number(c.interes_intl) > 0));
  const tasaBase = (intlEj && intlEj.tasa_intl != null) ? Number(intlEj.tasa_intl) : 0.02;
  const tasaDemoIntl = intlEj ? Math.round(tasaBase * 0.97 * 1e6) / 1e6 : null;
  // Demo: simula que el extracto cerro 1 dia antes (corte desfasado) y que la fecha de pago se movio
  // 2 dias (festivo), para ver las discrepancias de fechas en la UI sin gastar tokens.
  const addDiasISO = (iso, n) => { if (!iso) return null; const dt = new Date(String(iso).slice(0, 10) + 'T00:00:00'); if (isNaN(dt.getTime())) return null; dt.setDate(dt.getDate() + n); return dt.toISOString().slice(0, 10); };
  return {
    conciliacion_pago_minimo: {
      pago_minimo_extracto: pmExtracto,
      pago_minimo_app: pmApp,
      diferencia: dif,
      explicacion: [
        'Demo: el pago minimo del extracto resulta ~1.8% mayor al calculado por la app.',
        'La mayor parte se explica por intereses corrientes que la app aun no modela.'
      ],
      residual_no_explicado: Math.max(0, Math.round(dif * 0.1))
    },
    // Mapa mes->tasa (split del día 1°). Demo: misma tasa para cada mes con compras intl en el ciclo.
    tasas_intl_extracto: (() => {
      if (tasaDemoIntl == null) return {};
      const m = {};
      compras.filter(c => c && (c.es_internacional || Number(c.interes_intl) > 0))
        .forEach(c => { const k = String(c.fecha || '').slice(0, 7); if (k) m[k] = tasaDemoIntl; });
      return m;
    })(),
    fecha_corte_extracto: addDiasISO(mv.fecha_corte, -1),
    fecha_pago_extracto: addDiasISO(mv.fecha_pago, -2),
    pagos_detectados: [
      { fecha: mv.fecha_corte || '', monto: pmApp, etiqueta_extracto: 'ABONO SUCURSAL VIRTUAL', coincide_con_pago_app: true }
    ],
    discrepancias: (ej ? [{
      tipo: 'monto_erroneo',
      descripcion: 'Demo: la compra "' + (ej.descripcion || 'EJEMPLO') + '" aparece con un valor distinto en el extracto.',
      valor_extracto: Math.round((ej.total || 0) * 1.05),
      valor_app: ej.total || 0,
      compra_id: ej.id || null,
      severidad: 'media',
      accion_sugerida: { operacion: 'editar_valor', parametros: { compra_id: ej.id || null, valor_cop: Math.round((ej.total || 0) * 1.05) } }
    }] : []).concat([{
      // Demo de una DIFERIDA OMITIDA: el extracto trae una cuota "N de M" de una compra a cuotas que la
      // app no tiene. La app calculara el total (capital x M) y el ciclo/fechas de origen al aplicar.
      tipo: 'diferida_omitida',
      descripcion: 'Demo: el extracto muestra una compra a cuotas "SUSCRIPCION DEMO (2 de 12)" que la app no tiene registrada.',
      valor_extracto: 50000,
      valor_app: null,
      compra_id: null,
      severidad: 'media',
      accion_sugerida: { operacion: 'crear_diferida_omitida', parametros: { descripcion: 'SUSCRIPCION DEMO', capital: 50000, num_cuotas: 12, cuota_actual: 2, cobrar_intereses: true } }
    }])
  };
}

/**
 * @param {object} args { provider, model, key, system, user, mockContexto }
 * @returns {Promise<{resultado:object|null, raw:string, modelo:string}>}
 */
async function analizar(args) {
  const { provider, model, key, system, user, mockContexto } = args || {};

  if (provider === 'mock') {
    return { resultado: mockResultado(mockContexto), raw: '(demo)', modelo: 'demo' };
  }
  if (!key) { const e = new Error('No hay API key configurada.'); e.tipo = 'sin_key'; throw e; }

  let res, data, txt, bloques, modelo = model;
  try {
    if (provider === 'openai') {
      res = await fetchConTimeout('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model: model || MODELO_DEFECTO.openai,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          response_format: { type: 'json_object' }
        })
      });
      if (!res.ok) throw errorProveedor(res.status, await safeText(res));
      data = await res.json();
      txt = textoDeChat(data);
      modelo = (data && data.model) || model;
    } else if (provider === 'deepseek') {
      // DeepSeek expone una API compatible con OpenAI: mismo payload, endpoint oficial propio.
      res = await fetchConTimeout('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model: model || MODELO_DEFECTO.deepseek,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          response_format: { type: 'json_object' }
        })
      });
      if (!res.ok) throw errorProveedor(res.status, await safeText(res));
      data = await res.json();
      txt = textoDeChat(data);
      modelo = (data && data.model) || model;
    } else if (provider === 'anthropic') {
      res = await fetchConTimeout('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: model || MODELO_DEFECTO.anthropic,
          // 2048 se quedaba corto y 8192 tambien: con un ciclo de 25 compras, claude-sonnet-5
          // consumio los 8192 en 82 segundos y la respuesta llego cortada. El prompt ya exigia
          // "solo JSON" por tres vias distintas, asi que ese gasto no es preambulo conversacional:
          // los modelos que razonan consumen tokens de SALIDA al pensar, y esos cuentan contra
          // max_tokens igual que el texto final. Por eso no basta con endurecer el prompt (hecho
          // igualmente, reglas 0a-0e): hay que darle espacio para pensar Y para responder.
          // 32000 desde dic-2026: los modelos nuevos razonan de fabrica y varios no dejan apagarlo. Solo se
          // paga lo que el modelo escribe, y a ~100 tokens por segundo es lo que cabe en TIMEOUT_MS.
          max_tokens: 32000,
          system: system + '\nResponde UNICAMENTE con el objeto JSON pedido, sin texto adicional ni explicaciones fuera del JSON.',
          messages: [{ role: 'user', content: user }]
        })
      });
      if (!res.ok) throw errorProveedor(res.status, await safeText(res));
      data = await res.json();
      // Todos los bloques de texto, no solo el primero: con un modelo que razona, content[0] es el
      // bloque de razonamiento y su .text no existe.
      bloques = data && data.content;
      txt = textoDeBloques(bloques);
      modelo = (data && data.model) || model;
      if (data && data.stop_reason === 'max_tokens') throw errorCorte();
      // Un rechazo llega con HTTP 200 y puede venir sin ningun bloque de texto.
      if (data && data.stop_reason === 'refusal') throw errorRechazo();
    } else if (provider === 'gemini') {
      const mdl = model || MODELO_DEFECTO.gemini;
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(mdl) + ':generateContent';
      res = await fetchConTimeout(url, {
        method: 'POST',
        // La clave va en la cabecera, como en la documentacion, y no en la direccion.
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) throw errorProveedor(res.status, await safeText(res));
      data = await res.json();
      // Mismo criterio que en Anthropic: Gemini marca los bloques de razonamiento con thought:true
      // y el texto puede venir repartido en varias parts.
      const cand = (data && data.candidates && data.candidates[0]) || {};
      if (cand.finishReason === 'MAX_TOKENS') throw errorCorte();
      bloques = cand.content && cand.content.parts;
      txt = textoDeBloques(bloques);
      modelo = mdl;
    } else {
      const e = new Error('Proveedor no soportado: ' + provider); e.tipo = 'provider'; throw e;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') { const e = new Error('La IA tardo demasiado en responder (timeout).'); e.tipo = 'timeout'; throw e; }
    throw err;
  }

  const resultado = extraerJson(txt);
  // El unico punto donde se sabe a la vez que la IA respondio y que su respuesta no se entendio.
  if (!resultado) avisarNoParseable(provider, modelo, txt, bloques);
  return { resultado: resultado, raw: txt || '', modelo: modelo };
}

module.exports = { analizar, extraerJson };
