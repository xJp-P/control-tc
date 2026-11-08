// public/js/terceros.js — Pestana Terceros: deudas por persona, reembolsos y saldos a favor.


// ═══════════════════════════════════════════════════════════════════
// TERCEROS — Control de deudas personales con amigos
// ═══════════════════════════════════════════════════════════════════
function Terceros({ tarjeta }) {
  const [compras, setCompras] = useState([]);
  const [bolsilloModal, setBolsilloModal] = useState(null); // { compra, target, monto }
  // Saldo a favor de terceros (reversos, Fase 2): { creditos, porPersona, gestionables }. Es por-PERSONA
  // (cross-tarjeta). `gestionables` decide SI el chip se pinta (la regla de negocio vive en el backend y
  // este mapa es su único vehículo); `porPersona` solo decide si va verde con monto o gris.
  const [saldosFavor, setSaldosFavor] = useState({ creditos: [], porPersona: {}, gestionables: {} });
  const [favorModal, setFavorModal] = useState(null);   // { persona_id, nombre, color }
  const [aplicarSel, setAplicarSel] = useState(null);   // { creditoId, compra_destino_id, monto }
  const [abiertas, setAbiertas] = useState(null);       // acordeón: { persona_id: true }; null = solo la que más debe
  const [listo, setListo] = useState(false);            // sin esto, mientras carga diría "$0, Todo cobrado"

  const loadData = useCallback(() => {
    api('/terceros?tarjeta_id=' + tarjeta.id).then(l => { setCompras(l); setListo(true); });
    api('/saldos-favor').then(setSaldosFavor).catch(() => {});
  }, [tarjeta.id]);

  useEffect(() => { loadData(); }, [loadData]);

  async function togglePagado(id) {
    // api() NO lanza en un 4xx con cuerpo JSON: lo devuelve como {error} (contrato de v6.1.1). Sin
    // esta comprobacion, un rechazo del backend se traga en silencio o -peor- se anuncia como exito.
    const rT = await api('/terceros/' + id + '/toggle', { method: 'PUT' });
    if (rT && rT.error) { toastErr(rT.error); return; }
    loadData();
  }

  function openBolsilloTercero(compra, target, cuotaNum) {
    const mb = cuotaNum != null ? (compra._bolsilloCuota || 0) : (compra.monto_bolsillo || 0);
    const isPartial = mb > 0 && mb < target;
    const compraConCuota = cuotaNum != null ? Object.assign({}, compra, { monto_bolsillo: mb, _cuota_num: cuotaNum }) : compra;
    setBolsilloModal({ compra: compraConCuota, target, monto: isPartial ? '' : String(mb || '') });
  }
  async function saveBolsilloTercero() {
    if (!bolsilloModal) return;
    const { compra, target } = bolsilloModal;
    const _mb = compra.monto_bolsillo || 0;
    const _isAgregar = _mb > 0 && _mb < target;
    let monto;
    if (_isAgregar) {
      const adicional = parseFloat(bolsilloModal.monto) || 0;
      monto = Math.min(_mb + adicional, target);
    } else {
      monto = parseFloat(bolsilloModal.monto) || 0;
    }
    if (monto < 0) return;
    const bodyT = { monto_bolsillo: monto, desde_terceros: true };
    if (compra._cuota_num != null) bodyT.cuota_num = compra._cuota_num;
    const resp = await api('/compras/' + compra.id + '/bolsillo', { method: 'PUT', body: bodyT });
    // Se corta ANTES de cerrar el modal: el usuario ve el motivo y conserva lo que habia escrito.
    if (resp && resp.error) { toastErr(resp.error); return; }
    setBolsilloModal(null);
    loadData();
    if (resp && resp.capped) toast('Se apartó el máximo de la compra: ' + fmtCOP(resp.tope));
    else toast(monto > 0 ? 'Bolsillo actualizado' : 'Bolsillo quitado');
  }

  // ── Saldo a favor: cruce de cuentas (aplicar a una deuda del mismo tercero) y liquidación (cashout) ──
  async function aplicarSaldo() {
    if (!aplicarSel || !aplicarSel.compra_destino_id) { toastErr('Elige una deuda destino.'); return; }
    const monto = parseFloat(aplicarSel.monto) || 0;
    if (monto <= 0) { toastErr('Ingresa un monto válido.'); return; }
    // cuota_num viaja SIEMPRE que el destino sea una cuota: sin el, el backend rechaza el cruce a una
    // diferida (no adivina a que cuota va) y el deshacer no sabria de donde restar.
    const resp = await api('/saldos-favor/' + aplicarSel.creditoId + '/aplicar', { method: 'POST', body: { compra_destino_id: Number(aplicarSel.compra_destino_id), monto, cuota_num: aplicarSel.cuota_num || null } });
    if (resp && resp.error) { toastErr(resp.error); return; }
    setAplicarSel(null);
    toast('Saldo a favor aplicado a la deuda.');
    loadData();
  }
  async function liquidarSaldo(creditoId) {
    const resp = await api('/saldos-favor/' + creditoId + '/liquidar', { method: 'POST', body: { notas: 'Devolución en efectivo/transferencia' } });
    if (resp && resp.error) { toastErr(resp.error); return; }
    toast('Saldo a favor liquidado (devuelto en efectivo).');
    loadData();
  }
  // Deshace un movimiento (cruce o liquidación): restaura la compra destino y devuelve el disponible al crédito.
  async function deshacerAplicacion(aplId) {
    const resp = await api('/saldos-favor/aplicaciones/' + aplId, { method: 'DELETE' });
    if (resp && resp.error) { toastErr(resp.error); return; }
    toast('Movimiento deshecho; el saldo a favor se restauró.');
    loadData();
  }

  // Solo Bancolombia Visa cobra intereses sobre compras intl en COP (validado con extracto real).
  const _frT = tarjeta.franquicia ? tarjeta.franquicia.toLowerCase() : '';
  const _dualT = _frT.includes('mastercard') || _frT.includes('amex') || _frT.includes('american express');
  const aplicaIntl = !!(tarjeta.banco && tarjeta.banco.toLowerCase().includes('bancolombia') && !_dualT);

  // Interés intl para compras de terceros (misma fórmula que backend)
  const calcInteresIntlTercero = (compra) => {
    if (!aplicaIntl) return 0;
    if (compra.es_diferida) return 0;
    if (!compra.es_internacional) return 0;
    const saldo = compra.valor_cop;
    if (saldo <= 0) return 0;
    // Snapshot histórico: tasa congelada de la compra si existe; si no, la global actual de la tarjeta.
    const tasaIntl = (compra.tasa_intl != null ? compra.tasa_intl : tarjeta.tasa_mv_avances);
    if (!tasaIntl || !compra.ciclo) return 0;
    const [yr, mo] = compra.ciclo.split('-').map(Number);
    const lastDay = new Date(yr, mo, 0).getDate();
    const fechaCorteIntl = new Date(yr, mo - 1, Math.min(tarjeta.dia_corte, lastDay)).toISOString().slice(0, 10);
    const dias = Math.round((new Date(fechaCorteIntl + 'T12:00:00') - new Date(compra.fecha + 'T12:00:00')) / 86400000);
    if (dias <= 0) return 0;
    return Math.round(saldo * tasaIntl * (dias / 30));
  };

  // OBJETIVO COP de una compra de tercero = lo que me debe por ella: capital + interés. El interés llega
  // por DOS vías EXCLUYENTES entre sí:
  //  · interes_sellado → cuota SELLADA por reprogramación de saldo: el interés REAL que el banco facturó
  //    por esa cuota. La sellada nace con es_internacional=0, así que las dos vías nunca se suman.
  //  · recargo intl en vivo → compra internacional normal (Bancolombia Visa).
  // PUNTO ÚNICO a propósito: esta fórmula estaba copiada en 6 sitios y YA estaba desincronizada (dos de
  // ellos ni sumaban el intl). Todo consumidor debe llamar aquí — es el espejo de objetivoBolsilloCop.
  const objetivoTerceroCop = (c) => (c.valor_cop || 0) + Math.round(c.interes_sellado || 0) + calcInteresIntlTercero(c);

  // Reparto de UNA cuota de diferida entre lo ya reembolsado y lo que sigue debiendo. PROPORCIONAL
  // desde el 24-ago-2026: antes era TODO-O-NADA y una cuota a medias contaba ENTERA como pendiente
  // mientras su propia fila mostraba el abono -la vista se contradecia consigo misma-.
  // Los DOS se calculan aqui y no en cada sitio a proposito: se reparten el MISMO coste, asi que
  // migrar uno solo produce doble conteo o plata perdida. El tope a `q.total` mantiene la particion
  // aunque el tercero haya puesto de mas: reembolso + pendiente == q.total SIEMPRE.
  const reembolsoCuota = (q) => Math.min(Math.max(0, q.monto_bolsillo_cuota || 0), q.total);
  const pendienteCuota = (q) => q.total - reembolsoCuota(q);

  // ─── Una sola fuente de cifras ───
  // Cada fila (una compra o una cuota) parte su total en lo recibido y lo pendiente. El mes, la persona y
  // el panel principal SUMAN esas filas: no pueden contradecirse entre sí, y recibido + pendiente es
  // siempre el total de la fila. Reembolso = lo que me devolvió el tercero; banco = lo que yo le debo al
  // banco: son dos libros distintos y cada fila lleva los dos.
  const filaDeCuota = (c, q) => {
    const recibido = c.tercero_pagado ? q.total : reembolsoCuota(q);
    return { c, q, mes: q.fecha_corte ? q.fecha_corte.slice(0, 7) : (c.ciclo || 'Sin ciclo'), fecha: q.fecha_corte || c.fecha, total: q.total, recibido, pendiente: q.total - recibido, bancoPagado: !!q.ciclo_pagado };
  };
  const filaDeCompra = (c) => {
    const total = objetivoTerceroCop(c);
    const recibido = c.tercero_pagado ? total : Math.min(c.monto_bolsillo || 0, total);
    return { c, q: null, mes: c.ciclo || 'Sin ciclo', fecha: c.fecha, total, recibido, pendiente: total - recibido, bancoPagado: c.estado === 'pagado' };
  };
  const suma = (lista, campo) => lista.reduce((s, x) => s + x[campo], 0);

  const grupos = {};
  compras.forEach(c => {
    const g = grupos[c.persona_id] || (grupos[c.persona_id] = { persona_id: c.persona_id, nombre: c.persona_nombre, color: c.persona_color, compras: [], filas: [], pendiente: 0, pendienteUsd: 0, recibido: 0, nPendientes: 0 });
    const filas = (c.es_diferida && c.cuotas && c.cuotas.length > 0) ? c.cuotas.map(q => filaDeCuota(c, q)) : [filaDeCompra(c)];
    const usd = c.tercero_pagado ? 0 : c.es_diferida ? (c.valor_usd_pendiente || 0) : (c.valor_usd > 0 ? c.valor_usd : 0);
    const pend = suma(filas, 'pendiente');
    g.compras.push(c);
    g.filas = g.filas.concat(filas);
    g.pendiente += pend;
    g.recibido += suma(filas, 'recibido');
    g.pendienteUsd += usd;
    if (pend > 0 || usd > 0) g.nPendientes++;
  });
  const personas = Object.values(grupos).sort((a, b) => b.pendiente - a.pendiente || String(a.nombre).localeCompare(String(b.nombre)));
  const totalPendiente = suma(personas, 'pendiente');
  const totalPendienteUsd = suma(personas, 'pendienteUsd');
  const totalRecibido = suma(personas, 'recibido');
  const comprasPendientes = suma(personas, 'nPendientes');
  const porMes = {};
  personas.forEach(p => p.filas.forEach(f => { porMes[f.mes] = (porMes[f.mes] || 0) + f.pendiente; }));
  const mesesPendientes = Object.keys(porMes).filter(k => porMes[k] > 0).sort((a, b) => b.localeCompare(a));

  // Compras que recibieron un cruce de saldo a favor: su estado/bolsillo NO se tocan por la vía directa
  // (Desmarcar / quitar bolsillo) porque descuadraría el crédito. Se gestionan con "Deshacer" en el
  // modal de Dinero a favor. Se derivan de las aplicaciones que ya trae saldosFavor.creditos.
  const compraIdsConCruce = new Set();
  (saldosFavor.creditos || []).forEach(cr => (cr.aplicaciones || []).forEach(ap => {
    if (ap.tipo === 'cruce' && ap.compra_destino_id != null) compraIdsConCruce.add(String(ap.compra_destino_id));
  }));

  // ─── Pantalla (v7) ─── Diseño aprobado en docs/prototipos/terceros_tarjeta_prototype.html.
  const { fechaCorta: fc, mesLargo: mes, capital: cap, iniciales, pct } = DS;
  const mesAnio = c => (c === 'Sin ciclo' ? c : cap(mes(c)) + ' ' + c.slice(0, 4));
  const plural = (n, s, p) => n + ' ' + (n === 1 ? s : p);
  const avatar = (nombre, color) => e('span', { className: 'ds-avatar', 'aria-hidden': 'true', style: { boxShadow: 'inset 0 0 0 1.5px ' + (color || 'var(--line-strong)') } }, iniciales(nombre));
  // null = todavía nadie tocó el acordeón: abierta solo la persona que más debe.
  const estaAbierta = (p, i) => (abiertas === null ? i === 0 : !!abiertas[p.persona_id]);
  const alternar = (p) => setAbiertas(prev => {
    const base = prev === null ? (personas[0] ? { [personas[0].persona_id]: true } : {}) : prev;
    return Object.assign({}, base, { [p.persona_id]: !base[p.persona_id] });
  });
  const abrirFavor = p => { setAplicarSel(null); setFavorModal({ persona_id: p.persona_id, nombre: p.nombre, color: p.color }); };

  // El estado del reembolso ES el botón del bolsillo, como en el Resumen.
  const botonEstado = (icono, texto, titulo, onClick, estilo) => e('button', { key: 'e', type: 'button', className: 'tb-est', title: titulo, onClick, style: estilo }, icono, texto);
  const icoRecibido = (color) => e(Ico, { key: 'i', name: 'check-circle', size: 15, color: color || 'var(--good)' });
  const icoPendiente = () => e(Ico, { key: 'i', name: 'circle', size: 15, color: 'var(--text-3)' });
  const lineasParcial = (abono, falta) => [
    e('span', { key: 'a', className: 'sub ds-num' }, 'Abonó ' + fmtCOP(abono)),
    e('span', { key: 'f', className: 'tb-falta ds-num' }, 'Falta ' + fmtCOP(falta)),
  ];
  const estadoFila = (f, p) => {
    const { c, q } = f;
    if (q) {
      const bol = q.monto_bolsillo_cuota || 0, hecha = c.tercero_pagado || !!q.cubierta_bolsillo;
      // Cuota de un corte ya pagado y saldada por el tercero: el dinero reservado ya se usó al pagar
      // el extracto, así que no hay bolsillo que apartar ni retirar.
      if (q.ciclo_pagado && hecha) return e('span', { className: 'tb-est' }, icoRecibido('var(--text-3)'), 'Saldada');
      if (c.tercero_pagado) return e('span', { className: 'tb-est' }, icoRecibido(), 'Recibido');
      const abrir = () => openBolsilloTercero(Object.assign({}, c, { _bolsilloCuota: bol }), q.total, q.num);
      if (hecha) return botonEstado(icoRecibido(), 'Recibido', 'Gestionar bolsillo', abrir);
      if (bol > 0) return [botonEstado(DS.parcial('i'), 'Parcial', 'Gestionar bolsillo', abrir)].concat(lineasParcial(bol, q.total - bol));
      return botonEstado(icoPendiente(), 'Pendiente', 'Apartar en bolsillo', abrir);
    }
    const bol = c.monto_bolsillo || 0, objetivo = objetivoTerceroCop(c);
    const soloUsd = c.valor_usd > 0 && !c.valor_cop;
    const cubre = soloUsd ? (c.monto_bolsillo_usd || 0) >= c.valor_usd : bol >= objetivo;
    // Con cruce al 100%: protegido. Si el cruce es PARCIAL sigue activo para completar el resto en
    // efectivo (el backend impide bajar del monto ya cruzado). v4.8.1.
    if (compraIdsConCruce.has(String(c.id)) && (cubre || c.tercero_pagado)) {
      return botonEstado(icoRecibido(), 'Recibido', 'Esta compra recibió un saldo a favor cruzado. Gestiónalo desde "Dinero a favor".', () => abrirFavor(p), { cursor: 'not-allowed' });
    }
    if (c.tercero_pagado) return e('span', { className: 'tb-est' }, icoRecibido(), 'Recibido');
    const abrir = () => openBolsilloTercero(c, objetivo);
    if (cubre) return botonEstado(icoRecibido(), 'Recibido', 'Gestionar bolsillo', abrir);
    if (bol > 0) return [botonEstado(DS.parcial('i'), 'Parcial', 'Gestionar bolsillo', abrir)].concat(lineasParcial(bol, objetivo - bol));
    return botonEstado(icoPendiente(), 'Pendiente', 'Apartar en bolsillo', abrir);
  };
  const conCruceTotal = f => !f.q && compraIdsConCruce.has(String(f.c.id));
  const subTasa = c => {
    const esIntl = !!(c.es_internacional || (c.valor_usd && c.valor_usd > 0));
    const congelada = c.tasa_intl != null;
    const tasa = congelada ? c.tasa_intl : (tarjeta.tasa_mv_avances || 0);
    if (!esIntl || !tasa) return null;
    return e('span', { key: 't', className: 'sub ds-num' + (congelada ? '' : ' i'), title: congelada ? 'Tasa congelada de esta compra (la del extracto)' : 'Usando la tasa ACTUAL de la tarjeta (no congelada). Edita la compra y fija la del extracto.' }, pct(Number(tasa) * 100, 4));
  };
  const filaLibro = (f, p) => {
    const { c, q } = f;
    const hecha = f.pendiente <= 0 && f.total > 0;
    const usdFila = c.valor_usd > 0 ? (q ? c.valor_usd / c.cuotas.length : c.valor_usd) : 0;
    const soloUsd = usdFila > 0 && !f.total;
    const interes = q ? 0 : calcInteresIntlTercero(c);
    const subtitulo = q ? 'Cuota ' + badgeCuotaLabel(q.num, c.cuotas.length, c.reprog_total).replace('/', ' de ') : c.nota_personal;
    const saldada = q && q.ciclo_pagado && (c.tercero_pagado || q.cubierta_bolsillo);
    const verDesmarcar = c.tercero_pagado && !saldada && !conCruceTotal(f);
    return e('tr', { key: c.id + (q ? '-q' + q.num : ''), className: 'fl' },
      e('td', { className: 'fe' }, fc(f.fecha)),
      e('td', null, e('span', { className: 'd-n', title: c.descripcion }, c.descripcion), subtitulo && e('span', { className: 'sub d-s' }, subtitulo)),
      e('td', { className: 'r x-val' }, q ? (usdFila > 0 && f.total ? e('span', { className: 'm2 ds-num' }, fmtUsd(usdFila)) : null)
        : [e('span', { key: 'v', className: 'm2 ds-num' }, soloUsd ? fmtUsd(usdFila) : fmtCOP(c.valor_cop)), usdFila > 0 && !soloUsd && e('span', { key: 'u', className: 'sub ds-num' }, fmtUsd(usdFila))]),
      e('td', { className: 'r x-int' }, interes > 0 ? [e('span', { key: 'i', className: 'm2 ds-num' }, fmtCOP(interes)), subTasa(c)] : null),
      e('td', { className: 'r' }, e('span', { className: 'm ds-num' + (hecha ? ' apag2' : '') }, soloUsd ? fmtUsd(usdFila) : fmtCOP(f.total)),
        !aplicaIntl && usdFila > 0 && !soloUsd && e('span', { className: 'sub ds-num' }, fmtUsd(usdFila)),
        interes > 0 && e('span', { className: 'sub ds-num int-inline' }, 'Int. ' + fmtCOP(interes))),
      e('td', { className: 'x-ban' }, e('span', { className: 'tc-banco' + (f.bancoPagado ? ' pagado' : '') }, f.bancoPagado ? 'Pagado' : 'Por pagar')),
      e('td', null, estadoFila(f, p)),
      e('td', { className: 'acc' }, verDesmarcar ? e('button', { type: 'button', className: 'tc-boton b', onClick: () => togglePagado(c.id) }, 'Desmarcar') : null));
  };
  // El libro de una persona: UNA tabla; los meses son separadores.
  const libro = p => {
    const meses = {};
    p.filas.forEach(f => { (meses[f.mes] = meses[f.mes] || []).push(f); });
    const orden = Object.keys(meses).sort((a, b) => b.localeCompare(a));
    const filas = orden.flatMap(m => {
      const lista = meses[m].slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
      const debe = suma(lista, 'pendiente'), recibido = suma(lista, 'recibido');
      return [e('tr', { key: 'm' + m, className: 'mes' }, e('td', { colSpan: 8 },
        e('span', { className: 'nom' }, mesAnio(m)),
        e('span', { className: 'res' },
          debe > 0 && e('span', { key: 'd', className: 'ds-num' }, 'Debe ', e('b', null, fmtCOP(debe))),
          recibido > 0 && e('span', { key: 'r', className: 'ds-num' }, 'Recibido ', e('b', null, fmtCOP(recibido))))))]
        .concat(lista.map(f => filaLibro(f, p)));
    });
    return e('table', { className: 'tc-ledger' + (aplicaIntl ? '' : ' sin-intl') },
      e('colgroup', null, ['l-fecha', '', 'l-val', 'l-int', 'l-tot', 'l-ban', 'l-rem', 'l-acc'].map((k, i) => e('col', { key: i, className: k || undefined }))),
      e('thead', null, e('tr', null,
        e('th', { scope: 'col' }, 'Fecha'), e('th', { scope: 'col' }, 'Descripción'), e('th', { scope: 'col', className: 'r x-val' }, 'Valor'), e('th', { scope: 'col', className: 'r x-int' }, 'Interés'),
        e('th', { scope: 'col', className: 'r' }, aplicaIntl ? 'Total' : 'Valor'), e('th', { scope: 'col', className: 'x-ban' }, 'Banco'), e('th', { scope: 'col' }, 'Reembolso'), e('th', { scope: 'col' }, e('span', { className: 'sr-only' }, 'Acciones')))),
      e('tbody', null, filas));
  };
  const filaPersona = (p, i) => {
    const abierta = estaAbierta(p, i);
    const total = p.pendiente + p.recibido, porc = total > 0 ? p.recibido / total * 100 : 0;
    const disponible = saldosFavor.porPersona[p.persona_id] || 0;
    const nMeses = new Set(p.compras.map(c => c.ciclo)).size;
    return [
      e('tr', { key: p.persona_id, className: 'f clic tc-persona', onClick: () => alternar(p) },
        e('td', null, e('span', { className: 'tc-quien' }, avatar(p.nombre, p.color), e('span', null,
          e('span', { className: 'd-n' }, p.nombre),
          e('span', { className: 'sub d-s' }, plural(p.compras.length, 'compra', 'compras') + ' · ' + plural(nMeses, 'mes', 'meses'))))),
        e('td', { className: 'r x-pend' }, e('span', { className: 'm2 ds-num' }, String(p.nPendientes))),
        e('td', { className: 'r x-rec' }, e('span', { className: 'm2 ds-num' }, fmtCOP(p.recibido))),
        e('td', null, e('span', { className: 'tc-av' },
          e('span', { className: 'dash-meter-track', style: { background: 'color-mix(in srgb, var(--good) 16%, transparent)' } }, e('span', { className: 'dash-meter-fill', style: { display: 'block', width: porc + '%', background: 'var(--good)' } })),
          e('span', { className: 'pct ds-num' }, Math.round(porc) + ' %'))),
        e('td', { className: 'r tc-debe' }, p.pendiente > 0 || !(p.pendienteUsd > 0)
          ? (p.pendiente > 0 ? e('span', { className: 'm ds-num' }, fmtCOP(p.pendiente)) : e('span', { className: 'tb-est tc-al-dia' }, icoRecibido(), 'Al día'))
          : e('span', { className: 'm ds-num' }, fmtUsd(p.pendienteUsd)),
          p.pendiente > 0 && p.pendienteUsd > 0 && e('span', { className: 'sub ds-num' }, '+ ' + fmtUsd(p.pendienteUsd))),
        // Solo aparece si hay algo que hacer: dinero sin repartir, o un cruce sobre un ciclo ABIERTO.
        // La regla vive en el backend (`gestionables`); aquí solo se consume. v5.6.1.
        e('td', { className: 'r' }, (saldosFavor.gestionables || {})[p.persona_id] && e('button', {
          type: 'button', className: 'tc-favor ds-num' + (disponible > 0 ? '' : ' sin-saldo'), title: 'Gestionar saldo a favor de ' + p.nombre,
          onClick: ev => { ev.stopPropagation(); abrirFavor(p); } }, disponible > 0 ? fmtCOP(disponible) : 'Ver historial')),
        e('td', { className: 'tb-acc' }, e('span', { className: 'tb-acc-in' }, e('button', {
          type: 'button', className: 'tb-chev' + (abierta ? ' abierta' : ''), title: 'Ver las compras', 'aria-label': 'Ver las compras de ' + p.nombre, 'aria-expanded': abierta,
          onClick: ev => { ev.stopPropagation(); alternar(p); } }, e(Ico, { name: 'chevron-down', size: 16 }))))),
      abierta ? e('tr', { key: p.persona_id + '-det', className: 'tb-det' }, e('td', { colSpan: 7 }, e('div', { className: 'ds-panel tb-plan tc-panel' }, libro(p)))) : null,
    ];
  };
  const totalGeneral = totalPendiente + totalRecibido, porcTotal = totalGeneral > 0 ? totalRecibido / totalGeneral * 100 : 0;
  const totalFavor = personas.reduce((s, p) => s + (saldosFavor.porPersona[p.persona_id] || 0), 0);

  return e('div', null,
    !listo && compras.length === 0 ? e('div', { className: 'loading' }, 'Cargando...') : e('div', { className: 'res' },
      e('section', { className: 'res-top', 'aria-label': 'Lo que te deben' },
        e('article', { className: 'ds-panel dash-hero' },
          e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Me deben'),
            totalPendiente > 0 || totalPendienteUsd > 0
              ? e('span', { className: 'ds-chip ds-chip-neutral' }, e(Ico, { name: 'users', size: 14 }), plural(personas.filter(p => p.pendiente > 0 || p.pendienteUsd > 0).length, 'persona', 'personas'))
              : e('span', { className: 'ds-chip ds-chip-good' }, e(Ico, { name: 'check-circle', size: 14, color: 'var(--good)' }), 'Todo cobrado')),
          e('div', { className: 'dash-hero-figure' }, e('span', { className: 'cur' }, '$'), fmtCOP(totalPendiente).replace('$', ''), totalPendienteUsd > 0 && e('span', { className: 'ds-usd-pill ds-num' }, '+ ' + fmtUsd(totalPendienteUsd))),
          e('p', { className: 'tc-sub' }, comprasPendientes > 0 ? plural(comprasPendientes, 'compra pendiente', 'compras pendientes') : 'Sin compras pendientes'),
          totalGeneral > 0 && e('div', { className: 'res-meter' },
            e('div', { className: 'dash-meter-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(porcTotal), style: { background: 'color-mix(in srgb, var(--good) 16%, transparent)' } },
              e('div', { className: 'dash-meter-fill', style: { width: porcTotal + '%', background: 'var(--good)' } })),
            e('div', { className: 'dash-meter-lbl' }, e('span', null, 'Recibido ' + fmtCOP(totalRecibido)), e('span', { className: 'ds-num' }, 'de ' + fmtCOP(totalGeneral)))),
          totalFavor > 0 && e('div', { className: 'dash-hero-meta' }, e('div', { className: 'ds-kv' }, e('span', { className: 'k' }, 'Dinero a favor'), e('span', { className: 'v ds-num', style: { color: 'var(--good-text)' } }, fmtCOP(totalFavor))))),
        e('article', { className: 'ds-panel tc-por-mes' },
          e('div', { className: 'ds-panel-head' }, e('h2', { className: 'ds-panel-title' }, 'Por mes'), e('span', { className: 'ds-panel-aside' }, 'Lo que falta cobrar')),
          mesesPendientes.length > 0
            ? e('div', { className: 'ds-rows' }, mesesPendientes.slice(0, 6).map(k => e('div', { key: k, className: 'ds-row' }, e('span', { className: 'k' }, mesAnio(k)), e('span', { className: 'v ds-num' }, fmtCOP(porMes[k])))))
            : e('p', { className: 'tb-vacio' }, 'Nada pendiente.'))),
      e('section', { className: 'tb', 'aria-label': 'Personas' },
        e('div', { className: 'tc-cab' }, e('h2', null, 'Personas'), personas.length > 0 && e('p', null, 'Ordenadas por lo que deben')),
        personas.length === 0
          ? e('p', { className: 'tb-vacio' }, 'No hay compras asignadas a terceros en esta tarjeta.')
          : e('div', { className: 'tb-wrap' }, e('table', { className: 'tb-t tc-personas', 'aria-label': 'Personas' },
              e('colgroup', null, ['c-per', 'c-pend', 'c-rec', 'c-av', 'c-debe', 'c-fav', 'c-chev'].map(k => e('col', { key: k, className: k }))),
              e('thead', null, e('tr', null,
                e('th', { scope: 'col' }, 'Persona'), e('th', { scope: 'col', className: 'r x-pend' }, 'Pendientes'), e('th', { scope: 'col', className: 'r x-rec' }, 'Recibido'), e('th', { scope: 'col' }, 'Avance'),
                e('th', { scope: 'col', className: 'r' }, 'Debe'), e('th', { scope: 'col', className: 'r' }, 'A favor'), e('th', { scope: 'col' }, e('span', { className: 'sr-only' }, 'Abrir')))),
              e('tbody', null, personas.flatMap(filaPersona)))))),

    // Modal bolsillo (diferidas y compras normales de terceros)
    bolsilloModal && (() => {
      const { compra, target } = bolsilloModal;
      const actualMb = compra.monto_bolsillo || 0;  // monto ya guardado en BD
      const bState = actualMb >= target ? 'bolsillo' : actualMb > 0 ? 'bolsillo_parcial' : 'pendiente';
      const modalTitle = bState === 'pendiente' ? 'Apartar en Bolsillo' : bState === 'bolsillo' ? 'Retirar de Bolsillo' : 'Gestionar Bolsillo';
      return e('div', { className: 'modal-overlay', onClick: () => setBolsilloModal(null) },
        e('div', { className: 'modal', onClick: ev => ev.stopPropagation() },
          e('div', { className: 'modal-header' },
            e('div', { className: 'modal-title' }, modalTitle),
            e('button', { type: 'button', className: 'modal-close-btn', onClick: () => setBolsilloModal(null), title: 'Cerrar' }, '\u2715')
          ),
          e('div', { style: { padding: '16px 20px' } },
            e('div', { style: { marginBottom: 16, padding: '12px 16px', background: 'var(--bg-tertiary)', borderRadius: 8 } },
              e('div', { style: { fontSize: 13, color: 'var(--text-secondary)', marginBottom: 4 } }, compra.descripcion),
              compra.persona_nombre && e('div', { style: { fontSize: 12, color: 'var(--accent)', marginBottom: 4 } }, compra.persona_nombre),
              e('div', { style: { fontSize: 18, fontWeight: 700 } }, compra.es_diferida ? 'Cuota' + (compra._cuota_num ? ' ' + compra._cuota_num : '') + ': ' : 'Total: ', fmtCOP(target)),
              compra.monto_bolsillo > 0 && e('div', { style: { fontSize: 13, color: 'var(--success)', marginTop: 4 } }, 'Apartado actualmente: ', fmtCOP(compra.monto_bolsillo))
            ),
            bState === 'pendiente' && e('div', null,
              e('button', { type: 'button', className: 'btn btn-success', style: { width: '100%', marginBottom: 12, marginTop: 12 }, onClick: () => {
                var bodyApartar = { monto_bolsillo: target, desde_terceros: true };
                if (compra._cuota_num != null) bodyApartar.cuota_num = compra._cuota_num;
                api('/compras/' + compra.id + '/bolsillo', { method: 'PUT', body: bodyApartar })
                  .then(r => { if (r && r.error) { toastErr(r.error); return; } setBolsilloModal(null); loadData(); toast('Apartado en bolsillo'); });
              } }, 'Apartar todo (' + fmtCOP(target) + ')'),
              e('div', { style: { textAlign: 'center', fontSize: 13, color: 'var(--text-muted)', marginBottom: 12 } }, 'o apartar un monto parcial:')
            ),
            bState === 'bolsillo' && e('div', { style: { marginTop: 12, marginBottom: 12, fontSize: 13, color: 'var(--text-secondary)' } },
              'Ingresa el nuevo monto apartado (menor al total para parcial, 0 para quitar):'
            ),
            bState === 'bolsillo_parcial' && e('button', { type: 'button', className: 'btn btn-success', style: { width: '100%', marginBottom: 12, marginTop: 12 }, onClick: () => {
                var bodyRest = { monto_bolsillo: target, desde_terceros: true };
                if (compra._cuota_num != null) bodyRest.cuota_num = compra._cuota_num;
                api('/compras/' + compra.id + '/bolsillo', { method: 'PUT', body: bodyRest })
                  .then(r => { if (r && r.error) { toastErr(r.error); return; } setBolsilloModal(null); loadData(); toast('Apartado en bolsillo'); });
              } }, 'Apartar restante (' + fmtCOP(target - actualMb) + ')'),
            e('div', { className: 'form-group' },
              e('label', { className: 'form-label' }, bState === 'bolsillo_parcial' ? 'Monto a agregar' : 'Monto apartado'),
              e(MoneyInput, { value: bolsilloModal.monto, onChange: val => setBolsilloModal(prev => ({ ...prev, monto: val })), placeholder: 'Ej: 50.000' }),
              (() => {
                var val = parseFloat(bolsilloModal.monto) || 0;
                if (!val) return null;
                if (bState === 'bolsillo_parcial') {
                  var totalR = actualMb + val;
                  return totalR >= target
                    ? e('div', { className: 'form-hint', style: { color: 'var(--success)' } }, 'Total resultante: ' + fmtCOP(totalR) + ' — Cubre el total')
                    : e('div', { className: 'form-hint', style: { color: 'var(--warning)' } }, 'Total resultante: ' + fmtCOP(totalR) + ' · Faltaria: ' + fmtCOP(target - totalR));
                }
                return val < target
                  ? e('div', { className: 'form-hint', style: { color: 'var(--warning)' } }, 'Faltaria: ' + fmtCOP(target - val))
                  : e('div', { className: 'form-hint', style: { color: 'var(--success)' } }, 'Cubre el total — se marcara como Pagado');
              })()
            ),
            e('div', { className: 'modal-actions', style: { marginTop: 16 } },
              bState !== 'pendiente' && e('button', { type: 'button', className: 'btn btn-danger', onClick: () => {
                var bodyQuitar = { monto_bolsillo: 0, desde_terceros: true };
                if (compra._cuota_num != null) bodyQuitar.cuota_num = compra._cuota_num;
                api('/compras/' + compra.id + '/bolsillo', { method: 'PUT', body: bodyQuitar })
                  .then(r => { if (r && r.error) { toastErr(r.error); return; } setBolsilloModal(null); loadData(); toast('Bolsillo quitado'); });
              } }, 'Quitar de bolsillo'),
              e('button', { type: 'button', className: 'btn', onClick: () => setBolsilloModal(null) }, 'Cancelar'),
              e('button', { type: 'button', className: 'btn btn-primary', onClick: saveBolsilloTercero }, 'Guardar')
            )
          )
        )
      );
    })(),

    // Modal: gestión del Saldo a Favor de un tercero (cruce contra sus deudas o liquidación en efectivo).
    favorModal && (() => {
      const pid = favorModal.persona_id;
      const creditos = (saldosFavor.creditos || [])
        .filter(cr => String(cr.persona_id) === String(pid))
        .sort((a, b) => (a.estado === 'activo' ? 0 : 1) - (b.estado === 'activo' ? 0 : 1));
      // DESTINOS del cruce: una compra de 1 cuota, o una CUOTA concreta de una diferida. En una
      // diferida el reembolso vive por cuota, asi que el usuario elige a cual va — el sistema no lo
      // reparte solo (regla de v5.6.0: esa plata es del deudor).
      //
      // OJO con los topes: son ESPEJO EXACTO del backend y cada rama tiene el suyo.
      //  · 1 cuota  -> capital pelado (valor_cop - monto_bolsillo). El cruce sigue topeado al CAPITAL
      //    desde v4.8.2; el interes se cubre con el bolsillo. NO usar objetivoTerceroCop aqui.
      //  · cuota    -> total de la cuota - lo ya reembolsado en ELLA, que es lo que devuelve
      //    targetBolsillo(c,'COP',n) en el backend menos bolsilloDeCuota.
      // Si el modal ofrece un maximo distinto al del servidor, este responde 400 y el usuario ve un
      // rechazo sin motivo aparente: es la leccion de v5.6.0.
      const misCompras = compras.filter(c => String(c.persona_id) === String(pid));
      const deudas = [];
      misCompras.forEach(c => {
        if (c.es_diferida) {
          (c.cuotas || []).forEach(q => {
            const falta = Math.round(q.total - (q.monto_bolsillo_cuota || 0));
            if (falta > 0) deudas.push({
              key: c.id + ':' + q.num, id: c.id, cuota_num: q.num, max: falta,
              etiqueta: c.descripcion + ' — cuota ' + badgeCuotaLabel(q.num, c.cuotas.length, c.reprog_total),
            });
          });
        } else {
          const falta = Math.round((c.valor_cop || 0) - (c.monto_bolsillo || 0));
          if (falta > 0) deudas.push({ key: String(c.id), id: c.id, cuota_num: null, max: falta, etiqueta: c.descripcion });
        }
      });
      const claveDestino = (sel) => sel ? (sel.compra_destino_id + (sel.cuota_num ? ':' + sel.cuota_num : '')) : '';
      const leerDestino = (k) => { const p = String(k).split(':'); return { compra_destino_id: p[0], cuota_num: p[1] ? parseInt(p[1], 10) : null }; };
      return e('div', { className: 'modal-overlay', onClick: () => { setFavorModal(null); setAplicarSel(null); } },
        e('div', { className: 'modal', onClick: ev => ev.stopPropagation() },
          e('div', { className: 'modal-header' },
            e('div', { className: 'modal-title', style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
              e('span', { className: 'persona-dot', style: { background: favorModal.color } }), 'Saldo a favor de ' + favorModal.nombre),
            e('button', { type: 'button', className: 'modal-close-btn', onClick: () => { setFavorModal(null); setAplicarSel(null); }, title: 'Cerrar' }, '✕')
          ),
          e('div', { style: { padding: '16px 20px' } },
            e('div', { style: { fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: 14 } },
              'Créditos a favor de esta persona (ej. reversos de compras que ya te había reembolsado). Aplícalos a otras deudas suyas o liquídalos si le devolviste el dinero.'),
            creditos.length === 0
              ? e('div', { style: { fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: '12px 0' } }, 'Sin créditos a favor.')
              : creditos.map(cr => {
                  const disp = Math.round(cr.disponible);
                  const abierto = !!(aplicarSel && aplicarSel.creditoId === cr.id);
                  const dSel = deudas.find(x => x.key === claveDestino(aplicarSel));
                  // El tope de cada destino ya viene calculado como espejo del backend (ver `deudas`).
                  const maxCruce = dSel ? Math.min(disp, dSel.max) : disp;
                  const aps = cr.aplicaciones || [];
                  const estadoLabel = cr.estado === 'liquidado' ? 'Liquidado' : (disp > 0 ? 'Disponible' : 'Consumido');
                  return e('div', { key: cr.id, style: { border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 10, background: 'var(--bg-input)' } },
                    e('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      e('div', null,
                        e('div', { style: { fontSize: 13, fontWeight: 600 } }, cr.descripcion || 'Reverso'),
                        e('div', { style: { fontSize: 11, color: 'var(--text-muted)' } }, (cr.origen_tipo || 'reverso') + ' · ' + fmtDate(cr.fecha) + ' · crédito de ' + fmtCOP(Math.round(cr.monto)))
                      ),
                      e('div', { style: { textAlign: 'right' } },
                        e('div', { style: { fontSize: 15, fontWeight: 700, color: disp > 0 ? 'var(--success)' : 'var(--text-muted)', fontFamily: 'monospace' } }, fmtCOP(disp)),
                        e('div', { style: { fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 } }, estadoLabel)
                      )
                    ),
                    disp > 0 && e('div', { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
                      e('button', { type: 'button', className: 'btn btn-sm btn-primary', onClick: () => setAplicarSel(abierto ? null : Object.assign({ creditoId: cr.id, monto: '' }, leerDestino(deudas[0] ? deudas[0].key : ''))) }, abierto ? 'Cerrar' : 'Aplicar a una deuda'),
                      e('button', { type: 'button', className: 'btn btn-sm', onClick: () => liquidarSaldo(cr.id) }, 'Liquidar (efectivo)')
                    ),
                    abierto && e('div', { style: { marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border)' } },
                      deudas.length === 0
                        ? e('div', { style: { fontSize: 12.5, color: 'var(--warning)' } }, 'Este tercero no tiene otras deudas de 1 cuota pendientes; puedes liquidar el crédito en efectivo.')
                        : e('div', null,
                            e('div', { className: 'form-group', style: { marginBottom: 8 } },
                              e('label', { className: 'form-label' }, 'Aplicar a la deuda'),
                              e('select', { className: 'form-select', value: claveDestino(aplicarSel), onChange: ev => setAplicarSel(prev => Object.assign({}, prev, leerDestino(ev.target.value))) },
                                deudas.map(d => e('option', { key: d.key, value: d.key }, d.etiqueta + ' — debe ' + fmtCOP(d.max))))
                            ),
                            e('div', { className: 'form-group', style: { marginBottom: 6 } },
                              e('label', { className: 'form-label' }, 'Monto a cruzar'),
                              e(MoneyInput, { value: aplicarSel.monto, onChange: val => setAplicarSel(prev => ({ ...prev, monto: val })), placeholder: 'Ej: ' + maxCruce })
                            ),
                            e('div', { style: { fontSize: 11, color: 'var(--text-muted)', marginBottom: 10 } }, 'Máximo aquí: ' + fmtCOP(maxCruce) + '  ',
                              e('span', { style: { color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }, onClick: () => setAplicarSel(prev => ({ ...prev, monto: String(maxCruce) })) }, 'usar máximo')),
                            e('button', { type: 'button', className: 'btn btn-sm btn-success', onClick: aplicarSaldo }, 'Aplicar cruce')
                          )
                    ),
                    aps.length > 0 && e('div', { style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)' } },
                      e('div', { style: { fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 } }, 'Movimientos aplicados'),
                      aps.map(ap => e('div', { key: ap.id, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '4px 0' } },
                        e('div', { style: { fontSize: 12 } },
                          e('span', { style: { fontFamily: 'monospace', fontWeight: 600 } }, fmtCOP(Math.round(ap.monto))),
                          e('span', { style: { color: 'var(--text-muted)' } }, ' · ' + (ap.tipo === 'liquidacion' ? 'Liquidación (efectivo)' : ('cruce a ' + (ap.compra_desc || ('compra #' + ap.compra_destino_id)) + (ap.cuota_num ? ' (cuota ' + ap.cuota_num + ')' : '')))),
                          // De qué mes es la compra: distingue un cruce del ciclo en curso de uno viejo
                          // (útil ahora que ambos se pueden deshacer).
                          ap.tipo !== 'liquidacion' && ap.compra_ciclo && e('span', { style: { color: 'var(--text-muted)', opacity: 0.7 } }, ' · ' + fmtCicloLabel(ap.compra_ciclo))
                        ),
                        // Un cruce sobre una compra de un mes YA PAGADO no ofrece "Deshacer": ese libro
                        // esta cerrado y no hay razon de negocio para deshacer pagos de meses anteriores
                        // (misma regla del chip, por movimiento). Se sigue viendo, con su mes, para poder
                        // auditarlo. Es SOLO display: el backend no lo bloquea (responde 200 y lo hace sin
                        // reabrir el mes) — si algun dia hace falta, la via existe. v5.6.1.
                        ap.ciclo_pagado
                          ? e('span', {
                              style: { fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic', whiteSpace: 'nowrap' },
                              title: 'Este mes ya esta pagado: su libro esta cerrado y no hay nada que corregir aqui.'
                            }, 'Mes pagado')
                          : e('button', { type: 'button', className: 'btn btn-sm', style: { color: 'var(--danger)' }, onClick: () => deshacerAplicacion(ap.id), title: 'Deshacer este movimiento' }, 'Deshacer')
                      ))
                    )
                  );
                })
          )
        )
      );
    })()
  );
}
