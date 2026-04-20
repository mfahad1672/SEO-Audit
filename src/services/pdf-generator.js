const puppeteer = require('puppeteer');
const handlebars = require('handlebars');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

// Compile template once at module load
const templateSource = fs.readFileSync(
  path.join(__dirname, '../../templates/report.hbs'),
  'utf8'
);
const template = handlebars.compile(templateSource);

// Handlebars helpers
handlebars.registerHelper('scoreColor', score =>
  score >= 80 ? '#16a34a' : score >= 50 ? '#d97706' : '#dc2626'
);
handlebars.registerHelper('statusIcon', status =>
  status === 'pass' ? '✓' : status === 'fail' ? '✗' : '⚠'
);
handlebars.registerHelper('eq', (a, b) => a === b);
handlebars.registerHelper('capitalize', str =>
  str ? str.charAt(0).toUpperCase() + str.slice(1) : ''
);

function scoreColorClass(score) {
  return score >= 80 ? 'score-green' : score >= 50 ? 'score-orange' : 'score-red';
}

function scoreBarClass(score) {
  return score >= 80 ? 'bar-green' : score >= 50 ? 'bar-orange' : 'bar-red';
}

function scoreLabel(score) {
  return score >= 80 ? 'Good' : score >= 60 ? 'Needs Improvement' : score >= 40 ? 'Poor' : 'Critical';
}

async function generateReport(auditData) {
  const { url, score, categories, ai } = auditData;
  const circumference = 2 * Math.PI * 54;
  const scoreColor = score >= 80 ? '#16a34a' : score >= 50 ? '#d97706' : '#dc2626';

  const categoryLabels = {
    meta: 'Meta & On-Page',
    headings: 'Headings & Content',
    performance: 'Performance',
    security: 'Security',
    images: 'Images',
    links: 'Links',
  };

  const categoryScores = Object.entries(categoryLabels).map(([key, label]) => ({
    key,
    label,
    score: categories[key]?.score || 0,
    colorClass: scoreColorClass(categories[key]?.score || 0),
    barClass: scoreBarClass(categories[key]?.score || 0),
  }));

  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = url;
  }

  const templateData = {
    url,
    hostname,
    score,
    scoreColor,
    scoreOffset: circumference * (1 - score / 100),
    circumference: circumference.toFixed(2),
    scoreLabel: scoreLabel(score),
    generatedAt: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    baseUrl: process.env.BASE_URL || 'https://seoaudit.app',
    categories,
    categoryScores,
    ai: ai || {
      summary: 'SEO audit completed.',
      scoreInterpretation: `Score: ${score}/100`,
      recommendations: [],
      quickWins: [],
      positives: [],
    },
  };

  const html = template(templateData);

  logger.info('Generating PDF report', { url, score });
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--ignore-certificate-errors'],
    });
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '15mm', right: '12mm', bottom: '15mm', left: '12mm' },
    });

    logger.info('PDF generated', { url, bytes: pdfBuffer.length });
    return pdfBuffer;
  } finally {
    if (browser) await browser.close();
  }
}

module.exports = { generateReport };
