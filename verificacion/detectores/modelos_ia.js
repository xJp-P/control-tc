'use strict';
// verificacion/detectores/modelos_ia.js — R29 (v7.2.0): los modelos de IA y la peticion que se les envia
//
// POR QUE EXISTE: los proveedores apagan modelos cada pocos meses y nada en la app lo nota hasta que alguien
// concilia. En ago-2026 dos de los apagados eran el modelo por defecto del BACKEND, que vive en otro archivo que
// la lista de la pantalla. Y en dic-2026 los modelos nuevos dejaron de aceptar `temperature`, que la app enviaba
// siempre: cambiar solo los nombres habria roto la conciliacion con un 400. Ningun otro detector pasa por aqui,
// porque todos usan el proveedor de prueba ('mock'), que no arma ninguna peticion.
//
// No sale a la red: cambia `fetch` por uno que guarda la peticion y contesta lo que se le diga.
const path = require('path');
const fs = require('fs');
const { resultado, leer } = require('../lib');
const { cargarFrontend } = require('./frontend');

const PROVEEDORES = ['openai', 'anthropic', 'gemini', 'deepseek'];
// Apagados o con fecha de apagado al 21-dic-2026, segun la documentacion de cada proveedor.
const RETIRADOS = ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'claude-opus-4-1-20250805', 'claude-sonnet-4-5-20250929', 'claude-opus-4-5-20251101',
  'gemini-1.5-pro', 'gemini-1.5-flash', 'gemini-2.0-flash', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash',
  'deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash'];
const CLAVE = 'clave-inventada-r29';
const BUENO = '{"conciliacion_pago_minimo":{"pago_minimo_extracto":1}}';
// Lo que el modelo piensa puede ser un JSON valido con otra cifra: leerlo como respuesta daria un resultado falso.
const BORRADOR = '{"conciliacion_pago_minimo":{"pago_minimo_extracto":9}}';

// La respuesta de cada proveedor, con su forma. Los que razonan anteponen un bloque que no es la respuesta.
const contestar = {
  openai: (t, fin) => ({ choices: [{ finish_reason: fin || 'stop', message: { content: t } }] }),
  deepseek: (t, fin) => ({ choices: [{ finish_reason: fin || 'stop', message: { reasoning_content: BORRADOR, content: t } }] }),
  anthropic: (t, fin) => ({ stop_reason: fin || 'end_turn', content: t == null ? [] : [{ type: 'thinking', thinking: BORRADOR, text: BORRADOR }, { type: 'text', text: t }] }),
  gemini: (t, fin) => ({ candidates: [{ finishReason: fin || 'STOP', content: { parts: [{ text: BORRADOR, thought: true }, { text: t }] } }] })
};
const CORTE = { openai: 'length', deepseek: 'length', anthropic: 'max_tokens', gemini: 'MAX_TOKENS' };

async function conFetch(estado, cuerpo, fn) {
  const antes = globalThis.fetch, log = console.log, vistas = [];
  globalThis.fetch = async (url, op) => {
    vistas.push({ url: String(url), cabeceras: op.headers || {}, cuerpo: JSON.parse(op.body) });
    return { ok: estado === 200, status: estado, json: async () => cuerpo, text: async () => JSON.stringify(cuerpo) };
  };
  console.log = () => {};
  let r = null, error = null;
  try { r = await fn(); } catch (e) { error = e; } finally { globalThis.fetch = antes; console.log = log; }
  return { r, error, pet: vistas[0], veces: vistas.length };
}

const R29 = {
  id: 'R29',
  nombre: 'Modelos de IA: ninguno retirado, el mismo por defecto en pantalla y backend, y la peticion que aceptan',
  defecto: 'el modelo por defecto del backend vuelve a ser uno que su proveedor apaga',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'services', 'aiProvider.js'), s = leer(p), a = "openai: 'gpt-6.2-sol'";
    if (s.split(a).length !== 2) throw new Error('aguja no unica: ' + a);
    fs.writeFileSync(p, s.replace(a, "openai: 'gpt-4o'"), 'utf8');
  },
  async medir(raiz) {
    const notas = [], cifras = {};
    let total = 0, ok = 0;
    const chk = (n, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + n + ']: ' + detalle); };
    try {
      const { ctx } = cargarFrontend(raiz);
      const { analizar } = require(path.join(raiz, 'backend', 'services', 'aiProvider.js'));
      for (const prov of PROVEEDORES) {
        const ids = Array.from(ctx.iaProviderModels(prov), m => m.id), def = ctx.iaProviderDefaultModel(prov);
        cifras[prov] = ids.length;
        chk(prov + ' lista', ids.length >= 2 && new Set(ids).size === ids.length, 'lista vacia o repetida: ' + ids.join(', '));
        chk(prov + ' nombres', Array.from(ctx.iaProviderModels(prov)).every(m => m.label && m.label !== m.id), 'hay un modelo sin nombre para mostrar');
        chk(prov + ' retirados', !ids.some(i => RETIRADOS.includes(i)), 'ofrece ' + ids.filter(i => RETIRADOS.includes(i)).join(', '));
        chk(prov + ' por defecto en la lista', ids.includes(def), 'el modelo por defecto (' + def + ') no esta en su lista');
        const pedir = model => analizar({ provider: prov, model, key: CLAVE, system: 'Responde en JSON', user: 'extracto' });
        for (const id of [''].concat(ids)) {
          const { r, error, pet, veces } = await conFetch(200, contestar[prov](BUENO), () => pedir(id)), n = prov + ' ' + (id || '(sin modelo)');
          if (!pet) { chk(n, false, 'no envio nada: ' + (error && error.message)); continue; }
          const enviado = prov === 'gemini' ? decodeURIComponent((/models\/([^:?]+):generateContent$/.exec(pet.url) || [])[1] || '') : pet.cuerpo.model;
          chk(n + ' modelo', veces === 1 && enviado === (id || def), 'pidio "' + enviado + '" y se esperaba "' + (id || def) + '"');
          const prohibidos = JSON.stringify(pet.cuerpo).match(/"(temperature|top_p|top_k|topP|topK|budget_tokens)":/g);
          chk(n + ' parametros', !prohibidos, 'envia ' + (prohibidos || []).join(' ') + ', que los modelos nuevos rechazan');
          chk(n + ' clave', !pet.url.includes(CLAVE) && JSON.stringify(pet.cabeceras).includes(CLAVE), 'la clave no va solo en la cabecera');
          chk(n + ' respuesta', !error && r && r.resultado && r.resultado.conciliacion_pago_minimo.pago_minimo_extracto === 1, 'no leyo la respuesta: ' + (error && error.message));
        }
        // Una respuesta cortada, un rechazo y un modelo que ya no existe se dicen por su nombre.
        const corte = (await conFetch(200, contestar[prov]('{"conciliacion_pago_', CORTE[prov]), () => pedir(def))).error || {};
        chk(prov + ' cortada', corte.tipo === 'truncado' && /elige otro modelo/.test(corte.message), 'una respuesta a medias da "' + (corte.message || 'ningun error') + '"');
        const no = (await conFetch(404, { error: 'model not found' }, () => pedir(def))).error || {};
        chk(prov + ' modelo apagado', no.status === 404 && /ya no esta disponible/.test(no.message), 'un modelo apagado da "' + no.message + '"');
      }
      for (const [prov, fin] of [['anthropic', 'refusal'], ['openai', 'content_filter'], ['deepseek', 'content_filter']]) {
        const e = (await conFetch(200, contestar[prov](prov === 'anthropic' ? null : '', fin), () => analizar({ provider: prov, key: CLAVE, system: 's', user: 'u' }))).error || {};
        chk(prov + ' rechazo', e.tipo === 'rechazo', 'un rechazo da "' + (e.message || 'ningun error') + '"');
      }
    } catch (e) { notas.push('FALLO montando el escenario: ' + e.message); }
    cifras.comprobaciones = ok + '/' + total;
    if (total < 90) notas.push('FALLO: solo corrieron ' + total + ' comprobaciones de 90');
    return resultado(notas.length === 0, cifras, notas);
  }
};

module.exports = [R29];
