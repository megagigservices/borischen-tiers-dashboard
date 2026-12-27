(() => {
  const STORAGE_KEY = 'borischen_tiers_kit_v1';
  const SYNC_META_KEY = 'borischen_tiers_sync_v1';

  const TIER_COLORS = [
    '#0E7A4B', '#0E7490', '#2563EB', '#4F46E5',
    '#7E22CE', '#BE123C', '#C2410C', '#B45309',
    '#4D7C0F', '#0F766E', '#1D4ED8', '#6D28D9',
    '#9F1239', '#9A3412', '#52525B', '#334155',
  ];

  const DEFAULT_ROSTER_SLOTS = {
    QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DST: 1, BENCH: 6,
  };

  function getTierColor(tier) {
    const idx = Math.max(0, (Number(tier) || 1) - 1) % TIER_COLORS.length;
    return TIER_COLORS[idx];
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTimestamp(raw) {
    if (!raw) return 'Live from Boris Chen';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return 'Live from Boris Chen';
    return `Updated ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} • ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }

  function createEmptyKit(scoring = 'HALF') {
    return {
      name: 'My 2026 Draft Kit',
      scoring,
      rosterSlots: { ...DEFAULT_ROSTER_SLOTS },
      draftedByOthers: [],
      myTeam: [],
      targets: [],
      avoid: [],
      notes: {},
      weeklyRoster: [],
    };
  }

  function loadLocalKit() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyKit();
      const parsed = JSON.parse(raw);
      return {
        ...createEmptyKit(parsed.scoring || 'HALF'),
        ...parsed,
        rosterSlots: { ...DEFAULT_ROSTER_SLOTS, ...(parsed.rosterSlots || {}) },
        draftedByOthers: Array.isArray(parsed.draftedByOthers) ? parsed.draftedByOthers : [],
        myTeam: Array.isArray(parsed.myTeam) ? parsed.myTeam : [],
        targets: Array.isArray(parsed.targets) ? parsed.targets : [],
        avoid: Array.isArray(parsed.avoid) ? parsed.avoid : [],
        notes: parsed.notes && typeof parsed.notes === 'object' ? parsed.notes : {},
        weeklyRoster: Array.isArray(parsed.weeklyRoster) ? parsed.weeklyRoster : [],
      };
    } catch {
      return createEmptyKit();
    }
  }

  function loadSyncMeta() {
    try {
      const raw = localStorage.getItem(SYNC_META_KEY);
      return raw ? JSON.parse(raw) : { kitId: null, editKey: null };
    } catch {
      return { kitId: null, editKey: null };
    }
  }

  // ==================== APPLICATION STATE ====================
  const state = {
    mode: 'weekly', // 'weekly' | 'draft'
    weeklyPos: 'QB',
    weeklyView: 'cards', // 'cards' | 'chart'
    weeklyFilter: '',
    comparePlayers: [], // array of { name, position, tier, rank, matchup, avgRank, bestRank, worstRank, stdDev }

    draftPos: 'ALL',
    draftSearch: '',
    hideDrafted: true,
    targetsOnly: false,
    undoStack: [],

    kit: loadLocalKit(),
    syncMeta: loadSyncMeta(),
    sharedViewOnly: false,
    sharedKitId: null,

    demoActive: false,
    savedPreDemoKit: null,

    weeklyBundles: {}, // keyed by scoring
    draftDatasets: {}, // keyed by scoring

    noteModalPlayer: null,
  };

  let toastTimer = null;
  let autoSyncTimer = null;

  // ==================== DOM ELEMENTS ====================
  const $ = (id) => document.getElementById(id);

  function showToast(message, actionLabel = null, onAction = null) {
    const el = $('toast');
    const msg = $('toast-message');
    const btn = $('toast-action');
    msg.textContent = message;
    if (actionLabel && typeof onAction === 'function') {
      btn.textContent = actionLabel;
      btn.classList.remove('hidden');
      btn.onclick = () => {
        el.classList.add('hidden');
        onAction();
      };
    } else {
      btn.classList.add('hidden');
      btn.onclick = null;
    }
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
  }

  function persistKit() {
    if (state.demoActive || state.sharedViewOnly) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.kit));
    } catch {
      // Ignore private browsing storage limits
    }
    updateSaveStatusBadge();

    // If this kit is connected with an editKey, gently debounce cloud sync
    if (state.syncMeta.kitId && state.syncMeta.editKey) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = setTimeout(() => syncKitToCloud(true), 1200);
    }
  }

  function saveSyncMeta(kitId, editKey) {
    state.syncMeta = { kitId, editKey };
    try {
      localStorage.setItem(SYNC_META_KEY, JSON.stringify(state.syncMeta));
    } catch {
      // Ignore
    }
    updateSaveStatusBadge();
  }

  function updateSaveStatusBadge() {
    const badge = $('draft-save-status');
    if (!badge) return;
    if (state.demoActive) {
      badge.textContent = 'Sample Demo Mode';
    } else if (state.sharedViewOnly) {
      badge.textContent = 'View-Only Shared Kit';
    } else if (state.syncMeta.kitId && state.syncMeta.editKey) {
      badge.textContent = `Synced Link • /kit/${state.syncMeta.kitId}`;
    } else {
      badge.textContent = 'Auto-saved on this device';
    }
  }

  // ==================== DATA FETCHING ====================
  async function ensureWeeklyBundle(scoring) {
    if (state.weeklyBundles[scoring]) return state.weeklyBundles[scoring];
    const statusEl = $('weekly-status');
    statusEl.textContent = 'Loading Boris Chen’s live weekly tiers…';
    statusEl.className = 'status-box';
    statusEl.classList.remove('hidden');

    try {
      const res = await fetch(`/api/tiers/weekly-bundle?scoring=${encodeURIComponent(scoring)}`);
      if (!res.ok) throw new Error('Failed to load weekly tiers');
      const data = await res.json();
      state.weeklyBundles[scoring] = data;
      statusEl.classList.add('hidden');
      return data;
    } catch (err) {
      statusEl.textContent = 'Could not load live weekly tiers right now. Please refresh in a moment.';
      statusEl.className = 'status-box is-error';
      statusEl.classList.remove('hidden');
      return null;
    }
  }

  async function ensureDraftDataset(scoring) {
    if (state.draftDatasets[scoring]) return state.draftDatasets[scoring];
    const statusEl = $('draft-status');
    statusEl.textContent = 'Loading Boris Chen’s Top 200 Draft Tiers…';
    statusEl.className = 'status-box';
    statusEl.classList.remove('hidden');

    try {
      const res = await fetch(`/api/tiers?mode=draft&scoring=${encodeURIComponent(scoring)}`);
      if (!res.ok) throw new Error('Failed to load draft tiers');
      const data = await res.json();
      state.draftDatasets[scoring] = data;
      statusEl.classList.add('hidden');
      return data;
    } catch (err) {
      statusEl.textContent = 'Could not load draft tiers right now. Please refresh in a moment.';
      statusEl.className = 'status-box is-error';
      statusEl.classList.remove('hidden');
      return null;
    }
  }

  // ==================== SHARED KIT URL LOADING ====================
  async function checkSharedKitFromUrl() {
    const match = window.location.pathname.match(/^\/kit\/([a-zA-Z0-9_-]{4,24})$/);
    if (!match) return;

    const kitId = match[1];
    const hashMatch = window.location.hash.match(/edit=([a-zA-Z0-9_-]+)/);
    const editKeyFromHash = hashMatch ? hashMatch[1] : null;

    try {
      const res = await fetch(`/api/kits/${encodeURIComponent(kitId)}`);
      if (!res.ok) {
        showToast('Shared Draft Kit link not found — showing your local board.');
        return;
      }
      const { kit } = await res.json();
      state.mode = 'draft';
      state.kit = {
        ...createEmptyKit(kit.scoring || 'HALF'),
        ...kit,
        rosterSlots: { ...DEFAULT_ROSTER_SLOTS, ...(kit.rosterSlots || {}) },
      };

      if (editKeyFromHash) {
        state.sharedViewOnly = false;
        state.sharedKitId = kitId;
        saveSyncMeta(kitId, editKeyFromHash);
        persistKit();
        showToast(`Synced "${kit.name}" to this device!`);
      } else if (state.syncMeta.kitId === kitId && state.syncMeta.editKey) {
        state.sharedViewOnly = false;
        state.sharedKitId = kitId;
      } else {
        state.sharedViewOnly = true;
        state.sharedKitId = kitId;
        $('shared-kit-banner-text').textContent = `Viewing shared kit "${kit.name}" (view-only). Click "Copy to My Own Kit" to edit it as yours.`;
        $('shared-kit-banner').classList.remove('hidden');
      }
    } catch {
      showToast('Could not load shared Draft Kit right now.');
    }
  }

  // ==================== CONSENSUS LABEL HELPER ====================
  function getConsensusInfo(player) {
    const spread = Math.max(0, (player.worstRank || player.rank) - (player.bestRank || player.rank));
    const sd = Number(player.stdDev) || 0;
    if (sd <= 1.2 || spread <= 4) {
      return { label: 'Strong Consensus', cls: 'consensus-high' };
    }
    if (sd <= 3.0 || spread <= 10) {
      return { label: 'Moderate Split', cls: 'consensus-mid' };
    }
    return { label: 'High Debate', cls: 'consensus-wide' };
  }

  // ==================== WEEKLY TIERS RENDERING ====================
  function getAllWeeklyPlayers(bundle) {
    if (!bundle || !bundle.positions) return [];
    const seen = new Set();
    const list = [];
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'K', 'DST', 'FLX']) {
      const ds = bundle.positions[pos];
      if (!ds) continue;
      for (const p of ds.players) {
        const key = `${p.name}::${pos}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ ...p, position: pos });
      }
    }
    return list;
  }

  function renderWeeklyCompare() {
    const resultsWrap = $('compare-results');
    const verdictEl = $('compare-verdict');
    const cardsEl = $('compare-cards');
    const clearBtn = $('btn-clear-compare');

    if (state.comparePlayers.length === 0) {
      resultsWrap.classList.add('hidden');
      clearBtn.classList.add('hidden');
      return;
    }

    resultsWrap.classList.remove('hidden');
    clearBtn.classList.remove('hidden');

    const sorted = [...state.comparePlayers].sort((a, b) => a.tier - b.tier || a.avgRank - b.avgRank);
    const best = sorted[0];
    const second = sorted[1];

    if (sorted.length === 1) {
      verdictEl.className = 'compare-verdict verdict-tossup';
      verdictEl.innerHTML = `Add one more player above to compare against <strong>${escapeHtml(best.name)}</strong> (Tier ${best.tier} ${escapeHtml(best.position)}).`;
    } else if (best.position !== second.position) {
      verdictEl.className = 'compare-verdict verdict-tossup';
      verdictEl.innerHTML = `<strong>Cross-position comparison:</strong> For FLEX decisions, compare both players inside the <strong>FLEX</strong> tab—<strong>${escapeHtml(best.name)}</strong> is Tier ${best.tier} (${escapeHtml(best.position)}) vs. <strong>${escapeHtml(second.name)}</strong> Tier ${second.tier} (${escapeHtml(second.position)}).`;
    } else if (best.tier < second.tier) {
      const gap = (second.avgRank - best.avgRank).toFixed(1);
      verdictEl.className = 'compare-verdict';
      verdictEl.innerHTML = `<strong>Clear Start: ${escapeHtml(best.name)}</strong> — Tier ${best.tier} vs. ${escapeHtml(second.name)}’s Tier ${second.tier} (${gap} avg rank advantage).`;
    } else {
      verdictEl.className = 'compare-verdict verdict-tossup';
      verdictEl.innerHTML = `<strong>Same Tier Toss-Up (Tier ${best.tier}):</strong> ${escapeHtml(best.name)} (Avg #${best.avgRank}) edges ${escapeHtml(second.name)} (Avg #${second.avgRank}) slightly, but Boris’s model considers them statistically close—go with your preferred matchup.`;
    }

    cardsEl.innerHTML = sorted.map((p, idx) => {
      const isWinner = sorted.length > 1 && idx === 0 && (best.tier < second.tier || best.avgRank < second.avgRank);
      const consensus = getConsensusInfo(p);
      return `
        <div class="compare-card ${isWinner ? 'winner' : ''}">
          <button type="button" class="compare-remove" data-remove-compare="${escapeHtml(p.name)}::${escapeHtml(p.position)}" aria-label="Remove ${escapeHtml(p.name)}">×</button>
          <div class="compare-player-name">${escapeHtml(p.name)}</div>
          <div class="player-name-line">
            <span class="tier-pill" style="background:${getTierColor(p.tier)}">Tier ${p.tier}</span>
            <span class="pos-badge pos-${escapeHtml(p.position)}">${escapeHtml(p.position)}</span>
            ${p.matchup ? `<span class="matchup-tag">${escapeHtml(p.matchup)}</span>` : ''}
          </div>
          <div class="compare-stats">
            <span class="mono-stat">Avg #${p.avgRank}</span>
            <span class="mono-stat">Range #${p.bestRank}–#${p.worstRank}</span>
            <span class="consensus-pill ${consensus.cls}">${consensus.label}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function addComparePlayer(player) {
    const exists = state.comparePlayers.some((p) => p.name === player.name && p.position === player.position);
    if (exists) {
      showToast(`${player.name} is already in Quick Compare.`);
      return;
    }
    if (state.comparePlayers.length >= 4) {
      state.comparePlayers.shift();
    }
    state.comparePlayers.push(player);
    renderWeeklyCompare();
    $('compare-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderBorisSvgChart(dataset, posLabel) {
    const wrap = $('weekly-chart-svg-wrap');
    const wkPrefix = dataset.weekLabel ? `${dataset.weekLabel} — ` : '';
    $('chart-title').textContent = `${wkPrefix}${posLabel} Interactive Tier Chart (${state.kit.scoring === 'HALF' ? '0.5 PPR' : state.kit.scoring})`;

    const players = dataset.players.slice(0, 48);
    if (players.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No chart data available for this position.</div>';
      return;
    }

    const rowHeight = 28;
    const padTop = 34;
    const padBottom = 34;
    const padLeft = 178;
    const padRight = 36;
    const width = 880;
    const height = padTop + players.length * rowHeight + padBottom;
    const plotWidth = width - padLeft - padRight;

    const minX = Math.max(1, Math.min(...players.map((p) => p.bestRank)));
    const maxX = Math.max(...players.map((p) => p.worstRank), minX + 5);
    const scaleX = (val) => padLeft + ((val - minX) / (maxX - minX)) * plotWidth;

    const tickStep = maxX - minX > 40 ? 10 : maxX - minX > 20 ? 5 : 2;
    const ticks = [];
    for (let t = Math.ceil(minX / tickStep) * tickStep; t <= maxX; t += tickStep) {
      ticks.push(t);
    }

    const gridLines = ticks.map((t) => {
      const x = scaleX(t).toFixed(1);
      return `
        <line x1="${x}" y1="${padTop - 8}" x2="${x}" y2="${height - padBottom + 4}" stroke="#ECE8DC" stroke-width="1" />
        <text x="${x}" y="${padTop - 14}" text-anchor="middle" font-size="11" fill="#7A8691" font-family="JetBrains Mono, monospace">#${t}</text>
      `;
    }).join('');

    const rows = players.map((p, idx) => {
      const y = padTop + idx * rowHeight + rowHeight / 2;
      const color = getTierColor(p.tier);
      const x1 = scaleX(p.bestRank).toFixed(1);
      const x2 = scaleX(p.worstRank).toFixed(1);
      const xm = scaleX(p.avgRank).toFixed(1);
      const isPinned = state.kit.weeklyRoster.includes(p.name);
      const label = p.name.length > 21 ? `${p.name.slice(0, 20)}…` : p.name;

      return `
        <g class="chart-row-hit" data-chart-player="${escapeHtml(p.name)}">
          <title>${escapeHtml(p.name)} (${escapeHtml(p.matchup || posLabel)}) — Tier ${p.tier} | Avg Rank: ${p.avgRank} | Best: #${p.bestRank}, Worst: #${p.worstRank}</title>
          <rect class="chart-row-bg" x="0" y="${y - rowHeight / 2}" width="${width}" height="${rowHeight}" fill="${isPinned ? '#FFFDF2' : 'transparent'}" />
          <text x="${padLeft - 12}" y="${y + 4}" text-anchor="end" font-size="12.5" font-weight="${isPinned ? '700' : '500'}" fill="${isPinned ? '#8A5105' : '#172026'}" font-family="Inter, sans-serif">
            ${isPinned ? '★ ' : ''}${escapeHtml(label)}
          </text>
          <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${color}" stroke-width="3" stroke-linecap="round" opacity="0.55" />
          <circle cx="${xm}" cy="${y}" r="5.5" fill="${color}" stroke="#FFFFFF" stroke-width="1.5" />
          <text x="${Number(x2) + 8}" y="${y + 3.5}" font-size="10.5" font-weight="600" fill="${color}" font-family="JetBrains Mono, monospace">T${p.tier}</text>
        </g>
      `;
    }).join('');

    wrap.innerHTML = `
      <svg class="boris-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(posLabel)} Boris Chen error-bar tier chart">
        ${gridLines}
        ${rows}
        <text x="${padLeft + plotWidth / 2}" y="${height - 8}" text-anchor="middle" font-size="12" fill="#53606B" font-family="Inter, sans-serif">
          Expert Consensus Rank (Lower is Better)
        </text>
      </svg>
    `;
  }

  async function renderWeeklyView() {
    const bundle = await ensureWeeklyBundle(state.kit.scoring);
    if (!bundle) return;

    const weekLabel = bundle.weekLabel || '';
    const seasonYear = bundle.seasonYear || '';
    if (weekLabel) {
      $('weekly-heading').textContent = `${weekLabel} Fantasy Football Tiers`;
      const pill = $('weekly-week-pill');
      pill.textContent = seasonYear ? `${seasonYear} Season • ${weekLabel}` : weekLabel;
      pill.classList.remove('hidden');

      const tabBadge = $('tab-week-badge');
      tabBadge.textContent = bundle.week > 0 ? `Wk ${bundle.week}` : 'Pre';
      tabBadge.classList.remove('hidden');
    }

    $('weekly-updated-label').textContent = formatTimestamp(bundle.lastModified);
    $('weekly-roster-count').textContent = String(state.kit.weeklyRoster.length);

    document.querySelectorAll('#weekly-position-tabs .pos-tab').forEach((btn) => {
      const isActive = btn.dataset.pos === state.weeklyPos;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    document.querySelectorAll('[data-weekly-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.weeklyView === state.weeklyView);
    });

    renderWeeklyCompare();

    const cardsContainer = $('weekly-cards-container');
    const chartContainer = $('weekly-chart-container');
    const filterTerm = state.weeklyFilter.trim().toLowerCase();

    // Special My Roster view
    if (state.weeklyPos === 'MY_ROSTER') {
      chartContainer.classList.add('hidden');
      cardsContainer.classList.remove('hidden');

      if (state.kit.weeklyRoster.length === 0) {
        cardsContainer.innerHTML = `
          <div class="empty-state">
            <h3>No players pinned to My Roster yet</h3>
            <p>Click the <strong>★</strong> star next to any player on the QB, RB, WR, TE, K, or DST tabs to see your entire weekly lineup in one place.</p>
          </div>
        `;
        return;
      }

      const rosterSet = new Set(state.kit.weeklyRoster);
      const sections = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'].map((pos) => {
        const ds = bundle.positions[pos];
        if (!ds) return '';
        const matches = ds.players.filter((p) => rosterSet.has(p.name) && (!filterTerm || p.name.toLowerCase().includes(filterTerm)));
        if (matches.length === 0) return '';
        return `
          <div class="tier-group">
            <div class="tier-group-header" style="--tier-color: #145C3D">
              <div class="tier-heading-left">
                <span class="pos-badge pos-${pos}">${pos}</span>
                <strong>Your ${pos} Options</strong>
              </div>
              <span class="tier-subcount">${matches.length} player${matches.length === 1 ? '' : 's'}</span>
            </div>
            <div class="player-list">
              ${matches.map((p) => renderWeeklyPlayerRow(p, pos, true)).join('')}
            </div>
          </div>
        `;
      }).filter(Boolean);

      cardsContainer.innerHTML = sections.length
        ? sections.join('')
        : '<div class="empty-state"><h3>No matching players found</h3><p>None of your pinned players matched this filter or this week’s active rankings.</p></div>';
      return;
    }

    const dataset = bundle.positions[state.weeklyPos];
    if (!dataset) return;

    if (state.weeklyView === 'chart') {
      cardsContainer.classList.add('hidden');
      chartContainer.classList.remove('hidden');
      renderBorisSvgChart(dataset, state.weeklyPos);
      return;
    }

    chartContainer.classList.add('hidden');
    cardsContainer.classList.remove('hidden');

    const tierHtml = dataset.tiers.map((group) => {
      const players = filterTerm
        ? group.players.filter((p) => p.name.toLowerCase().includes(filterTerm) || (p.matchup || '').toLowerCase().includes(filterTerm))
        : group.players;
      if (players.length === 0) return '';

      const color = getTierColor(group.tier);
      return `
        <div class="tier-group">
          <div class="tier-group-header" style="--tier-color:${color}">
            <div class="tier-heading-left">
              <span class="tier-pill" style="background:${color}">Tier ${group.tier}</span>
              <span class="tier-subcount">${players.length} player${players.length === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div class="player-list">
            ${players.map((p) => renderWeeklyPlayerRow(p, state.weeklyPos, false)).join('')}
          </div>
        </div>
      `;
    }).filter(Boolean);

    cardsContainer.innerHTML = tierHtml.length
      ? tierHtml.join('')
      : '<div class="empty-state"><h3>No players matched your search</h3><p>Try clearing the filter box above.</p></div>';
  }

  function renderWeeklyPlayerRow(player, pos, showTierPill) {
    const isStarred = state.kit.weeklyRoster.includes(player.name);
    const consensus = getConsensusInfo(player);
    return `
      <div class="player-row ${isStarred ? 'is-starred' : ''}">
        <div class="player-main">
          <span class="player-rank">#${player.rank}</span>
          ${showTierPill ? `<span class="tier-pill" style="background:${getTierColor(player.tier)}">T${player.tier}</span>` : `<span class="pos-badge pos-${escapeHtml(pos)}">${escapeHtml(pos)}</span>`}
          <div class="player-info">
            <div class="player-name-line">
              <span class="player-name">${escapeHtml(player.name)}</span>
              ${player.matchup ? `<span class="matchup-tag">${escapeHtml(player.matchup)}</span>` : ''}
            </div>
            <div class="player-subline">
              <span class="mono-stat">Avg #${player.avgRank}</span>
              <span class="mono-stat">Best #${player.bestRank} – Worst #${player.worstRank}</span>
              <span class="consensus-pill ${consensus.cls}">${consensus.label}</span>
            </div>
          </div>
        </div>
        <div class="player-actions">
          <button
            type="button"
            class="action-btn"
            data-weekly-compare="${escapeHtml(player.name)}"
            data-weekly-pos="${escapeHtml(pos)}"
          >Compare</button>
          <button
            type="button"
            class="icon-btn ${isStarred ? 'starred' : ''}"
            data-weekly-star="${escapeHtml(player.name)}"
            title="${isStarred ? 'Remove from My Roster' : 'Pin to My Roster'}"
            aria-label="Pin ${escapeHtml(player.name)} to My Roster"
          >${isStarred ? '★' : '☆'}</button>
        </div>
      </div>
    `;
  }

  // ==================== DRAFT KIT RENDERING ====================
  function computeTierAlerts(players) {
    const takenSet = new Set(state.kit.draftedByOthers);
    const mineSet = new Set(state.kit.myTeam.map((p) => p.name));
    const alerts = [];

    for (const pos of ['RB', 'WR', 'QB', 'TE']) {
      const posPlayers = players.filter((p) => p.position === pos);
      const byTier = new Map();
      for (const p of posPlayers) {
        if (!byTier.has(p.tier)) byTier.set(p.tier, { total: 0, avail: [] });
        const entry = byTier.get(p.tier);
        entry.total += 1;
        if (!takenSet.has(p.name) && !mineSet.has(p.name)) {
          entry.avail.push(p);
        }
      }

      // Find highest (best) tier at this position with at least 1 player available
      const sortedTiers = Array.from(byTier.entries()).sort((a, b) => a[0] - b[0]);
      for (const [tier, info] of sortedTiers) {
        if (info.avail.length > 0) {
          if (info.total >= 2 && info.avail.length <= 2) {
            alerts.push({
              pos,
              tier,
              remaining: info.avail.length,
              topPlayer: info.avail[0].name,
            });
          }
          break;
        }
      }
    }
    return alerts;
  }

  function assignMyTeamToSlots() {
    const slotsCfg = state.kit.rosterSlots || DEFAULT_ROSTER_SLOTS;
    const slotList = [];
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DST', 'BENCH']) {
      const count = Number(slotsCfg[pos]) || 0;
      for (let i = 0; i < count; i++) {
        slotList.push({
          slotType: pos,
          label: count > 1 ? `${pos}${i + 1}` : pos,
          player: null,
        });
      }
    }

    const overflow = [];
    for (const member of state.kit.myTeam) {
      let placed = false;
      // 1. Primary position slot
      for (const s of slotList) {
        if (!s.player && s.slotType === member.position) {
          s.player = member;
          placed = true;
          break;
        }
      }
      // 2. FLEX for RB/WR/TE
      if (!placed && ['RB', 'WR', 'TE'].includes(member.position)) {
        for (const s of slotList) {
          if (!s.player && s.slotType === 'FLEX') {
            s.player = member;
            placed = true;
            break;
          }
        }
      }
      // 3. BENCH
      if (!placed) {
        for (const s of slotList) {
          if (!s.player && s.slotType === 'BENCH') {
            s.player = member;
            placed = true;
            break;
          }
        }
      }
      if (!placed) {
        overflow.push({ slotType: 'BENCH', label: 'EXTRA', player: member });
      }
    }
    return [...slotList, ...overflow];
  }

  function renderDraftSidebar(allPlayers) {
    const takenSet = new Set(state.kit.draftedByOthers);
    const mineSet = new Set(state.kit.myTeam.map((p) => p.name));
    const slotsCfg = state.kit.rosterSlots || DEFAULT_ROSTER_SLOTS;

    // Mobile bar summary
    $('mobile-roster-summary').textContent = `My Team: ${state.kit.myTeam.length} player${state.kit.myTeam.length === 1 ? '' : 's'} drafted`;
    $('sidebar-team-sub').textContent = state.kit.myTeam.length
      ? `${state.kit.myTeam.length} drafted • auto-placed into starter slots`
      : 'Click "+ My Team" on any player to build your roster';

    // Positional needs strip
    const counts = { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DST: 0 };
    for (const p of state.kit.myTeam) {
      if (counts[p.position] !== undefined) counts[p.position] += 1;
    }

    $('positional-needs-strip').innerHTML = ['QB', 'RB', 'WR', 'TE'].map((pos) => {
      const target = slotsCfg[pos] || 0;
      const filled = counts[pos] >= target && target > 0;
      return `<span class="need-chip ${filled ? 'filled' : ''}">${pos} ${counts[pos]}/${target}</span>`;
    }).join('');

    // Roster slots list
    const assigned = assignMyTeamToSlots();
    $('my-team-slots').innerHTML = assigned.map((slot) => {
      if (!slot.player) {
        return `
          <div class="roster-slot-row">
            <span class="slot-label">${escapeHtml(slot.label)}</span>
            <span class="slot-player slot-empty">Empty</span>
          </div>
        `;
      }
      return `
        <div class="roster-slot-row occupied">
          <span class="slot-label">${escapeHtml(slot.label)}</span>
          <span class="slot-player" title="${escapeHtml(slot.player.name)}">
            ${escapeHtml(slot.player.name)}
          </span>
          <span class="tier-pill" style="background:${getTierColor(slot.player.tier)};font-size:11px;padding:1px 7px;">T${slot.player.tier}</span>
          <button type="button" class="slot-remove-btn" data-remove-mine="${escapeHtml(slot.player.name)}" title="Remove from My Team" aria-label="Remove ${escapeHtml(slot.player.name)}">×</button>
        </div>
      `;
    }).join('');

    // Best available by position
    $('best-available-grid').innerHTML = ['RB', 'WR', 'QB', 'TE'].map((pos) => {
      const best = allPlayers.find((p) => p.position === pos && !takenSet.has(p.name) && !mineSet.has(p.name));
      if (!best) {
        return `
          <div class="best-avail-card">
            <div class="best-avail-pos">${pos}</div>
            <div class="best-avail-name">All drafted</div>
          </div>
        `;
      }
      return `
        <button type="button" class="best-avail-card" data-jump-dpos="${pos}">
          <div class="best-avail-pos">Best ${pos} Left</div>
          <div class="best-avail-name">${escapeHtml(best.name)}</div>
          <div class="best-avail-tier">Tier ${best.tier} • Rank #${best.rank}</div>
        </button>
      `;
    }).join('');
  }

  function renderSlotsEditor() {
    const grid = $('slots-inputs-grid');
    const slots = state.kit.rosterSlots || DEFAULT_ROSTER_SLOTS;
    grid.innerHTML = Object.keys(DEFAULT_ROSTER_SLOTS).map((key) => `
      <label class="slot-cfg-item">
        <span>${key}</span>
        <input type="number" min="0" max="12" value="${slots[key] ?? DEFAULT_ROSTER_SLOTS[key]}" data-slot-key="${key}" />
      </label>
    `).join('');
  }

  async function renderDraftView() {
    const dataset = await ensureDraftDataset(state.kit.scoring);
    if (!dataset) return;

    $('draft-kit-name').value = state.kit.name;
    const draftSeasonPrefix = dataset.seasonYear ? `${dataset.seasonYear} Top 200 • ` : '';
    $('draft-updated-label').textContent = `${draftSeasonPrefix}${formatTimestamp(dataset.lastModified)}`;
    const totalDrafted = state.kit.draftedByOthers.length + state.kit.myTeam.length;
    $('draft-pick-counter').textContent = `Pick #${totalDrafted + 1} • ${totalDrafted} drafted (${state.kit.myTeam.length} yours)`;
    $('btn-draft-undo').disabled = state.undoStack.length === 0;
    updateSaveStatusBadge();

    document.querySelectorAll('#draft-position-tabs .pos-tab').forEach((btn) => {
      const isActive = btn.dataset.dpos === state.draftPos;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    // Tier alerts
    const alerts = computeTierAlerts(dataset.players);
    const alertsBar = $('tier-alerts-bar');
    if (alerts.length > 0) {
      alertsBar.classList.remove('hidden');
      $('tier-alerts-list').innerHTML = alerts.map((a) => `
        <button type="button" class="alert-chip" data-jump-dpos="${a.pos}">
          ⚡ ${a.remaining === 1 ? `Last Tier ${a.tier} ${a.pos}` : `Only ${a.remaining} Tier ${a.tier} ${a.pos}s`}: ${escapeHtml(a.topPlayer)}
        </button>
      `).join('');
    } else {
      alertsBar.classList.add('hidden');
    }

    renderDraftSidebar(dataset.players);

    const takenSet = new Set(state.kit.draftedByOthers);
    const mineSet = new Set(state.kit.myTeam.map((p) => p.name));
    const targetSet = new Set(state.kit.targets);
    const avoidSet = new Set(state.kit.avoid);
    const search = state.draftSearch.trim().toLowerCase();

    const tiersHtml = dataset.tiers.map((group) => {
      const posFiltered = state.draftPos === 'ALL'
        ? group.players
        : group.players.filter((p) => p.position === state.draftPos);

      if (posFiltered.length === 0) return '';

      const availableCount = posFiltered.filter((p) => !takenSet.has(p.name) && !mineSet.has(p.name)).length;

      const visible = posFiltered.filter((p) => {
        const isDrafted = takenSet.has(p.name) || mineSet.has(p.name);
        if (state.hideDrafted && isDrafted) return false;
        if (state.targetsOnly && !targetSet.has(p.name)) return false;
        if (search && !p.name.toLowerCase().includes(search) && !p.position.toLowerCase().includes(search)) return false;
        return true;
      });

      if (visible.length === 0) return '';

      const color = getTierColor(group.tier);
      const scarce = availableCount > 0 && availableCount <= 2 && posFiltered.length >= 2;

      return `
        <div class="tier-group">
          <div class="tier-group-header" style="--tier-color:${color}">
            <div class="tier-heading-left">
              <span class="tier-pill" style="background:${color}">Tier ${group.tier}</span>
              <span class="tier-subcount">${availableCount} of ${posFiltered.length} available</span>
            </div>
            ${scarce ? `<span class="tier-scarcity-badge">${availableCount === 1 ? 'Last player in tier!' : 'Only 2 left in tier'}</span>` : ''}
          </div>
          <div class="player-list">
            ${visible.map((p) => {
              const isMine = mineSet.has(p.name);
              const isTaken = takenSet.has(p.name);
              const isTarget = targetSet.has(p.name);
              const isAvoid = avoidSet.has(p.name);
              const note = state.kit.notes[p.name] || '';
              const rowCls = [
                'player-row',
                isMine ? 'is-my-team' : '',
                isTaken ? 'is-taken' : '',
                isTarget && !isMine && !isTaken ? 'is-starred' : '',
                isAvoid ? 'is-avoid' : '',
              ].filter(Boolean).join(' ');

              return `
                <div class="${rowCls}">
                  <div class="player-main">
                    <span class="player-rank">#${p.rank}</span>
                    <span class="pos-badge pos-${escapeHtml(p.position)}">${escapeHtml(p.position)}</span>
                    <div class="player-info">
                      <div class="player-name-line">
                        <span class="player-name">${escapeHtml(p.name)}</span>
                        ${isMine ? '<span class="mine-tag">On My Team</span>' : ''}
                        ${isAvoid ? '<span class="avoid-tag">Do Not Draft</span>' : ''}
                      </div>
                      <div class="player-subline">
                        <span class="mono-stat">Avg #${p.avgRank}</span>
                        <span class="mono-stat">Range #${p.bestRank}–#${p.worstRank}</span>
                      </div>
                      ${note ? `<div class="player-note-preview">Note: ${escapeHtml(note)}</div>` : ''}
                    </div>
                  </div>
                  <div class="player-actions">
                    <button
                      type="button"
                      class="action-btn action-btn-mine ${isMine ? 'active' : ''}"
                      data-draft-mine="${escapeHtml(p.name)}"
                      data-draft-pos="${escapeHtml(p.position)}"
                      data-draft-tier="${p.tier}"
                    >${isMine ? '✓ My Team' : '+ My Team'}</button>
                    <button
                      type="button"
                      class="action-btn action-btn-taken ${isTaken ? 'active' : ''}"
                      data-draft-taken="${escapeHtml(p.name)}"
                    >${isTaken ? 'Undo Taken' : 'Taken'}</button>
                    <button
                      type="button"
                      class="icon-btn ${isTarget ? 'starred' : ''}"
                      data-draft-target="${escapeHtml(p.name)}"
                      title="Star as Draft Target"
                      aria-label="Star ${escapeHtml(p.name)}"
                    >${isTarget ? '★' : '☆'}</button>
                    <button
                      type="button"
                      class="icon-btn ${isAvoid ? 'avoided' : ''}"
                      data-draft-avoid="${escapeHtml(p.name)}"
                      title="Mark Do Not Draft"
                      aria-label="Avoid ${escapeHtml(p.name)}"
                    >⊘</button>
                    <button
                      type="button"
                      class="icon-btn ${note ? 'has-note' : ''}"
                      data-draft-note="${escapeHtml(p.name)}"
                      title="Add or edit note"
                      aria-label="Note for ${escapeHtml(p.name)}"
                    >✎</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).filter(Boolean);

    $('draft-tiers-container').innerHTML = tiersHtml.length
      ? tiersHtml.join('')
      : `<div class="empty-state"><h3>No players match these filters</h3><p>Try unchecking "Hide Drafted" or clearing your search.</p></div>`;
  }

  // ==================== DRAFT MUTATIONS + UNDO ====================
  function pushUndoSnapshot() {
    state.undoStack.push(JSON.stringify({
      draftedByOthers: state.kit.draftedByOthers,
      myTeam: state.kit.myTeam,
      targets: state.kit.targets,
      avoid: state.kit.avoid,
    }));
    if (state.undoStack.length > 40) state.undoStack.shift();
  }

  function undoLastAction() {
    if (state.undoStack.length === 0) return;
    const snap = JSON.parse(state.undoStack.pop());
    state.kit.draftedByOthers = snap.draftedByOthers;
    state.kit.myTeam = snap.myTeam;
    state.kit.targets = snap.targets;
    state.kit.avoid = snap.avoid;
    persistKit();
    renderDraftView();
    showToast('Last action undone.');
  }

  function ensureEditableOrPromptClone() {
    if (!state.sharedViewOnly) return true;
    showToast('This shared link is view-only.', 'Make My Editable Copy', cloneSharedKitToLocal);
    return false;
  }

  function toggleDraftedByOthers(playerName) {
    if (!ensureEditableOrPromptClone()) return;
    pushUndoSnapshot();
    const idx = state.kit.draftedByOthers.indexOf(playerName);
    if (idx >= 0) {
      state.kit.draftedByOthers.splice(idx, 1);
      showToast(`Restored ${playerName} to available pool.`);
    } else {
      state.kit.myTeam = state.kit.myTeam.filter((p) => p.name !== playerName);
      state.kit.draftedByOthers.push(playerName);
      showToast(`Marked ${playerName} as taken.`, 'Undo', undoLastAction);
    }
    persistKit();
    renderDraftView();
  }

  function toggleMyTeamPlayer(playerName, position, tier) {
    if (!ensureEditableOrPromptClone()) return;
    pushUndoSnapshot();
    const exists = state.kit.myTeam.some((p) => p.name === playerName);
    if (exists) {
      state.kit.myTeam = state.kit.myTeam.filter((p) => p.name !== playerName);
      showToast(`Removed ${playerName} from My Team.`);
    } else {
      state.kit.draftedByOthers = state.kit.draftedByOthers.filter((n) => n !== playerName);
      const pick = state.kit.draftedByOthers.length + state.kit.myTeam.length + 1;
      state.kit.myTeam.push({ name: playerName, position, tier: Number(tier) || 1, pick });
      showToast(`Drafted ${playerName} to My Team!`, 'Undo', undoLastAction);
    }
    persistKit();
    renderDraftView();
  }

  function toggleListMembership(listKey, playerName, addedMsg, removedMsg) {
    if (!ensureEditableOrPromptClone()) return;
    const arr = state.kit[listKey];
    const idx = arr.indexOf(playerName);
    if (idx >= 0) {
      arr.splice(idx, 1);
      if (removedMsg) showToast(removedMsg);
    } else {
      arr.push(playerName);
      if (addedMsg) showToast(addedMsg);
    }
    persistKit();
  }

  // ==================== CLOUD SYNC / SHARE ====================
  async function syncKitToCloud(silent = false) {
    const savingEl = $('share-saving-state');
    const boxEl = $('share-links-box');

    if (!silent) {
      savingEl.textContent = 'Saving your Draft Kit…';
      savingEl.classList.remove('hidden');
      boxEl.classList.add('hidden');
    }

    try {
      let kitId = state.syncMeta.kitId;
      let editKey = state.syncMeta.editKey;

      if (kitId && editKey) {
        const res = await fetch(`/api/kits/${encodeURIComponent(kitId)}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Kit-Edit-Key': editKey,
          },
          body: JSON.stringify(state.kit),
        });
        if (!res.ok) {
          // If expired/missing, create a fresh link
          kitId = null;
          editKey = null;
        }
      }

      if (!kitId || !editKey) {
        const res = await fetch('/api/kits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state.kit),
        });
        if (!res.ok) throw new Error('Save failed');
        const data = await res.json();
        kitId = data.kitId;
        editKey = data.editKey;
        saveSyncMeta(kitId, editKey);
      }

      const base = `${window.location.origin}/kit/${kitId}`;
      const syncUrl = `${base}#edit=${editKey}`;

      if (!silent) {
        $('input-sync-url').value = syncUrl;
        $('input-view-url').value = base;
        $('share-last-synced').textContent = `Synced at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
        savingEl.classList.add('hidden');
        boxEl.classList.remove('hidden');
      }
    } catch {
      if (!silent) {
        savingEl.textContent = 'Could not sync right now. Your kit is still safely auto-saved on this device.';
        savingEl.classList.remove('hidden');
      }
    }
  }

  function cloneSharedKitToLocal() {
    state.sharedViewOnly = false;
    state.sharedKitId = null;
    saveSyncMeta(null, null);
    state.kit.name = `${state.kit.name} (My Copy)`.slice(0, 80);
    $('shared-kit-banner').classList.add('hidden');
    window.history.replaceState({}, '', '/');
    persistKit();
    renderAll();
    showToast('Copied to your own editable Draft Kit!');
  }

  // ==================== SAMPLE DEMO MODE ====================
  async function toggleDemoMode() {
    if (state.demoActive) {
      state.demoActive = false;
      if (state.savedPreDemoKit) {
        state.kit = state.savedPreDemoKit;
        state.savedPreDemoKit = null;
      }
      state.comparePlayers = [];
      state.undoStack = [];
      $('demo-banner').classList.add('hidden');
      $('btn-toggle-demo').classList.remove('active');
      $('btn-demo-label').textContent = 'Try Demo';
      await renderAll();
      showToast('Exited Demo Mode — back to your personal board.');
      return;
    }

    state.savedPreDemoKit = JSON.parse(JSON.stringify(state.kit));
    state.demoActive = true;
    state.undoStack = [];
    $('demo-banner').classList.remove('hidden');
    $('btn-toggle-demo').classList.add('active');
    $('btn-demo-label').textContent = 'Demo On';

    const [weeklyBundle, draftData] = await Promise.all([
      ensureWeeklyBundle(state.kit.scoring),
      ensureDraftDataset(state.kit.scoring),
    ]);

    const demoKit = createEmptyKit(state.kit.scoring);
    demoKit.name = 'Sample 12-Team Draft (Pick #18)';

    // Populate realistic weekly roster & Quick Compare from live data
    if (weeklyBundle && weeklyBundle.positions) {
      const qb = weeklyBundle.positions.QB?.players || [];
      const rb = weeklyBundle.positions.RB?.players || [];
      const wr = weeklyBundle.positions.WR?.players || [];
      const te = weeklyBundle.positions.TE?.players || [];

      demoKit.weeklyRoster = [
        qb[0]?.name, qb[5]?.name,
        rb[0]?.name, rb[4]?.name, rb[9]?.name,
        wr[1]?.name, wr[6]?.name, wr[11]?.name,
        te[1]?.name,
      ].filter(Boolean);

      // Set up an immediate Start/Sit comparison using real players from the live feed
      const comparePool = rb.length >= 8 ? [rb[2], rb[6], rb[10]].map((p) => ({ ...p, position: 'RB' })) : [];
      state.comparePlayers = comparePool.filter((p) => p && p.name);
      state.weeklyPos = 'RB';
    }

    // Populate realistic mid-draft board that triggers live Tier-Drop alerts
    if (draftData && draftData.players.length > 25) {
      const top = draftData.players;
      const myPicks = [top[4], top[14]].filter(Boolean);
      const myNames = new Set(myPicks.map((p) => p.name));

      demoKit.myTeam = myPicks.map((p, i) => ({
        name: p.name,
        position: p.position,
        tier: p.tier,
        pick: i === 0 ? 5 : 15,
      }));

      // Mark most top 18 players taken except 1-2 in early tiers so Tier-Drop Watch lights up!
      demoKit.draftedByOthers = top
        .slice(0, 17)
        .filter((p, idx) => !myNames.has(p.name) && idx !== 1 && idx !== 8)
        .map((p) => p.name);

      demoKit.targets = [top[1], top[8], top[20], top[24]].filter(Boolean).map((p) => p.name);
      if (top[20]) {
        demoKit.notes[top[20].name] = 'Great value if still here in Round 3';
      }
    }

    state.kit = demoKit;
    await renderAll();
    showToast('Sample Demo loaded — try clicking Taken, + My Team, or Boris Chart!');
  }

  // ==================== MASTER RENDER & NAVIGATION ====================
  async function renderAll() {
    // Sync header active states
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      const active = btn.dataset.mode === state.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    document.querySelectorAll('.scoring-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scoring === state.kit.scoring);
    });

    $('view-weekly').classList.toggle('hidden', state.mode !== 'weekly');
    $('view-draft').classList.toggle('hidden', state.mode !== 'draft');

    if (state.mode === 'weekly') {
      await renderWeeklyView();
    } else {
      await renderDraftView();
    }
  }

  // ==================== EVENT LISTENERS ====================
  function wireEvents() {
    // Mode tabs
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = btn.dataset.mode;
        renderAll();
      });
    });

    $('brand-home-link').addEventListener('click', (e) => {
      e.preventDefault();
      state.mode = 'weekly';
      renderAll();
    });

    // Scoring format switcher
    document.querySelectorAll('.scoring-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextScoring = btn.dataset.scoring;
        if (state.kit.scoring === nextScoring) return;
        state.kit.scoring = nextScoring;
        state.comparePlayers = [];
        persistKit();
        renderAll();
        showToast(`Switched to ${nextScoring === 'HALF' ? '0.5 PPR' : nextScoring === 'PPR' ? 'Full PPR' : 'Standard'} scoring.`);
      });
    });

    // Demo toggle
    $('btn-toggle-demo').addEventListener('click', toggleDemoMode);
    $('btn-exit-demo').addEventListener('click', toggleDemoMode);

    // Shared kit actions
    $('btn-clone-shared').addEventListener('click', cloneSharedKitToLocal);
    $('btn-return-local').addEventListener('click', () => {
      state.sharedViewOnly = false;
      state.sharedKitId = null;
      state.kit = loadLocalKit();
      $('shared-kit-banner').classList.add('hidden');
      window.history.replaceState({}, '', '/');
      renderAll();
    });

    // Weekly position tabs
    $('weekly-position-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.pos-tab');
      if (!btn) return;
      state.weeklyPos = btn.dataset.pos;
      renderWeeklyView();
    });

    // Weekly display toggle (Cards vs Boris Chart)
    document.querySelectorAll('[data-weekly-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.weeklyView = btn.dataset.weeklyView;
        renderWeeklyView();
      });
    });

    $('weekly-filter-input').addEventListener('input', (e) => {
      state.weeklyFilter = e.target.value;
      renderWeeklyView();
    });

    // Weekly Quick Compare autocomplete
    const cmpInput = $('compare-search-input');
    const cmpDropdown = $('compare-suggestions');

    cmpInput.addEventListener('input', () => {
      const q = cmpInput.value.trim().toLowerCase();
      const bundle = state.weeklyBundles[state.kit.scoring];
      if (!q || !bundle) {
        cmpDropdown.classList.add('hidden');
        return;
      }
      const all = getAllWeeklyPlayers(bundle);
      const matches = all.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 8);
      if (matches.length === 0) {
        cmpDropdown.classList.add('hidden');
        return;
      }
      cmpDropdown.innerHTML = matches.map((p, idx) => `
        <button type="button" class="suggestion-item" data-sugg-idx="${idx}">
          <span>
            <span class="pos-badge pos-${escapeHtml(p.position)}">${escapeHtml(p.position)}</span>
            <strong>${escapeHtml(p.name)}</strong>
            ${p.matchup ? `<span class="matchup-tag">${escapeHtml(p.matchup)}</span>` : ''}
          </span>
          <span class="tier-pill" style="background:${getTierColor(p.tier)};font-size:11.5px;">Tier ${p.tier} • #${p.rank}</span>
        </button>
      `).join('');
      cmpDropdown._matches = matches;
      cmpDropdown.classList.remove('hidden');
    });

    cmpDropdown.addEventListener('click', (e) => {
      const btn = e.target.closest('.suggestion-item');
      if (!btn || !cmpDropdown._matches) return;
      const picked = cmpDropdown._matches[Number(btn.dataset.suggIdx)];
      if (picked) {
        addComparePlayer(picked);
        cmpInput.value = '';
        cmpDropdown.classList.add('hidden');
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-wrap')) {
        cmpDropdown.classList.add('hidden');
      }
    });

    $('btn-clear-compare').addEventListener('click', () => {
      state.comparePlayers = [];
      renderWeeklyCompare();
    });

    $('compare-cards').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-compare]');
      if (!btn) return;
      const [name, pos] = btn.dataset.removeCompare.split('::');
      state.comparePlayers = state.comparePlayers.filter((p) => !(p.name === name && p.position === pos));
      renderWeeklyCompare();
    });

    // Weekly player row actions (Compare + Star)
    $('weekly-cards-container').addEventListener('click', (e) => {
      const cmpBtn = e.target.closest('[data-weekly-compare]');
      if (cmpBtn) {
        const name = cmpBtn.dataset.weeklyCompare;
        const pos = cmpBtn.dataset.weeklyPos;
        const bundle = state.weeklyBundles[state.kit.scoring];
        const found = bundle?.positions?.[pos]?.players?.find((p) => p.name === name);
        if (found) addComparePlayer({ ...found, position: pos });
        return;
      }

      const starBtn = e.target.closest('[data-weekly-star]');
      if (starBtn) {
        const name = starBtn.dataset.weeklyStar;
        toggleListMembership('weeklyRoster', name, `Pinned ${name} to My Roster.`, `Removed ${name} from My Roster.`);
        renderWeeklyView();
      }
    });

    // Interactive Boris SVG chart click -> Compare
    $('weekly-chart-svg-wrap').addEventListener('click', (e) => {
      const row = e.target.closest('[data-chart-player]');
      if (!row) return;
      const name = row.dataset.chartPlayer;
      const bundle = state.weeklyBundles[state.kit.scoring];
      const found = bundle?.positions?.[state.weeklyPos]?.players?.find((p) => p.name === name);
      if (found) {
        addComparePlayer({ ...found, position: state.weeklyPos });
        showToast(`Added ${name} to Quick Compare.`);
      }
    });

    // Draft Kit controls
    $('draft-kit-name').addEventListener('input', (e) => {
      if (state.sharedViewOnly) return;
      state.kit.name = e.target.value.slice(0, 80);
      persistKit();
    });

    $('draft-position-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.pos-tab');
      if (!btn) return;
      state.draftPos = btn.dataset.dpos;
      renderDraftView();
    });

    $('draft-search-input').addEventListener('input', (e) => {
      state.draftSearch = e.target.value;
      renderDraftView();
    });

    $('chk-hide-drafted').addEventListener('change', (e) => {
      state.hideDrafted = e.target.checked;
      renderDraftView();
    });

    $('chk-targets-only').addEventListener('change', (e) => {
      state.targetsOnly = e.target.checked;
      renderDraftView();
    });

    $('btn-draft-undo').addEventListener('click', undoLastAction);
    $('btn-draft-print').addEventListener('click', () => window.print());

    $('btn-draft-reset').addEventListener('click', () => {
      if (!ensureEditableOrPromptClone()) return;
      if (!window.confirm('Reset all drafted picks, targets, and notes on this draft board?')) return;
      pushUndoSnapshot();
      state.kit.draftedByOthers = [];
      state.kit.myTeam = [];
      state.kit.targets = [];
      state.kit.avoid = [];
      state.kit.notes = {};
      persistKit();
      renderDraftView();
      showToast('Draft board reset to fresh Top 200.', 'Undo', undoLastAction);
    });

    // Jump to position from Tier-Drop alerts or Best Available cards
    const handleJumpPos = (e) => {
      const btn = e.target.closest('[data-jump-dpos]');
      if (!btn) return;
      state.draftPos = btn.dataset.jumpDpos;
      renderDraftView();
    };
    $('tier-alerts-list').addEventListener('click', handleJumpPos);
    $('best-available-grid').addEventListener('click', handleJumpPos);

    // Draft board player actions
    $('draft-tiers-container').addEventListener('click', (e) => {
      const mineBtn = e.target.closest('[data-draft-mine]');
      if (mineBtn) {
        toggleMyTeamPlayer(mineBtn.dataset.draftMine, mineBtn.dataset.draftPos, mineBtn.dataset.draftTier);
        return;
      }

      const takenBtn = e.target.closest('[data-draft-taken]');
      if (takenBtn) {
        toggleDraftedByOthers(takenBtn.dataset.draftTaken);
        return;
      }

      const targetBtn = e.target.closest('[data-draft-target]');
      if (targetBtn) {
        const name = targetBtn.dataset.draftTarget;
        toggleListMembership('targets', name, `Starred ${name} as a draft target.`, `Removed ${name} from targets.`);
        renderDraftView();
        return;
      }

      const avoidBtn = e.target.closest('[data-draft-avoid]');
      if (avoidBtn) {
        const name = avoidBtn.dataset.draftAvoid;
        toggleListMembership('avoid', name, `Marked ${name} as Do Not Draft.`, `Cleared Do Not Draft on ${name}.`);
        renderDraftView();
        return;
      }

      const noteBtn = e.target.closest('[data-draft-note]');
      if (noteBtn) {
        if (!ensureEditableOrPromptClone()) return;
        const name = noteBtn.dataset.draftNote;
        state.noteModalPlayer = name;
        $('modal-note-title').textContent = `Note: ${name}`;
        $('input-player-note').value = state.kit.notes[name] || '';
        $('modal-note').classList.remove('hidden');
        $('input-player-note').focus();
      }
    });

    // Remove player from My Team sidebar
    $('my-team-slots').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-mine]');
      if (!btn) return;
      toggleMyTeamPlayer(btn.dataset.removeMine, '', 1);
    });

    // League roster slots editor
    $('btn-edit-slots').addEventListener('click', () => {
      const editor = $('roster-slots-editor');
      editor.classList.toggle('hidden');
      if (!editor.classList.contains('hidden')) renderSlotsEditor();
    });

    $('slots-inputs-grid').addEventListener('change', (e) => {
      const input = e.target.closest('[data-slot-key]');
      if (!input) return;
      const val = Math.max(0, Math.min(12, Number.parseInt(input.value, 10) || 0));
      state.kit.rosterSlots[input.dataset.slotKey] = val;
      persistKit();
      renderDraftView();
    });

    // Mobile roster drawer toggle
    $('btn-mobile-roster-toggle').addEventListener('click', () => {
      const sidebar = $('draft-sidebar');
      const open = sidebar.classList.toggle('mobile-open');
      $('btn-mobile-roster-toggle').textContent = open ? 'Hide My Team' : 'View My Team';
    });

    // Share modal
    $('btn-draft-share').addEventListener('click', () => {
      if (state.demoActive) {
        showToast('Exit Demo Mode first to share your own personal Draft Kit.');
        return;
      }
      $('modal-share').classList.remove('hidden');
      syncKitToCloud(false);
    });

    $('btn-sync-now').addEventListener('click', () => syncKitToCloud(false));

    const copyInput = async (inputId, label) => {
      const val = $(inputId).value;
      try {
        await navigator.clipboard.writeText(val);
        showToast(`${label} copied to clipboard!`);
      } catch {
        $(inputId).select();
        document.execCommand('copy');
        showToast(`${label} copied!`);
      }
    };
    $('btn-copy-sync').addEventListener('click', () => copyInput('input-sync-url', 'Cross-device sync link'));
    $('btn-copy-view').addEventListener('click', () => copyInput('input-view-url', 'View-only share link'));

    // Note modal
    $('btn-save-note').addEventListener('click', () => {
      const player = state.noteModalPlayer;
      if (!player) return;
      const val = $('input-player-note').value.trim().slice(0, 200);
      if (val) {
        state.kit.notes[player] = val;
      } else {
        delete state.kit.notes[player];
      }
      persistKit();
      $('modal-note').classList.add('hidden');
      renderDraftView();
    });

    $('btn-delete-note').addEventListener('click', () => {
      const player = state.noteModalPlayer;
      if (!player) return;
      delete state.kit.notes[player];
      persistKit();
      $('modal-note').classList.add('hidden');
      renderDraftView();
    });

    // About modal
    $('btn-how-it-works').addEventListener('click', () => $('modal-about').classList.remove('hidden'));

    // Close modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.closeModal).classList.add('hidden'));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
      }
    });
  }

  // ==================== BOOT ====================
  async function init() {
    wireEvents();
    await checkSharedKitFromUrl();
    if (window.location.pathname === '/draft') {
      state.mode = 'draft';
    }
    await renderAll();
  }

  init();
})();
