'use strict';
// verificacion/detectores/orden.js — R21
//
// POR QUE EXISTE (v7.1.2): dentro de un mismo dia, editar una compra la hacia saltar al PRIMER lugar
// de su dia, como si fuera la ultima registrada. No era un descuido sino el diseno de v5.4.0: el orden
// dentro del dia se desempataba por la ULTIMA EDICION (updated_at), y el PUT del formulario la ponia en
// "ahora". El director lo vive como ruido: una compra editada debe conservar su lugar. Desde v7.1.2 el
// orden del dia es el de REGISTRO (created_at, la mas nueva arriba), con el orden manual de las flechas
// por delante, y la misma regla rige en los tres sitios que ordenan: el GET, POST /:id/mover y la tabla
// del Resumen (esta ultima la mide F33).
//
// R21 siembra un dia con tres compras registradas a horas distintas y comprueba por HTTP, contra el
// backend REAL, que:
//   a  el GET las devuelve por registro (la mas nueva arriba)
//   b  editar la MAS VIEJA (el PUT del formulario) no la mueve, aunque su updated_at quede en "ahora"
//   c  editar la del medio tampoco
//   d  una compra NUEVA si aterriza arriba (eso no se pierde)
//   e  las flechas (/mover) ordenan con el mismo criterio que se ve: bajar una fila la cruza con su
//      vecina visible, no con otra
//   f  convertir una compra en dividida (las partes nacen con `hereda_orden_de` y luego se borra la
//      original) deja las partes EN EL LUGAR de la original
//   g  `hereda_orden_de` solo hereda de una compra de la MISMA tarjeta
//
// v7.1.3, el hueco que este detector tenia: "una nueva va arriba" (d) solo se media ANTES de usar las
// flechas. La primera flecha numera el dia entero y las compras nuevas nacen sin numero; como "sin
// numero" valia 999999, desde v6.0.0 toda compra registrada despues de una flecha caia al FONDO de su
// dia. Con el dia YA numerado se comprueba ademas que:
//   h  una compra nueva queda arriba
//   i  una DIVIDIDA nueva tambien, y por encima de la anterior
//   j  /mover ve a las nuevas donde se ven (arriba): bajar la primera la cruza con la segunda
//   k  una compra traida de OTRA fecha queda arriba, y la siguiente registrada queda encima de ella

const { resultado, pedir, conApp } = require('../lib');
const path = require('path');
const fs = require('fs');

const DIA = '2026-07-20';
const CICLO = '2026-07';

function sembrar(db) {
  const tarjeta = (nombre) => db.prepare("INSERT INTO tarjetas (nombre, banco, dia_corte, dia_pago, estado, cupo_total) VALUES (?, 'Banco R21', 30, 15, 'activa', 5000000)").run(nombre).lastInsertRowid;
  const T = tarjeta('R21 TARJETA');
  const T2 = tarjeta('R21 OTRA TARJETA');
  const P = db.prepare("INSERT INTO personas (nombre, color) VALUES ('PERSONA R21', '#335577')").run().lastInsertRowid;
  const compra = (t, desc, hora, valor) => db.prepare(
    "INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, created_at, updated_at) VALUES (?,?,?,?, 'pendiente', ?, ?, ?)"
  ).run(t, DIA, desc, valor, CICLO, DIA + ' ' + hora, DIA + ' ' + hora).lastInsertRowid;
  return {
    T, T2, P,
    UNO: compra(T, 'R21-UNO', '08:00:00', 10000),
    DOS: compra(T, 'R21-DOS', '09:00:00', 20000),
    TRES: compra(T, 'R21-TRES', '10:00:00', 30000),
    AJENA: compra(T2, 'R21-AJENA', '07:00:00', 5000),
    // De otro dia y mas vieja que todas: solo se usa en (k), al traerla a DIA.
    VIAJERA: db.prepare("INSERT INTO compras (tarjeta_id, fecha, descripcion, valor_cop, estado, ciclo, created_at, updated_at) VALUES (?, '2026-07-10', 'R21-VIAJERA', 6000, 'pendiente', ?, '2026-07-10 08:00:00', '2026-07-10 08:00:00')").run(T, CICLO).lastInsertRowid,
  };
}

// Las compras del dia sembrado, en el orden en que las devuelve el GET, como tokens legibles.
async function ordenDelDia(port, T) {
  const r = await pedir(port, 'GET', '/api/compras?tarjeta_id=' + T);
  if (r.s !== 200 || !Array.isArray(r.j)) throw new Error('GET /api/compras respondio ' + r.s);
  const filas = r.j.filter(c => c.fecha === DIA);
  // Una dividida son varias filas seguidas: se colapsan en una sola entrada, como en la tabla.
  const tokens = [];
  filas.forEach(c => {
    const tok = String(c.descripcion).split(' ')[0];
    if (tokens[tokens.length - 1] !== tok) tokens.push(tok);
  });
  return { tokens, filas };
}

const cuerpoForm = (S, desc, valor) => ({
  tarjeta_id: S.T, fecha: DIA, descripcion: desc, valor_cop: valor, valor_usd: null, tasa_usd: null,
  persona_id: null, estado: 'pendiente', notas: null, nota_personal: null, es_internacional: 0,
});

const R21 = {
  id: 'R21',
  nombre: 'Orden dentro del dia: editar no mueve y lo nuevo va arriba, tambien despues de usar las flechas (backend)',
  async medir(raiz) {
    const notas = [];
    const cifras = {};
    let total = 0, ok = 0;
    const chk = (nombre, cond, detalle) => { total++; if (cond) ok++; else notas.push('FALLO [' + nombre + ']: ' + detalle); };
    const igual = (a, b) => a.join(',') === b.join(',');
    try {
      await conApp(raiz, 'R21', async (port, db) => {
        const S = sembrar(db);

        // a) orden de registro, la mas nueva arriba
        let o = await ordenDelDia(port, S.T);
        chk('a', igual(o.tokens, ['R21-TRES', 'R21-DOS', 'R21-UNO']), 'el dia deberia leerse TRES, DOS, UNO y se lee ' + o.tokens.join(', '));

        // b) editar la mas vieja por el PUT del formulario
        const r1 = await pedir(port, 'PUT', '/api/compras/' + S.UNO, cuerpoForm(S, 'R21-UNO EDITADA', 11111));
        chk('b-sanidad', r1.s === 200, 'el PUT de la edicion respondio ' + r1.s + ' ' + (r1.b || '').slice(0, 120));
        o = await ordenDelDia(port, S.T);
        const uno = o.filas.find(c => c.id === S.UNO) || {};
        chk('b-sanidad', uno.descripcion === 'R21-UNO EDITADA' && uno.valor_cop === 11111, 'la edicion no se aplico (' + uno.descripcion + ' / ' + uno.valor_cop + ')');
        // La trampa tiene que estar armada: si updated_at no cambiara, este caso no probaria nada.
        chk('b-sanidad', String(uno.updated_at || '') > String(uno.created_at || ''), 'el PUT ya no marca la ultima edicion (updated_at ' + uno.updated_at + ', created_at ' + uno.created_at + '): el caso no mide nada');
        chk('b', igual(o.tokens, ['R21-TRES', 'R21-DOS', 'R21-UNO']), 'tras editar la compra MAS VIEJA el dia se lee ' + o.tokens.join(', ') + ' (salto de lugar; deberia seguir TRES, DOS, UNO)');
        cifras.tras_editar = o.tokens.join(' > ');

        // c) editar la del medio
        await pedir(port, 'PUT', '/api/compras/' + S.DOS, cuerpoForm(S, 'R21-DOS EDITADA', 22222));
        o = await ordenDelDia(port, S.T);
        chk('c', igual(o.tokens, ['R21-TRES', 'R21-DOS', 'R21-UNO']), 'tras editar la del medio el dia se lee ' + o.tokens.join(', '));

        // d) una compra nueva aterriza arriba
        const rn = await pedir(port, 'POST', '/api/compras', cuerpoForm(S, 'R21-CUATRO', 40000));
        const CUATRO = rn.j && rn.j.id;
        chk('d-sanidad', rn.s === 200 && CUATRO, 'el POST de la compra nueva respondio ' + rn.s);
        o = await ordenDelDia(port, S.T);
        chk('d', igual(o.tokens, ['R21-CUATRO', 'R21-TRES', 'R21-DOS', 'R21-UNO']), 'la compra NUEVA deberia aterrizar arriba; el dia se lee ' + o.tokens.join(', '));

        // e) las flechas: bajar TRES la cruza con su vecina VISIBLE (DOS)
        const rm = await pedir(port, 'POST', '/api/compras/' + S.TRES + '/mover', { direccion: 'abajo' });
        chk('e', rm.s === 200, 'bajar TRES (tercera de cuatro) respondio ' + rm.s + ' ' + (rm.b || '').slice(0, 140));
        o = await ordenDelDia(port, S.T);
        chk('e', igual(o.tokens, ['R21-CUATRO', 'R21-DOS', 'R21-TRES', 'R21-UNO']), 'tras bajar TRES el dia deberia leerse CUATRO, DOS, TRES, UNO y se lee ' + o.tokens.join(', '));
        // Con el orden manual ya fijado, editar sigue sin mover nada.
        await pedir(port, 'PUT', '/api/compras/' + S.UNO, cuerpoForm(S, 'R21-UNO EDITADA OTRA VEZ', 12345));
        o = await ordenDelDia(port, S.T);
        chk('e', igual(o.tokens, ['R21-CUATRO', 'R21-DOS', 'R21-TRES', 'R21-UNO']), 'con orden manual, editar UNO cambio el dia a ' + o.tokens.join(', '));

        // f) convertir DOS en dividida: partes con hereda_orden_de y despues se borra la original
        const dosAntes = db.prepare('SELECT created_at, orden_dia FROM compras WHERE id=?').get(S.DOS);
        const parte = (persona, valor) => pedir(port, 'POST', '/api/compras', Object.assign(cuerpoForm(S, 'R21-DOS DIVIDIDA', valor), { persona_id: persona, grupo_id: 'R21-G', ciclo: CICLO, hereda_orden_de: S.DOS }));
        const p1 = await parte(S.P, 15000), p2 = await parte(null, 7222);
        chk('f-sanidad', p1.s === 200 && p2.s === 200, 'crear las partes respondio ' + p1.s + '/' + p2.s);
        const rd = await pedir(port, 'DELETE', '/api/compras/' + S.DOS);
        chk('f-sanidad', rd.s === 200, 'borrar la original respondio ' + rd.s);
        o = await ordenDelDia(port, S.T);
        chk('f', igual(o.tokens, ['R21-CUATRO', 'R21-DOS', 'R21-TRES', 'R21-UNO']), 'la dividida deberia quedar en el lugar de la original (CUATRO, DOS, TRES, UNO) y el dia se lee ' + o.tokens.join(', '));
        const partes = o.filas.filter(c => c.grupo_id === 'R21-G');
        chk('f', partes.length === 2 && partes.every(c => c.created_at === dosAntes.created_at && c.orden_dia === dosAntes.orden_dia),
          'las partes no heredaron el registro y el orden manual de la original (' + partes.map(c => c.created_at + '/' + c.orden_dia).join(' ; ') + ' vs ' + dosAntes.created_at + '/' + dosAntes.orden_dia + ')');

        // g) no se hereda de otra tarjeta
        const rg = await pedir(port, 'POST', '/api/compras', Object.assign(cuerpoForm(S, 'R21-CINCO', 5000), { hereda_orden_de: S.AJENA }));
        const cinco = db.prepare('SELECT created_at FROM compras WHERE id=?').get(rg.j && rg.j.id) || {};
        const ajena = db.prepare('SELECT created_at FROM compras WHERE id=?').get(S.AJENA);
        chk('g', rg.s === 200 && cinco.created_at && cinco.created_at !== ajena.created_at, 'una compra hereda el lugar de una compra de OTRA tarjeta (' + cinco.created_at + ')');

        // ── Con el dia YA numerado por las flechas (v7.1.3) ──
        // De sanidad: si el dia no estuviera numerado, h-k no medirian nada distinto de (d).
        const conNumero = db.prepare('SELECT COUNT(*) n FROM compras WHERE tarjeta_id=? AND fecha=? AND orden_dia IS NOT NULL').get(S.T, DIA).n;
        const numCinco = db.prepare('SELECT orden_dia FROM compras WHERE id=?').get(rg.j && rg.j.id) || {};
        chk('h-sanidad', conNumero === 5 && numCinco.orden_dia === null, 'el dia deberia tener 5 filas numeradas por la flecha y la nueva sin numero (numeradas: ' + conNumero + ', nueva: ' + numCinco.orden_dia + ')');

        // h) la compra registrada despues de la flecha (CINCO) queda arriba
        const dia = async (letra, espera, que) => {
          o = await ordenDelDia(port, S.T);
          chk(letra, igual(o.tokens, espera), que + ': el dia deberia leerse ' + espera.join(', ') + ' y se lee ' + o.tokens.join(', '));
        };
        const VIEJAS = ['R21-CUATRO', 'R21-DOS', 'R21-TRES', 'R21-UNO'];
        await dia('h', ['R21-CINCO'].concat(VIEJAS), 'compra NUEVA en un dia ya ordenado con flechas');
        cifras.nueva_tras_flecha = o.tokens.join(' > ');

        // i) una dividida nueva tambien
        const parteNueva = (persona, valor) => pedir(port, 'POST', '/api/compras', Object.assign(cuerpoForm(S, 'R21-SEIS', valor), { persona_id: persona, grupo_id: 'R21-G6' }));
        const s1 = await parteNueva(S.P, 8000), s2 = await parteNueva(null, 4000);
        chk('i-sanidad', s1.s === 200 && s2.s === 200, 'crear la dividida nueva respondio ' + s1.s + '/' + s2.s);
        await dia('i', ['R21-SEIS', 'R21-CINCO'].concat(VIEJAS), 'DIVIDIDA nueva en un dia ya ordenado con flechas');

        // j) /mover con nuevas sin numero: bajar la primera visible la cruza con la segunda visible
        const rj = await pedir(port, 'POST', '/api/compras/' + (s1.j && s1.j.id) + '/mover', { direccion: 'abajo' });
        chk('j', rj.s === 200, 'bajar SEIS (la primera de seis) respondio ' + rj.s + ' ' + (rj.b || '').slice(0, 140));
        await dia('j', ['R21-CINCO', 'R21-SEIS'].concat(VIEJAS), 'tras bajar la dividida nueva');

        // k) traer una compra de otra fecha a este dia (numerado entero por la flecha de j)
        const rk = await pedir(port, 'PUT', '/api/compras/' + S.VIAJERA, cuerpoForm(S, 'R21-VIAJERA', 6000));
        chk('k-sanidad', rk.s === 200, 'cambiar la fecha respondio ' + rk.s);
        await dia('k', ['R21-VIAJERA', 'R21-CINCO', 'R21-SEIS'].concat(VIEJAS), 'compra traida de otra fecha');
        await pedir(port, 'POST', '/api/compras', cuerpoForm(S, 'R21-SIETE', 7000));
        await dia('k', ['R21-SIETE', 'R21-VIAJERA', 'R21-CINCO', 'R21-SEIS'].concat(VIEJAS), 'compra registrada despues de traer otra');
      });
    } catch (e) {
      notas.push('FALLO montando el escenario: ' + e.message);
    }
    cifras.comprobaciones = ok + '/' + total;
    return resultado(notas.length === 0 && total > 0, cifras, notas);
  },
  // Los DOS defectos que ha tenido esta linea, juntos: cada uno hace caer comprobaciones distintas (b y c
  // el primero, h-k el segundo).
  defecto: 'el GET vuelve a su linea anterior a v7.1.2: desempata por la ultima edicion (la editada salta arriba) y manda al fondo lo registrado despues de usar las flechas',
  mutar(raiz) {
    const p = path.join(raiz, 'backend', 'routes', 'compras', 'lectura.js');
    const src = fs.readFileSync(p, 'utf8');
    const aguja = "COALESCE(c.orden_dia, 0) ASC, c.created_at DESC, c.id DESC";
    if (src.indexOf(aguja) === -1) throw new Error('no se encontro el ORDER BY del GET de compras');
    fs.writeFileSync(p, src.replace(aguja, "COALESCE(c.orden_dia, 999999) ASC, COALESCE(c.updated_at, c.created_at) DESC, c.id DESC"), 'utf8');
  },
};

module.exports = [R21];
