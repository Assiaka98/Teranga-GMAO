// Tests unitaires de la route POST /api/gmao/ordres-travail/:id/cloturer
// Modeles mockes (pas de base de donnees requise)

jest.mock('../models/OrdreTravail');
jest.mock('../models/PieceStock');
jest.mock('../models/Equipement');
jest.mock('../models/MouvementStock');

const mongoose = require('mongoose');
const request = require('supertest');
const express = require('express');
const cors = require('cors');

const OrdreTravail = require('../models/OrdreTravail');
const PieceStock = require('../models/PieceStock');
const Equipement = require('../models/Equipement');
const MouvementStock = require('../models/MouvementStock');
const gmaoRoutes = require('../routes/gmao.routes');

jest.setTimeout(10000);

let app;
let broadcastMock;
let mockSession;

const mockPiece = (overrides = {}) => ({
  _id: 'piece_1',
  reference: 'PIECE-001',
  designation: 'Roulement',
  quantiteStock: 10,
  seuilAlerte: 5,
  coutUnitaireFCFA: 5000,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const mockOT = (overrides = {}) => ({
  _id: 'ot_1',
  numeroOT: 'OT-2026-0001',
  equipement: 'eq_1',
  type: 'curatif',
  statut: 'en_cours',
  piecesUtilisees: [
    { piece: 'piece_1', quantite: 3, coutUnitaireSnapshot: 5000 },
  ],
  coutTotalPiecesFCFA: 0,
  actionsRealisees: undefined,
  technicien: undefined,
  dateCloture: undefined,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const mockEquipement = (overrides = {}) => ({
  _id: 'eq_1',
  codeQR: 'EQ-TEST',
  statut: 'en_panne',
  type: 'curatif',
  heuresFonctionnement: 1000,
  derniereMaintenanceHeures: 0,
  seuilMaintenanceHeures: 500,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const buildMockSession = () => ({
  startTransaction: jest.fn(),
  abortTransaction: jest.fn(),
  commitTransaction: jest.fn().mockResolvedValue(undefined),
  endSession: jest.fn(),
});

beforeEach(() => {
  jest.clearAllMocks();

  mockSession = buildMockSession();
  mongoose.startSession = jest.fn().mockResolvedValue(mockSession);

  broadcastMock = jest.fn();

  // Mock du guard peutPasserEn (le modèle Equipement est automocké)
  Equipement.STATUTS_EQUIPEMENT = ['operationnel', 'en_panne', 'en_maintenance', 'arret'];
  Equipement.peutPasserEn = jest.fn((statutActuel, nouveauStatut, contexte) => {
    const legitimes = {
      ot_creation_curatif: { operationnel: ['en_panne'] },
      ot_prise_en_charge: { en_panne: ['en_maintenance'] },
      ot_cloture: { en_maintenance: ['operationnel'], en_panne: ['operationnel'] },
    };
    if (contexte && legitimes[contexte]?.[statutActuel]?.includes(nouveauStatut)) {
      return { autorise: true };
    }
    const interdites = {
      operationnel: ['en_panne', 'en_maintenance'],
      en_panne: ['en_maintenance', 'operationnel', 'arret'],
      en_maintenance: ['en_panne', 'operationnel', 'arret'],
      arret: ['en_panne', 'en_maintenance'],
    };
    if (interdites[statutActuel]?.includes(nouveauStatut)) {
      return { autorise: false, motif: 'Transition interdite' };
    }
    return { autorise: true };
  });
  Equipement.verrouillerChangementStatut = Equipement.peutPasserEn;

  // Mock du constructeur MouvementStock : new MouvementStock({...}).save({ session })
  MouvementStock.mockImplementation(() => ({
    save: jest.fn().mockResolvedValue(undefined)
  }));

  app = express();
  app.set('broadcast', broadcastMock);
  app.use(cors());
  app.use(express.json());
  app.use('/api/gmao', gmaoRoutes);
});

// Mock Query qui supporte .session() (dans la transaction) et .populate() (apres commit)
// Mock Query Mongoose : supporte .session() (dans la transaction) et .populate() (apres commit).
// L'objet est thenable pour que `await query` fonctionne.
const populateMockFindById = (model, doc) => {
  const sessionMock = jest.fn().mockResolvedValue(doc);
  const mockQuery = {
    session: sessionMock,
    populate: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(doc),
    then: (onFulfilled) => onFulfilled(doc),
  };
  model.findById = jest.fn().mockReturnValue(mockQuery);
  return { sessionMock, mockQuery };
};

describe('POST /api/gmao/ordres-travail/:id/cloturer', () => {
  test('cloture avec succes : decrement stock, calcule cout FCFA, equipement operationnel, broadcast OT_CLOTURE, persist actionsRealisees/technicien', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 10 });
    const equipement = mockEquipement({ statut: 'en_panne' });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);
    populateMockFindById(Equipement, equipement);
    // L'objet ot est modifie directement par la route (meme reference), donc le findById post-commit
    // renverra le meme objet avec statut='clos' et coutTotalPiecesFCFA mis a jour.

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: 'Remplacement roulement', technicien: 'Jean Dupont' })
      .expect(200);

    expect(res.body.message).toContain('clôturé');
    expect(res.body.ordreTravail.statut).toBe('clos');
    expect(res.body.ordreTravail.dateCloture).toBeDefined();
    expect(res.body.ordreTravail.coutTotalPiecesFCFA).toBe(15000); // 3 * 5000
    expect(res.body.ordreTravail.actionsRealisees).toBe('Remplacement roulement');
    expect(res.body.ordreTravail.technicien).toBe('Jean Dupont');

    // Stock decremente
    expect(piece.quantiteStock).toBe(7);
    expect(piece.save).toHaveBeenCalledWith({ session: mockSession });

    // Equipement passe en operationnel
    expect(equipement.statut).toBe('operationnel');
    expect(equipement.save).toHaveBeenCalledWith({ session: mockSession });

    // Commit et broadcast
    expect(mockSession.commitTransaction).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith({
      type: 'OT_CLOTURE',
      ordreTravail: expect.objectContaining({ statut: 'clos' }),
    });
  });

  test('stock insuffisant : 400, rollback complet (stock inchangé, OT non clos, pas de broadcast)', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 2 }); // stock 2, demande 3
    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('Stock insuffisant');

    // Rollback : pas de save, pas de commit, pas de broadcast
    expect(piece.save).not.toHaveBeenCalled();
    expect(ot.save).not.toHaveBeenCalled();
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('OT deja clos : 400', async () => {
    const ot = mockOT({ statut: 'clos' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('déjà clos');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
  });

  test('OT introuvable : 404', async () => {
    OrdreTravail.findById = jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(null),
    });

    const res = await request(app)
      .post('/api/gmao/ordres-travail/invalid_id/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(404);

    expect(res.body.message).toContain('introuvable');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
  });

  test('piece de l OT introuvable : 400, rollback', async () => {
    const ot = mockOT();
    populateMockFindById(OrdreTravail, ot);
    // findById sur PieceStock retourne null
    PieceStock.findById = jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(null),
    });

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('introuvable');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('OT preventif : equipement reste operationnel, derniereMaintenanceHeures mise a jour', async () => {
    const ot = mockOT({ type: 'preventif' });
    const piece = mockPiece({ quantiteStock: 10 });
    const equipement = mockEquipement({
      statut: 'en_maintenance',
      heuresFonctionnement: 1000,
      derniereMaintenanceHeures: 0,
      seuilMaintenanceHeures: 500,
    });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);
    populateMockFindById(Equipement, equipement);
    // L'objet ot est modifie directement par la route (meme reference).

    await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: 'Maintenance', technicien: 'Jean' })
      .expect(200);

    expect(equipement.statut).toBe('operationnel');
    expect(equipement.derniereMaintenanceHeures).toBe(1000);
    expect(equipement.save).toHaveBeenCalledWith({ session: mockSession });
  });

  test('erreur inattendue : 500, abortTransaction et endSession appeles', async () => {
    const ot = mockOT();
    // save de l'OT renvoie une erreur
    ot.save = jest.fn().mockRejectedValue(new Error('DB error'));
    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, mockPiece({ quantiteStock: 10 }));

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(500);

    expect(res.body.message).toContain('Erreur lors de la clôture');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.endSession).toHaveBeenCalled();
  });
});
