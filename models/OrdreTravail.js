const mongoose = require('mongoose');

const ordreTravailSchema = new mongoose.Schema({
  numeroOT: {
    type: String,
    unique: true,
    trim: true
  },
  equipement: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Equipement',
    required: true
  },
  type: {
    type: String,
    required: true,
    enum: ['curatif', 'preventif', 'conditionnel_iot'],
    trim: true
  },
  priorite: {
    type: String,
    enum: ['basse', 'moyenne', 'haute', 'critique'],
    default: 'moyenne',
    trim: true
  },
  statut: {
    type: String,
    required: true,
    enum: ['ouvert', 'en_cours', 'clos'],
    default: 'ouvert',
    trim: true
  },
  symptome: {
    type: String,
    trim: true
  },
  actionsRealisees: {
    type: String,
    trim: true
  },
  technicien: {
    type: String,
    trim: true
  },
  origineIoT: {
    declencheParPasserelle: {
      type: Boolean,
      default: false
    },
    valeurMesuree: mongoose.Schema.Types.Mixed
  },
  piecesUtilisees: [{
    piece: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PieceStock',
      required: true
    },
    quantite: {
      type: Number,
      required: true,
      min: 1
    },
    coutUnitaireSnapshot: {
      type: Number,
      required: true,
      min: 0
      // FCFA, fige au moment de l'intervention
    }
  }],
  coutTotalPiecesFCFA: {
    type: Number,
    default: 0,
    min: 0
  },
  diagnosticIA: {
    type: String,
    trim: true
  },
  dateCloture: {
    type: Date
  },
  clientRequestId: {
    type: String,
    trim: true,
    sparse: true,
    unique: true,
    index: true
  },
  idempotencyKeyCloture: {
    type: String,
    trim: true,
    sparse: true,
    index: true
  },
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

// Index
ordreTravailSchema.index({ equipement: 1, statut: 1 });
ordreTravailSchema.index({ type: 1 });
ordreTravailSchema.index({ createdAt: -1 });
// clientRequestId est déjà indexé via la définition du champ (index: true, sparse: true, unique: true)
ordreTravailSchema.index({ organisationId: 1, siteId: 1 });

// Hook pre-save : genere le numero OT au format OT-YYYY-XXXX et recalcule le cout total
ordreTravailSchema.pre('save', async function () {
  // Recalcul du cout total a chaque sauvegarde si des pieces sont renseignees
  if (this.piecesUtilisees && this.piecesUtilisees.length > 0) {
    this.coutTotalPiecesFCFA = this.piecesUtilisees.reduce(
      (total, p) => total + (p.quantite * p.coutUnitaireSnapshot),
      0
    );
  }

  // Generation du numero OT uniquement s'il n'existe pas encore
  if (this.numeroOT) return;

  const annee = new Date().getFullYear();
  const OrdreTravail = mongoose.model('OrdreTravail');

  const count = await OrdreTravail.countDocuments({
    numeroOT: new RegExp(`^OT-${annee}-`)
  });

  const sequence = String(count + 1).padStart(4, '0');
  this.numeroOT = `OT-${annee}-${sequence}`;
});

module.exports = mongoose.model('OrdreTravail', ordreTravailSchema);
