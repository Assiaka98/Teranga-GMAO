// Tests de validation de l'index clientRequestId sur le modèle OrdreTravail
// Contexte : suppression de index: true (doublon) sur le champ clientRequestId,
// conservation de unique: true + sparse: true.
//
// Couverture :
// 1. Declaration schema : un seul index unique sur clientRequestId,
//    sans index: true en doublon.  (sans base de donnees, tourne directement sous Jest)
// 2. DB : deux OT avec le meme clientRequestId -> le second echec (unique actif).
// 3. DB : creation d'OT sans clientRequestId -> reussit (champ optionnel, sparse).
//
// NOTE : les tests de niveau base de donnees sont executes dans un processus
// Node enfant (voir tests/_ordre-travail-db-helper.js) car mongodb-memory-server
// + mongoose ne se connectent pas directement depuis l'environnement Jest
// de ce projet (erreur "Missing required sub-document 'driver' en handshake).
// Ils fonctionnent parfaitement en Node pur (valide avec le helper).

const path = require('path');
const { execFileSync } = require('child_process');

const OrdreTravail = require('../models/OrdreTravail');

jest.setTimeout(30000);

const EQUIPEMENT_ID = new (require('mongoose')).Types.ObjectId();

// ============================================================
// 1. Declaration schema (sans base de donnees)
// ============================================================
describe('Schema OrdreTravail — declaration index clientRequestId', () => {
  test('clientRequestId declare unique: true, sparse: true, sans index: true en doublon', () => {
    const schemaPath = OrdreTravail.schema.paths['clientRequestId'];
    expect(schemaPath).toBeDefined();

    const opts = schemaPath.options;
    expect(opts.unique).toBe(true);
    expect(opts.sparse).toBe(true);
    // L'option index: true ne doit pas etre declaree en doublon sur ce champ
    expect(opts.index).toBeUndefined();
  });

  test('un seul index unique sur clientRequestId dans schema.indexes()', () => {
    const indexes = OrdreTravail.schema.indexes();
    const criIndexes = indexes.filter(
      (idx) => idx[0] && idx[0].clientRequestId === 1
    );

    expect(criIndexes).toHaveLength(1);
    const opts = criIndexes[0][1];
    expect(opts.unique).toBe(true);
    expect(opts.sparse).toBe(true);
  });

  test('aucun index en double sur la cle clientRequestId', () => {
    const indexes = OrdreTravail.schema.indexes();
    const criIndexes = indexes.filter(
      (idx) => idx[0] && Object.keys(idx[0]).includes('clientRequestId')
    );
    expect(criIndexes).toHaveLength(1);
  });
});

// ============================================================
// 2. Contrainte unique au niveau base de donnees
// (executée dans un processus Node enfant)
// ============================================================
let dbHelperOutput = '';

beforeAll(() => {
  const helperPath = path.join(__dirname, '_ordre-travail-db-helper.js');
  try {
    dbHelperOutput = execFileSync('node', [helperPath], {
      encoding: 'utf8',
      timeout: 120000,
      cwd: process.cwd(),
    });
  } catch (e) {
    // Le helper quitte avec code 1 en cas d'echec ; on capture sa sortie pour les asserts
    dbHelperOutput = (e.stdout ? e.stdout.toString() : '') + '\n';
    if (e.stderr) dbHelperOutput += 'STDERR: ' + e.stderr.toString() + '\n';
  }
});

describe('DB — contrainte unique clientRequestId (processus enfant)', () => {
  test('deux OT avec le meme clientRequestId : le second echec (unique)', () => {
    expect(dbHelperOutput).toContain('PASS: doublon clientRequestId refuse');
  });

  test('creation OT sans clientRequestId reussit (champ optionnel, sparse)', () => {
    expect(dbHelperOutput).toContain('PASS: creation sans clientRequestId reussit');
  });

  test('clientRequestId differents : creation autorisee', () => {
    expect(dbHelperOutput).toContain('PASS: clientRequestId differents autorises');
  });

  test('le helper DB signale un resultat global OK', () => {
    expect(dbHelperOutput).toContain('RESULTAT: OK');
  });
});
