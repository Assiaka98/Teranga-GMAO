const mongoose = require('mongoose');

const mouvementStockSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    enum: ['entree', 'sortie_ot', 'ajustement_inventaire', 'transfert'],
    trim: true
  },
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
  coutUnitaireSnapshotFCFA: {
    type: Number,
    required: true,
    min: 0
  },
  ordreTravail: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'OrdreTravail',
    index: true
  },
  clientRequestId: {
    type: String,
    trim: true,
    index: true
  },
  idempotencyKey: {
    type: String,
    trim: true,
    sparse: true,
    unique: true,
    index: true
  },
  auteur: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Utilisateur',
    index: true
  }
}, {
  timestamps: true // createdAt, updatedAt
});

// Index de performance pour consultation historique par pièce
mouvementStockSchema.index({ piece: 1, createdAt: -1 });
mouvementStockSchema.index({ ordreTravail: 1, type: 1 });

module.exports = mongoose.model('MouvementStock', mouvementStockSchema);
