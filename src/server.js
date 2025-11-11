/* DriftQI MVP — Paso 5: Imagen PNG + páginas demo (CORS habilitado) */
'use strict';

process.env.TZ = process.env.TIMEZONE || 'America/La_Paz';

const express = require('express');
const crypto = require('crypto');
const { createClient } = require('redis');
const QRCode = require('qrcode');
const cors = require('cors');
const { BnbClient } = require('./bnb/client');

const app = express();
app.set('trust proxy', 1);

// CORS abierto para MVP (si luego quieres restringir, lo afinamos)
app.use(cors());

// --- Capturar rawBody para firma HMAC ---
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = Buffer.from(buf); }
}));
app.use(express.urlencoded({ extended: true }));

// Servir estáticos (páginas demo)
app.use(express.static('public', { index: false, extensions: ['html'] }));

const startedAt = new Date();

// ---------- Config Redis ----------
const REDIS_URL = process.env.REDIS_URL || 'redis://driftqi-redis:6379/0';
const QR_TTL_SEC = Number(process.env.QR_TTL_SEC || 60 * 60 * 24 * 7); // 7 días
const PENDING_SET = 'qr:pending';
const BNB_TTL_SEC = Number(process.env.BNB_QR_TTL_SEC || 60 * 60 * 24 * 7); // 7 días

let redis;
async function initRedis() {
  if (redis && redis.isOpen) return redis;
  redis = createClient({ url: REDIS_URL });
  redis.on('error', (err) => console.error('Redis error:', err));
  await redis.connect();
  return redis;
}

// ---------------- Utils ----------------
function genId(prefix = 'qr') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
function nowIso() { return new Date().toISOString(); }

function hmacHex(base, secret) {
  return crypto.createHmac('sha256', String(secret || '')).update(base).digest('hex');
}
function timingSafeEqual(a, b) {
  const aBuf = Buffer.from(String(a), 'utf8');
  const bBuf = Buffer.from(String(b), 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}
function requireSecret() {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    throw new Error('WEBHOOK_SECRET no configurado');
  }
  return secret;
}

// ---------------- Store ops (QR local) ----------------
async function saveQR(qr) {
  const r = await initRedis();
  const key = `qr:${qr.id}`;
  await r.set(key, JSON.stringify(qr), { EX: QR_TTL_SEC });
  if (qr.status === 'PENDING') {
    await r.sAdd(PENDING_SET, qr.id);
  } else {
    await r.sRem(PENDING_SET, qr.id);
  }
}
async function getQR(id) {
  const r = await initRedis();
  const raw = await r.get(`qr:${id}`);
  return raw ? JSON.parse(raw) : null;
}

// ---------------- Store ops (BNB QR) ----------------
async function saveBnbQR(rec) {
  const r = await initRedis();
  await r.set(`bnbqr:${rec.id}`, JSON.stringify(rec), { EX: BNB_TTL_SEC });
}
async function getBnbQR(id) {
  const r = await initRedis();
  const raw = await r.get(`bnbqr:${id}`);
  return raw ? JSON.parse(raw) : null;
}

// --------------- Endpoints básicos ---------------
app.get('/health', async (_req, res) => {
  try {
    const r = await initRedis();
    const pong = await r.ping();
    const bnbSimulate = String(process.env.BNB_SIMULATE ?? 'true').toLowerCase() !== 'false';
    res.json({
      ok: true,
      service: 'driftqi-api',
      node: process.version,
      uptimeSec: Math.floor(process.uptime()),
      startedAt: startedAt.toISOString(),
      now: nowIso(),
      hasWebhookSecret: Boolean(process.env.WEBHOOK_SECRET),
      redis: { url: REDIS_URL, ping: pong },
      bnb: {
        simulate: bnbSimulate,
        configured: Boolean(process.env.BNB_BASE_URL)
      }
    });
  } catch (e) {
    console.error('health error:', e?.message);
    res.status(500).json({ ok: false, error: 'health_failed', detail: String(e?.message || e) });
  }
});

app.get('/', (_req, res) => {
  res.type('text/plain').send('DriftQI API - MVP up ✅');
});

// --------------- Endpoints de QR LOCAL ---------------
app.post('/qr', async (req, res) => {
  try {
    const {
      amount,
      currency = 'BOB',
      singleUse = true,
      gloss = '',
      expirationDate = null
    } = req.body || {};

    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ ok: false, error: 'invalid_amount' });
    }

    const id = genId('qr');
    const qr = {
      id,
      status: 'PENDING',
      amount: amt,
      currency,
      singleUse: !!singleUse,
      gloss: String(gloss || ''),
      expirationDate: expirationDate ? String(expirationDate) : null,
      voucherId: null,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };

    await saveQR(qr);

    const examplePayload = JSON.stringify({
      QrId: id,
      VoucherId: 'VOUCHER-123',
      Amount: amt.toFixed(2),
      Currency: currency,
      TransactionDateTime: '2025-11-11 12:34:56'
    });

    res.json({
      ok: true,
      qr,
      exampleWebhook: {
        url: 'https://driftqi.kurukin.com/webhooks/bnb',
        requiredHeaders: ['Content-Type: application/json', 'X-BNB-Signature', '(opcional) X-BNB-Timestamp'],
        body: examplePayload
      }
    });
  } catch (e) {
    console.error('POST /qr error:', e?.message);
    res.status(500).json({ ok: false, error: 'internal_error' });
  }
});

app.get('/qr/:id/status', async (req, res) => {
  try {
    const id = req.params.id;
    const qr = await getQR(id);
    if (!qr) return res.status(404).json({ ok: false, error: 'qr_not_found' });

    res.json({
      ok: true,
      qr: {
        id: qr.id,
        status: qr.status,
        voucherId: qr.voucherId,
        amount: qr.amount,
        currency: qr.currency,
        updatedAt: qr.updatedAt
      }
    });
  } catch (e) {
    console.error('GET /qr/:id/status error:', e?.message);
    res.status(500).json({ ok: false, error: 'internal_error' });
  }
});

// Imagen PNG para QR LOCAL (generada on-the-fly)
app.get('/qr/:id/image', async (req, res) => {
  try {
    const id = req.params.id;
    const qr = await getQR(id);
    if (!qr) return res.status(404).send('Not found');

    // Para demo: codificamos un payload simple
    const payload = JSON.stringify({ provider: 'LOCAL', id: qr.id, amount: qr.amount, currency: qr.currency });
    const png = await QRCode.toBuffer(payload, { errorCorrectionLevel: 'M' });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  } catch (e) {
    console.error('GET /qr/:id/image error:', e?.message);
    res.status(500).send('error');
  }
});

// --------------- Webhook con HMAC ---------------
app.post('/webhooks/bnb', async (req, res) => {
  let computed = '';
  try {
    const secret = requireSecret();

    const signature = req.get('X-BNB-Signature') || req.get('x-bnb-signature') || '';
    if (!signature) {
      return res.status(401).json({ ok: false, error: 'missing_signature' });
    }

    const ts = req.get('X-BNB-Timestamp') || req.get('x-bnb-timestamp') || '';
    const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    const base = ts ? `${ts}.${raw}` : raw;

    computed = hmacHex(base, secret);
    if (!timingSafeEqual(signature, computed)) {
      return res.status(401).json({ ok: false, error: 'invalid_signature' });
    }

    const { QrId, qrId, VoucherId, voucherId } = req.body || {};
    const id = String(QrId || qrId || '');
    const voucher = VoucherId || voucherId || null;
    if (!id) {
      return res.status(400).json({ ok: false, error: 'missing_qrid' });
    }

    const qr = await getQR(id);
    if (!qr) {
      return res.json({ ok: true, ignored: true, reason: 'qr_not_found' });
    }

    if (qr.status !== 'PAID') {
      qr.status = 'PAID';
      qr.voucherId = voucher;
      qr.updatedAt = nowIso();
      await saveQR(qr);
    }

    return res.json({ ok: true, id: qr.id, status: qr.status, voucherId: qr.voucherId });
  } catch (e) {
    console.error('Webhook error:', e?.message, { computed });
    return res.status(500).json({ ok: false, error: 'internal_error' });
  }
});

// --------------- Endpoints BNB (SIMULATE por defecto) ---------------
const bnbClient = new BnbClient();

app.post('/bnb/qr', async (req, res) => {
  try {
    const { amount, currency = 'BOB', singleUse = true, gloss = '', expirationDate = null, destinationAccountId = null } = req.body || {};
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ ok: false, error: 'invalid_amount' });
    }

    const created = await bnbClient.generateQR({ amount: amt, currency, singleUse, gloss, expirationDate, destinationAccountId });

    const record = {
      id: created.id,
      provider: 'BNB',
      status: created.statusId === 2 ? 'PAID' : 'PENDING',
      amount: created.amount,
      currency: created.currency,
      gloss,
      imageBase64: created.imageBase64 || null, // si viene del banco, lo guardamos
      voucherId: null,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    await saveBnbQR(record);

    res.json({ ok: true, bnb: created, record });
  } catch (e) {
    console.error('POST /bnb/qr error:', e?.message);
    res.status(500).json({ ok: false, error: 'internal_error' });
  }
});

app.get('/bnb/qr/:id/status', async (req, res) => {
  try {
    const id = req.params.id;
    const status = await bnbClient.getQRStatus(id);

    const existing = (await getBnbQR(id)) || { id, provider: 'BNB', createdAt: nowIso() };
    existing.status = status.statusId === 2 ? 'PAID' : (status.statusId === 3 ? 'EXPIRED' : 'PENDING');
    existing.voucherId = status.voucherId || existing.voucherId || null;
    existing.updatedAt = nowIso();
    await saveBnbQR(existing);

    res.json({ ok: true, status, record: existing });
  } catch (e) {
    console.error('GET /bnb/qr/:id/status error:', e?.message);
    res.status(500).json({ ok: false, error: 'internal_error' });
  }
});

// Imagen PNG para BNB (usa imageBase64 si existe; si no, genera un QR del payload)
app.get('/bnb/qr/:id/image', async (req, res) => {
  try {
    const id = req.params.id;
    const rec = await getBnbQR(id);
    if (!rec) return res.status(404).send('Not found');

    if (rec.imageBase64) {
      // puede venir "data:image/png;base64,..." o base64 pelado
      const base64 = rec.imageBase64.includes(',') ? rec.imageBase64.split(',')[1] : rec.imageBase64;
      const buf = Buffer.from(base64, 'base64');
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'no-store');
      return res.send(buf);
    }

    const payload = JSON.stringify({ provider: 'BNB', id: rec.id, amount: rec.amount, currency: rec.currency });
    const png = await QRCode.toBuffer(payload, { errorCorrectionLevel: 'M' });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  } catch (e) {
    console.error('GET /bnb/qr/:id/image error:', e?.message);
    res.status(500).send('error');
  }
});

// --------------- Manejo de errores ---------------
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ ok: false, error: 'internal_error' });
});

// --------------- Start & Shutdown ----------------
const PORT = parseInt(process.env.PORT || '4000', 10);
const server = app.listen(PORT, () => {
  console.log(`DriftQI listening on port ${PORT}`);
});

function shutdown(sig) {
  return () => {
    console.log(`Received ${sig}, closing server...`);
    server.close(async () => {
      try { if (redis && redis.isOpen) await redis.quit(); } catch (_e) {}
      console.log('Server closed. Bye.');
      process.exit(0);
    });
  };
}
process.on('SIGINT', shutdown('SIGINT'));
process.on('SIGTERM', shutdown('SIGTERM'));
