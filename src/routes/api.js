const express = require('express');
const rateLimit = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');
const Stripe = require('stripe');
const { runAudit, checkMeta, checkHeadings } = require('../services/crawler');
const { getRecommendations } = require('../services/ai-analyzer');
const { generateReport } = require('../services/pdf-generator');
const { sendReport } = require('../services/emailer');
const { isSafeUrl } = require('../services/validator');
const { createAudit, updateAudit, getAudit } = require('../services/store');
const logger = require('../services/logger');

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// In-memory audit store (replaced by SQLite in Phase 6)
const auditStore = new Map();

// Rate limiter for /api/demo — 3 requests per hour per IP
const demoLimiter = rateLimit({
  windowMs: parseInt(process.env.DEMO_RATE_LIMIT_WINDOW_MS || '3600000'),
  max: parseInt(process.env.DEMO_RATE_LIMIT_MAX || '3'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many demo requests. Please wait before trying again.' },
});

// ─── Validation helpers ────────────────────────────────────────────────────────

function isValidUrl(str) {
  try {
    const u = new URL(str);
    return ['http:', 'https:'].includes(u.protocol);
  } catch {
    return false;
  }
}

function isValidEmail(str) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
}

// ─── POST /api/checkout ────────────────────────────────────────────────────────

router.post('/checkout', async (req, res, next) => {
  try {
    const { url, email } = req.body || {};

    if (!url || !isValidUrl(url)) {
      return res.status(400).json({ error: 'Invalid URL. Must start with http:// or https://' });
    }
    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ error: 'Invalid email address.' });
    }

    // SSRF protection
    const urlCheck = await isSafeUrl(url);
    if (!urlCheck.safe) {
      return res.status(400).json({ error: `URL not allowed: ${urlCheck.reason}` });
    }

    const auditId = uuidv4();

    // Initialize audit record
    auditStore.set(auditId, { status: 'pending', progress: 0, url, email, createdAt: new Date().toISOString() });
    try { createAudit(auditId, url, email, null); } catch (e) { /* Store may not be ready — in-memory fallback active */ }

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: `SEO Audit Report`,
            description: `Full SEO analysis for ${new URL(url).hostname}`,
          },
          unit_amount: parseInt(process.env.STRIPE_PRICE || '500'),
        },
        quantity: 1,
      }],
      mode: 'payment',
      customer_email: email,
      success_url: `${process.env.BASE_URL}/success.html?id=${auditId}`,
      cancel_url: `${process.env.BASE_URL}/?cancelled=true`,
      metadata: { auditId, url, email },
    });

    logger.info('Checkout session created', { auditId, url, sessionId: session.id });
    res.json({ sessionId: session.id, auditId });
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/webhook ─────────────────────────────────────────────────────────
// Note: express.raw() is applied to this route in server.js BEFORE express.json()

router.post('/webhook', async (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    logger.warn('Webhook signature verification failed', { error: err.message });
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const { auditId, url, email } = session.metadata || {};
    const paymentIntent = session.payment_intent;

    if (!auditId || !url || !email) {
      logger.error('Webhook missing metadata', { sessionId: session.id });
      return res.json({ received: true });
    }

    // Idempotency: skip if already processing or complete
    const existing = auditStore.get(auditId);
    if (existing && existing.status !== 'pending') {
      logger.info('Duplicate webhook ignored', { auditId, status: existing.status });
      return res.json({ received: true });
    }

    // Respond to Stripe BEFORE async processing (must respond within 5s)
    res.json({ received: true });

    // Fire-and-forget audit pipeline
    processAudit(auditId, url, email, paymentIntent).catch(err => {
      logger.error('Audit pipeline failed', { auditId, error: err.message, stack: err.stack });
    });
  } else {
    res.json({ received: true });
  }
});

// ─── GET /api/status/:id ───────────────────────────────────────────────────────

router.get('/status/:id', (req, res) => {
  // Check in-memory store first (most current), fall back to SQLite
  let audit = auditStore.get(req.params.id);
  if (!audit) {
    try { audit = getAudit(req.params.id); } catch (e) { /* SQLite unavailable */ }
  }
  if (!audit) {
    return res.status(404).json({ error: 'Audit not found.' });
  }
  res.json(audit);
});

// ─── POST /api/demo ────────────────────────────────────────────────────────────

router.post('/demo', demoLimiter, async (req, res, next) => {
  try {
    const { url } = req.body || {};

    if (!url || !isValidUrl(url)) {
      return res.status(400).json({ error: 'Invalid URL. Must start with http:// or https://' });
    }

    // SSRF protection
    const urlCheck = await isSafeUrl(url);
    if (!urlCheck.safe) {
      return res.status(400).json({ error: `URL not allowed: ${urlCheck.reason}` });
    }

    let browser;
    const puppeteer = require('puppeteer');
    try {
      browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--ignore-certificate-errors'],
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 800 });
      await page.setUserAgent('Mozilla/5.0 (compatible; SEOAuditBot/1.0)');

      const response = await page.goto(url, { waitUntil: 'networkidle2', timeout: 20000 });

      const [meta, headings] = await Promise.all([
        checkMeta(page, response),
        checkHeadings(page),
      ]);

      const previewScore = Math.round(meta.score * 0.20 + headings.score * 0.15) / 0.35;

      res.json({
        url,
        previewScore: Math.round(previewScore),
        categories: { meta, headings },
        gated: ['performance', 'security', 'images', 'links'],
        message: 'Unlock the full report with Performance, Security, Images, and Links analysis.',
      });
    } finally {
      if (browser) await browser.close();
    }
  } catch (err) {
    logger.warn('Demo scan failed', { url: req.body?.url, error: err.message });
    next(err);
  }
});

// ─── Audit pipeline ────────────────────────────────────────────────────────────

function setStatus(auditId, url, email, paymentIntent, status, progress, extra = {}) {
  const record = { status, progress, url, email, paymentIntent, ...extra };
  auditStore.set(auditId, record);
  try { updateAudit(auditId, { status, progress, score: extra.score || null, error: extra.error || null }); }
  catch (e) { /* SQLite unavailable — in-memory store is authoritative */ }
}

async function processAudit(auditId, url, email, paymentIntent) {
  logger.info('Starting audit pipeline', { auditId, url });

  try {
    setStatus(auditId, url, email, paymentIntent, 'crawling', 20);
    const auditData = await runAudit(url);

    setStatus(auditId, url, email, paymentIntent, 'analyzing', 50);
    const recommendations = await getRecommendations(auditData);

    const fullData = { ...auditData, ai: recommendations };

    setStatus(auditId, url, email, paymentIntent, 'generating', 75);
    const pdfBuffer = await generateReport(fullData);

    setStatus(auditId, url, email, paymentIntent, 'sending', 90);
    await sendReport(email, url, pdfBuffer, auditData.score);

    setStatus(auditId, url, email, paymentIntent, 'complete', 100, {
      score: auditData.score,
      completedAt: new Date().toISOString(),
    });

    logger.info('Audit pipeline complete', { auditId, url, score: auditData.score });
  } catch (err) {
    logger.error('Audit pipeline error', { auditId, url, error: err.message });
    setStatus(auditId, url, email, paymentIntent, 'failed', 0, {
      error: err.message,
      failedAt: new Date().toISOString(),
    });
    throw err;
  }
}

module.exports = router;
module.exports.processAudit = processAudit;
module.exports.auditStore = auditStore;
