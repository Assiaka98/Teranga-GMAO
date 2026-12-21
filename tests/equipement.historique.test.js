// Tests de GET /api/gmao/equipements/:id/historique (MTTR / TCO en FCFA)
// Strategie : OrdreTravail et MouvementStock sont mockes ; Equipement garde sa
// statique calculerHistorique reelle, seul findById est mocké par test.

jest.mock('../models/OrdreTravail');
jest.mock('../models/MouvementStock');

const mongoose = require('mongoose');
const request = require('supertest');
const express = require('express');
const cors = require('cors');

const Equipement = require('../models/Equipement');
const OrdreTravail = require('../models/OrdreTravail');
const MouvementStock = require('../models/MouvementStock');
const gmaoRoutes = require('../routes/gmao.routes');

jest.setTimeout(10000);

// Objet thenable simulant un Query Mongoose (select/sort/lean puis then/exec)
const mockQueryChain = (doc) => ({
  select: jest.fn().mockReturnThis(),
  sort: jest.fn().mockReturnThis(),
  lean: jest.fn().mockReturnThis(),
  exec: jest.fn().mockResolvedValue(doc),
  then: (onFulfilled) => onFulfilled(doc)
});

let app;

const mockEquipementDoc = {
  _id: new mongoose.Types.ObjectId(),
  codeQR: 'EQ-TEST',
  nom: 'Equipement Test',
  atelier: 'Atelier Production',
  statut: 'operationnel',
  organisationId: new mongoose.Types.ObjectId(),
  siteId: new mongoose.Types.ObjectId()
};

const mockOTs = [
  {
    _id: new mongoose.Types.ObjectId(),
    numeroOT: 'OT-2026-0001',
    type: 'curatif',
    statut: 'clos',
    dateCloture: new Date('2026-12-17T10:00:00Z'),
    createdAt: new Date('2026-12-17T08:00:00Z'),
    coutTotalPiecesFCFA: 15000,
    technicien: 'Jean Dupont',
    symptome: 'Vibration anormale'
  },
  {
    _id: new mongoose.Types.ObjectId(),
    numeroOT: 'OT-2026-0002',
    type: 'preventif',
    statut: 'clos',
    dateCloture: new Date('2026-12-18T10:00:00Z'),
    createdAt: new Date('2026-12-18T08:00:00Z'),
    coutTotalPiecesFCFA: 5000,
    technicien: 'Marie Curie',
    symptome: 'Maintenance periodique'
  },
  {
    _id: new mongoose.Types.ObjectId(),
    numeroOT: 'OT-2026-0003',
    type: 'curatif',
    statut: 'ouvert',
    dateCloture: null,
    createdAt: new Date('2026-12-19T08:00:00Z'),
    coutTotalPiecesFCFA: 0,
    technicien: undefined,
    symptome: 'Ouvert en cours'
  }
];

const mockMouvements = [
  {
    _id: new mongoose.Types.ObjectId(),
    type: 'entree',
    piece: new mongoose.Types.ObjectId(),
    quantite: 2,
    coutUnitaireSnapshotFCFA: 10000,
    createdAt: new Date('2026-12-16T09:00:00Z')
  }
];

beforeEach(() => {
  jest.clearAllMocks();

  app = express();
  app.use(cors());
  app.use(express.json());
  app.use('/api/gmao', gmaoRoutes);
});

describe('GET /api/gmao/equipements/:id/historique', () => {
  test('retourne 200 avec MTTR et TCO calcules', async () => {
    Equipement.findById = jest.fn().mockReturnValue(mockQueryChain(mockEquipementDoc));
    OrdreTravail.find = jest.fn().mockReturnValue(mockQueryChain(mockOTs));
    MouvementStock.find = jest.fn().mockReturnValue(mockQueryChain(mockMouvements));

    const res = await request(app)
      .get(`/api/gmao/equipements/${mockEquipementDoc._id}/historique`)
      .expect(200);

    expect(res.body.equipement.codeQR).toBe('EQ-TEST');
    expect(res.body.equipement.nom).toBe('Equipement Test');

    // MTTR : un seul OT curatif clos, duree 2h
    expect(res.body.indicateurs.nbInterventions).toBe(3);
    expect(res.body.indicateurs.nbOTClotures).toBe(2);
    expect(res.body.indicateurs.mttrHeures).toBe(2);
    expect(res.body.indicateurs.mttrJours).toBe(0.08); // arrondi a 2 decimaux dans la statique

    // TCO : 15000 + 5000 (OT clos) + 2 * 10000 (mouvement entree) = 40000
    expect(res.body.indicateurs.tcoFCFA).toBe(40000);

    // Ordres et mouvements presentes
    expect(res.body.ordresTravail).toHaveLength(3);
    expect(res.body.mouvementsStock).toHaveLength(1);
    expect(res.body.derniereIntervention).toBeDefined();
  });

  test('404 quand l equipement est introuvable', async () => {
    Equipement.findById = jest.fn().mockReturnValue(mockQueryChain(null));
    OrdreTravail.find = jest.fn().mockReturnValue(mockQueryChain([]));
    MouvementStock.find = jest.fn().mockReturnValue(mockQueryChain([]));

    await request(app)
      .get(`/api/gmao/equipements/${new mongoose.Types.ObjectId()}/historique`)
      .expect(404);
  });

  test('mttrHeures et mttrJours sont null quand aucun OT curatif clos', async () => {
    const otSansCuratifClos = [
      {
        _id: new mongoose.Types.ObjectId(),
        numeroOT: 'OT-2026-0004',
        type: 'preventif',
        statut: 'clos',
        dateCloture: new Date('2026-12-18T10:00:00Z'),
        createdAt: new Date('2026-12-18T08:00:00Z'),
        coutTotalPiecesFCFA: 3000,
        technicien: 'Marie',
        symptome: 'Preventif'
      }
    ];

    Equipement.findById = jest.fn().mockReturnValue(mockQueryChain(mockEquipementDoc));
    OrdreTravail.find = jest.fn().mockReturnValue(mockQueryChain(otSansCuratifClos));
    MouvementStock.find = jest.fn().mockReturnValue(mockQueryChain([]));

    const res = await request(app)
      .get(`/api/gmao/equipements/${mockEquipementDoc._id}/historique`)
      .expect(200);

    expect(res.body.indicateurs.mttrHeures).toBeNull();
    expect(res.body.indicateurs.mttrJours).toBeNull();
    expect(res.body.indicateurs.tcoFCFA).toBe(3000);
  });

  test('filtre par periode : passe debut/fin aux modeles', async () => {
    Equipement.findById = jest.fn().mockReturnValue(mockQueryChain(mockEquipementDoc));
    OrdreTravail.find = jest.fn().mockReturnValue(mockQueryChain([]));
    MouvementStock.find = jest.fn().mockReturnValue(mockQueryChain([]));

    const debut = '2026-12-01T00:00:00Z';
    const fin = '2026-12-31T23:59:59Z';

    await request(app)
      .get(
        `/api/gmao/equipements/${mockEquipementDoc._id}/historique?debut=${debut}&fin=${fin}`
      )
      .expect(200);

    expect(OrdreTravail.find).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: expect.objectContaining({
          $gte: expect.any(Date),
          $lte: expect.any(Date)
        })
      })
    );
    expect(MouvementStock.find).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: expect.objectContaining({
          $gte: expect.any(Date),
          $lte: expect.any(Date)
        })
      })
    );
  });
});
