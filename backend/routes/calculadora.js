// backend/routes/calculadora.js — /api/calculadora
const { Router } = require('express');
const { primerCorteAvance } = require('../helpers/dates');
const { calcularAmortizacionAvance, calcularAmortizacionDiferida } = require('../engine/amortizacion');
const { nuOptsDif, avanceOpts } = require('../helpers/banco');
const { primerCorteDePlan } = require('../helpers/cortes');

module.exports = function(db) {
  const router = Router();

  router.post('/', (req, res) => {
    try {
      const { tipo, monto, tasa_mv, plazo, fecha, dia_corte, comision, tarjeta_id } = req.body;

      if (!tipo || !monto || !tasa_mv || !plazo || !fecha) {
        return res.status(400).json({ error: 'Faltan campos requeridos' });
      }

      const tasaMVDecimal = parseFloat(tasa_mv) / 100;
      const dc = parseInt(dia_corte) || 30;
      const m = parseFloat(monto);
      const p = parseInt(plazo);

      if (tipo === 'avance') {
        const opts = tarjeta_id ? avanceOpts(db, parseInt(tarjeta_id)) : undefined;
        const amort = calcularAmortizacionAvance(
          m, tasaMVDecimal, p, fecha, dc, [], parseFloat(comision) || 0, opts
        );
        return res.json(amort);
      }

      if (tipo === 'diferida') {
        // Con una tarjeta elegida, el primer corte y las reglas de interés son los del plan que crearía la
        // app: si no, la calculadora prometería una cuota y el plan cobraría otra (v7.2.0).
        const T = parseInt(tarjeta_id) || null;
        const primerCorte = T ? primerCorteDePlan(db, T, fecha) : primerCorteAvance(fecha, dc);
        const opts = T ? nuOptsDif(db, { tarjeta_id: T }) : {};
        const amort = calcularAmortizacionDiferida(
          m, tasaMVDecimal, p, fecha, primerCorte, null, opts
        );
        return res.json(amort);
      }

      res.status(400).json({ error: 'Tipo inválido' });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
};
