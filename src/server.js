require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const logger = require('./services/logger');

const app = express();

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://js.stripe.com', 'https://cdn.tailwindcss.com', "'unsafe-inline'"],
      frameSrc: ['https://js.stripe.com'],
      connectSrc: ["'self'", 'https://api.stripe.com'],
      imgSrc: ["'self'", 'data:'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
    },
  },
}));

// CORS
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3000').split(',');
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));

// Correlation ID middleware
app.use((req, res, next) => {
  req.correlationId = uuidv4();
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
});

// HTTP request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.http(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  });
  next();
});

// IMPORTANT: Mount webhook route with raw body parser BEFORE global express.json()
// Stripe requires the raw body for signature verification
app.use('/api/webhook', express.raw({ type: 'application/json' }));

// Global JSON body parser (does NOT apply to /api/webhook)
app.use(express.json({ limit: '1mb' }));

// Static files
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', require('./routes/api'));

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Global error handler
app.use((err, req, res, next) => {
  const status = err.status || 500;
  logger.error(err.message, {
    correlationId: req.correlationId,
    stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
  });
  res.status(status).json({
    error: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  logger.info(`SEO Audit Service running on port ${PORT}`, { env: process.env.NODE_ENV });
});

module.exports = app;
