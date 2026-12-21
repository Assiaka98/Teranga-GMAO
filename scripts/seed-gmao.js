require('dotenv').config();
const mongoose = require('mongoose');
const Equipement = require('../models/Equipement');
const PieceStock = require('../models/PieceStock');
const OrdreTravail = require('../models/OrdreTravail');

const EQUIPEMENTS = [
  {
    codeQR: 'BROY-01',
    nom: 'Broyeur Ligne 1',
    atelier: 'Atelier Production',
    categorie: 'machine',
    statut: 'en_panne',
    criticite: 'critique',
    heuresFonctionnement: 480,
    seuilMaintenanceHeures: 500,
    derniereMaintenanceHeures: 0
  },
  {
    codeQR: 'MOT-CONV-02',
    nom: 'Moteur Convoyeur Ensachage',
    atelier: 'Atelier Conditionnement',
    categorie: 'moteur',
    statut: 'operationnel',
    criticite: 'haute',
    heuresFonctionnement: 1180,
    seuilMaintenanceHeures: 1200,
    derniereMaintenanceHeures: 0
  },
  {
    codeQR: 'CONT-TGBT-03',
    nom: 'Contacteur Triphasé TGBT-B',
    atelier: 'Local Électrique',
    categorie: 'contacteur',
    statut: 'operationnel',
    criticite: 'haute',
    heuresFonctionnement: 390,
    seuilMaintenanceHeures: 400,
    derniereMaintenanceHeures: 0
  },
  {
    codeQR: 'PLC-DOS-01',
    nom: 'Automate Dosage Matières',
    atelier: 'Atelier Formulation',
    categorie: 'automate',
    statut: 'en_maintenance',
    criticite: 'critique',
    heuresFonctionnement: 2400,
    seuilMaintenanceHeures: 2500,
    derniereMaintenanceHeures: 0,
    modbusTag: 'MW100'
  },
  {
    codeQR: 'COUV-IOT-01',
    nom: 'Couveuse Connectée 01',
    atelier: 'Salle Incubation',
    categorie: 'couveuse',
    statut: 'operationnel',
    criticite: 'haute',
    heuresFonctionnement: 504,
    seuilMaintenanceHeures: 504,
    derniereMaintenanceHeures: 0,
    modbusTag: 'ESP32_COUV_01'
  },
  {
    codeQR: 'SERRE-IOT-02',
    nom: 'Serre Pilote Sangué',
    atelier: 'Zone Maraîchage',
    categorie: 'serre_iot',
    statut: 'operationnel',
    criticite: 'moyenne',
    heuresFonctionnement: 710,
    seuilMaintenanceHeures: 720,
    derniereMaintenanceHeures: 0,
    modbusTag: 'ESP32_SERRE_02'
  }
];

const PIECES = [
  {
    reference: 'RLT-6205-2RS',
    designation: 'Roulement étanche 6205-2RS',
    categorie: 'mecanique',
    quantiteStock: 12,
    seuilAlerte: 4,
    coutUnitaireFCFA: 6500,
    emplacement: 'Armoire M1'
  },
  {
    reference: 'CR-SPZ-1250',
    designation: 'Courroie trapézoïdale SPZ1250',
    categorie: 'mecanique',
    quantiteStock: 3,
    seuilAlerte: 5,
    coutUnitaireFCFA: 9500,
    emplacement: 'Rayon C2'
  },
  {
    reference: 'CNT-LC1D25',
    designation: 'Contacteur 25A 230V AC',
    categorie: 'electrique',
    quantiteStock: 6,
    seuilAlerte: 3,
    coutUnitaireFCFA: 28000,
    emplacement: 'Coffret E1'
  },
  {
    reference: 'REL-TH-16A',
    designation: 'Relais thermique 12-18A',
    categorie: 'electrique',
    quantiteStock: 2,
    seuilAlerte: 2,
    coutUnitaireFCFA: 22500,
    emplacement: 'Coffret E2'
  },
  {
    reference: 'CAP-SHT31-MOD',
    designation: 'Sonde SHT31 Temp/Humidité',
    categorie: 'capteur',
    quantiteStock: 4,
    seuilAlerte: 2,
    coutUnitaireFCFA: 14000,
    emplacement: 'Labo IoT'
  },
  {
    reference: 'CAP-DS18B20-IP',
    designation: 'Sonde DS18B20 étanche',
    categorie: 'capteur',
    quantiteStock: 8,
    seuilAlerte: 3,
    coutUnitaireFCFA: 4500,
    emplacement: 'Labo IoT'
  }
];

// Organisation et site par défaut du seed (multi-site, champs optionnels)
const ORGANISATION_ID = new mongoose.Types.ObjectId();
const SITE_ID = new mongoose.Types.ObjectId();

async function run() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) {
    throw new Error('URI MongoDB introuvable dans .env (MONGODB_URI ou MONGO_URI).');
  }

  await mongoose.connect(uri);
  console.log('Connecté à MongoDB pour le seed Teranga-GMAO...');

  const equipementsByCode = {};
  for (const data of EQUIPEMENTS) {
    const eq = await Equipement.findOneAndUpdate(
      { codeQR: data.codeQR },
      { $setOnInsert: { ...data, organisationId: ORGANISATION_ID, siteId: SITE_ID } },
      { upsert: true, new: true, runValidators: true }
    );
    equipementsByCode[data.codeQR] = eq;
  }

  const piecesByRef = {};
  for (const data of PIECES) {
    const piece = await PieceStock.findOneAndUpdate(
      { reference: data.reference },
      { $setOnInsert: { ...data, organisationId: ORGANISATION_ID, siteId: SITE_ID } },
      { upsert: true, new: true, runValidators: true }
    );
    piecesByRef[data.reference] = piece;
  }

  // OT curatif initial sur BROY-01 (idempotent via symptome + statut)
  const broy = equipementsByCode['BROY-01'];
  const roulement = piecesByRef['RLT-6205-2RS'];
  const symptomeSeed = 'Vibration anormale et échauffement palier côté poulie';

  const otExistant = await OrdreTravail.findOne({
    equipement: broy._id,
    type: 'curatif',
    symptome: symptomeSeed,
    statut: { $ne: 'clos' }
  });

  if (!otExistant) {
    const ot = new OrdreTravail({
      equipement: broy._id,
      type: 'curatif',
      priorite: 'critique',
      statut: 'ouvert',
      symptome: symptomeSeed,
      technicien: 'Moussa Diop',
      piecesUtilisees: [
        {
          piece: roulement._id,
          quantite: 1,
          coutUnitaireSnapshot: roulement.coutUnitaireFCFA
        }
      ]
    });
    await ot.save();
    console.log(`OT curatif créé : ${ot.numeroOT}`);
  } else {
    console.log(`OT curatif déjà présent : ${otExistant.numeroOT}`);
  }

  console.log(`Seed terminé : ${Object.keys(equipementsByCode).length} équipements, ${Object.keys(piecesByRef).length} pièces.`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error('Erreur seed :', err.message);
  process.exit(1);
});