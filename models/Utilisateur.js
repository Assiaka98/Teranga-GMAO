const mongoose = require('mongoose');

const utilisateurSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  motDePasse: {
    type: String,
    required: true,
    trim: true
  },
  nom: {
    type: String,
    trim: true
  },
  role: {
    type: String,
    required: true,
    enum: ['admin', 'technicien', 'lecteur'],
    default: 'technicien',
    trim: true
  },
  organisationId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true
  },
  siteId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true
  },
  actif: {
    type: Boolean,
    default: true
  }
}, {
  timestamps: true
});

utilisateurSchema.index({ email: 1 }, { unique: true });
utilisateurSchema.index({ organisationId: 1, siteId: 1 });

module.exports = mongoose.model('Utilisateur', utilisateurSchema);
