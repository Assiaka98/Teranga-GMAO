const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Equipement = require('../models/Equipement');
const PieceStock = require('../models/PieceStock');
const OrdreTravail = require('../models/OrdreTravail');
const MouvementStock = require('../models/MouvementStock');

const getBroadcast = (req) => req.app.get('broadcast');

// ===== EQUIPEMENTS =====

// GET /api/gmao/equipements
router.get('/equipements', async (req, res) => {
  try {
    const { atelier, statut, categorie } = req.query;
    const filtre = {};
    if (atelier) filtre.atelier = atelier;
    if (statut) filtre.statut = statut;
    if (categorie) filtre.categorie = categorie;
    const equipements = await Equipement.find(filtre).sort({ nom: 1 });
    res.json(equipements);
  } catch (erreur) {
    res.status(500).json({ message: 'Erreur lors de la récupération des équipements.', detail: erreur.message });
  }
});

// POST /api/gmao/equipements
router.post('/equipements', async (req, res) => {
  try {
    const equipement = new Equipement(req.body);
    await equipement.save();
    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'EQUIPEMENT_CREE', equipement });
    res.status(201).json(equipement);
  } catch (erreur) {
    if (erreur.code === 11000) {
      return res.status(400).json({ message: 'Un équipement avec ce code QR existe déjà.' });
    }
    res.status(400).json({ message: 'Erreur lors de la création de l\'équipement.', detail: erreur.message });
  }
});

// PATCH /api/gmao/equipements/:id/telemetrie
router.patch('/equipements/:id/telemetrie', async (req, res) => {
  try {
    const { heuresFonctionnement, statut } = req.body;
    const miseAJour = {};
    if (typeof heuresFonctionnement === 'number') miseAJour.heuresFonctionnement = heuresFonctionnement;
    if (statut) miseAJour.statut = statut;

    const equipement = await Equipement.findByIdAndUpdate(req.params.id, miseAJour, {
      new: true,
      runValidators: true
    });
    if (!equipement) {
      return res.status(404).json({ message: 'Équipement introuvable.' });
    }

    // Génération auto d'un OT préventif si maintenance due et aucun OT préventif déjà ouvert
    const maintenanceDue = equipement.seuilMaintenanceHeures &&
      (equipement.heuresFonctionnement - equipement.derniereMaintenanceHeures) >= equipement.seuilMaintenanceHeures;

    if (maintenanceDue) {
      const otExistant = await OrdreTravail.findOne({
        equipement: equipement._id,
        type: 'preventif',
        statut: { $nin: ['clos'] }
      });
      if (!otExistant) {
        const ot = new OrdreTravail({
          equipement: equipement._id,
          type: 'preventif',
          priorite: 'moyenne',
          statut: 'ouvert',
          symptome: 'Maintenance préventive due (seuil d\'heures atteint)',
          origineIoT: { declencheParPasserelle: true }
        });
        await ot.save();
        const broadcast = getBroadcast(req);
        if (broadcast) broadcast({ type: 'OT_PREVENTIF_GENERE', ordreTravail: ot });
      }
    }

    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'EQUIPEMENT_MISE_A_JOUR', equipement });
    res.json(equipement);
  } catch (erreur) {
    res.status(400).json({ message: 'Erreur lors de la mise à jour télémétrie.', detail: erreur.message });
  }
});

// GET /api/gmao/equipements/:id/historique
router.get('/equipements/:id/historique', async (req, res) => {
  try {
    const { debut, fin } = req.query;

    // Filtrage optionnel par organisation/site de l'utilisateur connecte (non bloquant)
    const filtreOrganisation = {};
    if (req.utilisateur && req.utilisateur.organisationId) {
      filtreOrganisation.organisationId = req.utilisateur.organisationId;
    }
    if (req.utilisateur && req.utilisateur.siteId) {
      filtreOrganisation.siteId = req.utilisateur.siteId;
    }

    const historique = await Equipement.calculerHistorique(req.params.id, {
      debut: debut ? new Date(debut) : undefined,
      fin: fin ? new Date(fin) : undefined,
      organisationId: filtreOrganisation.organisationId || undefined,
      siteId: filtreOrganisation.siteId || undefined
    });

    if (!historique) {
      return res.status(404).json({ message: 'Equipement introuvable.' });
    }

    res.json(historique);
  } catch (erreur) {
    res.status(500).json({
      message: 'Erreur lors du calcul de l\'historique de l\'equipement.',
      detail: erreur.message
    });
  }
});

// ===== PIECES =====

// GET /api/gmao/pieces (tri par désignation, enAlerteStock visible via toJSON)
router.get('/pieces', async (req, res) => {
  try {
    const { categorie } = req.query;
    const filtre = {};
    if (categorie) filtre.categorie = categorie;
    const pieces = await PieceStock.find(filtre).sort({ designation: 1 });
    res.json(pieces);
  } catch (erreur) {
    res.status(500).json({ message: 'Erreur lors de la récupération des pièces.', detail: erreur.message });
  }
});

// POST /api/gmao/pieces
router.post('/pieces', async (req, res) => {
  try {
    const piece = new PieceStock(req.body);
    await piece.save();
    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'PIECE_CREE', piece });
    res.status(201).json(piece);
  } catch (erreur) {
    if (erreur.code === 11000) {
      return res.status(400).json({ message: 'Une pièce avec cette référence existe déjà.' });
    }
    res.status(400).json({ message: 'Erreur lors de la création de la pièce.', detail: erreur.message });
  }
});

// ===== ORDRES DE TRAVAIL =====

// GET /api/gmao/ordres-travail
router.get('/ordres-travail', async (req, res) => {
  try {
    const { equipement, statut, type } = req.query;
    const filtre = {};
    if (equipement) filtre.equipement = equipement;
    if (statut) filtre.statut = statut;
    if (type) filtre.type = type;
    const ordres = await OrdreTravail.find(filtre)
      .populate('equipement', 'codeQR nom atelier statut')
      .populate('piecesUtilisees.piece', 'reference designation coutUnitaireFCFA')
      .sort({ createdAt: -1 });
    res.json(ordres);
  } catch (erreur) {
    res.status(500).json({ message: 'Erreur lors de la récupération des ordres de travail.', detail: erreur.message });
  }
});

// POST /api/gmao/ordres-travail
router.post('/ordres-travail', async (req, res) => {
  try {
    const { equipement, type, clientRequestId, ...reste } = req.body;
    const cleIdempotence = req.headers['idempotency-key'] || clientRequestId;

    // Idempotence : une clé déjà traitée renvoie l'OT existant sans en créer un second
    if (cleIdempotence) {
      const existant = await OrdreTravail.findOne({ clientRequestId: cleIdempotence });
      if (existant) {
        return res.status(200).json({
          message: 'Ordre de travail déjà existant (idempotence).',
          ordreTravail: existant,
          rejoue: true
        });
      }
    }

    const ot = new OrdreTravail({ equipement, type, ...reste, clientRequestId: cleIdempotence });
    await ot.save();

    // Si curatif, passer l'équipement en panne
    if (type === 'curatif') {
      await Equipement.findByIdAndUpdate(equipement, { statut: 'en_panne' });
    }

    const otComplet = await OrdreTravail.findById(ot._id)
      .populate('equipement', 'codeQR nom atelier statut')
      .populate('piecesUtilisees.piece', 'reference designation coutUnitaireFCFA');

    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'OT_CREE', ordreTravail: otComplet });

    res.status(201).json(otComplet);
  } catch (erreur) {
    res.status(400).json({ message: 'Erreur lors de la création de l\'ordre de travail.', detail: erreur.message });
    
  }
});

// POST /api/gmao/ordres-travail/:id/cloturer
router.post('/ordres-travail/:id/cloturer', async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const ot = await OrdreTravail.findById(req.params.id).session(session);
    if (!ot) {
      await session.abortTransaction();
      return res.status(404).json({ message: 'Ordre de travail introuvable.' });
    }

    const cleCloture = req.headers['idempotency-key'] || req.body.clientRequestId;

    // Idempotence de clôture : déjà clôturé avec la même clé → rejeu silencieux
    // (cleCloture doit être définie pour éviter que undefined === undefined ne soit confondu)
    if (cleCloture && ot.statut === 'clos' && ot.idempotencyKeyCloture === cleCloture) {
      await session.abortTransaction();
      const otDejaCloture = await OrdreTravail.findById(ot._id)
        .populate('equipement', 'codeQR nom atelier statut')
        .populate('piecesUtilisees.piece', 'reference designation coutUnitaireFCFA');
      return res.json({
        message: 'Clôture déjà effectuée (idempotence).',
        ordreTravail: otDejaCloture,
        rejoue: true
      });
    }

    if (ot.statut === 'clos') {
      await session.abortTransaction();
      return res.status(400).json({ message: 'Cet ordre de travail est déjà clos.' });
    }

    // Vérifier le stock et décrémenter pour chaque pièce consommée
    for (const utilisation of ot.piecesUtilisees) {
      const piece = await PieceStock.findById(utilisation.piece).session(session);
      if (!piece) {
        await session.abortTransaction();
        return res.status(400).json({ message: `Pièce introuvable : ${utilisation.piece}` });
      }
      if (piece.quantiteStock < utilisation.quantite) {
        await session.abortTransaction();
        return res.status(400).json({
          message: `Stock insuffisant pour ${piece.reference} (disponible: ${piece.quantiteStock}, demandé: ${utilisation.quantite}).`
        });
      }
      piece.quantiteStock -= utilisation.quantite;
      await piece.save({ session });

      // Journaliser le mouvement de stock (sortie liée à l'OT)
      const mouvement = new MouvementStock({
        type: 'sortie_ot',
        piece: utilisation.piece,
        quantite: utilisation.quantite,
        coutUnitaireSnapshotFCFA: utilisation.coutUnitaireSnapshot,
        ordreTravail: ot._id,
        clientRequestId: cleCloture || `cloture-${ot._id}`,
        idempotencyKey: cleCloture || `cloture-${ot._id}-${utilisation.piece}`
      });
      await mouvement.save({ session });
    }

    // Recalculer le coût total et clôturer
    ot.coutTotalPiecesFCFA = ot.piecesUtilisees.reduce(
      (total, p) => total + (p.quantite * p.coutUnitaireSnapshot),
      0
    );
    ot.statut = 'clos';
    ot.dateCloture = new Date();
    // Persister les métadonnées de clôture envoyées par l'interface mobile
    ot.actionsRealisees = req.body.actionsRealisees || ot.actionsRealisees;
    ot.technicien = req.body.technicien || ot.technicien;
    ot.idempotencyKeyCloture = cleCloture;
    await ot.save({ session });

    const equipement = await Equipement.findById(ot.equipement).session(session);
    if (equipement) {
      equipement.statut = 'operationnel';
      if (ot.type === 'preventif') {
        equipement.derniereMaintenanceHeures = equipement.heuresFonctionnement;
      }
      await equipement.save({ session });
    }

    await session.commitTransaction();

    const otCloture = await OrdreTravail.findById(ot._id)
      .populate('equipement', 'codeQR nom atelier statut')
      .populate('piecesUtilisees.piece', 'reference designation coutUnitaireFCFA');

    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'OT_CLOTURE', ordreTravail: otCloture });

    res.json({ message: 'Ordre de travail clôturé avec succès.', ordreTravail: otCloture });
  } catch (erreur) {
    await session.abortTransaction();
    res.status(500).json({ message: 'Erreur lors de la clôture de l\'ordre de travail.', detail: erreur.message });
  } finally {
    session.endSession();
  }
});

// PATCH /api/gmao/ordres-travail/:id/prendre-en-charge
router.patch('/ordres-travail/:id/prendre-en-charge', async (req, res) => {
  try {
    const ot = await OrdreTravail.findById(req.params.id);
    if (!ot) {
      return res.status(404).json({ message: 'Ordre de travail introuvable.' });
    }
    if (ot.statut === 'clos') {
      return res.status(400).json({ message: 'Cet ordre de travail est déjà clos.' });
    }
    if (ot.statut === 'en_cours') {
      return res.status(400).json({ message: 'Cet ordre de travail est déjà en cours.' });
    }

    ot.statut = 'en_cours';
    await ot.save();

    const equipement = await Equipement.findById(ot.equipement);
    if (equipement) {
      equipement.statut = 'en_maintenance';
      await equipement.save();
    }

    const otComplet = await OrdreTravail.findById(ot._id)
      .populate('equipement', 'codeQR nom atelier statut')
      .populate('piecesUtilisees.piece', 'reference designation coutUnitaireFCFA');

    const broadcast = getBroadcast(req);
    if (broadcast) broadcast({ type: 'OT_PRISE_EN_CHARGE', ordreTravail: otComplet });

    res.json({ message: 'Ordre de travail pris en charge.', ordreTravail: otComplet });
  } catch (erreur) {
    res.status(500).json({ message: 'Erreur lors de la prise en charge de l\'ordre de travail.', detail: erreur.message });
  }
});

module.exports = router;
