const { Queue } = require('bullmq');
const logger = require('./logger');

let auditQueue = null;

function getQueue() {
  if (auditQueue) return auditQueue;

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

  auditQueue = new Queue('audits', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 30000 },
      removeOnComplete: 100,
      removeOnFail: 50,
    },
  });

  auditQueue.on('error', err => {
    logger.error('Queue error', { error: err.message });
  });

  return auditQueue;
}

async function enqueueAudit(auditId, url, email, paymentIntent) {
  try {
    const queue = getQueue();
    await queue.add('audit', { auditId, url, email, paymentIntent }, { jobId: auditId });
    logger.info('Audit enqueued', { auditId, url });
  } catch (err) {
    // If Redis is unavailable, log warning (pipeline falls back to in-process)
    logger.warn('Failed to enqueue audit — falling back to in-process', { error: err.message });
    throw err;
  }
}

module.exports = { getQueue, enqueueAudit };
