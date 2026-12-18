'use strict';
// backend/routes/compras/lectura.js
//
// Rutas movidas VERBATIM desde compras.js. Se registran sobre el MISMO router que crea el
// archivo padre, no sobre un sub-router montado: asi el stack de Express conserva su
// forma y su ORDEN exactos, y el contrato que se ve desde fuera no cambia ni un apice.
const { hoyLocal, daysBetween } = require('../../helpers/dates');
const { calcularAmortizacionDiferida } = require('../../engine/amortizacion');
const { nuOptsDif, aplicaIntInternacional } = require('../../helpers/banco');
const { cicloConCorte, getCortesCustomMap } = require('../../helpers/cortes');

module.exports = function(router, ctx) {
  const { db, logAction, tjNombre, calcCiclo, avisoCifraOficial, esCicloPagado, esCicloCerrado, targetBolsillo } = ctx;

  router.get('/', (req, res) => {
    const { ciclo, tarjeta_id } = req.query;
    let sql = `SELECT c.*, p.nombre as persona_nombre, p.color as persona_color,
                      t.banco as _tj_banco, t.franquicia as _tj_franquicia,
                      t.tasa_mv_avances as _tj_tasa_intl, t.dia_corte as _tj_dia_corte
               FROM compras c
               LEFT JOIN personas p ON c.persona_id = p.id
               LEFT JOIN tarjetas t ON c.tarjeta_id = t.id
               WHERE 1=1`;
    const params = [];
    if (tarjeta_id) { sql += ' AND c.tarjeta_id = ?'; params.push(tarjeta_id); }
    if (ciclo) { sql += ' AND c.ciclo = ?'; params.push(ciclo); }
    // Orden de display: fecha DESC; dentro del día, el orden manual de las flechas (`orden_dia`, v6.0.0)
    // y si no hay, el de REGISTRO: created_at DESC (la más nueva arriba); id DESC como desempate final
    // (partes de una dividida y registros del mismo segundo). Desde v7.1.2 editar una compra NO la mueve:
    // antes (v5.4.0) el desempate era la última edición (updated_at) y la editada saltaba al primer
    // lugar de su día. El frontend (purchaseRows) y POST /:id/mover replican exactamente este criterio.
    // SIN número va ARRIBA (0; las flechas numeran desde 1), no al fondo (v7.1.3): /mover numera el día
    // ENTERO, así que una compra sin número en un día numerado llegó DESPUÉS (registrada o traída de
    // otra fecha). Con 999999 (v6.0.0) toda compra nueva caía al fondo en cuanto se usaba una flecha.
    sql += ' ORDER BY c.fecha DESC, COALESCE(c.orden_dia, 0) ASC, c.created_at DESC, c.id DESC';
    const compras = db.prepare(sql).all(...params);
    const hoy = hoyLocal();

    // Calcula el interés INTL atribuido a una compra individual.
    // Para compras divididas (con grupo_id) cada hijo computa sobre su propio valor_cop,
    // por lo que `interes_hijo ≈ interes_padre * (valor_hijo / valor_padre)` se cumple
    // automáticamente al sumarse a partir de los hijos.
    const calcInteresIntlCompra = (c) => {
      if (!aplicaIntInternacional(c._tj_banco, c._tj_franquicia)) return 0;
      if (c.estado === 'diferida' || c.estado === 'pagado') return 0;
      const esIntl = c.es_internacional || (c.valor_usd && c.valor_usd > 0);
      if (!esIntl) return 0;
      const saldo = (c.valor_cop || 0) - (c.monto_abonado || 0);
      if (saldo <= 0) return 0;
      // Snapshot histórico: si la compra tiene su tasa congelada (tasa_intl), se usa esa; si no, la
      // tasa global actual de la tarjeta. Evita reescribir el interés de compras ya facturadas.
      const tasaIntl = (c.tasa_intl != null ? c.tasa_intl : (c._tj_tasa_intl || 0.01911));
      const diaCorte = c._tj_dia_corte || 30;
      if (!c.ciclo) return 0;
      const [yr, mo] = c.ciclo.split('-').map(Number);
      const lastDay = new Date(yr, mo, 0).getDate();
      const fCorte = new Date(yr, mo - 1, Math.min(diaCorte, lastDay)).toISOString().slice(0, 10);
      const dias = daysBetween(c.fecha, fCorte);
      if (dias <= 0) return 0;
      return Math.round(saldo * tasaIntl * (dias / 30));
    };

    const stripTj = (c) => {
      const { _tj_banco, _tj_franquicia, _tj_tasa_intl, _tj_dia_corte, ...rest } = c;
      return rest;
    };

    // Ciclo VIGENTE por tarjeta (consciente del corte adelantado), cacheado: el listado recorre
    // cientos de compras y `getCortesCustomMap` es una consulta por tarjeta, no por fila.
    const _vigCache = {};
    const cicloVigenteDe = (tjId, diaCorte) => {
      if (_vigCache[tjId] === undefined) _vigCache[tjId] = cicloConCorte(hoy, diaCorte, getCortesCustomMap(db, tjId));
      return _vigCache[tjId];
    };

    const result = compras.map(c => {
      const interes_intl = calcInteresIntlCompra(c);
      if (c.estado !== 'diferida' || !c.diferida_id) {
        return { ...stripTj(c), interes_intl };
      }
      const dif = db.prepare('SELECT * FROM diferidas WHERE id=?').get(c.diferida_id);
      if (!dif) return { ...stripTj(c), interes_intl };
      const amort = calcularAmortizacionDiferida(c.valor_cop, dif.tasa_mv, dif.num_cuotas, dif.fecha_compra, dif.fecha_primer_corte, null, nuOptsDif(db, dif));
      const proxima = ciclo
        ? amort.tabla.find(r => r.fechaCorte.slice(0, 7) === ciclo)
        : amort.tabla.find(r => r.fechaCorte >= hoy);
      const cuotaNum = proxima ? proxima.numCuota : dif.num_cuotas;
      const bolCuota = db.prepare('SELECT monto FROM bolsillo_cuotas WHERE compra_id=? AND cuota_num=?').get(c.id, cuotaNum);
      return {
        ...stripTj(c),
        interes_intl,
        cuotaCorte: proxima ? Math.round(proxima.totalPagar) : 0,
        cuota_num: cuotaNum,
        cuotas_total: dif.num_cuotas,
        reprog_total: dif.reprog_total || null,
        // Cuotas YA FACTURADAS (su corte cayo en un ciclo anterior al vigente). Es la MISMA `k` que
        // calcula POST /compras/:id/reprogramar-saldo, y se expone aqui para que el formulario de
        // Compras gatee el campo Cuotas con ese unico criterio: si el frontend lo dedujera por su
        // cuenta, una franja de dias podria quedar bloqueada en el formulario y a la vez sin nada
        // que sellar en "Reprogramar saldo". NO se usa "ciclo pagado": una cuota facturada en un
        // ciclo cerrado impago ya se facturo igual, y regenerar el plan desde el origen la borraria.
        //
        // Se amortiza sobre `dif.monto` y NO se reusa `amort` (que corre sobre c.valor_cop para el
        // desglose de la cuota): en una compra USD PURA valor_cop es 0, la tabla sale VACIA y el
        // conteo daba 0 sobre planes con 36 cuotas ya facturadas. El gate no llegaba a fallar -las
        // USD puras ya estan excluidas antes-, pero el campo mentia, y `dif.monto` es exactamente la
        // entrada que usa reprogramar-saldo, que es lo que este campo promete replicar.
        cuotas_facturadas: calcularAmortizacionDiferida(dif.monto, dif.tasa_mv, dif.num_cuotas, dif.fecha_compra, dif.fecha_primer_corte, null, nuOptsDif(db, dif))
          .tabla.filter(q => q.fechaCorte.slice(0, 7) < cicloVigenteDe(c.tarjeta_id, c._tj_dia_corte || 30)).length,
        // Marca de diferida HIJA de reprogramacion de saldo: el frontend la OCULTA de la tabla de Compras
        // (la compra renacida no es una compra real, es el saldo vivo del plan -> vive solo en Diferidas).
        sin_gracia_cuota1: dif.sin_gracia_cuota1 || 0,
        monto_bolsillo_cuota: bolCuota ? Math.round(bolCuota.monto) : 0
      };
    });
    res.json(result);
  });

  router.get('/resumen', (req, res) => {
    const { ciclo, tarjeta_id } = req.query;
    let sql = `SELECT p.id as persona_id, p.nombre, p.color,
                      COALESCE(SUM(c.valor_cop - COALESCE(c.monto_abonado,0)), 0) as total,
                      COUNT(c.id) as num_compras
               FROM compras c
               JOIN personas p ON c.persona_id = p.id WHERE c.estado NOT IN ('pagado','diferida')`;
    const params = [];
    if (tarjeta_id) { sql += ' AND c.tarjeta_id = ?'; params.push(tarjeta_id); }
    if (ciclo) { sql += ' AND c.ciclo = ?'; params.push(ciclo); }
    sql += ' GROUP BY c.persona_id ORDER BY total DESC';
    const rows = db.prepare(sql).all(...params);

    let sqlPersonal = "SELECT COALESCE(SUM(valor_cop - COALESCE(monto_abonado,0)), 0) as total, COUNT(id) as num_compras FROM compras WHERE persona_id IS NULL AND estado NOT IN ('pagado','diferida')";
    const pParams = [];
    if (tarjeta_id) { sqlPersonal += ' AND tarjeta_id = ?'; pParams.push(tarjeta_id); }
    if (ciclo) { sqlPersonal += ' AND ciclo = ?'; pParams.push(ciclo); }
    const personal = db.prepare(sqlPersonal).get(...pParams);

    const totalGeneral = rows.reduce((s, r) => s + r.total, 0) + (personal ? personal.total : 0);
    res.json({ porPersona: rows, personal, totalGeneral });
  });

  // Asistente INTL: devuelve descripciones (deduplicadas, lowercase, trimmed) cuya compra MÁS RECIENTE
  // está marcada como es_internacional=1. Manda la ÚLTIMA clasificación, no "alguna vez marcada": antes
  // bastaba UNA compra marcada por error para que el asistente siguiera sugiriendo "internacional" en
  // todas las siguientes de ese comercio, y la marca se propagaba (oct-2026: compras que el banco cobra
  // al 0% llevaban meses sumando interés intl). Ahora, en cuanto una compra de ese comercio se corrige a
  // nacional —a mano o con la acción "Marcar como nacional" de la conciliación—, deja de sugerirse.
  router.get('/intl-descripciones', (req, res) => {
    const rows = db.prepare(`
      SELECT LOWER(TRIM(descripcion)) as descripcion, COALESCE(es_internacional, 0) as intl
      FROM compras
      WHERE descripcion IS NOT NULL
        AND TRIM(descripcion) != ''
      ORDER BY fecha DESC, id DESC
    `).all();
    const vistas = new Set(), intl = [];
    rows.forEach(r => {
      if (vistas.has(r.descripcion)) return;
      vistas.add(r.descripcion);
      if (r.intl === 1) intl.push(r.descripcion);
    });
    res.json(intl.sort());
  });

  // Autocompletado del campo "Nombre en el Extracto": nombres distintos ya usados en compras
  // (case original preservado, ej. "APPLE.COM/US"), ordenados alfabéticamente. Alimenta el
  // <datalist> del CompraForm. Va aquí (con los GET de metadatos) antes de las rutas con :id.
  router.get('/nombres-unicos', (req, res) => {
    // Aislamiento por tarjeta: con ?tarjeta_id solo se sugieren descripciones YA usadas en ESA tarjeta
    // (evita mezclar el historial entre tarjetas, ej. estando en la Visa no sugerir nombres de la
    // RappiCard). Sin tarjeta_id → histórico global (compatibilidad con cualquier otro consumidor).
    const { tarjeta_id } = req.query;
    let sql = "SELECT DISTINCT descripcion FROM compras WHERE descripcion IS NOT NULL AND TRIM(descripcion) != ''";
    const params = [];
    if (tarjeta_id) { sql += ' AND tarjeta_id = ?'; params.push(tarjeta_id); }
    sql += ' ORDER BY descripcion ASC';
    const rows = db.prepare(sql).all(...params);
    res.json(rows.map(r => r.descripcion));
  });
};
