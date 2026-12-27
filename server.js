const express = require('express');
const compression = require('compression');
const path = require('path');
const { fetchTierDataset, fetchWeeklyBundle, WEEKLY_POSITIONS } = require('./lib/s3Tiers');
const { createStore } = require('./lib/kitStore');

const app = express();
const store = createStore();

app.disable('x-powered-by');
app.use(compression());
app.use(express.json({ limit: '100kb' }));

// Simple in-memory rate limiter for kit mutations to protect free-tier quotas
const rateBuckets = new Map();
function rateLimit(maxPerMinute = 30) {
  return (req, res, next) => {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();
    const now = Date.now();
    const bucket = rateBuckets.get(ip) || { count: 0, resetAt: now + 60000 };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 60000;
    }
    bucket.count += 1;
    rateBuckets.set(ip, bucket);
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (now > v.resetAt) rateBuckets.delete(k);
      }
    }
    if (bucket.count > maxPerMinute) {
      return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    }
    return next();
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.get('/api/tiers', async (req, res) => {
  try {
    const mode = req.query.mode === 'draft' ? 'draft' : 'weekly';
    const scoring = String(req.query.scoring || 'HALF').toUpperCase();
    const position = mode === 'draft' ? 'ALL' : String(req.query.pos || 'QB').toUpperCase();

    if (mode === 'weekly' && !WEEKLY_POSITIONS.includes(position)) {
      return res.status(400).json({ error: `Invalid position. Choose one of: ${WEEKLY_POSITIONS.join(', ')}` });
    }

    const data = await fetchTierDataset({
      mode,
      scoring,
      position,
      snapshotStore: store,
    });

    res.set('Cache-Control', 'public, max-age=300, s-maxage=900');
    return res.json(data);
  } catch (err) {
    console.error('[GET /api/tiers] Error:', err.message);
    return res.status(502).json({
      error: 'Unable to load tier data right now. Please try again shortly.',
    });
  }
});

app.get('/api/tiers/weekly-bundle', async (req, res) => {
  try {
    const scoring = String(req.query.scoring || 'HALF').toUpperCase();
    const bundle = await fetchWeeklyBundle({ scoring, snapshotStore: store });
    res.set('Cache-Control', 'public, max-age=300, s-maxage=900');
    return res.json(bundle);
  } catch (err) {
    console.error('[GET /api/tiers/weekly-bundle] Error:', err.message);
    return res.status(502).json({
      error: 'Unable to load weekly tiers right now. Please try again shortly.',
    });
  }
});

app.post('/api/kits', rateLimit(20), async (req, res) => {
  try {
    const result = await store.createKit(req.body);
    return res.status(201).json(result);
  } catch (err) {
    console.error('[POST /api/kits] Error:', err.message);
    return res.status(500).json({ error: 'Could not save draft kit. Please try again.' });
  }
});

app.get('/api/kits/:kitId', async (req, res) => {
  try {
    const kit = await store.getKit(req.params.kitId);
    if (!kit) {
      return res.status(404).json({ error: 'Draft kit not found. Check the link and try again.' });
    }
    res.set('Cache-Control', 'no-store');
    return res.json({ kit });
  } catch (err) {
    console.error('[GET /api/kits/:kitId] Error:', err.message);
    return res.status(500).json({ error: 'Could not load shared draft kit.' });
  }
});

app.put('/api/kits/:kitId', rateLimit(40), async (req, res) => {
  try {
    const editKey = req.headers['x-kit-edit-key'];
    const result = await store.updateKit(req.params.kitId, editKey, req.body);
    if (result.status === 'not_found') {
      return res.status(404).json({ error: 'Draft kit not found.' });
    }
    if (result.status === 'forbidden') {
      return res.status(403).json({
        error: 'This link is view-only. Save a copy to create your own editable kit.',
      });
    }
    return res.json({ kit: result.kit });
  } catch (err) {
    console.error('[PUT /api/kits/:kitId] Error:', err.message);
    return res.status(500).json({ error: 'Could not sync draft kit.' });
  }
});

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir, { maxAge: '5m' }));

// SPA fallback for /kit/:kitId and clean URLs
app.get(['/', '/weekly', '/draft', '/kit/:kitId'], (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

const port = Number.parseInt(process.env.PORT, 10) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Boris Chen Tiers Dashboard listening on http://localhost:${port}`);
});
