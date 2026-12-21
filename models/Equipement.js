const mongoose = require('mongoose');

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

equipementSchema.set('toJSON', { virtuals: true });
equipementSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Equipement', equipementSchema);
