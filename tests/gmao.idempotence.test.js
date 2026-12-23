// Tests d'idempotence (clientRequestId / Idempotency-Key) sur création et clôture d'OT
// + vérification de la création de MouvementStock (sortie_ot)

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
  idempotencyKeyCloture: undefined,
  clientRequestId: undefined,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const mockEquipement = (overrides = {}) => ({
  _id: 'eq_1',
  codeQR: 'EQ-TEST',
  statut: 'en_panne',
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

// Mock Query thenable supportant .session() et .populate()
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

const mockFindOne = (model, doc) => {
  const mockQuery = {
    then: (onFulfilled) => onFulfilled(doc),
    exec: jest.fn().mockResolvedValue(doc),
  };
  model.findOne = jest.fn().mockReturnValue(mockQuery);
  return mockQuery;
};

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

  MouvementStock.mockImplementation(() => ({
    save: jest.fn().mockResolvedValue(undefined)
  }));

  // Le pre-save d'OrdreTravail appelle countDocuments pour générer numeroOT
  OrdreTravail.countDocuments = jest.fn().mockResolvedValue(0);

  // findById est appelé après la création (otComplet) et par Equipement.findByIdAndUpdate
  OrdreTravail.findById = jest.fn().mockReturnValue({
    populate: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue({ _id: 'ot_complet', numeroOT: 'OT-2026-0001' }),
    then: (onFulfilled) => onFulfilled({ _id: 'ot_complet', numeroOT: 'OT-2026-0001' })
  });
  Equipement.findByIdAndUpdate = jest.fn().mockResolvedValue(undefined);

  app = express();
  app.set('broadcast', broadcastMock);
  app.use(cors());
  app.use(express.json());
  app.use('/api/gmao', gmaoRoutes);
});

describe('Idempotence — création d\'OT (POST /api/gmao/ordres-travail)', () => {
  test('deux appels avec la même Idempotency-Key ne créent qu\'un seul OT (2e = rejeu)', async () => {
    const otExistant = mockOT({ clientRequestId: 'cle-ide-001', numeroOT: 'OT-2026-0001' });
    // Premier appel : pas d'OT existant avec cette clé
    OrdreTravail.findOne = jest.fn().mockReturnValue({
      then: (onFulfilled) => onFulfilled(null)
    });
    // Deuxième appel : l'OT existe déjà
    let appel = 0;
    OrdreTravail.findOne = jest.fn().mockImplementation(() => {
      appel += 1;
      return {
        then: (onFulfilled) => onFulfilled(appel === 1 ? null : otExistant)
      };
    });

    // On mocke new OrdreTravail pour le premier appel uniquement
    const otNouveau = mockOT({ clientRequestId: 'cle-ide-001' });
    OrdreTravail.mockImplementation(() => otNouveau);

    const res1 = await request(app)
      .post('/api/gmao/ordres-travail')
      .set('Idempotency-Key', 'cle-ide-001')
      .send({ equipement: 'eq_1', type: 'curatif', symptome: 'Test', clientRequestId: 'cle-ide-001' })
      .expect(201);

    expect(res1.body.rejoue).toBeUndefined();
    expect(otNouveau.save).toHaveBeenCalled();

    // Deuxième appel avec la même clé
    const res2 = await request(app)
      .post('/api/gmao/ordres-travail')
      .set('Idempotency-Key', 'cle-ide-001')
      .send({ equipement: 'eq_1', type: 'curatif', symptome: 'Test', clientRequestId: 'cle-ide-001' })
      .expect(200);

    expect(res2.body.rejoue).toBe(true);
    expect(res2.body.message).toContain('déjà existant');
    expect(res2.body.ordreTravail._id).toBe(otExistant._id);
  });

  test('clientRequestId dans le corps fonctionne aussi comme clé d\'idempotence', async () => {
    const otExistant = mockOT({ clientRequestId: 'body-cle-001' });
    OrdreTravail.findOne = jest.fn().mockReturnValue({
      then: (onFulfilled) => onFulfilled(otExistant)
    });

    const res = await request(app)
      .post('/api/gmao/ordres-travail')
      .send({ equipement: 'eq_1', type: 'curatif', symptome: 'Test', clientRequestId: 'body-cle-001' })
      .expect(200);

    expect(res.body.rejoue).toBe(true);
  });
});

describe('Idempotence — clôture d\'OT (POST /api/gmao/ordres-travail/:id/cloturer)', () => {
  test('rejeu idempotent : deuxième clôture avec la même clé ne décrémente pas deux fois, pas de broadcast OT_CLOTURE', async () => {
    const ot = mockOT({ statut: 'clos', idempotencyKeyCloture: 'cle-cloture-001' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .set('Idempotency-Key', 'cle-cloture-001')
      .send({ actionsRealisees: 'Test', technicien: 'Jean' })
      .expect(200);

    expect(res.body.rejoue).toBe(true);
    expect(res.body.message).toContain('déjà effectuée');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    // Pas de broadcast OT_CLOTURE sur un rejeu
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
    // Aucun MouvementStock créé sur rejeu
    expect(MouvementStock).not.toHaveBeenCalled();
  });

  test('clôture effective crée un MouvementStock (sortie_ot) par pièce consommée', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 10 });
    const equipement = mockEquipement({ statut: 'en_panne' });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);
    populateMockFindById(Equipement, equipement);

    await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: 'Remplacement', technicien: 'Jean' })
      .expect(200);

    // Un MouvementStock a été instancié
    expect(MouvementStock).toHaveBeenCalled();
    const mouvementArgs = MouvementStock.mock.calls[0][0];
    expect(mouvementArgs.type).toBe('sortie_ot');
    expect(mouvementArgs.piece).toBe('piece_1');
    expect(mouvementArgs.quantite).toBe(3);
    expect(mouvementArgs.coutUnitaireSnapshotFCFA).toBe(5000);
    expect(mouvementArgs.ordreTravail).toBe('ot_1');

    // Le save du mouvement a été appelé dans la transaction
    const mouvementInstance = MouvementStock.mock.results[0].value;
    expect(mouvementInstance.save).toHaveBeenCalledWith({ session: mockSession });

    // Commit et broadcast OT_CLOTURE effective
    expect(mockSession.commitTransaction).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('stock insuffisant : 400, rollback, aucun MouvementStock créé', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 2 }); // stock 2 < demande 3

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('Stock insuffisant');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(MouvementStock).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('clôture avec clé différente sur OT déjà clos : 400 (pas d idempotence inter-clés)', async () => {
    const ot = mockOT({ statut: 'clos', idempotencyKeyCloture: 'cle-A' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .set('Idempotency-Key', 'cle-B')
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('déjà clos');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
  });
});
