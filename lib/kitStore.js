const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_ROSTER_SLOTS = {
  QB: 1,
  RB: 2,
  WR: 2,
  TE: 1,
  FLEX: 1,
  K: 1,
  DST: 1,
  BENCH: 6,
};

const VALID_SCORINGS = new Set(['STD', 'HALF', 'PPR']);

function generateId(bytes = 6) {
  return crypto.randomBytes(bytes).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
}

function generateEditKey() {
  return crypto.randomBytes(18).toString('base64url');
}

function hashEditKey(editKey) {
  return crypto.createHash('sha256').update(String(editKey || '')).digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function sanitizeStringArray(arr, maxItems = 250, maxLen = 60) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, maxLen);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeMyTeam(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
    const position = typeof item.position === 'string' ? item.position.trim().toUpperCase().slice(0, 8) : 'FLEX';
    const tier = Number.isFinite(Number(item.tier)) ? Math.max(1, Math.min(30, Number(item.tier))) : 1;
    const pick = Number.isFinite(Number(item.pick)) ? Math.max(1, Math.min(400, Number(item.pick))) : out.length + 1;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, position, tier, pick });
    if (out.length >= 30) break;
  }
  return out;
}

function sanitizeNotes(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  let count = 0;
  for (const [key, val] of Object.entries(obj)) {
    if (count >= 120) break;
    if (typeof key !== 'string' || typeof val !== 'string') continue;
    const cleanKey = key.trim().slice(0, 60);
    const cleanVal = val.trim().slice(0, 200);
    if (cleanKey && cleanVal) {
      out[cleanKey] = cleanVal;
      count++;
    }
  }
  return out;
}

function sanitizeRosterSlots(obj) {
  const out = { ...DEFAULT_ROSTER_SLOTS };
  if (!obj || typeof obj !== 'object') return out;
  for (const key of Object.keys(DEFAULT_ROSTER_SLOTS)) {
    const n = Number.parseInt(obj[key], 10);
    if (Number.isFinite(n) && n >= 0 && n <= 12) {
      out[key] = n;
    }
  }
  return out;
}

function sanitizeKitPayload(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const scoring = VALID_SCORINGS.has(String(data.scoring || '').toUpperCase())
    ? String(data.scoring).toUpperCase()
    : 'HALF';
  const name = typeof data.name === 'string' && data.name.trim()
    ? data.name.trim().slice(0, 80)
    : 'My Fantasy Draft Kit';

  return {
    name,
    scoring,
    rosterSlots: sanitizeRosterSlots(data.rosterSlots),
    draftedByOthers: sanitizeStringArray(data.draftedByOthers, 260, 60),
    myTeam: sanitizeMyTeam(data.myTeam),
    targets: sanitizeStringArray(data.targets, 120, 60),
    avoid: sanitizeStringArray(data.avoid, 120, 60),
    notes: sanitizeNotes(data.notes),
    weeklyRoster: sanitizeStringArray(data.weeklyRoster, 40, 60),
  };
}

function stripPrivateFields(doc) {
  if (!doc) return null;
  const { editKeyHash, ...publicDoc } = doc;
  return publicDoc;
}

function createStore() {
  const configPath = path.join(__dirname, '..', 'firebase-applet-config.json');
  const storageMode = (process.env.STORAGE_MODE || 'auto').toLowerCase();
  let db = null;
  let mode = 'memory';

  if (storageMode !== 'memory' && fs.existsSync(configPath)) {
    try {
      const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const databaseId = process.env.FIRESTORE_DATABASE_ID || firebaseConfig.firestoreDatabaseId;
      const projectId = process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId;

      if (databaseId && projectId) {
        const { initializeApp, getApps } = require('firebase-admin/app');
        const { getFirestore } = require('firebase-admin/firestore');
        const app = getApps().length ? getApps()[0] : initializeApp({ projectId });
        db = getFirestore(app, databaseId);
        mode = 'firestore';
        console.log(`[store] Connected to Firestore database "${databaseId}" in project "${projectId}"`);
      }
    } catch (err) {
      console.warn('[store] Firestore unavailable, falling back to in-memory store:', err.message);
    }
  }

  const memKits = new Map();
  const memSnapshots = new Map();

  async function createKit(rawPayload) {
    const clean = sanitizeKitPayload(rawPayload);
    const kitId = generateId(6);
    const editKey = generateEditKey();
    const now = new Date().toISOString();

    const record = {
      kitId,
      editKeyHash: hashEditKey(editKey),
      ...clean,
      createdAt: now,
      updatedAt: now,
    };

    if (db) {
      await db.collection('draftKits').doc(kitId).set(record);
    } else {
      memKits.set(kitId, record);
    }

    return {
      kitId,
      editKey,
      kit: stripPrivateFields(record),
    };
  }

  async function getKit(kitId) {
    if (!kitId || !/^[a-zA-Z0-9_-]{4,24}$/.test(kitId)) return null;
    if (db) {
      const snap = await db.collection('draftKits').doc(kitId).get();
      if (!snap.exists) return null;
      return stripPrivateFields(snap.data());
    }
    return stripPrivateFields(memKits.get(kitId) || null);
  }

  async function updateKit(kitId, editKey, rawPayload) {
    if (!kitId || !/^[a-zA-Z0-9_-]{4,24}$/.test(kitId)) {
      return { status: 'not_found' };
    }
    if (!editKey) {
      return { status: 'forbidden' };
    }

    let existing = null;
    if (db) {
      const snap = await db.collection('draftKits').doc(kitId).get();
      if (!snap.exists) return { status: 'not_found' };
      existing = snap.data();
    } else {
      existing = memKits.get(kitId) || null;
      if (!existing) return { status: 'not_found' };
    }

    const providedHash = hashEditKey(editKey);
    if (!timingSafeHexEqual(existing.editKeyHash, providedHash)) {
      return { status: 'forbidden' };
    }

    const clean = sanitizeKitPayload(rawPayload);
    const updated = {
      ...existing,
      ...clean,
      kitId: existing.kitId,
      editKeyHash: existing.editKeyHash,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };

    if (db) {
      await db.collection('draftKits').doc(kitId).set(updated);
    } else {
      memKits.set(kitId, updated);
    }

    return { status: 'ok', kit: stripPrivateFields(updated) };
  }

  async function saveTierSnapshot(payload) {
    const record = {
      datasetKey: payload.datasetKey,
      mode: payload.mode,
      scoring: payload.scoring,
      position: payload.position,
      sourceUrl: payload.sourceUrl,
      lastModified: payload.lastModified || '',
      fetchedAt: payload.fetchedAt,
      players: payload.players,
    };

    if (db) {
      await db.collection('tierSnapshots').doc(payload.datasetKey).set(record);
    } else {
      memSnapshots.set(payload.datasetKey, record);
    }
  }

  async function getTierSnapshot(datasetKey) {
    if (!datasetKey || !/^[a-zA-Z0-9_-]{3,64}$/.test(datasetKey)) return null;
    if (db) {
      const snap = await db.collection('tierSnapshots').doc(datasetKey).get();
      return snap.exists ? snap.data() : null;
    }
    return memSnapshots.get(datasetKey) || null;
  }

  return {
    mode,
    createKit,
    getKit,
    updateKit,
    saveTierSnapshot,
    getTierSnapshot,
  };
}

module.exports = {
  DEFAULT_ROSTER_SLOTS,
  createStore,
  sanitizeKitPayload,
};
