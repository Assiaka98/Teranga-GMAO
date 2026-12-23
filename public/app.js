/* Teranga-GMAO — Frontend mobile-first (Fetch + WebSocket) */
const API = '/api/gmao';
const WS_URL = 'ws://localhost:4000';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let equipements = [];
let pieces = [];
let ots = [];
let otACoturerId = null;
let confirmCallback = null;

// ---------- Navigation par onglets ----------
function setupTabs() {
  $$('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.tab;
      // Mise à jour des classes visuelles
      $$('.tab-btn').forEach((b) => {
        b.classList.remove('tab-active', 'text-blue-700', 'border-blue-600');
        b.classList.add('text-gray-600', 'border-transparent');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.remove('text-gray-600', 'border-transparent');
      btn.classList.add('tab-active', 'text-blue-700', 'border-blue-600');
      btn.setAttribute('aria-selected', 'true');
      // Afficher le panneau correspondant
      $$('.tab-panel').forEach((p) => p.classList.add('hidden'));
      const panel = $(`#${tabId}`);
      if (panel) panel.classList.remove('hidden');
    });
  });
}

// ---------- Formatage ----------
function fmtFCFA(n) {
  return new Intl.NumberFormat('fr-FR').format(Number(n || 0)) + ' FCFA';
}

function statutCouleur(s) {
  const m = {
    operationnel: 'bg-green-100 text-green-700 border-green-200',
    en_panne: 'bg-red-100 text-red-700 border-red-200',
    en_maintenance: 'bg-amber-100 text-amber-700 border-amber-200',
    arret: 'bg-gray-100 text-gray-700 border-gray-200'
  };
  return m[s] || 'bg-gray-100 text-gray-700 border-gray-200';
}

function typeBadge(t) {
  const m = {
    curatif: 'bg-blue-100 text-blue-700',
    preventif: 'bg-indigo-100 text-indigo-700',
    conditionnel_iot: 'bg-purple-100 text-purple-700'
  };
  return m[t] || 'bg-gray-100 text-gray-700';
}

function otStatutCouleur(s) {
  const m = {
    ouvert: 'bg-blue-100 text-blue-700',
    en_cours: 'bg-amber-100 text-amber-700',
    clos: 'bg-green-100 text-green-700'
  };
  return m[s] || 'bg-gray-100 text-gray-700';
}

// ---------- Appel API ----------
async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    headers: { 'Content-Type': 'application/json', ...opts.headers },
    ...opts
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      detail = (await res.json()).message || detail;
    } catch (e) { /* ignore */ }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ---------- Données ----------
async function loadEquipements(filtre = '') {
  try {
    let u = '/equipements';
    if (filtre) u += `?statut=${encodeURIComponent(filtre)}`;
    equipements = await api(u);
    renderEquipements();
    initEquipementSelect();
  } catch (e) { console.error('loadEquipements', e); }
}

async function loadPieces() {
  try {
    pieces = await api('/pieces');
    renderPieces();
    initPieceSelect();
  } catch (e) { console.error('loadPieces', e); }
}

async function loadOTs(filtre = '') {
  try {
    let u = '/ordres-travail';
    if (filtre) u += `?statut=${encodeURIComponent(filtre)}`;
    ots = await api(u);
    renderOTs();
  } catch (e) { console.error('loadOTs', e); }
}

// ---------- Actions sur le statut d'un équipement (PATCH /statut) ----------
async function arreterEquipement(id) {
  try {
    await api(`/equipements/${id}/statut`, {
      method: 'PATCH',
      body: JSON.stringify({ statut: 'arret' })
    });
    await loadEquipements();
    await loadOTs();
    showToast('Équipement arrêté.');
  } catch (err) {
    showToast(err.message || 'Échec de l\'arrêt de l\'équipement.');
  }
}

async function mettreEnService(id) {
  try {
    await api(`/equipements/${id}/statut`, {
      method: 'PATCH',
      body: JSON.stringify({ statut: 'operationnel' })
    });
    await loadEquipements();
    await loadOTs();
    showToast('Équipement remis en service.');
  } catch (err) {
    showToast(err.message || 'Échec de la remise en service.');
  }
}

async function prendreEnChargeEquipement(equipementId) {
  const ot = ots.find((o) => String(o.equipement) === String(equipementId) && o.statut === 'ouvert');
  if (!ot) {
    showToast('Aucun OT ouvert pour cet équipement.');
    return;
  }
  await prendreEnCharge(ot._id);
}

async function createEquipement() {
  const codeQR = $('#eq-codeQR').value.trim();
  const nom = $('#eq-nom').value.trim();
  const atelier = $('#eq-atelier').value.trim();
  const categorie = $('#eq-categorie').value;
  const criticite = $('#eq-criticite').value;
  const seuilMaintenanceHeures = $('#eq-seuilMaintenanceHeures').value.trim();
  const heuresFonctionnement = $('#eq-heuresFonctionnement').value.trim();
  const modbusTag = $('#eq-modbusTag').value.trim();
  if (!codeQR || !nom || !atelier) {
    showToast('Veuillez remplir code QR, nom et atelier.');
    return;
  }
  const body = { codeQR, nom, atelier, categorie };
  if (criticite) body.criticite = criticite;
  if (seuilMaintenanceHeures) body.seuilMaintenanceHeures = Number(seuilMaintenanceHeures);
  if (heuresFonctionnement) body.heuresFonctionnement = Number(heuresFonctionnement);
  if (modbusTag) body.modbusTag = modbusTag;
  try {
    await api('/equipements', { method: 'POST', body: JSON.stringify(body) });
    $('#form-ajouter-eq').reset();
    await loadEquipements();
    showToast('Équipement ajouté.');
  } catch (err) {
    showToast(err.message || 'Échec de l\'ajout de l\'équipement.');
  }
}

async function declarePanne(equipementId) {
  showConfirm(
    'Déclarer une panne sur cet équipement ? Ceci créera un ordre de travail curatif et passera l\'équipement en panne.',
    async () => {
      hideConfirm();
      try {
        await api('/ordres-travail', {
          method: 'POST',
          body: JSON.stringify({
            equipement: equipementId,
            type: 'curatif',
            priorite: 'haute',
            symptome: 'Panne déclarée depuis l\'interface'
          })
        });
        await loadEquipements();
        await loadOTs();
        showToast('OT curatif créé — équipement passé en panne');
      } catch (err) {
        showToast(err.message || 'Échec de la déclaration de panne.');
      }
    }
  );
}

async function createOT() {
  const equipement = $('#ot-equipement').value;
  const type = $('#ot-type').value;
  const symptome = $('#ot-symptome').value.trim();
  const priorite = $('#ot-priorite').value;
  if (!equipement || !symptome) {
    showToast('Équipement et symptôme requis.');
    return;
  }

  const piecesUtilisees = [];
  $$('#ot-piece-rows .ot-piece-row').forEach((row) => {
    piecesUtilisees.push({
      piece: row.dataset.pieceId,
      quantite: Number(row.querySelector('.ot-piece-qty').value || 1),
      coutUnitaireSnapshot: Number(row.querySelector('.ot-piece-price').textContent.replace(/\D/g, '') || 0)
    });
  });

  try {
    await api('/ordres-travail', {
      method: 'POST',
      body: JSON.stringify({ equipement, type, symptome, priorite, piecesUtilisees })
    });
    $('#form-creer-ot').reset();
    $('#ot-piece-rows').innerHTML = '';
    $('#ot-piece-total').textContent = '0 FCFA';
    await loadOTs();
    await loadEquipements();
    showToast('Nouvel OT créé');
  } catch (err) {
    showToast(err.message || 'Échec de la création de l\'OT.');
  }
}

async function prendreEnCharge(otId) {
  showConfirm(
    'Prendre en charge cet ordre de travail ? L\'équipement passera en maintenance.',
    async () => {
      hideConfirm();
      try {
        await api(`/ordres-travail/${otId}/prendre-en-charge`, { method: 'PATCH' });
        await loadOTs();
        await loadEquipements();
        showToast('OT pris en charge — équipement en maintenance');
      } catch (err) {
        showToast(err.message || 'Échec de la prise en charge.');
      }
    }
  );
}

async function addOTPiece() {
  const sel = $('#ot-piece-select');
  const qty = $('#ot-piece-qty').value;
  if (!sel.value || !qty) return;
  const piece = pieces.find((p) => p._id === sel.value);
  if (!piece) return;

  const row = document.createElement('div');
  row.className = 'ot-piece-row flex items-center gap-2 bg-gray-50 p-2 rounded border border-gray-100';
  row.dataset.pieceId = piece._id;
  row.innerHTML = `
    <span class="text-sm text-gray-700">${piece.reference} — ${piece.designation}</span>
    <span class="text-xs text-gray-500 ot-piece-price">${fmtFCFA(piece.coutUnitaireFCFA)}</span>
    <input type="number" value="${qty}" min="1" class="ot-piece-qty w-16 border border-gray-300 rounded px-2 py-1 text-xs text-center" />
    <button type="button" class="text-red-500 hover:text-red-700" onclick="this.closest('.ot-piece-row').remove(); app.updateOTTotal()">×</button>
  `;
  $('#ot-piece-rows').appendChild(row);
  $('#ot-piece-qty').value = '1';
  updateOTTotal();
}

window.updateOTTotal = function () {
  let total = 0;
  $$('#ot-piece-rows .ot-piece-row').forEach((row) => {
    const qty = Number(row.querySelector('.ot-piece-qty').value || 1);
    const prix = Number(row.querySelector('.ot-piece-price').textContent.replace(/\D/g, '') || 0);
    total += qty * prix;
  });
  $('#ot-piece-total').textContent = fmtFCFA(total);
};

// ---------- Rendu : Équipements ----------
function renderEquipements() {
  const conteneur = $('#liste-equipements');
  const filtre = document.querySelector('.filtre-eq.bg-blue-50')?.dataset.statut || '';
  const liste = filtre ? equipements.filter((e) => e.statut === filtre) : equipements;
  conteneur.innerHTML = '';

  if (liste.length === 0) {
    $('#empty-equipements').classList.remove('hidden');
    return;
  }
  $('#empty-equipements').classList.add('hidden');

  liste.forEach((e) => {
    const maintenanceDue = e.seuilMaintenanceHeures &&
      (e.heuresFonctionnement - e.derniereMaintenanceHeures) >= e.seuilMaintenanceHeures;
    // OT ouvert (non clos) lié à cet équipement, pour conditionner le bouton "Prendre en charge"
    const otOuvert = ots.some((o) => String(o.equipement) === String(e._id) && o.statut !== 'clos');

    let actionBtn = '';
    if (e.statut === 'operationnel') {
      actionBtn = `<button onclick="app.arreterEquipement('${e._id}')" class="w-full bg-gray-700 text-white py-2 rounded-lg text-xs font-bold hover:bg-gray-800">Arrêter l'équipement</button>`;
    } else if (e.statut === 'en_panne' && otOuvert) {
      actionBtn = `<button onclick="app.prendreEnChargeEquipement('${e._id}')" class="w-full bg-amber-600 text-white py-2 rounded-lg text-xs font-bold hover:bg-amber-700">Prendre en charge</button>`;
    } else if (e.statut === 'arret') {
      actionBtn = `<button onclick="app.mettreEnService('${e._id}')" class="w-full bg-green-600 text-white py-2 rounded-lg text-xs font-bold hover:bg-green-700">Mettre en service</button>`;
    }
    // en_maintenance : aucun bouton de changement d'état (seulement clôture OT)

    const card = document.createElement('div');
    card.className = 'bg-white p-3.5 rounded-xl shadow-sm border border-gray-100';
    card.innerHTML = `
      <div class="flex justify-between items-start mb-2">
        <div>
          <div class="text-xs font-bold text-blue-700 uppercase tracking-wider">${e.codeQR}</div>
          <div class="font-semibold text-gray-800">${e.nom}</div>
          <div class="text-xs text-gray-500">${e.atelier} · ${e.categorie}</div>
        </div>
        ${statutHTML(e.statut)}
      </div>
      <div class="flex items-center justify-between mb-2">
        <div class="text-sm text-gray-600">
          ⏱ ${e.heuresFonctionnement}h / ${e.seuilMaintenanceHeures ? e.seuilMaintenanceHeures : '—'}h
        </div>
        ${maintenanceDue ? '<span class="text-xs bg-red-100 text-red-700 border border-red-200 rounded-full px-2 py-1 font-bold">Maintenance due</span>' : ''}
      </div>
      ${actionBtn}
    `;
    conteneur.appendChild(card);
  });
}

function statutHTML(s) {
  const c = statutCouleur(s);
  const label = s.replace(/_/g, ' ');
  return `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border ${c}">${label}</span>`;
}

// ---------- Rendu : OT ----------
function renderOTs() {
  const conteneur = $('#liste-ots');
  const filtre = document.querySelector('.filtre-ot.bg-blue-50')?.dataset.statut || '';
  const liste = filtre ? ots.filter((o) => o.statut === filtre) : ots;
  conteneur.innerHTML = '';

  if (liste.length === 0) {
    $('#empty-ots').classList.remove('hidden');
    return;
  }
  $('#empty-ots').classList.add('hidden');

  liste.forEach((o) => {
    const equip = o.equipement && o.equipement.codeQR ? o.equipement.codeQR : (o.equipement || '—');
    const card = document.createElement('div');
    card.className = 'bg-white p-3.5 rounded-xl shadow-sm border border-gray-100';
    card.innerHTML = `
      <div class="flex justify-between items-start mb-2">
        <div>
          <div class="text-xs font-bold text-blue-700 uppercase tracking-wider">${o.numeroOT}</div>
          <div class="font-semibold text-gray-800">${o.type}</div>
          <div class="text-xs text-gray-500">${equip} · ${o.symptome || '—'}</div>
        </div>
        ${otStatutHTML(o.statut)}
      </div>
      <div class="flex items-center justify-between mb-3">
        <span class="text-sm ${typeBadge(o.type)} px-2 py-1 rounded text-xs font-bold">${o.type.replace(/_/g, ' ')}</span>
        <span class="text-sm text-gray-600">${fmtFCFA(o.coutTotalPiecesFCFA)}</span>
      </div>
      <div class="flex gap-2">
        ${o.statut === 'ouvert' && o.equipement && o.equipement.statut === 'en_panne'
          ? `<button onclick="app.prendreEnCharge('${o._id}')" class="flex-1 bg-amber-600 text-white py-2 rounded-lg text-xs font-bold hover:bg-amber-700">Prendre en charge</button>`
          : ''}
        ${o.statut !== 'clos'
          ? `<button onclick="app.openCloture('${o._id}', '${o.numeroOT}', '${equip}', '${o.type}', ${o.coutTotalPiecesFCFA || 0})" class="flex-1 bg-red-600 text-white py-2 rounded-lg text-xs font-bold hover:bg-red-700">Clôturer</button>`
          : `<button class="flex-1 bg-gray-200 text-gray-500 py-2 rounded-lg text-xs font-bold">Clos</button>`}
      </div>
      ${o.statut === 'clos' && o.dateCloture
        ? `<div class="mt-2 text-xs text-gray-500">Clôturé le ${new Date(o.dateCloture).toLocaleString('fr-FR')}${o.technicien ? ' · ' + o.technicien : ''}</div>`
        : ''}
    `;
    conteneur.appendChild(card);
  });
}

function otStatutHTML(s) {
  const c = otStatutCouleur(s);
  const label = s.replace(/_/g, ' ');
  return `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border ${c}">${label}</span>`;
}

// ---------- Rendu : Pièces ----------
function renderPieces() {
  const conteneur = $('#liste-pieces');
  const tri = [...pieces].sort((a, b) => a.designation.localeCompare(b.designation, 'fr'));
  conteneur.innerHTML = '';

  if (tri.length === 0) {
    $('#empty-pieces').classList.remove('hidden');
    return;
  }
  $('#empty-pieces').classList.add('hidden');

  tri.forEach((p) => {
    const alerte = p.quantiteStock <= p.seuilAlerte;
    const card = document.createElement('div');
    card.className = 'bg-white p-3.5 rounded-xl shadow-sm border border-gray-100';
    card.innerHTML = `
      <div class="flex justify-between items-start mb-2">
        <div>
          <div class="text-xs font-bold text-gray-600 uppercase tracking-wider">${p.reference}</div>
          <div class="font-semibold text-gray-800">${p.designation}</div>
          <div class="text-xs text-gray-500">${p.categorie} · ${p.emplacement || '—'}</div>
        </div>
        ${alerte ? '<span class="bg-red-100 text-red-700 border border-red-200 rounded-full px-2 py-1 text-xs font-bold">⚠ Alerte stock</span>' : ''}
      </div>
      <div class="grid grid-cols-3 gap-2 text-sm">
        <div class="text-gray-600">Stock</div>
        <div class="font-bold ${alerte ? 'text-red-600' : 'text-green-600'}">${p.quantiteStock}</div>
        <div class="text-right text-gray-600">${fmtFCFA(p.coutUnitaireFCFA)}</div>
      </div>
    `;
    conteneur.appendChild(card);
  });
}

function initPieceSelect() {
  const sel = $('#ot-piece-select');
  sel.innerHTML = '<option value="">Choisir une pièce</option>';
  pieces.forEach((p) => {
    sel.innerHTML += `<option value="${p._id}" data-price="${p.coutUnitaireFCFA}">${p.reference} — ${p.designation}</option>`;
  });
}

// Peuplement du select #ot-equipement avec les équipements disponibles
function initEquipementSelect() {
  const sel = $('#ot-equipement');
  sel.innerHTML = '<option value="">Choisir un équipement</option>';
  equipements.forEach((e) => {
    sel.innerHTML += `<option value="${e._id}">${e.codeQR} — ${e.nom} (${e.statut})</option>`;
  });
}

// ---------- Formulaires ----------
function setupForms() {
  // Ajout équipement
  $('#form-ajouter-eq')?.addEventListener('submit', (e) => {
    e.preventDefault();
    createEquipement();
  });

  // Ajout pièce
  $('#form-ajouter-piece').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      reference: $('#piece-reference').value.trim().toUpperCase(),
      designation: $('#piece-designation').value.trim(),
      categorie: $('#piece-categorie').value,
      quantiteStock: Number($('#piece-quantite').value || 0),
      coutUnitaireFCFA: Number($('#piece-prix').value || 0),
      emplacement: $('#piece-emplacement').value.trim()
    };
    if (!body.reference || !body.designation) {
      showToast('Référence et désignation requises.');
      return;
    }
    try {
      await api('/pieces', { method: 'POST', body: JSON.stringify(body) });
      $('#form-ajouter-piece').reset();
      await loadPieces();
      showToast('Pièce ajoutée');
    } catch (err) {
      showToast(err.message || 'Échec de l\'ajout de la pièce.');
    }
  });

  // Ajout pièce à l'OT
  $('#ot-piece-add')?.addEventListener('click', addOTPiece);

  // Création OT
  $('#form-creer-ot').addEventListener('submit', (e) => {
    e.preventDefault();
    createOT();
  });

  // Clôture OT
  $('#btn-confirmer-cloture').addEventListener('click', async () => {
    if (!otACoturerId) return;
    const actions = $('#cloture-actions').value.trim();
    const technicien = $('#cloture-technicien').value.trim();
    if (!actions || !technicien) {
      showToast('Veuillez saisir les actions réalisées et le technicien.');
      return;
    }
    try {
      await api(`/ordres-travail/${otACoturerId}/cloturer`, {
        method: 'POST',
        body: JSON.stringify({ actionsRealisees: actions, technicien })
      });
      closeCloture();
      await loadOTs();
      await loadEquipements();
      await loadPieces();
      showToast('OT clôturé — stock mis à jour');
    } catch (err) {
      showToast(err.message || 'Échec de la clôture.');
    }
  });
}

// ---------- Clôture modal ----------
window.openCloture = function (id, numero, equip, type, coutTotal) {
  otACoturerId = id;
  $('#cloture-numero').textContent = numero;
  $('#cloture-equipement').textContent = equip;
  $('#cloture-type').textContent = type;
  $('#cloture-actions').value = '';
  $('#cloture-technicien').value = '';
  $('#cloture-cout').textContent = fmtFCFA(coutTotal);

  const conteneur = $('#cloture-pieces');
  conteneur.innerHTML = '';
  const ot = ots.find((o) => o._id === id);
  const liste = ot && ot.piecesUtilisees ? ot.piecesUtilisees : [];
  if (liste.length === 0) {
    conteneur.innerHTML = '<div class="text-xs text-gray-500">Aucune pièce consommée.</div>';
  } else {
    liste.forEach((lp) => {
      const piece = pieces.find((p) => p._id === lp.piece);
      const ref = piece ? piece.reference : lp.piece;
      const div = document.createElement('div');
      div.className = 'flex justify-between items-center bg-gray-50 p-2 rounded border border-gray-100';
      div.innerHTML = `
        <span class="text-sm text-gray-700">${ref}</span>
        <div class="text-right">
          <div class="text-xs text-gray-500">× ${lp.quantite}</div>
          <div class="text-sm font-bold">${fmtFCFA(lp.coutUnitaireSnapshot)}</div>
        </div>
      `;
      conteneur.appendChild(div);
    });
  }

  $('#modal-cloture').classList.remove('hidden');
};

window.closeCloture = function () {
  $('#modal-cloture').classList.add('hidden');
  otACoturerId = null;
};

// ---------- Confirmation modal (remplace confirm()) ----------
window.showConfirm = function (message, onConfirm) {
  $('#confirm-message').textContent = message;
  confirmCallback = onConfirm;
  $('#modal-confirm').classList.remove('hidden');
};

window.hideConfirm = function () {
  $('#modal-confirm').classList.add('hidden');
  confirmCallback = null;
};

$('#btn-confirmer-action')?.addEventListener('click', () => {
  if (confirmCallback) {
    const cb = confirmCallback;
    confirmCallback = null;
    hideConfirm();
    cb();
  }
});

// ---------- Filtres ----------
function setupFiltres() {
  $$('.filtre-eq').forEach((b) => {
    b.addEventListener('click', () => {
      $$('.filtre-eq').forEach((x) => {
        x.classList.remove('bg-blue-50', 'text-blue-700', 'border-blue-200');
        x.classList.add('bg-white', 'text-gray-600', 'border-gray-200');
      });
      b.classList.remove('bg-white', 'text-gray-600', 'border-gray-200');
      b.classList.add('bg-blue-50', 'text-blue-700', 'border-blue-200');
      loadEquipements(b.dataset.statut);
    });
  });
  $$('.filtre-ot').forEach((b) => {
    b.addEventListener('click', () => {
      $$('.filtre-ot').forEach((x) => {
        x.classList.remove('bg-blue-50', 'text-blue-700', 'border-blue-200');
        x.classList.add('bg-white', 'text-gray-600', 'border-gray-200');
      });
      b.classList.remove('bg-white', 'text-gray-600', 'border-gray-200');
      b.classList.add('bg-blue-50', 'text-blue-700', 'border-blue-200');
      loadOTs(b.dataset.statut);
    });
  });
}

// ---------- Onglets ----------
function showTab(id) {
  $$('.tab-panel').forEach((p) => p.classList.add('hidden'));
  $(id).classList.remove('hidden');
}

// ---------- WebSocket ----------
function connectWS() {
  try {
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      $('#ws-status').textContent = 'WS connecté';
      $('#ws-status').className = 'text-xs px-2.5 py-1 rounded-full bg-green-100 text-green-800 border border-green-200';
    };
    ws.onclose = () => {
      $('#ws-status').textContent = 'WS déconnecté';
      $('#ws-status').className = 'text-xs px-2.5 py-1 rounded-full bg-yellow-100 text-yellow-800 border border-yellow-200';
      setTimeout(connectWS, 3000);
    };
    ws.onerror = () => {
      $('#ws-status').textContent = 'WS erreur';
      $('#ws-status').className = 'text-xs px-2.5 py-1 rounded-full bg-red-100 text-red-800 border border-red-200';
      ws.close();
    };
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        handleWS(msg);
      } catch (e) { console.error('WS message invalide', e); }
    };
  } catch (e) {
    console.error('WS', e);
    setTimeout(connectWS, 3000);
  }
}

function handleWS(msg) {
  const t = msg.type;
  showToast(t === 'OT_CREE' ? 'Nouvel OT créé' : t === 'OT_CLOTURE' ? 'OT clôturé' : t === 'OT_PRISE_EN_CHARGE' ? 'OT pris en charge' : t === 'OT_PREVENTIF_GENERE' ? 'OT préventif généré' : 'Mise à jour');
  if (t === 'EQUIPEMENT_MISE_A_JOUR' || t === 'OT_PREVENTIF_GENERE' || t === 'OT_PRISE_EN_CHARGE') {
    loadEquipements();
    loadOTs();
  } else if (t === 'OT_CREE' || t === 'OT_CLOTURE') {
    loadOTs();
    loadEquipements();
    loadPieces();
  }
}

// ---------- Toast ----------
function showToast(texte) {
  const toast = $('#toast');
  toast.textContent = texte;
  toast.classList.remove('hidden');
  void toast.offsetHeight; // reflow
  toast.classList.add('show');
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.classList.add('hidden'), 350);
  }, 2500);
}

// ---------- Init ----------
window.app = {
  declarePanne,
  prendreEnCharge,
  prendreEnChargeEquipement,
  arreterEquipement,
  mettreEnService,
  openCloture,
  closeCloture,
  updateOTTotal,
  showConfirm,
  hideConfirm
};

document.addEventListener('DOMContentLoaded', async () => {
  setupForms();
  setupFiltres();
  setupTabs();
  connectWS();
  await loadEquipements();
  await loadPieces();
  await loadOTs();
});
