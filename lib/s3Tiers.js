const S3_BASE_URL = 'https://s3-us-west-1.amazonaws.com/fftiers/out';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes in-memory cache

const VALID_SCORINGS = new Set(['STD', 'HALF', 'PPR']);
const WEEKLY_POSITIONS = ['QB', 'RB', 'WR', 'TE', 'FLX', 'K', 'DST'];
const SCORING_DEPENDENT_POSITIONS = new Set(['RB', 'WR', 'TE', 'FLX']);

const memoryCache = new Map();

function normalizeScoring(raw) {
  const s = String(raw || 'HALF').toUpperCase();
  return VALID_SCORINGS.has(s) ? s : 'HALF';
}

function getCsvFilename(mode, scoring, position) {
  const sc = normalizeScoring(scoring);
  const pos = String(position || 'ALL').toUpperCase();

  if (mode === 'draft' || pos === 'ALL') {
    if (sc === 'PPR') return 'weekly-ALL-PPR.csv';
    if (sc === 'HALF') return 'weekly-ALL-HALF-PPR.csv';
    return 'weekly-ALL.csv';
  }

  if (!WEEKLY_POSITIONS.includes(pos)) {
    throw new Error(`Unsupported position: ${pos}`);
  }

  if (SCORING_DEPENDENT_POSITIONS.has(pos)) {
    if (sc === 'PPR') return `weekly-${pos}-PPR.csv`;
    if (sc === 'HALF') return `weekly-${pos}-HALF.csv`;
  }
  return `weekly-${pos}.csv`;
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseBorisCsv(csvText, mode, position) {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return [];
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim());
  const idx = (name) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());

  const rankIdx = idx('Rank');
  const nameIdx = idx('Player.Name');
  const tierIdx = idx('Tier');
  const posIdx = idx('Position');
  const matchupIdx = idx('Matchup');
  const bestIdx = idx('Best.Rank');
  const worstIdx = idx('Worst.Rank');
  const avgIdx = idx('Avg.Rank');
  const stdIdx = idx('Std.Dev');

  const players = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const name = cols[nameIdx];
    if (!name) continue;

    const rank = Number.parseInt(cols[rankIdx], 10);
    const tier = Number.parseInt(cols[tierIdx], 10);
    const bestRank = Number.parseFloat(cols[bestIdx]);
    const worstRank = Number.parseFloat(cols[worstIdx]);
    const avgRank = Number.parseFloat(cols[avgIdx]);
    const stdDev = Number.parseFloat(cols[stdIdx]);
    const rawPos = posIdx >= 0 ? cols[posIdx] : (mode === 'weekly' ? position : '');
    const matchup = matchupIdx >= 0 ? cols[matchupIdx] : '';

    if (!Number.isFinite(tier)) continue;

    players.push({
      rank: Number.isFinite(rank) ? rank : players.length + 1,
      name,
      tier,
      position: rawPos || (position !== 'ALL' ? position : 'FLEX'),
      matchup: matchup || '',
      bestRank: Number.isFinite(bestRank) ? bestRank : rank,
      worstRank: Number.isFinite(worstRank) ? worstRank : rank,
      avgRank: Number.isFinite(avgRank) ? Number(avgRank.toFixed(2)) : rank,
      stdDev: Number.isFinite(stdDev) ? Number(stdDev.toFixed(2)) : 0,
    });
  }

  // Ensure monotonic rank ordering within tiers
  players.sort((a, b) => a.rank - b.rank || a.avgRank - b.avgRank);
  return players;
}

function groupByTier(players) {
  const tierMap = new Map();
  for (const player of players) {
    if (!tierMap.has(player.tier)) {
      tierMap.set(player.tier, []);
    }
    tierMap.get(player.tier).push(player);
  }
  return Array.from(tierMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([tier, items]) => ({ tier, players: items }));
}

async function fetchTierDataset({ mode = 'weekly', scoring = 'HALF', position = 'QB', snapshotStore = null }) {
  const normalizedMode = mode === 'draft' ? 'draft' : 'weekly';
  const normalizedScoring = normalizeScoring(scoring);
  const normalizedPos = normalizedMode === 'draft' ? 'ALL' : String(position || 'QB').toUpperCase();

  const filename = getCsvFilename(normalizedMode, normalizedScoring, normalizedPos);
  const datasetKey = `${normalizedMode}-${normalizedPos}-${normalizedScoring}`;
  const sourceUrl = `${S3_BASE_URL}/${filename}`;

  const cached = memoryCache.get(datasetKey);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return {
      ...cached.data,
      cacheStatus: 'memory-hit',
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(sourceUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'BorisChenTiersDashboard/1.0' },
    });
    clearTimeout(timeout);

    if (!res.ok) {
      throw new Error(`Upstream S3 returned HTTP ${res.status} for ${filename}`);
    }

    const csvText = await res.text();
    const players = parseBorisCsv(csvText, normalizedMode, normalizedPos);
    const lastModified = res.headers.get('last-modified') || '';
    const fetchedAt = new Date().toISOString();

    const payload = {
      datasetKey,
      mode: normalizedMode,
      scoring: normalizedScoring,
      position: normalizedPos,
      sourceUrl,
      lastModified,
      fetchedAt,
      playerCount: players.length,
      players,
      tiers: groupByTier(players),
    };

    memoryCache.set(datasetKey, { data: payload, cachedAt: Date.now() });

    // Best-effort Firestore snapshot backup for resilience
    if (snapshotStore) {
      snapshotStore.saveTierSnapshot(payload).catch((err) => {
        console.warn(`[tierSnapshots] Failed to persist ${datasetKey}:`, err.message);
      });
    }

    return {
      ...payload,
      cacheStatus: 'live-fetch',
    };
  } catch (err) {
    // Fallback 1: stale in-memory cache
    if (cached) {
      return {
        ...cached.data,
        cacheStatus: 'stale-memory-fallback',
        warning: 'Using recently cached tiers while refreshing live feed.',
      };
    }

    // Fallback 2: Firestore cached snapshot
    if (snapshotStore) {
      const saved = await snapshotStore.getTierSnapshot(datasetKey).catch(() => null);
      if (saved && Array.isArray(saved.players) && saved.players.length > 0) {
        const restored = {
          ...saved,
          playerCount: saved.players.length,
          tiers: groupByTier(saved.players),
          cacheStatus: 'snapshot-fallback',
          warning: 'Live feed temporarily unavailable; showing most recent saved tiers.',
        };
        memoryCache.set(datasetKey, { data: restored, cachedAt: Date.now() - CACHE_TTL_MS + 60000 });
        return restored;
      }
    }

    throw err;
  }
}

async function fetchWeeklyBundle({ scoring = 'HALF', snapshotStore = null }) {
  const normalizedScoring = normalizeScoring(scoring);
  const results = await Promise.all(
    WEEKLY_POSITIONS.map(async (pos) => {
      const data = await fetchTierDataset({
        mode: 'weekly',
        scoring: normalizedScoring,
        position: pos,
        snapshotStore,
      });
      return [pos, data];
    })
  );

  const positions = Object.fromEntries(results);
  const latestModified = results
    .map(([, d]) => d.lastModified)
    .filter(Boolean)
    .sort((a, b) => new Date(b) - new Date(a))[0] || '';

  return {
    mode: 'weekly',
    scoring: normalizedScoring,
    lastModified: latestModified,
    positions,
  };
}

module.exports = {
  WEEKLY_POSITIONS,
  normalizeScoring,
  fetchTierDataset,
  fetchWeeklyBundle,
};
