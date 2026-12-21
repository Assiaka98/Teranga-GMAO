// Script d'execution des tests DB d'unicite clientRequestId.
// Lance dans un processus Node pur (enfant de Jest) car mongodb-memory-server
// + mongoose ne se connectent pas directement depuis l'environnement Jest
// de ce projet (erreur "Missing required sub-document 'driver'").
// Affiche PASS/FAIL par scenario et quitte avec code 0 si tous reussissent.

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const OrdreTravail = require('../models/OrdreTravail');

let failures = 0;
const report = (name, ok, detail = '') => {
  process.stdout.write((ok ? 'PASS' : 'FAIL') + ': ' + name + (detail ? ' - ' + detail : '') + '\n');
  if (!ok) failures += 1;
};

(async () => {
  let mongod;
  try {
    mongod = await MongoMemoryServer.create();
    const uri = await mongod.getUri();
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000, connectTimeoutMS: 30000 });

    const EQUIPEMENT_ID = new mongoose.Types.ObjectId();
    await OrdreTravail.deleteMany({});
    // s'assurer que l'index unique existe sur la collection avant les tests
    await OrdreTravail.syncIndexes();

    const creerOT = (overrides = {}) =>
      OrdreTravail.create({
        equipement: EQUIPEMENT_ID,
        type: 'curatif',
        statut: 'ouvert',
        ...overrides,
      });

    // Scenario 1: doublon clientRequestId refuse (code 11000)
    await creerOT({ clientRequestId: 'helper-unique-001' });
    try {
      await creerOT({ clientRequestId: 'helper-unique-001' });
      report('doublon clientRequestId refuse', false, 'aucun erreur levee');
    } catch (e) {
      report('doublon clientRequestId refuse', e.code === 11000, 'code=' + e.code);
    }

    // Scenario 2: creation sans clientRequestId reussit (sparse, plusieurs null)
    try {
      const ot1 = await creerOT();
      const ot2 = await creerOT();
      report('creation sans clientRequestId reussit', ot1._id != null && ot2._id != null);
    } catch (e) {
      report('creation sans clientRequestId reussit', false, e.message);
    }

    // Scenario 3: clientRequestId differents autorises
    try {
      const otA = await creerOT({ clientRequestId: 'helper-A' });
      const otB = await creerOT({ clientRequestId: 'helper-B' });
      report(
        'clientRequestId differents autorises',
        otA._id != null && otB._id != null && otA.numeroOT != otB.numeroOT
      );
    } catch (e) {
      report('clientRequestId differents autorises', false, e.message);
    }
  } catch (e) {
    process.stdout.write('FAIL: connexion DB - ' + e.message + '\n');
    failures += 3;
  } finally {
    try {
      await mongoose.disconnect();
    } catch (_) {}
    try {
      if (mongod) await mongod.stop();
    } catch (_) {}
  }
  process.stdout.write(failures === 0 ? 'RESULTAT: OK\n' : 'RESULTAT: ECHEC\n');
  process.exit(failures === 0 ? 0 : 1);
})();
