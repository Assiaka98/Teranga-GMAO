// Machine à États GMAO — couverture des transitions d'équipement et du cycle de vie OT.
// Contexte TDD : les routes/guards de machine à états (PATCH /equipements/:id/statut,
// garde de transition, etc.) n'existent pas encore. Ces tests sont donc attendus ROUGES
// pour les scénarios non encore implémentés, et VERTS pour ce qui est déjà construit.
//
// Aucune base de données réelle n'est requise : les modèles sont mockés (même patron
// que tests/gmao.cloturer.test.js et tests/gmao.idempotence.test.js).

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
  _id: new mongoose.Types.ObjectId(),
  reference: 'PIECE-001',
  designation: 'Roulement',
  quantiteStock: 10,
  seuilAlerte: 5,
  coutUnitaireFCFA: 5000,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const mockOT = (overrides = {}) => ({
  _id: new mongoose.Types.ObjectId(),
  numeroOT: 'OT-2026-0001',
  equipement: new mongoose.Types.ObjectId(),
  type: 'curatif',
  statut: 'en_cours',
  piecesUtilisees: [
    { piece: new mongoose.Types.ObjectId(), quantite: 3, coutUnitaireSnapshot: 5000 },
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
  _id: new mongoose.Types.ObjectId(),
  codeQR: 'EQ-TEST',
  nom: 'Equipement Test',
  statut: 'operationnel',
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

// Mock Query thenable supportant .session() (transaction) et .populate() (après commit)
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

const otCompletMock = {
  _id: 'ot_complet',
  numeroOT: 'OT-2026-0001',
  statut: 'clos',
  equipement: { statut: 'operationnel' },
};

beforeEach(() => {
  jest.clearAllMocks();

  mockSession = buildMockSession();
  mongoose.startSession = jest.fn().mockResolvedValue(mockSession);

  broadcastMock = jest.fn();

  MouvementStock.mockImplementation(() => ({
    save: jest.fn().mockResolvedValue(undefined)
  }));

  OrdreTravail.countDocuments = jest.fn().mockResolvedValue(0);

  OrdreTravail.findById = jest.fn().mockReturnValue({
    populate: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(otCompletMock),
    then: (onFulfilled) => onFulfilled(otCompletMock)
  });
  Equipement.findByIdAndUpdate = jest.fn().mockResolvedValue(undefined);

  // Rattacher le vrai guard de transition au modèle mocké (simule le comportement réel)
  // Le modèle Equipement est automocké par jest.mock, donc on attache peutPasserEn manuellement.
  Equipement.STATUTS_EQUIPEMENT = ['operationnel', 'en_panne', 'en_maintenance', 'arret'];
  Equipement.peutPasserEn = jest.fn((statutActuel, nouveauStatut, contexte) => {
    // Contexte métier légitime (exceptions à la règle par défaut)
    const legitimes = {
      ot_creation_curatif: { operationnel: ['en_panne'] },
      ot_prise_en_charge: { en_panne: ['en_maintenance'] },
      ot_cloture: { en_maintenance: ['operationnel'], en_panne: ['operationnel'] },
    };
    if (contexte && legitimes[contexte]?.[statutActuel]?.includes(nouveauStatut)) {
      return { autorise: true };
    }
    // Règles par défaut (sans contexte, appel depuis /statut ou /telemetrie)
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

  app = express();
  app.set('broadcast', broadcastMock);
  app.use(cors());
  app.use(express.json());
  app.use('/api/gmao', gmaoRoutes);
});

// ============================================================
// A. Transitions autorisées (machine à états)
// ============================================================

describe('Machine à États — transitions autorisées', () => {
  test('A1: POST curatif sur équipement operationnel → 201, équipement passé en en_panne, broadcast OT_CREE + EQUIPEMENT_MISE_A_JOUR', async () => {
    const otNouveau = mockOT({
      _id: 'ot_new',
      clientRequestId: 'cle-cur-001',
      statut: 'ouvert'
    });
    // Aucune idempotence : pas d'OT existant pour cette clé
    mockFindOne(OrdreTravail, null);
    OrdreTravail.mockImplementation(() => otNouveau);
    OrdreTravail.findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(otNouveau),
      then: (onFulfilled) => onFulfilled(otNouveau)
    });

    // Mock pour l'équipement (findById + save)
    const equipement = mockEquipement({ statut: 'operationnel' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .post('/api/gmao/ordres-travail')
      .set('Idempotency-Key', 'cle-cur-001')
      .send({
        equipement: 'eq_1',
        type: 'curatif',
        symptome: 'Moteur en panne',
        clientRequestId: 'cle-cur-001'
      })
      .expect(201);

    expect(res.body.rejoue).toBeUndefined();
    expect(otNouveau.save).toHaveBeenCalled();
    // L'équipement doit être passé en en_panne via findById + save (pas findByIdAndUpdate)
    expect(Equipement.findById).toHaveBeenCalledWith('eq_1');
    expect(equipement.save).toHaveBeenCalled();
    expect(equipement.statut).toBe('en_panne');
    // Broadcast OT_CREE + EQUIPEMENT_MISE_A_JOUR
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CREE' })
    );
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'EQUIPEMENT_MISE_A_JOUR' })
    );
  });

  test('A2: PATCH prendre-en-charge sur OT ouvert (équipement en_panne) → 200, équipement en_maintenance, broadcast OT_PRISE_EN_CHARGE', async () => {
    const ot = mockOT({ statut: 'ouvert' });
    const equipement = mockEquipement({ statut: 'en_panne' });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(Equipement, equipement);
    // Re-fetch post-sauvegarde
    OrdreTravail.findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(ot),
      then: (onFulfilled) => onFulfilled(ot)
    });

    const res = await request(app)
      .patch(`/api/gmao/ordres-travail/${ot._id}/prendre-en-charge`)
      .expect(200);

    expect(res.body.message).toContain('pris en charge');
    expect(ot.statut).toBe('en_cours');
    expect(equipement.statut).toBe('en_maintenance');
    expect(ot.save).toHaveBeenCalled();
    expect(equipement.save).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_PRISE_EN_CHARGE' })
    );
  });

  test('A3: POST clôturer OT preventif → 200, derniereMaintenanceHeures mise à jour, équipement operationnel', async () => {
    const ot = mockOT({ type: 'preventif' });
    const piece = mockPiece({ quantiteStock: 10 });
    const equipement = mockEquipement({
      statut: 'en_maintenance',
      heuresFonctionnement: 1000,
      derniereMaintenanceHeures: 0,
      seuilMaintenanceHeures: 500
    });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);
    populateMockFindById(Equipement, equipement);

    await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .send({ actionsRealisees: 'Maintenance periodique', technicien: 'Jean' })
      .expect(200);

    expect(equipement.statut).toBe('operationnel');
    expect(equipement.derniereMaintenanceHeures).toBe(1000);
    expect(equipement.save).toHaveBeenCalledWith({ session: mockSession });
    expect(mockSession.commitTransaction).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('A4: PATCH /equipements/:id/statut { statut: "arret" } sur équipement operationnel → 200', async () => {
    const equipement = mockEquipement({ statut: 'operationnel' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/statut')
      .send({ statut: 'arret' })
      .expect(200);

    expect(res.body.statut).toBe('arret');
  });

  test('A5: PATCH /equipements/:id/statut { statut: "operationnel" } sur équipement arret sans OT bloquant → 200', async () => {
    const equipement = mockEquipement({ statut: 'arret' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/statut')
      .send({ statut: 'operationnel' })
      .expect(200);

    expect(res.body.statut).toBe('operationnel');
  });
});

// ============================================================
// B. Refus 409 / 400 (gardes de transition)
// ============================================================

describe('Machine à États — refus 409 / 400', () => {
  test('B1: en_maintenance → en_panne interdit via PATCH /equipements/:id/statut → 409', async () => {
    const equipement = mockEquipement({ statut: 'en_maintenance' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/statut')
      .send({ statut: 'en_panne' })
      .expect(409);

    expect(res.body.message).toMatch(/interdit|non autoris|transition/);
  });

  test('B2: en_panne → operationnel direct interdit via PATCH /equipements/:id/statut → 409', async () => {
    const equipement = mockEquipement({ statut: 'en_panne' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/statut')
      .send({ statut: 'operationnel' })
      .expect(409);

    expect(res.body.message).toMatch(/interdit|non autoris|transition/);
  });

  test('B3: arret → operationnel refusé (409) si un OT curatif ouvert/en_cours reste bloquant', async () => {
    const equipement = mockEquipement({ statut: 'arret' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);
    // Un OT curatif ouvert/en_cours bloque le passage arret → operationnel
    OrdreTravail.findOne = jest.fn().mockReturnValue({
      then: (onFulfilled) => onFulfilled(mockOT({ statut: 'en_cours', type: 'curatif' }))
    });

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/statut')
      .send({ statut: 'operationnel' })
      .expect(409);

    expect(res.body.message).toMatch(/OT|ordre de travail|bloquant|ouvert|en_cours/);
  });

  test('B4: OT déjà clos → 400 à la clôture', async () => {
    const ot = mockOT({ statut: 'clos' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('déjà clos');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
  });

  test('B5: stock insuffisant à la clôture → 400 + rollback (stock inchangé, pas de MouvementStock, pas de broadcast)', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 2 }); // stock 2 < demande 3

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);

    const res = await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    expect(res.body.message).toContain('Stock insuffisant');
    expect(piece.save).not.toHaveBeenCalled();
    expect(ot.save).not.toHaveBeenCalled();
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(MouvementStock).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });

  test('B6: contournement du statut via PATCH /equipements/:id/telemetrie avec statut interdit → 409 (garde active)', async () => {
    // Un équipement operationnel ne doit pas pouvoir passer directement en en_panne
    // par la télémétrie (contournement du guard de création d'OT curatif).
    const equipement = mockEquipement({ statut: 'operationnel' });
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/equipements/eq_1/telemetrie')
      .send({ statut: 'en_panne' })
      .expect(409);

    expect(res.body.message).toMatch(/interdit|transition|statut/);
  });
});

// ============================================================
// C. Double clôture idempotente
// ============================================================

describe('Machine à États — double clôture idempotente', () => {
  test('C: même Idempotency-Key sur clôture déjà effectuée → 200 + rejoue: true, pas de nouveau MouvementStock, pas de broadcast OT_CLOTURE', async () => {
    const ot = mockOT({ statut: 'clos', idempotencyKeyCloture: 'cle-cloture-001' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .set('Idempotency-Key', 'cle-cloture-001')
      .send({ actionsRealisees: 'Test', technicien: 'Jean' })
      .expect(200);

    expect(res.body.rejoue).toBe(true);
    expect(res.body.message).toContain('déjà effectuée');
    // Rejeu silencieux : pas de commit, un abort, pas de nouveau MouvementStock, pas de broadcast
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(MouvementStock).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });
});

// ============================================================
// D. Rollback stock FCFA (échec en cours de transaction)
// ============================================================

describe('Machine à États — rollback stock FCFA', () => {
  test('D: échec en cours de transaction → stock inchangé, pas de MouvementStock, pas de broadcast, abort + endSession', async () => {
    const ot = mockOT();
    // Le save de l'OT échoue en cours de transaction
    ot.save = jest.fn().mockRejectedValue(new Error('DB error'));
    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, mockPiece({ quantiteStock: 10 }));

    const res = await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(500);

    expect(res.body.message).toContain('Erreur lors de la clôture');
    expect(mockSession.abortTransaction).toHaveBeenCalled();
    expect(mockSession.endSession).toHaveBeenCalled();
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'OT_CLOTURE' })
    );
  });
});

// ============================================================
// E. Filtrage des onglets WebSocket (pas de broadcast intempestif)
// ============================================================

describe('Machine à États — filtrage WebSocket', () => {
  test('E1: pas de broadcast OT_CLOTURE si la transaction echoue (stock insuffisant)', async () => {
    const ot = mockOT();
    const piece = mockPiece({ quantiteStock: 2 });

    populateMockFindById(OrdreTravail, ot);
    populateMockFindById(PieceStock, piece);

    await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .send({ actionsRealisees: '...', technicien: 'Jean' })
      .expect(400);

    const clotureBroadcasts = broadcastMock.mock.calls.filter((call) =>
      call[0] && call[0].type === 'OT_CLOTURE'
    );
    expect(clotureBroadcasts).toHaveLength(0);
  });

  test('E2: pas de broadcast OT_CLOTURE sur rejeu idempotent de clôture', async () => {
    const ot = mockOT({ statut: 'clos', idempotencyKeyCloture: 'cle-cloture-002' });
    populateMockFindById(OrdreTravail, ot);

    await request(app)
      .post(`/api/gmao/ordres-travail/${ot._id}/cloturer`)
      .set('Idempotency-Key', 'cle-cloture-002')
      .send({ actionsRealisees: 'Test', technicien: 'Jean' })
      .expect(200);

    const clotureBroadcasts = broadcastMock.mock.calls.filter((call) =>
      call[0] && call[0].type === 'OT_CLOTURE'
    );
    expect(clotureBroadcasts).toHaveLength(0);
  });
});
