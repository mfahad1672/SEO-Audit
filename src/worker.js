require('dotenv').config();

const { Worker } = require('bullmq');
const { processAudit } = require('./routes/api');
const { updateAudit } = require('./services/store');
const { sendReport } = require('./services/emailer');
const logger = require('./services/logger');

const connection = {
  host: (() => {
    try { return new URL(process.env.REDIS_URL || 'redis://127.0.0.1:6379').hostname; }
    catch { return '127.0.0.1'; }
  })(),
  port: (() => {
    try { return parseInt(new URL(process.env.REDIS_URL || 'redis://127.0.0.1:6379').port) || 6379; }
    catch { return 6379; }
  })(),
};

const worker = new Worker('audits', async (job) => {
  const { auditId, url, email, paymentIntent } = job.data;
  logger.info('Worker processing job', { auditId, url, attempt: job.attemptsMade + 1 });
  await processAudit(auditId, url, email, paymentIntent);
}, {
  connection,
  concurrency: 2, // Max 2 concurrent Puppeteer instances
});

worker.on('completed', (job) => {
  logger.info('Job completed', { jobId: job.id, auditId: job.data.auditId });
});

worker.on('failed', async (job, err) => {
  logger.error('Job failed', { jobId: job.id, auditId: job.data?.auditId, error: err.message, attempts: job.attemptsMade });

  // On final failure (exhausted all attempts): send failure email
  if (job.attemptsMade >= job.opts.attempts) {
    const { auditId, url, email, paymentIntent } = job.data;
    logger.warn('All retry attempts exhausted — sending failure notification', { auditId });

    // Update store to failed
    try { updateAudit(auditId, { status: 'failed', progress: 0, error: err.message }); }
    catch (e) { logger.error('Failed to update store on job failure', { error: e.message }); }

    // Send failure email
    try {
      const nodemailer = require('nodemailer');
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587'),
        secure: process.env.SMTP_PORT === '465',
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });

      let hostname = url;
      try { hostname = new URL(url).hostname; } catch {}

      await transporter.sendMail({
        from: `"SEO Audit" <${process.env.FROM_EMAIL}>`,
        replyTo: process.env.REPLY_TO,
        to: email,
        subject: 'SEO Audit — Processing Issue',
        text: `We encountered an error processing your SEO audit for ${hostname}.\n\nYou will receive a full refund within 2-3 business days, or reply to this email to reschedule your audit at no additional charge.\n\nWe apologize for the inconvenience.\n\nAudit ID: ${auditId}`,
      });

      // Attempt Stripe refund if payment intent is available
      if (paymentIntent && process.env.STRIPE_SECRET_KEY) {
        try {
          const Stripe = require('stripe');
          const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
          await stripe.refunds.create({ payment_intent: paymentIntent });
          logger.info('Stripe refund issued', { auditId, paymentIntent });
        } catch (refundErr) {
          logger.error('Stripe refund failed — manual action required', { auditId, paymentIntent, error: refundErr.message });
        }
      }
    } catch (emailErr) {
      logger.error('Failed to send failure email', { auditId, error: emailErr.message });
    }
  }
});

worker.on('error', (err) => {
  logger.error('Worker error', { error: err.message });
});

logger.info('SEO Audit Worker started', { concurrency: 2 });

// Graceful shutdown
async function shutdown() {
  logger.info('Worker shutting down...');
  await worker.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
