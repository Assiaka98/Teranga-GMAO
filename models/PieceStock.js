const mongoose = require('mongoose');

const pieceStockSchema = new mongoose.Schema({
  reference: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true
  },
  designation: {
    type: String,
    required: true,
    trim: true
  },
  categorie: {
    type: String,
    required: true,
    enum: ['mecanique', 'electrique', 'capteur'],
    trim: true
  },
  quantiteStock: {
    type: Number,
    required: true,
    default: 0,
    min: 0
  },
  seuilAlerte: {
    type: Number,
    default: 5,
    min: 0
  },
  coutUnitaireFCFA: {
    type: Number,
    required: true,
    min: 0
  },
  emplacement: {
    type: String,
    trim: true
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
pieceStockSchema.index({ categorie: 1 });
pieceStockSchema.index({ quantiteStock: 1, seuilAlerte: 1 });
pieceStockSchema.index({ organisationId: 1, siteId: 1 });

// Virtuel active sur toJSON : vrai si stock <= seuil d'alerte
pieceStockSchema.virtual('enAlerteStock').get(function () {
  return this.quantiteStock <= this.seuilAlerte;
});

pieceStockSchema.set('toJSON', { virtuals: true });
pieceStockSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('PieceStock', pieceStockSchema);
