// backend/routes/ia/analizar.js
//
// Ruta movida VERBATIM desde ia.js, ENTERA. Su cuerpo tiene nueve bloques deterministas que
// comparten un unico acumulador (el objeto `resu` que devuelve la IA) y estan acoplados POR
// ORDEN: `discrepancias_omitidas` se ASIGNA en el filtro de ruido y se ACUMULA en el refuerzo
// del cruce; el dedupe `yaMover` lee lo que dejaron los bloques anteriores; y el filtro de
// redundancia barre los mover_ciclo que la cascada acaba de empujar. Partirlo obligaria a
// inventar una firma que hoy no existe y a convertir ese orden en un contrato tacito que nada
// verifica, que es el mismo motivo por el que dashboard.js no se reparte.
const { construirMovimientos, leerBancoDoc } = require('../../services/movimientos');
const { analizar: analizarIA } = require('../../services/aiProvider');
const { cruzar, dice, normalizarDesc } = require('../../services/extracto/motorCruce');
const { getEstrategiaExtracto } = require('../../services/extracto');
const { construirPrompt } = require('./_prompt');
const { detectarReversos, detectarPagosOmitidos, calibrarSeveridad, conciliarIntereses, marcarDentroDeIntereses, cruzarPagosDetectados, detectarFechasCorridas,
  cruzarSobrantes, detectarClasificacionIntl, detectarFechasPlanes, detectarAbonosReversados, marcarPagosReversados,
  compararSaldosPlanes } = require('./_detectores');
const { compararInteresPlanes, descartarLoDichoDelPlan, descartarReprogramacionAparente, descartarPagosComoCompra } = require('./_planes');
const { aplicaIntInternacional, esBancolombiaBank } = require('../../helpers/banco');
const { costoIntlDeCompra } = require('../../helpers/interesIntl');
const { corteDeCiclo } = require('../../helpers/cortes');

// El interes que la app le calcula a una compra internacional del ciclo: el que suma a este extracto o al siguiente.
const interesIntl = (c) => Number(c.interes_intl_siguiente) || Number(c.interes_intl) || 0;

module.exports = function(router, ctx) {
  const { db, readIaKey } = ctx;

  // POST /api/ia/analizar
  // Body: { provider, model, texto_redactado, movimientos }
  // Carga el doc de reglas del banco, arma el prompt y llama al proveedor. La API key se
  // descifra aquí (readIaKey inyectada por main); NUNCA llega desde el frontend.
  router.post('/analizar', async (req, res) => {
    try {
      const { provider, model, texto_redactado, movimientos, contexto_usuario } = req.body || {};
      const prov = provider || 'mock';
      if (!movimientos) return res.status(400).json({ error: 'Faltan los movimientos a conciliar.' });
      if (prov !== 'mock' && !texto_redactado) return res.status(400).json({ error: 'Falta el texto del extracto.' });

      const key = (prov === 'mock') ? null : (readIaKey ? readIaKey() : null);
      if (prov !== 'mock' && !key) {
        return res.status(400).json({ error: 'No hay API key configurada. Guardala en Configuracion o usa el modo Demo.' });
      }

      // Refrescar los movimientos desde la BD: NO confiar en el caché que mandó el frontend. Si el
      // usuario editó compras (ej. agregó una nota personal o cambió un valor) después de extraer el
      // PDF, esos cambios deben reflejarse en el análisis. El texto del extracto sí viene del frontend
      // (no se puede re-derivar sin el PDF), pero los datos de la app se leen frescos de la BD.
      let mv = movimientos;
      if (movimientos.tarjeta && movimientos.tarjeta.id && movimientos.ciclo) {
        const fresh = construirMovimientos(db, movimientos.tarjeta.id, movimientos.ciclo);
        if (fresh && !fresh.error) mv = fresh;
      }

      const bancoDoc = mv.banco_doc ? leerBancoDoc(mv.banco_doc) : null;
      // Estrategia por banco/franquicia (Patrón Estrategia): define cómo parsear el extracto y qué
      // reglas específicas añadir al prompt. Cae a la estrategia genérica si el banco no tiene una propia.
      const estrategia = getEstrategiaExtracto(mv.tarjeta && mv.tarjeta.banco, mv.tarjeta && mv.tarjeta.franquicia);
      // Capa 1 — cruce determinista exacto (sin IA): empareja compras app<->extracto por
      // monto + fecha (+/-1) + descripcion, con pool. Alimenta el prompt y filtra falsos positivos.
      // Compras agrupadas por moneda: COP (mv.compras) y USD (mv.compras_usd, tarjetas duales). Para
      // tarjetas no duales el grupo USD va vacio y el cruce queda mono-moneda (comportamiento intacto).
      // Normaliza las CUOTAS del ciclo (diferidas y avances) al contrato del motor para que tambien
      // se crucen contra el extracto. Se emparejan por su CAPITAL (campo_monto='capital'): el banco
      // imprime el capital de la cuota en la linea y unifica los intereses en un bloque aparte, asi
      // que su `total` (capital+interes) nunca cuadraria con la linea. `tipo` marca el origen para que
      // la cascada de corte_desfasado (exclusiva de compras de 1 cuota) las ignore. Son montos en COP.
      const cuotasDif = ((mv && mv.diferidas) || []).map((d, i) => ({
        id: (d.compra_id != null ? d.compra_id : ('dif_' + i)),
        descripcion: d.etiqueta, fecha: d.fecha, capital: d.capital,
        campo_monto: 'capital', tipo: 'diferida'
      }));
      const cuotasAv = ((mv && mv.avances) || []).map((a, i) => ({
        id: 'av_' + i,
        descripcion: a.etiqueta, fecha: a.fecha, capital: a.capital,
        campo_monto: 'capital', tipo: 'avance'
      }));
      const cruce = cruzar(texto_redactado, {
        COP: [...((mv && mv.compras) || []), ...cuotasDif, ...cuotasAv],
        USD: (mv && mv.compras_usd) || []
      }, estrategia);
      const { system, user } = construirPrompt(mv, texto_redactado, bancoDoc, contexto_usuario, cruce, estrategia);

      console.log('[IA] Iniciando analisis. Proveedor: ' + prov + ', Modelo: ' + (model || '(default del proveedor)'));
      let r;
      // Se cronometra la llamada: sin este dato, calibrar el timeout es adivinar. Los modelos que
      // razonan tardan varias veces mas que los antiguos con el mismo prompt, y la unica forma de
      // saber si el limite se queda corto es ver cuanto tardo el intento que fallo.
      const t0 = Date.now();
      try {
        r = await analizarIA({ provider: prov, model, key, system, user, mockContexto: { movimientos: mv } });
        console.log('[IA] Respuesta de ' + prov + ' (' + (model || 'default') + ') en ' +
          Math.round((Date.now() - t0) / 1000) + 's. Prompt: ' + (system.length + user.length) + ' chars.');
      } catch (err) {
        const tipo = err && err.tipo;
        const code = (tipo === 'sin_key') ? 400 : (tipo === 'timeout') ? 504 : ((err && err.status) || 502);
        // Este era el UNICO catch del handler que no dejaba rastro en la consola, y justo el que
        // falla cuando la llamada es real (red, API key, modelo inexistente): el backend respondia
        // con su error al frontend pero el log se quedaba en "Iniciando analisis" y parecia que el
        // proceso habia muerto. `err.body` trae el mensaje LITERAL del proveedor (lo guarda
        // errorProveedor en aiProvider.js), que es lo que de verdad dice que esta pasando.
        console.log('[IA] FALLO del proveedor ' + prov + ' con el modelo ' + (model || '(default)') +
          ' tras ' + Math.round((Date.now() - t0) / 1000) + 's' +
          ' -> HTTP ' + code + ' (' + (tipo || 'error') + '): ' + ((err && err.message) || 'sin mensaje') +
          ((err && err.body) ? ' | respuesta del proveedor: ' + err.body : ''));
        return res.status(code).json({ error: (err && err.message) ? err.message : 'Error al consultar la IA.' });
      }

      if (!r || !r.resultado || !r.resultado.conciliacion_pago_minimo) {
        // Dos causas MUY distintas acaban aqui y hay que poder distinguirlas: o el texto no se
        // pudo parsear (aiProvider ya lo detalla con un extracto de la respuesta), o el JSON era
        // valido pero sin la forma pedida. En el segundo caso se listan las claves que SI llegaron:
        // basta para ver si el modelo invento otra estructura o solo se dejo un campo.
        if (r && r.resultado) {
          console.log('[IA] La respuesta era JSON valido pero SIN "conciliacion_pago_minimo". Claves recibidas: [' +
            Object.keys(r.resultado).join(', ') + ']');
        }
        return res.status(502).json({ error: 'La IA respondio en un formato inesperado. Intenta de nuevo.' });
      }
      // Filtro determinista del "ruido" que la IA lista aunque se le pida ignorarlo:
      // diferencias de redondeo y compras divididas cuya suma coincide. Si los montos
      // coinciden al redondear a pesos enteros, no hay error real de monto ni de omision.
      // (No se filtran clasificacion_incorrecta/cuota_reprogramada: ahi el monto puede
      // coincidir y aun ser una discrepancia valida.)
      const resu = r.resultado;
      if (Array.isArray(resu.discrepancias)) {
        const antes = resu.discrepancias.length;
        resu.discrepancias = resu.discrepancias.filter(d => {
          if (d && (d.tipo === 'monto_erroneo' || d.tipo === 'compra_omitida') && d.valor_extracto != null && d.valor_app != null) {
            // Diferencia <= $2: redondeo (incluye el acumulado de varias cuotas/divisiones). No es error real.
            if (Math.abs(Number(d.valor_extracto) - Number(d.valor_app)) <= 2) return false;
          }
          return true;
        });
        const om = antes - resu.discrepancias.length;
        if (om > 0) resu.discrepancias_omitidas = om;
        // Marca posibles falsos positivos de clasificacion: si la app YA tiene una compra del
        // mismo monto con la clasificacion reclamada, la IA probablemente cruzo la compra
        // equivocada (dos compras del mismo monto). No se oculta: se anota + adjunta candidatas.
        const comprasMv = (mv && Array.isArray(mv.compras)) ? mv.compras : [];
        resu.discrepancias.forEach(d => {
          if (d && d.tipo === 'clasificacion_incorrecta' && d.valor_extracto != null) {
            const monto = Math.round(Number(d.valor_extracto));
            const cands = comprasMv.filter(c => Math.round(Number(c.total)) === monto);
            if (cands.length && cands.some(c => c.es_internacional || interesIntl(c) > 0)) {
              d.posible_falso_positivo = true;
              d.severidad = 'baja';
              d.candidatas = cands.map(c => ({ id: c.id, descripcion: c.descripcion, es_internacional: !!c.es_internacional, interes_intl: interesIntl(c), total: c.total }));
            }
          }
        });
      }
      // ── Guard anti-DUPLICADO de 'diferida_omitida' (candado determinista) ──────────────────────────
      // crear_diferida_omitida solo debe crear una diferida 100% inexistente. Si la app YA tiene una
      // diferida (misma descripcion difusa + capital de cuota ±$2) o una compra del mismo comercio cuyo
      // total cuadra con la cuota o con capital×M, la propuesta es un FALSO POSITIVO (seria un duplicado):
      // ese caso es monto_erroneo / convertir_a_diferida / reprogramar_cuotas. Se descarta aunque el LLM
      // la haya propuesto → nunca se crea un duplicado por esta via.
      if (Array.isArray(resu.discrepancias) && mv && mv.tarjeta && mv.tarjeta.id) {
        // Candado ROBUSTO: consulta TODAS las diferidas de la tarjeta (activas Y liquidadas, de CUALQUIER
        // ciclo) — no solo las cuotas del ciclo conciliado — para no dejar pasar un duplicado de una
        // diferida ya existente que este liquidada o cuya cuota de este mes quedo bucketeada en un ciclo
        // vecino (corte adelantado / mover_ciclo). comprasMv2 (compras del ciclo) cubre las compras sueltas.
        const difsCard = db.prepare("SELECT etiqueta, monto, num_cuotas FROM diferidas WHERE tarjeta_id=? AND estado IN ('activo','liquidado')").all(mv.tarjeta.id);
        const comprasMv2 = (mv && Array.isArray(mv.compras)) ? mv.compras : [];
        let descartadasDup = 0;
        resu.discrepancias = resu.discrepancias.filter(d => {
          if (!d || d.tipo !== 'diferida_omitida') return true;
          const p = (d.accion_sugerida && d.accion_sugerida.parametros) || {};
          const desc = normalizarDesc(String(p.descripcion || d.descripcion || ''));
          const capP = Number(p.capital);
          if (!desc || !(capP > 0)) return true; // sin datos para verificar → se deja (el endpoint valida)
          const M2 = Number(p.num_cuotas) || 1;
          const total = Math.round(capP * M2); // valor total que tendria la diferida propuesta
          // Duplicado si ya existe una diferida del mismo comercio (Dice≥0.55) cuyo monto TOTAL cuadra
          // (== capital×M) o cuya cuota (monto/num_cuotas) cuadra con el capital de la linea (±$2).
          const dupDif = difsCard.some(x => dice(normalizarDesc(String(x.etiqueta || '')), desc) >= 0.55 &&
            (Math.abs(Number(x.monto) - total) <= 2 || (x.num_cuotas > 0 && Math.abs(Number(x.monto) / x.num_cuotas - capP) <= 2)));
          // O una compra del mismo comercio cuyo TOTAL == el total de la diferida propuesta (es el MISMO
          // movimiento ya registrado → seria convertir_a_diferida, no un duplicado). NO se compara contra
          // el capital de UNA cuota (rama debil): descartaria una diferida nueva legitima de un comercio
          // recurrente cuyo valor por cuota coincida con una compra suelta del mismo comercio.
          const dupCompra = comprasMv2.some(x => Math.abs(Number(x.total) - total) <= 2 && dice(normalizarDesc(String(x.descripcion || '')), desc) >= 0.55);
          if (dupDif || dupCompra) { descartadasDup++; return false; }
          return true;
        });
        if (descartadasDup > 0) resu.diferidas_omitidas_descartadas = descartadasDup;
      }
      // ── Discrepancia de TASA INTERNACIONAL (cruce determinista, MULTI-MES / split del día 1°) ──
      // La Tasa de Usura cambia el 1° de cada mes: un ciclo que abarca dos meses puede traer DOS tasas.
      // Fuente de verdad por compra: la tasa que el MOTOR capturó en su línea del extracto
      // (cruce.matches[].tasa_extracto). Fallback: el mapa mes->tasa de la IA (resu.tasas_intl_extracto,
      // o el escalar viejo resu.tasa_intl_extracto por compatibilidad). Si ninguna fuente da una tasa
      // válida para una compra, se omite. Se agrupa por tasa objetivo → una sola acción con varios grupos.
      try {
        const validTasa = (t) => t != null && t > 0 && t < 1;
        const mapaIA = (resu.tasas_intl_extracto && typeof resu.tasas_intl_extracto === 'object') ? resu.tasas_intl_extracto : null;
        const escalarIA = (resu.tasa_intl_extracto != null && resu.tasa_intl_extracto !== '') ? Number(resu.tasa_intl_extracto) : null;
        // Tasa capturada por el motor en la línea del extracto, por compra_id (fuente PRIMARIA).
        const tasaDet = {};
        (cruce.matches || []).forEach(m => { if (m && m.compra_id != null && validTasa(Number(m.tasa_extracto))) tasaDet[Number(m.compra_id)] = Number(m.tasa_extracto); });

        if (mv && mv.tarjeta && Array.isArray(mv.compras)) {
          const tjRow = db.prepare('SELECT tasa_mv_avances FROM tarjetas WHERE id=?').get(mv.tarjeta.id);
          const tasaGlobal = (tjRow && tjRow.tasa_mv_avances != null) ? tjRow.tasa_mv_avances : 0.01911;
          const EPS = 1e-6;
          const tasaObjetivoDe = (c) => {
            const det = tasaDet[Number(c.id)];
            if (validTasa(det)) return det;                                          // 1) la de SU línea (motor)
            const mes = String(c.fecha || '').slice(0, 7);
            if (mapaIA && validTasa(Number(mapaIA[mes]))) return Number(mapaIA[mes]); // 2) la del mes (IA)
            if (validTasa(escalarIA)) return escalarIA;                              // 3) escalar viejo (compat)
            return null;                                                             // 4) sin fuente -> omitir
          };
          const actualEfectiva = (c) => (c.tasa_intl != null ? Number(c.tasa_intl) : tasaGlobal);
          const intlComp = mv.compras.filter(c => c && (c.es_internacional || interesIntl(c) > 0));
          // Agrupar las afectadas (tasa objetivo != snapshot actual) por su tasa objetivo (clave: 6 dec).
          const porTasa = {};
          intlComp.forEach(c => {
            const obj = tasaObjetivoDe(c);
            if (obj == null) return;
            const actual = (c.tasa_intl != null) ? Number(c.tasa_intl) : null;
            if (actual != null && Math.abs(actual - obj) <= EPS) return; // ya correcta
            const key = obj.toFixed(6);
            (porTasa[key] = porTasa[key] || { tasa: obj, compras: [] }).compras.push(c);
          });
          const grupos = Object.keys(porTasa).map(k => {
            const g = porTasa[k];
            return {
              tasa_intl: g.tasa,
              compra_ids: g.compras.map(c => c.id),
              meses: [...new Set(g.compras.map(c => String(c.fecha || '').slice(0, 7)))],
              compras_afectadas: g.compras.map(c => {
                const ef = actualEfectiva(c);
                const interes_actual = Math.round(interesIntl(c));
                const interes_nuevo = ef > 0 ? Math.round(interes_actual * (g.tasa / ef)) : interes_actual;
                return { id: c.id, descripcion: c.descripcion, mes: String(c.fecha || '').slice(0, 7), tasa_actual: (c.tasa_intl != null ? Number(c.tasa_intl) : null), interes_actual, interes_nuevo };
              })
            };
          });
          if (grupos.length) {
            const algunaSinFijar = grupos.some(g => g.compras_afectadas.some(c => c.tasa_actual == null));
            const multi = grupos.length > 1;
            // El interes de una compra internacional lo cobra el extracto siguiente (Visa de Bancolombia): la
            // correccion no mueve el minimo que se concilia, mueve el del mes que viene.
            const despues = grupos.some(g => g.compra_ids.some(id => mv.compras.some(c => c.id === id && Number(c.interes_intl_siguiente) > 0)));
            const efecto = grupos.flatMap(g => g.compras_afectadas).reduce((s, c) => s + c.interes_actual - c.interes_nuevo, 0);
            if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
            resu.discrepancias.push({
              tipo: 'tasa_intl_incorrecta',
              ...(despues ? { impacto_pago_minimo: 0, efecto_mes_siguiente: efecto } : {}),
              descripcion: (multi
                ? 'El ciclo abarca dos meses y el extracto factura las compras internacionales con una tasa por mes (la usura cambia el 1°). '
                : 'El extracto factura las compras internacionales con una tasa mensual distinta a la registrada en la app. ')
                + (algunaSinFijar ? 'Algunas compras aun no tienen su tasa fijada. ' : '')
                + 'Sincronizalas para que el interes intl use la tasa real de cada mes.',
              severidad: 'media',
              compra_id: null,
              grupos,
              accion_sugerida: { operacion: 'actualizar_tasa_intl', parametros: { tarjeta_id: mv.tarjeta.id, ciclo: mv.ciclo, grupos: grupos.map(g => ({ tasa_intl: g.tasa_intl, compra_ids: g.compra_ids })) } }
            });
          }
        }
      } catch (e) { console.log('[ia/analizar] comparacion tasa intl:', e && e.message); }

      // ── Refuerzo del cruce determinista: una compra emparejada 1:1 (monto+fecha+desc) no puede
      // ser ni faltante ni de monto erroneo; si la IA igual la reporto asi, se descarta. ──
      // `compra_no_facturada` entra aqui como CANDADO DE SEGURIDAD: es la unica accion DESTRUCTIVA
      // (borra la fila), asi que si el matcher SI emparejo esa compra contra una linea del extracto,
      // el banco si la facturo y la propuesta de borrarla es un falso positivo del LLM. El caso real
      // que motivo la feature (dos compras del mismo monto y fecha, una sola linea en el extracto) no
      // se ve afectado: el pool solo empareja UNA, y la sobrante queda fuera de idsConciliados.
      try {
        const idsConciliados = new Set((cruce.matches || []).map(m => Number(m.compra_id)));
        if (Array.isArray(resu.discrepancias) && idsConciliados.size) {
          const antes = resu.discrepancias.length;
          resu.discrepancias = resu.discrepancias.filter(d => {
            const cid = d && (d.compra_id != null ? d.compra_id : (d.accion_sugerida && d.accion_sugerida.parametros && d.accion_sugerida.parametros.compra_id));
            if (cid != null && idsConciliados.has(Number(cid)) && (d.tipo === 'compra_omitida' || d.tipo === 'monto_erroneo' || d.tipo === 'compra_no_facturada')) return false;
            return true;
          });
          const om = antes - resu.discrepancias.length;
          if (om > 0) resu.discrepancias_omitidas = (resu.discrepancias_omitidas || 0) + om;
        }
      } catch (e) { console.log('[ia/analizar] refuerzo cruce determinista:', e && e.message); }

      // ── Discrepancias de FECHAS (cruce determinista) ──
      // La IA extrae fecha_corte_extracto / fecha_pago_extracto; el backend las compara contra las
      // que calculo la app (mv.fecha_corte / mv.fecha_pago) y arma:
      //   - fecha_pago_movida (accionable): override visual via fechas_pago_custom (no toca calculos).
      //   - corte_desfasado (informativa) + cascada de mover_ciclo para las compras que cayeron fuera
      //     del corte real (compras_sin_cruce en la ventana corte_real < fecha <= corte_app), con dedupe.
      // Sanity: solo si el desfase es de 1..5 dias (mas alla = probable mala lectura del OCR/IA).
      try {
        const reFecha = /^\d{4}-\d{2}-\d{2}$/;
        const difDias = (a, b) => {
          if (!a || !b) return null;
          const da = new Date(String(a).slice(0, 10) + 'T00:00:00'), dbb = new Date(String(b).slice(0, 10) + 'T00:00:00');
          if (isNaN(da.getTime()) || isNaN(dbb.getTime())) return null;
          return Math.round((da.getTime() - dbb.getTime()) / 86400000);
        };
        const cicloMasUno = (ciclo) => {
          const [y, m] = String(ciclo).split('-').map(Number);
          if (!y || !m) return ciclo;
          const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
          return ny + '-' + String(nm).padStart(2, '0');
        };
        if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];

        // Si la estrategia lee las fechas impresas (v7.2.0), mandan sobre las que haya entendido la IA: la
        // fecha limite equivocada cuesta mora y es un dato que esta en el papel.
        const periodoPdf = (estrategia && typeof estrategia.parsearPeriodo === 'function') ? estrategia.parsearPeriodo(texto_redactado) : null;
        if (periodoPdf) {
          resu.fecha_corte_extracto = periodoPdf.corte;
          resu.fecha_pago_extracto = periodoPdf.limite;
        }

        // (a) Fecha de PAGO movida (accionable: override visual seguro).
        const fpExt = (resu.fecha_pago_extracto && reFecha.test(resu.fecha_pago_extracto)) ? resu.fecha_pago_extracto : null;
        const fpApp = mv.fecha_pago;
        if (fpExt && fpApp) {
          const d = difDias(fpExt, fpApp);
          // mv.fecha_pago ya es la que la app MUESTRA: si el usuario la corrigio con el extracto son iguales y
          // no hay nada que sugerir; si la corrigio a otra, el aviso compara contra esa y no contra la calculada.
          if (d != null && d !== 0 && Math.abs(d) <= 5) {
            resu.discrepancias.push({
              tipo: 'fecha_pago_movida',
              descripcion: 'La fecha limite de pago del extracto (' + fpExt + ') no coincide con la que muestra la app (' + fpApp + '). Suele moverse por festivos o fines de semana.',
              severidad: 'media',
              impacto_pago_minimo: 0,
              fecha_app: fpApp,
              fecha_extracto: fpExt,
              compra_id: null,
              accion_sugerida: { operacion: 'actualizar_fecha_pago', parametros: { tarjeta_id: mv.tarjeta.id, ciclo: mv.ciclo, fecha_pago: fpExt } }
            });
          }
        }

        // (b) CORTE desfasado (informativa) + cascada de mover_ciclo para lo que cayo fuera.
        const fcExt = (resu.fecha_corte_extracto && reFecha.test(resu.fecha_corte_extracto)) ? resu.fecha_corte_extracto : null;
        const fcApp = mv.fecha_corte;
        if (fcExt && fcApp) {
          const d = difDias(fcExt, fcApp);
          if (d != null && d !== 0 && Math.abs(d) <= 5) {
            const cicloSig = cicloMasUno(mv.ciclo);
            // Dedupe: compra_ids que la IA YA marco con mover_ciclo (regla 4), para no duplicar.
            const yaMover = new Set();
            resu.discrepancias.forEach(dd => {
              const op = dd.accion_sugerida && dd.accion_sugerida.operacion;
              const cid = dd.compra_id != null ? dd.compra_id : (dd.accion_sugerida && dd.accion_sugerida.parametros && dd.accion_sugerida.parametros.compra_id);
              if (op === 'mover_ciclo' && cid != null) yaMover.add(Number(cid));
            });

            // Dos sentidos del desfase, segun el signo de d:
            //   d<0 (banco corto ANTES): compras de la app que cayeron fuera (cruce.comprasSinMatch,
            //        ventana (corte_real, corte_app]) -> mover al ciclo SIGUIENTE.
            //   d>0 (banco corto DESPUES, INVERSO): el banco facturo en ESTE ciclo compras que la app
            //        puso en el SIGUIENTE. Se detectan cruzando las lineas del PDF sin contraparte
            //        (cruce.lineasSinMatch) contra las compras del ciclo+1 (ventana (corte_app, corte_real])
            //        reutilizando el motor via una estrategia envoltorio -> traerlas al ciclo ACTUAL.
            const inverso = d > 0;
            const cicloDestino = inverso ? mv.ciclo : cicloSig;
            // Fijar el corte REAL resuelve el desfase de una vez (reubica las compras y corrige los dias de
            // interes), siempre que no pase del dia de corte de siempre: mas alla la app no lo representa y las
            // compras se traen una a una.
            const fijable = !inverso || fcExt <= corteDeCiclo(mv.ciclo, mv.tarjeta.dia_corte || 30);
            let afectadas = [];
            // Lo que pesan en el pago minimo las compras que el corte real deja fuera: la app las cobra este mes y
            // el banco no. Va en el aviso, que es la fila que queda (sus mover_ciclo se quitan mas abajo).
            let pesoVentana = 0;
            if (!inverso) {
              afectadas = (cruce.comprasSinMatch || []).filter(c => {
                // Solo compras de 1 cuota se "mueven de ciclo": las cuotas de diferida/avance (tipo !=
                // 'compra') tienen su propia amortizacion y no se reubican por desfase de corte.
                if (c.tipo && c.tipo !== 'compra') return false;
                if (!c.fecha || c.compra_id == null) return false;
                const dReal = difDias(c.fecha, fcExt), dApp = difDias(c.fecha, fcApp);
                if (!(dReal != null && dApp != null && dReal > 0 && dApp <= 0)) return false;
                if (c.moneda !== 'USD') pesoVentana += Number(c.total) || 0;
                return !yaMover.has(Number(c.compra_id));
              }).map(c => ({ compra_id: c.compra_id, descripcion: c.descripcion, fecha: c.fecha, total: c.total }));
            } else {
              try {
                const mvSig = construirMovimientos(db, mv.tarjeta.id, cicloSig);
                if (mvSig && !mvSig.error) {
                  // Estrategia envoltorio: el motor cruza las lineas sobrantes (ya parseadas) contra las
                  // compras de 1 cuota del ciclo+1, con su mismo algoritmo (monto + fecha +-1 + Dice), multi-moneda.
                  const cruceSig = cruzar('', { COP: (mvSig.compras || []), USD: (mvSig.compras_usd || []) }, { parsearLineas: () => (cruce.lineasSinMatch || []) });
                  afectadas = (cruceSig.matches || []).filter(m => {
                    if (m.compra_id == null || yaMover.has(Number(m.compra_id)) || !m.fecha_app) return false;
                    const dReal = difDias(m.fecha_app, fcExt), dApp = difDias(m.fecha_app, fcApp);
                    return dReal != null && dApp != null && dApp > 0 && dReal <= 0; // ventana (corte_app, corte_real]
                  }).map(m => ({ compra_id: m.compra_id, descripcion: m.descripcion_app, fecha: m.fecha_app, total: m.monto, moneda: m.moneda }));
                }
              } catch (e2) { console.log('[ia/analizar] cruce inverso de corte:', e2 && e2.message); }
            }

            // ¿Hay compras de la tarjeta DENTRO de la ventana del desfase (corte_real, corte_teorico]?
            // Se consulta la BD directamente (no `afectadas`, que depende del cruce y puede quedar
            // vacío aunque sí existan compras) para que el aviso no se contradiga en su texto. Solo
            // compras de 1 cuota sin ciclo manual (las que el corte realmente reubicaría).
            let hayComprasVentana = false;
            if (!inverso) {
              const rv = db.prepare("SELECT COUNT(*) n FROM compras WHERE tarjeta_id=? AND estado NOT IN ('diferida','pagado') AND COALESCE(ciclo_manual,0)=0 AND fecha > ? AND fecha <= ?").get(mv.tarjeta.id, fcExt, fcApp);
              hayComprasVentana = !!(rv && rv.n > 0);
            }
            if (inverso && fijable) afectadas.forEach(c => { if (c.moneda !== 'USD') pesoVentana -= Number(c.total) || 0; });
            resu.discrepancias.push({
              tipo: 'corte_desfasado',
              sentido: inverso ? 'inverso' : 'atras',
              hay_compras_ventana: hayComprasVentana,
              descripcion: inverso
                ? ('El banco cerro el ciclo el ' + fcExt + ', despues del ' + fcApp + ' que calculo la app. Compras que la app puso en ' + cicloSig + ' el banco las facturo en este ciclo (' + mv.ciclo + ').')
                : ('El banco cerro el ciclo el ' + fcExt + ', no el ' + fcApp + ' que calculo la app. Las compras hechas despues del ' + fcExt + ' entran al extracto de ' + cicloSig + '.'),
              severidad: 'media',
              impacto_pago_minimo: Math.round(pesoVentana),
              fecha_app: fcApp,
              fecha_extracto: fcExt,
              ciclo_origen: inverso ? cicloSig : null,
              compra_id: null,
              // Si se puede fijar, ACCIONABLE → persiste el corte real en cortes_custom (el motor reubica las
              // compras de la ventana y auto-asigna las futuras). Si no, se resuelve con los mover_ciclo en
              // cascada y el aviso queda informativo (operacion 'ninguna').
              accion_sugerida: !fijable
                ? { operacion: 'ninguna', parametros: {} }
                : { operacion: 'fecha_corte_movida', parametros: { tarjeta_id: mv.tarjeta.id, ciclo: mv.ciclo, fecha_corte: fcExt } },
              compras_afectadas: afectadas.map(c => ({ compra_id: c.compra_id, descripcion: c.descripcion, fecha: c.fecha, ciclo_destino: cicloDestino }))
            });
            // Cascada: una accion mover_ciclo por compra afectada (dedup garantizado).
            afectadas.forEach(c => {
              yaMover.add(Number(c.compra_id));
              resu.discrepancias.push({
                tipo: 'mover_ciclo',
                descripcion: inverso
                  ? ('Compra "' + (c.descripcion || ('#' + c.compra_id)) + '" del ' + c.fecha + ': el banco la facturo en este ciclo (' + cicloDestino + '), no en ' + cicloSig + ' donde la puso la app. Traela a este ciclo.')
                  : ('Compra "' + (c.descripcion || ('#' + c.compra_id)) + '" del ' + c.fecha + ': quedo despues del corte real (' + fcExt + '), el banco la factura en ' + cicloDestino + '. Muevela a ese ciclo.'),
                severidad: 'media',
                valor_app: c.total,
                impacto_pago_minimo: c.moneda === 'USD' ? null : Math.round((inverso ? -1 : 1) * (Number(c.total) || 0)),
                compra_id: c.compra_id,
                motivo: 'corte_desfasado',
                accion_sugerida: { operacion: 'mover_ciclo', parametros: { compra_id: c.compra_id, ciclo: cicloDestino } }
              });
            });
            // FILTRO DE REDUNDANCIA (si el corte se puede fijar): el botón "Aplicar el corte real" (accion
            // fecha_corte_movida del aviso) YA reubica TODAS las compras de la ventana vía cortes_custom.
            // Por eso quitamos los mover_ciclo individuales —vengan de la cascada de arriba o de la
            // propia IA— cuya compra caiga ESTRICTAMENTE en la ventana entre los dos cortes: ofrecer dos acciones para el mismo hueco confunde al usuario.
            if (fijable) {
              resu.discrepancias = resu.discrepancias.filter(dd => {
                // Detectar por OPERACION además del tipo: la IA a veces clasifica el movimiento como
                // tipo='otro' pero con accion_sugerida.operacion='mover_ciclo'. Lo que reubica es la
                // operación, no la etiqueta, así que filtramos por ambas.
                const esMover = dd.tipo === 'mover_ciclo' || (dd.accion_sugerida && dd.accion_sugerida.operacion === 'mover_ciclo');
                if (!esMover) return true;
                const cid = dd.compra_id != null ? dd.compra_id : (dd.accion_sugerida && dd.accion_sugerida.parametros && dd.accion_sugerida.parametros.compra_id);
                if (cid == null) return true;
                const row = db.prepare('SELECT fecha FROM compras WHERE id=?').get(cid);
                if (!row || !row.fecha) return true;
                const enVentana = inverso ? (row.fecha > fcApp && row.fecha <= fcExt) : (row.fecha > fcExt && row.fecha <= fcApp);
                return !enVentana; // fuera de la ventana se conserva; dentro la cubre el corte → se elimina
              });
            }
          }
        }
      } catch (e) { console.log('[ia/analizar] comparacion de fechas:', e && e.message); }

      // ── Cifra OFICIAL del pago mínimo, leída del PDF de forma DETERMINISTA (v5.7.0) ──
      // La app NO puede calcular el mínimo al peso: el banco cobra además interés sobre la cuota ya
      // facturada hasta el día en que el usuario paga (información del futuro al proyectar; probado
      // contra 10 extractos, ver docs/bancos/RappiCard_Visa.md §4.3). Así que el número se LEE del
      // extracto, sin pasar por el LLM (la estrategia del banco sabe dónde está impreso), y se ofrece
      // fijarlo con un clic para que al pagar no haya que transcribirlo a mano.
      try {
        const resumenPdf = (estrategia && typeof estrategia.parsearResumen === 'function')
          ? (estrategia.parsearResumen(texto_redactado) || {}) : {};
        const fmtPesos = (n) => '$' + Math.round(n || 0).toLocaleString('es-CO');
        if (resumenPdf.pago_minimo > 0) {
          const yaFijado = db.prepare('SELECT pago_minimo FROM extractos_oficiales WHERE tarjeta_id=? AND ciclo=?')
            .get(mv.tarjeta.id, mv.ciclo);
          const dif = Math.round(resumenPdf.pago_minimo - (mv.pago_minimo_app || 0));
          resu.pago_minimo_oficial = { valor: resumenPdf.pago_minimo, pago_total: resumenPdf.pago_total || null, diferencia: dif };
          // Las dos cifras que se comparan arriba en la pantalla salen del papel y de la app, no de la IA.
          if (prov !== 'mock' && mv.pago_minimo_app != null) {
            Object.assign(resu.conciliacion_pago_minimo, { pago_minimo_extracto: resumenPdf.pago_minimo, pago_minimo_app: mv.pago_minimo_app, diferencia: dif });
          }
          // Solo se propone si aún no está fijado con ese mismo valor y difiere del cálculo.
          const yaIgual = yaFijado && Math.abs(yaFijado.pago_minimo - resumenPdf.pago_minimo) < 1;
          if (!yaIgual && Math.abs(dif) >= 1) {
            if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
            resu.discrepancias.push({
              tipo: 'pago_minimo_oficial',
              descripcion: 'El extracto exige ' + fmtPesos(resumenPdf.pago_minimo) + ' de pago minimo y la app estima '
                + fmtPesos(mv.pago_minimo_app || 0) + '. Fija la cifra oficial para pagar el valor exacto sin transcribirlo a mano.',
              valor_extracto: resumenPdf.pago_minimo,
              valor_app: mv.pago_minimo_app || 0,
              compra_id: null,
              impacto_pago_minimo: 0,
              severidad: 'media',
              accion_sugerida: { operacion: 'fijar_pago_minimo_oficial', parametros: {
                tarjeta_id: mv.tarjeta.id, ciclo: mv.ciclo,
                pago_minimo: resumenPdf.pago_minimo, pago_total: resumenPdf.pago_total || null } }
            });
          }
        }
      } catch (e) { console.log('[ia/analizar] lectura del pago minimo oficial:', e && e.message); }

      // ── Detección determinista de REVERSOS (devoluciones) ──
      // Movimientos NEGATIVOS que NO son pagos (ej. "LATAM AIR $ -125.300") = devolución de una
      // compra. Se cruzan contra el historial por monto (abs, ±$2) + descripción difusa (el banco
      // acorta el nombre) y proponen la acción reversar_compra. Si la compra ya está reversada →
      // 'ya_aplicado' (idempotencia; el endpoint también responde 409 en ese caso).
      // Movimientos negativos ya aplanados y con la fecha en ISO por la estrategia del banco. Los
      // COMPARTEN los dos detectores de abajo, que se los reparten con sus propios `esPago`. Solo
      // hace falta cuando el layout del banco no cabe en la regex del detector (RappiCard imprime la
      // fecha en ISO y parte el movimiento en varios renglones); si la estrategia no expone el
      // método, ambos siguen con su parseo del texto crudo. Va en su propio try para que un fallo
      // aquí no deje sin correr a ninguno de los dos.
      let negBanco = [];
      try {
        if (estrategia && typeof estrategia.parsearNegativos === 'function') {
          negBanco = estrategia.parsearNegativos(texto_redactado) || [];
        }
      } catch (e) { console.log('[ia/analizar] parsearNegativos:', e && e.message); }
      // Un pago que la IA haya tomado por una compra que falta (v7.2.0): el diseño nuevo de RappiCard los
      // imprime en positivo, y "Crear compra" registraria como gasto la plata del pago.
      try {
        const lineasPapel = (estrategia && typeof estrategia.parsearLineas === 'function') ? (estrategia.parsearLineas(texto_redactado) || []) : [];
        const quitados = negBanco.length ? descartarPagosComoCompra(resu, negBanco, lineasPapel) : 0;
        if (quitados) resu.pagos_como_compra_descartados = quitados;
      } catch (e) { console.log('[ia/analizar] pagos tomados por compras:', e && e.message); }

      try {
        const reversos = detectarReversos(db, texto_redactado, mv && mv.tarjeta && mv.tarjeta.id, negBanco);
        if (reversos.length) {
          if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
          // No duplicar un reverso que la IA ya hubiera propuesto para la misma compra.
          const yaProp = new Set(resu.discrepancias
            .filter(d => d && d.accion_sugerida && d.accion_sugerida.operacion === 'reversar_compra' && d.compra_id != null)
            .map(d => d.compra_id));
          reversos.forEach(rv => { if (!yaProp.has(rv.compra_id)) resu.discrepancias.push(rv); });
          // v7.1.0: un credito que no cruza con ninguna compra (ni completa ni en parte) se reporta aparte.
          const conCompra = reversos.filter(rv => rv.tipo === 'reverso_detectado').length;
          if (conCompra) resu.reversos_detectados = conCompra;
          if (reversos.length - conCompra) resu.creditos_sin_compra = reversos.length - conCompra;
        }
      } catch (e) { console.log('[ia/analizar] deteccion de reversos:', e && e.message); }

      // ── Un ABONO que el banco reverso el mismo dia no es un pago (v7.1.0, conciliacion de nov-2026) ──
      // Se emparejan las "REVERSION DE ABONO" con el abono que deshacen; si la app registro como pago lo
      // reversado, se avisa, y lo que la IA haya dado por "coincidente" sumando ese abono deja de serlo.
      try {
        // Antes que los reversados: aquellos le quitan el "coincide" a un pago que suma un abono deshecho.
        const dgP = mv && mv.desglose_intereses;
        if (prov !== 'mock' && dgP && mv.tarjeta) cruzarPagosDetectados(db, resu, mv.tarjeta.id, dgP.corte_anterior, dgP.corte);
        const rev = detectarAbonosReversados(db, texto_redactado, mv && mv.tarjeta && mv.tarjeta.id, negBanco);
        if (rev.pares.length) {
          resu.abonos_reversados = rev.pares;
          const marcados = marcarPagosReversados(resu, rev.pares);
          if (marcados) resu.pagos_reversados_marcados = marcados;
          if (rev.discrepancias.length) {
            if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
            resu.discrepancias.push(...rev.discrepancias);
          }
        }
      } catch (e) { console.log('[ia/analizar] abonos reversados:', e && e.message); }

      // ── Detección determinista de PAGOS-DE-FACTURA omitidos ──
      // Un "ABONO SUCURSAL VIRTUAL" (negativo) suele ser el pago que saldó el extracto ANTERIOR. Si su
      // monto (o la suma de varios fraccionados) cuadra (~1%) con el pago mínimo/total que la app calcula
      // para ese ciclo y la app aún NO lo tiene registrado, se propone registrar_pago. Los abonos/
      // remanentes que NO cuadran quedan informativos (pagos_detectados), por la ambigüedad de
      // "liquidación dirigida". El detector solo devuelve acciones (registrar_pago); si ya está reflejado
      // no devuelve nada. Se quitan de pagos_detectados los montos ya accionables (evita doble muestra).
      try {
        const pagosOm = detectarPagosOmitidos(db, texto_redactado, mv && mv.tarjeta && mv.tarjeta.id, mv && mv.ciclo, negBanco);
        if (pagosOm.length) {
          if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
          resu.discrepancias.push(...pagosOm);
          resu.pagos_omitidos_detectados = pagosOm.length;
          if (Array.isArray(resu.pagos_detectados)) {
            const montosAcc = new Set(pagosOm.map(p => Math.round((p.pago && p.pago.monto) || 0)));
            resu.pagos_detectados = resu.pagos_detectados.filter(pd => !montosAcc.has(Math.round(Number(pd.monto) || 0)));
          }
        }
      } catch (e) { console.log('[ia/analizar] deteccion de pagos omitidos:', e && e.message); }

      // ── Cargo INTERESES CORRIENTES contra el DESGLOSE de la app (Fase C, oct-2026) ──
      // Si la estrategia sabe leer la cifra del banco, la diferencia y su severidad son aritmetica y
      // salen de aqui, no del modelo (reemplaza el item de intereses que haya armado la IA).
      // Tasa e interes de CADA compra a cuotas contra lo impreso (v7.2.0), donde el banco los imprime. Va antes
      // del total porque, si trae el interes por compra, la diferencia del total se explica con esas cifras.
      let porCompra = null;
      try {
        const planesPapel = (estrategia && typeof estrategia.parsearPlanes === 'function') ? (estrategia.parsearPlanes(texto_redactado) || []) : [];
        if (mv && mv.tarjeta && planesPapel.some(p => p.tasa != null || p.interes != null)) {
          porCompra = compararInteresPlanes(db, mv.tarjeta.id, mv.ciclo, planesPapel, typeof estrategia.parsearPeriodo === 'function' ? estrategia.parsearPeriodo(texto_redactado) : null);
          if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
          resu.discrepancias.push(...porCompra.discrepancias);
          resu.interes_por_compra = { comparados: porCompra.comparados, distintos: porCompra.discrepancias.length, sin_pareja: porCompra.sin_pareja, detalle: porCompra.detalle };
        }
        if (mv && mv.tarjeta && estrategia && estrategia.reiniciaNumeracion) {
          const n = descartarReprogramacionAparente(resu, db, mv.tarjeta.id, mv.ciclo, planesPapel);
          if (n) resu.reprogramaciones_aparentes_descartadas = n;
        }
      } catch (e) { console.log('[ia/analizar] tasa e interes por compra:', e && e.message); }

      try {
        const interesBanco = (estrategia && typeof estrategia.parsearIntereses === 'function') ? estrategia.parsearIntereses(texto_redactado) : null;
        if (interesBanco != null) {
          if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
          // Con el corte que lee la IA del extracto, el item descuenta los dias de periodo de mas o de menos.
          const fcBanco = (resu.fecha_corte_extracto && /^\d{4}-\d{2}-\d{2}$/.test(resu.fecha_corte_extracto)) ? resu.fecha_corte_extracto : null;
          const ci = conciliarIntereses(resu, mv, interesBanco, fcBanco, porCompra);
          if (ci) resu.intereses_conciliados = ci;
        }
      } catch (e) { console.log('[ia/analizar] conciliacion de intereses:', e && e.message); }

      // Segundo cruce sobre lo que el primero dejo sin pareja: compras DIVIDIDAS sumadas por grupo y
      // cuotas de planes con la fecha corrida. Lo usan los dos bloques siguientes.
      // Planes NUEVOS del ciclo (su primer corte cae aqui) con su valor total: Bancolombia difiere el interes
      // de la cuota 1 a la 2, asi que la fecha del plan mueve plata del mes siguiente. Sin las hijas de
      // "Sellar y Renacer": su fecha es el corte de la reprogramacion a proposito, no la de la compra.
      const planesNuevos = new Map();
      let sobrantes = { matches: [] };
      try {
        if (mv && mv.tarjeta && esBancolombiaBank(db, Number(mv.tarjeta.id))) {
          db.prepare("SELECT c.id, d.monto, d.tasa_mv FROM compras c JOIN diferidas d ON d.id = c.diferida_id WHERE c.tarjeta_id=? AND d.estado='activo' "
            + "AND substr(d.fecha_primer_corte,1,7)=? AND d.reprog_total IS NULL AND COALESCE(d.sin_gracia_cuota1,0)=0")
            .all(mv.tarjeta.id, mv.ciclo).forEach(r => planesNuevos.set(String(r.id), { monto: Number(r.monto) || 0, tasa: Number(r.tasa_mv) || 0 }));
        }
        sobrantes = cruzarSobrantes(cruce, mv, planesNuevos);
      } catch (e) { console.log('[ia/analizar] cruce de sobrantes:', e && e.message); }

      // ── Compras que el banco cobra al 0% y la app tiene como internacionales (y al reves) ──
      // Solo donde la bandera intl cobra interes. Reemplaza lo que la IA haya dicho de esas compras.
      try {
        if (mv && mv.tarjeta && aplicaIntInternacional(mv.tarjeta.banco, mv.tarjeta.franquicia)) {
          const costoDe = (id, tasa) => {
            const c = db.prepare('SELECT * FROM compras WHERE id=?').get(id);
            return costoIntlDeCompra(db, Object.assign({}, c, { es_internacional: 1, tasa_intl: tasa != null ? tasa : c.tasa_intl }));
          };
          const clasif = detectarClasificacionIntl(cruce, sobrantes, mv, costoDe);
          if (clasif.length) {
            if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
            const ids = new Set(clasif.flatMap(d => d.compra_ids.map(String)));
            resu.discrepancias = resu.discrepancias.filter(d => !(d && d.tipo === 'clasificacion_incorrecta' && !d.determinista && d.compra_id != null && ids.has(String(d.compra_id))));
            resu.discrepancias.push(...clasif);
            resu.clasificaciones_detectadas = clasif.length;
          }
        }
      } catch (e) { console.log('[ia/analizar] clasificacion intl:', e && e.message); }

      // ── Fechas corridas: compras 1/1 junto al corte y planes NUEVOS con otra fecha (informativo) ──
      try {
        const deGrupo = (sobrantes.matches || []).filter(m => m.tipo === 'compra').map(m => Object.assign({}, m, { compra_id: (m.partes || [])[0] }));
        const corridas = detectarFechasCorridas({ matches: [...(cruce.matches || []), ...deGrupo] }, mv && mv.fecha_corte);
        corridas.push(...detectarFechasPlanes(cruce, sobrantes, planesNuevos));
        if (corridas.length) {
          if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
          resu.discrepancias.push(...corridas);
          resu.fechas_corridas_detectadas = corridas.length;
        }
      } catch (e) { console.log('[ia/analizar] fechas corridas:', e && e.message); }

      // ── El SALDO PENDIENTE de cada plan contra el que imprime el banco (v7.1.0) ──
      // Un abono a capital que aplico el banco no cambia la cuota del mes, solo el saldo y el final del
      // plan: sin esta comparacion nadie lo veia. Solo con estrategias que leen los planes (parsearPlanes).
      try {
        if (estrategia && typeof estrategia.parsearPlanes === 'function' && mv && mv.tarjeta) {
          const saldos = compararSaldosPlanes(db, mv.tarjeta.id, mv.ciclo, estrategia.parsearPlanes(texto_redactado) || [], !estrategia.reiniciaNumeracion);
          if (!estrategia.reiniciaNumeracion) {
            const n = descartarLoDichoDelPlan(resu, saldos);
            if (n) resu.planes_repetidos_descartados = n;
          }
          resu.saldos_planes = { comparados: saldos.comparados, distintos: saldos.discrepancias.length, sin_pareja: saldos.sin_pareja };
          if (saldos.discrepancias.length) {
            if (!Array.isArray(resu.discrepancias)) resu.discrepancias = [];
            resu.discrepancias.push(...saldos.discrepancias);
          }
        }
      } catch (e) { console.log('[ia/analizar] saldos de planes:', e && e.message); }

      if (resu.intereses_conciliados) marcarDentroDeIntereses(resu, mv);

      // ── Severidad por MONTO: el ULTIMO paso, para que alcance a todo lo que se agrego arriba ──
      try {
        const cambiadas = calibrarSeveridad(resu.discrepancias);
        if (cambiadas) resu.severidades_recalculadas = cambiadas;
      } catch (e) { console.log('[ia/analizar] severidad por monto:', e && e.message); }

      // Transparencia para la UI: cuántas concilió la capa determinista y qué quedó sin cruzar.
      resu.cruce_determinista = {
        conciliadas: cruce.matches.length,
        total_lineas_extracto: cruce.total_lineas_extracto,
        total_compras_app: cruce.total_compras_app,
        detalle: cruce.matches,
        compras_sin_cruce: cruce.comprasSinMatch,
        lineas_extracto_sin_cruce: cruce.lineasSinMatch
      };
      return res.json({ ok: true, resultado: resu, modelo: r.modelo, provider: prov });
    } catch (err) {
      console.log('[ia/analizar] error:', err && err.message);
      return res.status(500).json({ error: 'Error en el analisis: ' + ((err && err.message) || 'desconocido') });
    }
  });
};
