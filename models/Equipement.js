const mongoose = require('mongoose');
const OrdreTravail = require('./OrdreTravail');
const MouvementStock = require('./MouvementStock');

const equipementSchema = new mongoose.Schema({
  codeQR: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true
  },
  nom: {
    type: String,
    required: true,
    trim: true
  },
  atelier: {
    type: String,
    required: true,
    trim: true
  },
  categorie: {
    type: String,
    required: true,
    enum: ['machine', 'moteur', 'contacteur', 'automate', 'serre_iot', 'couveuse'],
    trim: true
  },
  statut: {
    type: String,
    required: true,
    enum: ['operationnel', 'en_panne', 'en_maintenance', 'arret'],
    default: 'operationnel',
    trim: true
  },
  criticite: {
    type: String,
    enum: ['basse', 'moyenne', 'haute', 'critique'],
    default: 'moyenne',
    trim: true
  },
  heuresFonctionnement: {
    type: Number,
    default: 0,
    min: 0
  },
  seuilMaintenanceHeures: {
    type: Number,
    min: 0
  },
  derniereMaintenanceHeures: {
    type: Number,
    default: 0,
    min: 0
  },
  modbusTag: {
    type: String,
    trim: true
    // optionnel : liaison passerelle / ESP32 / Modbus
  },
  piecesCompatibles: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PieceStock'
  }],
  organisationId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true
  },
  siteId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true
  }
}, {
  timestamps: true
});

// Index pour performances
equipementSchema.index({ atelier: 1, statut: 1 });
equipementSchema.index({ categorie: 1 });
equipementSchema.index({ organisationId: 1, siteId: 1 });

// Virtuel : indique si une maintenance preventive est due
equipementSchema.virtual('necessiteMaintenance').get(function () {
  if (!this.seuilMaintenanceHeures) return false;
  return (this.heuresFonctionnement - this.derniereMaintenanceHeures) >= this.seuilMaintenanceHeures;
});

// Statique : calcule l'historique d'un equipement sur une periode donnee
// (MTTR des OT curatifs clos, TCO en FCFA des OT closes + mouvements entree de pieces)
equipementSchema.statics.calculerHistorique = async function (
  equipementId,
  { debut, fin, organisationId, siteId } = {}
) {
  const equipement = await this.findById(equipementId).select(
    'codeQR nom atelier statut organisationId siteId'
  );
  if (!equipement) return null;

  // Filtres sur les OT de cet equipement
  const filtreOT = { equipement: equipementId };
  if (debut || fin) {
    filtreOT.createdAt = {};
    if (debut) filtreOT.createdAt.$gte = debut;
    if (fin) filtreOT.createdAt.$lte = fin;
  }
  if (organisationId) filtreOT.organisationId = organisationId;
  if (siteId) filtreOT.siteId = siteId;

  const ordres = await OrdreTravail.find(filtreOT)
    .select(
      'numeroOT type statut dateCloture createdAt coutTotalPiecesFCFA technicien symptome'
    )
    .sort({ createdAt: -1 })
    .lean();

  // MTTR : moyenne sur les OT curatifs clos de la periode
  const otCuratifsClos = ordres.filter(
    (o) => o.type === 'curatif' && o.statut === 'clos' && o.dateCloture && o.createdAt
  );
  let mttrHeures = null;
  let mttrJours = null;
  if (otCuratifsClos.length > 0) {
    const totalMs = otCuratifsClos.reduce(
      (acc, o) =>
        acc + new Date(o.dateCloture).getTime() - new Date(o.createdAt).getTime(),
      0
    );
    mttrHeures = totalMs / otCuratifsClos.length / 1000 / 3600;
    mttrJours = mttrHeures / 24;
  }

  // TCO : cout des pieces des OT clos + cout des mouvements entree de pieces
  const tcoOTs = ordres
    .filter((o) => o.statut === 'clos')
    .reduce((acc, o) => acc + (o.coutTotalPiecesFCFA || 0), 0);

  const filtreMvt = {
    ordreTravail: { $in: ordres.map((o) => o._id) },
    type: 'entree'
  };
  if (debut || fin) {
    filtreMvt.createdAt = {};
    if (debut) filtreMvt.createdAt.$gte = debut;
    if (fin) filtreMvt.createdAt.$lte = fin;
  }
  if (organisationId) filtreMvt.organisationId = organisationId;
  if (siteId) filtreMvt.siteId = siteId;

  const mouvements = await MouvementStock.find(filtreMvt)
    .select('type piece quantite coutUnitaireSnapshotFCFA createdAt')
    .lean();

  const tcoMouvements = mouvements.reduce(
    (acc, m) => acc + (m.quantite || 0) * (m.coutUnitaireSnapshotFCFA || 0),
    0
  );

  const tcoFCFA = tcoOTs + tcoMouvements;

  const derniereIntervention =
    ordres.length > 0
      ? new Date(
          Math.max(...ordres.map((o) => new Date(o.createdAt || 0).getTime()))
        )
      : null;

  return {
    equipement: {
      _id: equipement._id,
      codeQR: equipement.codeQR,
      nom: equipement.nom,
      atelier: equipement.atelier,
      statut: equipement.statut,
      organisationId: equipement.organisationId,
      siteId: equipement.siteId
    },
    periode: { debut: debut || null, fin: fin || null },
    indicateurs: {
      nbInterventions: ordres.length,
      nbOTClotures: ordres.filter((o) => o.statut === 'clos').length,
      mttrHeures: mttrHeures !== null ? Number(mttrHeures.toFixed(2)) : null,
      mttrJours: mttrJours !== null ? Number(mttrJours.toFixed(2)) : null,
      tcoFCFA: Number(tcoFCFA.toFixed(2))
    },
    ordresTravail: ordres.map((o) => ({
      numeroOT: o.numeroOT,
      type: o.type,
      statut: o.statut,
      dateCloture: o.dateCloture,
      createdAt: o.createdAt,
      coutTotalPiecesFCFA: o.coutTotalPiecesFCFA,
      technicien: o.technicien,
      symptome: o.symptome
    })),
    mouvementsStock: mouvements.map((m) => ({
      type: m.type,
      piece: m.piece,
      quantite: m.quantite,
      coutUnitaireSnapshotFCFA: m.coutUnitaireSnapshotFCFA,
      createdAt: m.createdAt
    })),
    derniereIntervention
  };
};

equipementSchema.set('toJSON', { virtuals: true });
equipementSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Equipement', equipementSchema);
