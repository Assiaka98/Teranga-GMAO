// Tests de non-regression — périmètre correctif : Maintenance + Pieces (FCFA)
// Patron : supertest + modeles mockes (idem tests/gmao.cloturer.test.js).
// Les tests frontend executent la logique de public/app.js dans un bac a sable
// `vm` avec un faux DOM (jsdom n'est pas installe dans ce projet).
// AUCUN fichier de production n'est modifie.

jest.mock('../models/OrdreTravail');
jest.mock('../models/PieceStock');
jest.mock('../models/Equipement');
jest.mock('../models/MouvementStock');

const fs = require('fs');
const path = require('path');
const vm = require('vm');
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

const APP_JS = fs.readFileSync(path.resolve(__dirname, '../public/app.js'), 'utf8');

// ---------------------------------------------------------------------------
// Factures de mocks (calquees sur tests/gmao.cloturer.test.js)
// ---------------------------------------------------------------------------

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
  statut: 'ouvert',
  piecesUtilisees: [
    { piece: 'piece_1', quantite: 3, coutUnitaireSnapshot: 5000 },
  ],
  coutTotalPiecesFCFA: 0,
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const mockEquipement = (overrides = {}) => ({
  _id: 'eq_1',
  codeQR: 'EQ-TEST',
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

// Mock Query thenable supportant .session() (transaction) et .populate().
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

// findById multi-documents (id -> doc) pour le stock de plusieurs pieces.
const mockFindByIdMap = (model, map) => {
  model.findById = jest.fn().mockImplementation((id) => {
    const doc = map[id] ?? null;
    const sessionMock = jest.fn().mockResolvedValue(doc);
    const mockQuery = {
      session: sessionMock,
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(doc),
      then: (onFulfilled) => onFulfilled(doc),
    };
    return mockQuery;
  });
};

let app;
let broadcastMock;
let mockSession;
let mouvementInstances = [];

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = buildMockSession();
  mongoose.startSession = jest.fn().mockResolvedValue(mockSession);
  broadcastMock = jest.fn();
  mouvementInstances = [];

  // Garde de transition Equipement (modele automocke).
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

  // Capture des appels a new MouvementStock({...}) pour verifier le snapshot.
  MouvementStock.mockImplementation((data) => {
    const inst = { save: jest.fn().mockResolvedValue(undefined), data };
    mouvementInstances.push(inst);
    return inst;
  });

  app = express();
  app.set('broadcast', broadcastMock);
  app.use(cors());
  app.use(express.json());
  app.use('/api/gmao', gmaoRoutes);
});

// ---------------------------------------------------------------------------
// Backend : prise en charge d'un OT (PATCH /prendre-en-charge)
// ---------------------------------------------------------------------------

describe('PATCH /ordres-travail/:id/prendre-en-charge', () => {
  test('OT ouvert sur equipement en_panne -> OT en_cours, equipement en_maintenance, broadcast EQUIPEMENT_MISE_A_JOUR', async () => {
    const ot = mockOT({ statut: 'ouvert' });
    const equipement = mockEquipement({ _id: 'eq_1', statut: 'en_panne' });

    populateMockFindById(OrdreTravail, ot);
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .patch('/api/gmao/ordres-travail/ot_1/prendre-en-charge')
      .expect(200);

    expect(res.body.message).toContain('pris en charge');
    expect(ot.statut).toBe('en_cours');
    expect(ot.save).toHaveBeenCalled();

    expect(equipement.statut).toBe('en_maintenance');
    expect(equipement.save).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith({
      type: 'EQUIPEMENT_MISE_A_JOUR',
      equipement,
    });
  });

  test('OT deja en_cours -> 400 (bouton "Prendre en charge" ne se declenche pas)', async () => {
    const ot = mockOT({ statut: 'en_cours' });
    populateMockFindById(OrdreTravail, ot);

    const res = await request(app)
      .patch('/api/gmao/ordres-travail/ot_1/prendre-en-charge')
      .expect(400);

    expect(res.body.message).toContain('déjà en cours');
    expect(ot.save).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'EQUIPEMENT_MISE_A_JOUR' })
    );
  });
});

// ---------------------------------------------------------------------------
// Backend : filtre equipements par statut (GET /equipements)
// ---------------------------------------------------------------------------

describe('GET /equipements', () => {
  test('filtre statut=en_maintenance renvoie l equipement en maintenance (pas "Aucun equipement trouve")', async () => {
    const eqMaintenance = mockEquipement({
      _id: 'eq_maint',
      codeQR: 'EQ-MAINT',
      statut: 'en_maintenance',
    });

    Equipement.find = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue([eqMaintenance]),
    });

    const res = await request(app)
      .get('/api/gmao/equipements?statut=en_maintenance')
      .expect(200);

    expect(res.body).toHaveLength(1);
    expect(res.body[0].statut).toBe('en_maintenance');
    expect(res.body[0].codeQR).toBe('EQ-MAINT');
    expect(Equipement.find).toHaveBeenCalledWith({ statut: 'en_maintenance' });
  });
});

// ---------------------------------------------------------------------------
// Backend : creation d'OT avec pieces (POST /ordres-travail)
// ---------------------------------------------------------------------------

describe('POST /ordres-travail (creation avec pieces)', () => {
  test('coutUnitaireSnapshot persiste sur l OT (cout total > 0 FCFA) + broadcast OT_CREE', async () => {
    const otCree = {
      _id: 'ot_new',
      numeroOT: 'OT-2026-0002',
      equipement: 'eq_1',
      type: 'curatif',
      statut: 'ouvert',
      piecesUtilisees: [{ piece: 'piece_1', quantite: 3, coutUnitaireSnapshot: 5000 }],
      coutTotalPiecesFCFA: 15000,
      save: jest.fn().mockResolvedValue(undefined),
    };
    const equipement = mockEquipement({ _id: 'eq_1', statut: 'operationnel' });

    // Idempotence : aucune cle -> aucun OT existant.
    OrdreTravail.findOne = jest.fn().mockResolvedValue(null);
    // new OrdreTravail(...) renvoie otCree (le constructeur est automocke).
    OrdreTravail.mockImplementation(() => otCree);
    populateMockFindById(OrdreTravail, otCree);
    Equipement.findById = jest.fn().mockResolvedValue(equipement);

    const res = await request(app)
      .post('/api/gmao/ordres-travail')
      .send({
        equipement: 'eq_1',
        type: 'curatif',
        symptome: 'Panne avec piece',
        priorite: 'haute',
        piecesUtilisees: [{ piece: 'piece_1', quantite: 3, coutUnitaireSnapshot: 5000 }],
      })
      .expect(201);

    expect(res.body.coutTotalPiecesFCFA).toBe(15000);
    expect(res.body.coutTotalPiecesFCFA).toBeGreaterThan(0);
    expect(res.body.piecesUtilisees[0].coutUnitaireSnapshot).toBe(5000);

    // Equipement passe en panne (creation curatif) + broadcast.
    expect(equipement.statut).toBe('en_panne');
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'EQUIPEMENT_MISE_A_JOUR' })
    );
    // Broadcast OT_CREE portant le snapshot et le cout non nul.
    expect(broadcastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'OT_CREE',
        ordreTravail: expect.objectContaining({
          coutTotalPiecesFCFA: 15000,
          piecesUtilisees: expect.arrayContaining([
            expect.objectContaining({ coutUnitaireSnapshot: 5000 }),
          ]),
        }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Backend : cloture d'OT avec pieces (POST /cloturer)
// ---------------------------------------------------------------------------

describe('POST /ordres-travail/:id/cloturer (pieces et FCFA)', () => {
  test('cout total recalcule (somme qte x snapshot), stock decremente exactement, MouvementStock avec snapshot', async () => {
    const ot = mockOT({
      statut: 'ouvert',
      piecesUtilisees: [
        { piece: 'p1', quantite: 2, coutUnitaireSnapshot: 4000 },
        { piece: 'p2', quantite: 1, coutUnitaireSnapshot: 6000 },
      ],
    });
    const p1 = mockPiece({ _id: 'p1', reference: 'P-1', quantiteStock: 10 });
    const p2 = mockPiece({ _id: 'p2', reference: 'P-2', quantiteStock: 5 });
    const equipement = mockEquipement({ _id: 'eq_1', statut: 'en_maintenance' });

    populateMockFindById(OrdreTravail, ot);
    mockFindByIdMap(PieceStock, { p1, p2 });
    populateMockFindById(Equipement, equipement);

    const res = await request(app)
      .post('/api/gmao/ordres-travail/ot_1/cloturer')
      .send({ actionsRealisees: 'Remplacement roulement', technicien: 'Jean Dupont' })
      .expect(200);

    expect(res.body.ordreTravail.statut).toBe('clos');
    // Somme : 2*4000 + 1*6000 = 14000 FCFA
    expect(res.body.ordreTravail.coutTotalPiecesFCFA).toBe(14000);

    // Decrement exact du stock.
    expect(p1.quantiteStock).toBe(8);
    expect(p2.quantiteStock).toBe(4);
    expect(p1.save).toHaveBeenCalledWith({ session: mockSession });
    expect(p2.save).toHaveBeenCalledWith({ session: mockSession });

    // Deux mouvements de stock crees avec le cout unitaire snapshot en FCFA.
    expect(mouvementInstances).toHaveLength(2);
    expect(mouvementInstances[0].data.coutUnitaireSnapshotFCFA).toBe(4000);
    expect(mouvementInstances[1].data.coutUnitaireSnapshotFCFA).toBe(6000);
    mouvementInstances.forEach((m) => {
      expect(m.save).toHaveBeenCalledWith({ session: mockSession });
    });

    // Equipement en_maintenance -> operationnel a la cloture.
    expect(equipement.statut).toBe('operationnel');
    expect(equipement.save).toHaveBeenCalledWith({ session: mockSession });

    expect(mockSession.commitTransaction).toHaveBeenCalled();
    expect(broadcastMock).toHaveBeenCalledWith({
      type: 'OT_CLOTURE',
      ordreTravail: expect.objectContaining({ statut: 'clos' }),
    });
  });
});

// ---------------------------------------------------------------------------
// Frontend : logique public/app.js (bac a sable vm + faux DOM)
// ---------------------------------------------------------------------------

describe('Frontend public/app.js (logique d\'affichage)', () => {
  // Faux DOM minimal pour renderEquipements.
  function makeEl() {
    const classes = new Set();
    const el = {
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      className: '',
      setAttribute: () => {},
      innerHTML: '',
      textContent: '',
      value: '',
      children: [],
      appendChild: (child) => { el.children.push(child); return child; },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      remove: () => {},
      style: {},
      dataset: {},
    };
    return el;
  }
  function buildDoc(selMap) {
    return {
      querySelector: (sel) => selMap[sel] ?? null,
      querySelectorAll: () => [],
      createElement: () => {
        const el = makeEl();
        el.appendChild = (child) => { el.children.push(child); return child; };
        return el;
      },
      addEventListener: () => {},
      getElementById: (id) => selMap['#' + id] ?? null,
      body: makeEl(),
    };
  }

  // Execute public/app.js avec des donnees injectees et rend les equipements.
  function renderEquipementsWith(equipements, ots, activeFilterSel = null) {
    let src = APP_JS
      .replace('let equipements = [];', `equipements = ${JSON.stringify(equipements)};`)
      .replace('let ots = [];', `ots = ${JSON.stringify(ots)};`)
      .replace('let pieces = [];', 'pieces = [];');
    const conteneur = { innerHTML: '', children: [], appendChild: (c) => { conteneur.children.push(c); }, classList: { add: () => {}, remove: () => {}, contains: () => false } };
    const emptyEl = makeEl();
    const docSel = {
      '#liste-equipements': conteneur,
      '#empty-equipements': emptyEl,
    };
    if (activeFilterSel) docSel[activeFilterSel] = { dataset: { statut: 'en_maintenance' } };
    const sandbox = {
      document: buildDoc(docSel),
      window: null,
      console, setTimeout, clearTimeout, Intl, Number, String, Array, Object, Error, Date, Promise,
      fetch: async () => ({ ok: false, status: 500, json: async () => ({ message: 'err' }) }),
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(src, ctx);
    sandbox.renderEquipements();
    return conteneur.children.map((c) => c.innerHTML);
  }

  test('pas d utilisation de alert() / confirm() dans le code frontend (modal a la place)', () => {
    // On retire les commentaires pour ne pas matcher le texte explicatif "remplace confirm()".
    const codeSansCommentaires = APP_JS
      .replace(/\/\/[^\n\r]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(codeSansCommentaires).not.toMatch(/\balert\s*\(/);
    expect(codeSansCommentaires).not.toMatch(/\bconfirm\s*\(/);
    // Le remplaçant modal existe.
    expect(APP_JS).toContain('showConfirm');
  });

  test('prise en charge uniquement sur un OT ouvert (app.js:145 o.statut === "ouvert")', () => {
    expect(APP_JS).toContain("o.statut === 'ouvert'");
  });

  test('equipement en_panne + OT ouvert -> bouton "Prendre en charge" expose', () => {
    const cartes = renderEquipementsWith(
      [{ _id: 'e1', codeQR: 'E1', nom: 'Panne', atelier: 'A', categorie: 'machine', statut: 'en_panne', heuresFonctionnement: 100, seuilMaintenanceHeures: 200 }],
      [{ _id: 'otx', equipement: 'e1', statut: 'ouvert' }]
    );
    expect(cartes).toHaveLength(1);
    expect(cartes[0]).toContain('Prendre en charge');
  });

  test('equipement en_maintenance -> aucun bouton d etat direct sur la carte', () => {
    const cartes = renderEquipementsWith(
      [{ _id: 'e2', codeQR: 'E2', nom: 'Maintenance', atelier: 'A', categorie: 'machine', statut: 'en_maintenance', heuresFonctionnement: 100, seuilMaintenanceHeures: 200 }],
      []
    );
    expect(cartes).toHaveLength(1);
    expect(cartes[0]).not.toContain('Prendre en charge');
    expect(cartes[0]).not.toMatch(/Arreter l equipement|Mettre en service/);
  });
});
