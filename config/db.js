const mongoose = require('mongoose');

const connectDB = async () => {
  try {
    const uri = process.env.MONGODB_URI;

    if (!uri) {
      throw new Error(
        'La variable d\'environnement MONGODB_URI est manquante. ' +
        'Veuillez la definir dans votre fichier .env (ex: mongodb://localhost:27017/teranga_gmao).'
      );
    }

    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000, // timeout rapide (Raspberry Pi / reseau lent)
      socketTimeoutMS: 45000,
      family: 4 // privilegier IPv4 pour eviter les soucis DNS sur certains reseaux
    });

    console.log(`[Teranga-GMAO] Connecte a MongoDB : ${conn.connection.host}`);
    return conn;
  } catch (erreur) {
    console.error(`[Teranga-GMAO] Echec de la connexion a MongoDB : ${erreur.message}`);
    process.exit(1); // arret propre en cas d'echec critique
  }
};

module.exports = connectDB;
