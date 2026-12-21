const Utilisateur = require('../models/Utilisateur');

/**
 * Middleware optionnel : charge l'utilisateur connecté dans req.utilisateur
 * si une preuve d'identite est presente (header X-Utilisateur-Id ou
 * Authorization: Bearer <id>). Ne bloque jamais la requete si l'utilisateur
 * est introuvable ou si l'annuaire est indisponible (compatibilite ascendante
 * avec les routes existantes qui n'utilisent pas encore le RBAC).
 */
const chargerUtilisateurOptionnel = async (req, res, next) => {
  try {
    let idUtilisateur;
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      idUtilisateur = auth.slice(7);
    } else if (req.headers['x-utilisateur-id']) {
      idUtilisateur = req.headers['x-utilisateur-id'];
    }

    if (idUtilisateur) {
      req.utilisateur = await Utilisateur.findById(idUtilisateur).select('-motDePasse');
    } else {
      req.utilisateur = undefined;
    }
    next();
  } catch (erreur) {
    // En cas d'erreur (ex: base indisponible), on continue sans utilisateur
    // afin de ne pas casser les routes existantes.
    req.utilisateur = undefined;
    next();
  }
};

/**
 * Middleware d'autorisation par role. A utiliser sur les routes qui le requièrent.
 * Exemple : router.post('/', chargerUtilisateurOptionnel, requireRole('admin', 'technicien'), ...)
 */
const requireRole = (...roles) => (req, res, next) => {
  if (!req.utilisateur || !req.utilisateur.actif) {
    return res.status(403).json({ message: 'Accès refusé : utilisateur inactif ou non authentifié.' });
  }
  if (!roles.includes(req.utilisateur.role)) {
    return res.status(403).json({ message: 'Accès refusé : droits insuffisants.' });
  }
  next();
};

/**
 * Middleware d'autorisation par appartenance organisation/site.
 * L'utilisateur doit appartenir a l'organisation ou au site de la ressource.
 * Les identifiants sont lus depuis req.body.organisationId / req.body.siteId
 * (ou depuis les query params si le body est absent).
 */
const requireMemeOrganisationOuSite = (req, res, next) => {
  if (!req.utilisateur || !req.utilisateur.actif) {
    return res.status(403).json({ message: 'Accès refusé : utilisateur inactif ou non authentifié.' });
  }

  // Super-admin : accès à tout
  if (req.utilisateur.role === 'admin') {
    return next();
  }

  const organisationId = req.body.organisationId || req.query.organisationId;
  const siteId = req.body.siteId || req.query.siteId;

  const dansMemeOrganisation = organisationId &&
    String(req.utilisateur.organisationId) === String(organisationId);
  const dansMemeSite = siteId &&
    String(req.utilisateur.siteId) === String(siteId);

  if (dansMemeOrganisation || dansMemeSite) {
    return next();
  }

  return res.status(403).json({ message: 'Accès refusé : vous n\'appartenez pas à cette organisation/site.' });
};

module.exports = {
  chargerUtilisateurOptionnel,
  requireRole,
  requireMemeOrganisationOuSite
};
