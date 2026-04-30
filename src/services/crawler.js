const puppeteer = require('puppeteer');
const https = require('https');
const http = require('http');
const logger = require('./logger');

const WEIGHTS = {
  meta: 0.20,
  headings: 0.15,
  performance: 0.25,
  security: 0.20,
  images: 0.10,
  links: 0.10,
};

// ─── Meta & On-Page ────────────────────────────────────────────────────────────

async function checkMeta(page, response) {
  const checks = [];

  const meta = await page.evaluate(() => {
    const get = (sel, attr = 'content') => {
      const el = document.querySelector(sel);
      return el ? (attr === 'text' ? el.textContent.trim() : el.getAttribute(attr)) : null;
    };
    return {
      title: document.title || null,
      description: get('meta[name="description"]'),
      ogTitle: get('meta[property="og:title"]'),
      ogDescription: get('meta[property="og:description"]'),
      ogImage: get('meta[property="og:image"]'),
      canonical: get('link[rel="canonical"]', 'href'),
      robotsMeta: get('meta[name="robots"]'),
      viewport: get('meta[name="viewport"]'),
      lang: document.documentElement.lang || null,
    };
  });

  // Title
  if (!meta.title) {
    checks.push({ id: 'title-present', label: 'Title tag', status: 'fail', value: 'Missing', details: 'Page has no <title> tag.' });
  } else if (meta.title.length < 20 || meta.title.length > 70) {
    checks.push({ id: 'title-length', label: 'Title tag length (20–70 chars)', status: 'warn', value: `${meta.title.length} chars`, details: `"${meta.title.slice(0, 60)}${meta.title.length > 60 ? '…' : ''}"` });
  } else {
    checks.push({ id: 'title-length', label: 'Title tag length (20–70 chars)', status: 'pass', value: `${meta.title.length} chars`, details: `"${meta.title.slice(0, 60)}"` });
  }

  // Meta description
  if (!meta.description) {
    checks.push({ id: 'desc-present', label: 'Meta description', status: 'fail', value: 'Missing', details: 'No meta description found.' });
  } else if (meta.description.length < 70 || meta.description.length > 170) {
    checks.push({ id: 'desc-length', label: 'Meta description length (70–170 chars)', status: 'warn', value: `${meta.description.length} chars`, details: `"${meta.description.slice(0, 80)}…"` });
  } else {
    checks.push({ id: 'desc-length', label: 'Meta description length (70–170 chars)', status: 'pass', value: `${meta.description.length} chars`, details: `"${meta.description.slice(0, 80)}"` });
  }

  // Open Graph
  const ogPresent = !!(meta.ogTitle && meta.ogDescription && meta.ogImage);
  checks.push({ id: 'og-tags', label: 'Open Graph tags (og:title, og:description, og:image)', status: ogPresent ? 'pass' : 'warn', value: ogPresent ? 'Present' : 'Incomplete', details: `og:title ${meta.ogTitle ? '✓' : '✗'}, og:description ${meta.ogDescription ? '✓' : '✗'}, og:image ${meta.ogImage ? '✓' : '✗'}` });

  // Canonical
  checks.push({ id: 'canonical', label: 'Canonical URL', status: meta.canonical ? 'pass' : 'warn', value: meta.canonical || 'Missing', details: meta.canonical ? `<link rel="canonical" href="${meta.canonical}">` : 'No canonical tag found.' });

  // Robots meta
  const hasNoindex = meta.robotsMeta && meta.robotsMeta.includes('noindex');
  checks.push({ id: 'robots-noindex', label: 'Robots meta (no noindex)', status: hasNoindex ? 'fail' : 'pass', value: meta.robotsMeta || 'Not set', details: hasNoindex ? 'Page is blocked from indexing by robots meta tag.' : 'Page is indexable.' });

  // Viewport
  checks.push({ id: 'viewport', label: 'Viewport meta tag', status: meta.viewport ? 'pass' : 'fail', value: meta.viewport || 'Missing', details: meta.viewport ? 'Mobile-friendly viewport configured.' : 'Missing viewport meta — page will not render correctly on mobile.' });

  // Lang attribute
  checks.push({ id: 'lang-attr', label: 'HTML lang attribute', status: meta.lang ? 'pass' : 'warn', value: meta.lang || 'Missing', details: meta.lang ? `Language set to "${meta.lang}".` : 'No lang attribute on <html> element.' });

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100) };
}

// ─── Headings & Content ────────────────────────────────────────────────────────

async function checkHeadings(page) {
  const checks = [];

  const { headings, wordCount } = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'));
    const headings = els.map(e => ({ tag: e.tagName.toLowerCase(), text: e.innerText.trim().slice(0, 80) }));
    const text = document.body ? document.body.innerText : '';
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    return { headings, wordCount };
  });

  // H1 count
  const h1s = headings.filter(h => h.tag === 'h1');
  if (h1s.length === 0) {
    checks.push({ id: 'h1-count', label: 'H1 tag (exactly one)', status: 'fail', value: '0 H1 tags', details: 'Page has no H1 heading.' });
  } else if (h1s.length === 1) {
    checks.push({ id: 'h1-count', label: 'H1 tag (exactly one)', status: 'pass', value: '1 H1 tag', details: `"${h1s[0].text}"` });
  } else {
    checks.push({ id: 'h1-count', label: 'H1 tag (exactly one)', status: 'warn', value: `${h1s.length} H1 tags`, details: `Multiple H1 tags found: ${h1s.map(h => `"${h.text}"`).join(', ')}` });
  }

  // Heading hierarchy
  let hierarchyOk = true;
  let prevLevel = 0;
  const skipped = [];
  for (const h of headings) {
    const level = parseInt(h.tag[1]);
    if (prevLevel > 0 && level > prevLevel + 1) {
      hierarchyOk = false;
      skipped.push(`H${prevLevel} → H${level}`);
    }
    prevLevel = level;
  }
  checks.push({ id: 'heading-hierarchy', label: 'Heading hierarchy (no skipped levels)', status: hierarchyOk ? 'pass' : 'warn', value: hierarchyOk ? 'Correct' : 'Issues found', details: hierarchyOk ? `${headings.length} headings in correct order.` : `Skipped levels: ${skipped.join(', ')}` });

  // Word count
  let wcStatus = 'pass';
  if (wordCount < 300) wcStatus = 'warn';
  checks.push({ id: 'word-count', label: 'Word count (300+ recommended)', status: wcStatus, value: `${wordCount} words`, details: wordCount < 300 ? 'Thin content may rank poorly. Aim for 300+ words.' : 'Sufficient content length.' });

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100) };
}

// ─── Images ────────────────────────────────────────────────────────────────────

async function checkImages(page) {
  const checks = [];

  const images = await page.evaluate(() =>
    Array.from(document.querySelectorAll('img')).map(img => ({
      src: img.src || img.getAttribute('src') || '',
      alt: img.getAttribute('alt'),
      loading: img.getAttribute('loading'),
    }))
  );

  if (images.length === 0) {
    checks.push({ id: 'img-alt', label: 'Image alt text coverage', status: 'pass', value: 'No images', details: 'No images found on page.' });
    checks.push({ id: 'img-format', label: 'Modern image formats (WebP)', status: 'pass', value: 'No images', details: 'No images found on page.' });
    checks.push({ id: 'img-lazy', label: 'Lazy loading', status: 'pass', value: 'No images', details: 'No images found on page.' });
    return { checks, score: 100 };
  }

  // Alt text coverage
  const withAlt = images.filter(i => i.alt !== null && i.alt !== undefined && i.alt !== '').length;
  const altPct = Math.round((withAlt / images.length) * 100);
  checks.push({ id: 'img-alt', label: 'Image alt text coverage', status: altPct === 100 ? 'pass' : altPct >= 80 ? 'warn' : 'fail', value: `${altPct}% (${withAlt}/${images.length})`, details: altPct < 100 ? `${images.length - withAlt} image(s) missing alt text.` : 'All images have alt text.' });

  // Image format
  const nonWebP = images.filter(i => /\.(png|jpg|jpeg|gif)(\?|$)/i.test(i.src)).length;
  const fmtStatus = nonWebP === 0 ? 'pass' : nonWebP < images.length ? 'warn' : 'warn';
  checks.push({ id: 'img-format', label: 'Modern image formats (WebP)', status: fmtStatus, value: `${nonWebP} non-WebP image(s)`, details: nonWebP > 0 ? `${nonWebP} image(s) could be converted to WebP for better performance.` : 'All images use modern formats.' });

  // Lazy loading
  const withLazy = images.filter(i => i.loading === 'lazy').length;
  const lazyPct = Math.round((withLazy / images.length) * 100);
  checks.push({ id: 'img-lazy', label: 'Lazy loading (loading="lazy")', status: lazyPct >= 50 ? 'pass' : 'warn', value: `${lazyPct}% (${withLazy}/${images.length})`, details: lazyPct < 50 ? `${images.length - withLazy} image(s) not using lazy loading.` : 'Majority of images use lazy loading.' });

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100) };
}

// ─── Security ──────────────────────────────────────────────────────────────────

async function checkSecurity(page, url, response, insecureResources) {
  const checks = [];
  const parsedUrl = new URL(url);

  // HTTPS
  const isHttps = parsedUrl.protocol === 'https:';
  checks.push({ id: 'https', label: 'HTTPS', status: isHttps ? 'pass' : 'fail', value: isHttps ? 'Secure' : 'Not secure', details: isHttps ? 'Site is served over HTTPS.' : 'Site uses HTTP. Switch to HTTPS immediately.' });

  // Mixed content
  const mixedCount = insecureResources.length;
  checks.push({ id: 'mixed-content', label: 'Mixed content', status: !isHttps ? 'warn' : mixedCount === 0 ? 'pass' : 'fail', value: mixedCount === 0 ? 'None' : `${mixedCount} insecure resource(s)`, details: mixedCount > 0 ? `Insecure resources: ${insecureResources.slice(0, 3).join(', ')}` : 'No mixed content detected.' });

  // Security headers
  const headers = response ? response.headers() : {};
  const securityHeaders = [
    { key: 'content-security-policy', label: 'Content-Security-Policy' },
    { key: 'x-frame-options', label: 'X-Frame-Options' },
    { key: 'strict-transport-security', label: 'Strict-Transport-Security (HSTS)' },
    { key: 'x-content-type-options', label: 'X-Content-Type-Options' },
  ];
  const presentHeaders = securityHeaders.filter(h => headers[h.key]);
  const missingHeaders = securityHeaders.filter(h => !headers[h.key]);
  checks.push({ id: 'security-headers', label: 'Security headers (CSP, X-Frame-Options, HSTS, X-Content-Type-Options)', status: missingHeaders.length === 0 ? 'pass' : missingHeaders.length <= 2 ? 'warn' : 'fail', value: `${presentHeaders.length}/4 present`, details: missingHeaders.length > 0 ? `Missing: ${missingHeaders.map(h => h.label).join(', ')}` : 'All security headers present.' });

  // robots.txt
  let robotsOk = false;
  try {
    const robotsUrl = `${parsedUrl.protocol}//${parsedUrl.host}/robots.txt`;
    const robotsStatus = await fetchStatus(robotsUrl);
    robotsOk = robotsStatus >= 200 && robotsStatus < 300;
  } catch (e) { /* ignore */ }
  checks.push({ id: 'robots-txt', label: 'robots.txt', status: robotsOk ? 'pass' : 'warn', value: robotsOk ? 'Found' : 'Missing', details: robotsOk ? 'robots.txt is accessible.' : 'No robots.txt found at /robots.txt.' });

  // XML sitemap
  let sitemapOk = false;
  try {
    const sitemapUrl = `${parsedUrl.protocol}//${parsedUrl.host}/sitemap.xml`;
    const sitemapStatus = await fetchStatus(sitemapUrl);
    sitemapOk = sitemapStatus >= 200 && sitemapStatus < 300;
  } catch (e) { /* ignore */ }
  checks.push({ id: 'sitemap', label: 'XML sitemap', status: sitemapOk ? 'pass' : 'warn', value: sitemapOk ? 'Found' : 'Missing', details: sitemapOk ? 'sitemap.xml is accessible.' : 'No sitemap.xml found. Submit a sitemap to search engines.' });

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100) };
}

function fetchStatus(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.request(url, { method: 'HEAD', timeout: 8000 }, (res) => resolve(res.statusCode));
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.end();
  });
}

// ─── Broken Links ──────────────────────────────────────────────────────────────

async function checkLinks(page, baseUrl) {
  const checks = [];
  const origin = new URL(baseUrl).origin;

  const hrefs = await page.$$eval('a[href]', as =>
    as.map(a => a.href).filter(h => h.startsWith('http'))
  );

  const unique = [...new Set(hrefs.filter(h => h.startsWith(origin)))].slice(0, 50);

  if (unique.length === 0) {
    checks.push({ id: 'broken-links', label: 'Broken links', status: 'pass', value: 'No internal links', details: 'No same-domain links to check.' });
    return { checks, score: 100, broken: [], total: 0, checked: 0 };
  }

  const results = await Promise.allSettled(
    unique.map(async (u) => {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(u, { method: 'HEAD', signal: ctrl.signal, redirect: 'follow' });
        clearTimeout(tid);
        return { url: u, status: res.status, ok: res.ok };
      } catch (e) {
        clearTimeout(tid);
        return { url: u, status: 0, ok: false, error: e.message };
      }
    })
  );

  const checked = results.map(r => r.value || r.reason);
  const broken = checked.filter(r => r && !r.ok);

  const brokenPct = broken.length / unique.length;
  const status = broken.length === 0 ? 'pass' : brokenPct < 0.1 ? 'warn' : 'fail';
  checks.push({ id: 'broken-links', label: 'Broken links', status, value: `${broken.length} broken of ${unique.length} checked`, details: broken.length > 0 ? `Broken: ${broken.slice(0, 3).map(b => b.url).join(', ')}` : 'No broken links detected.' });

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100), broken, total: hrefs.length, checked: unique.length };
}

// ─── Performance ───────────────────────────────────────────────────────────────

async function checkPerformance(page) {
  const checks = [];

  const metrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const paint = performance.getEntriesByType('paint');
    const fcp = paint.find(p => p.name === 'first-contentful-paint');
    const resources = performance.getEntriesByType('resource');
    return {
      domContentLoaded: nav.domContentLoadedEventEnd || 0,
      loadTime: nav.loadEventEnd || 0,
      transferSize: nav.transferSize || 0,
      fcp: fcp ? fcp.startTime : null,
      lcp: window.__lcp || null,
      cls: window.__cls || null,
      resourceCount: resources.length,
      totalResourceSize: resources.reduce((s, r) => s + (r.transferSize || 0), 0),
    };
  });

  // FCP
  if (metrics.fcp !== null) {
    const fcpStatus = metrics.fcp < 1800 ? 'pass' : metrics.fcp < 3000 ? 'warn' : 'fail';
    checks.push({ id: 'fcp', label: 'First Contentful Paint (< 1.8s)', status: fcpStatus, value: `${(metrics.fcp / 1000).toFixed(2)}s`, details: fcpStatus === 'pass' ? 'Fast FCP — good user experience.' : `FCP of ${(metrics.fcp / 1000).toFixed(2)}s is ${metrics.fcp < 3000 ? 'moderate' : 'slow'}.` });
  }

  // LCP
  if (metrics.lcp !== null && metrics.lcp > 0) {
    const lcpStatus = metrics.lcp < 2500 ? 'pass' : metrics.lcp < 4000 ? 'warn' : 'fail';
    checks.push({ id: 'lcp', label: 'Largest Contentful Paint (< 2.5s)', status: lcpStatus, value: `${(metrics.lcp / 1000).toFixed(2)}s`, details: lcpStatus === 'pass' ? 'Fast LCP — good Core Web Vital.' : `LCP of ${(metrics.lcp / 1000).toFixed(2)}s needs improvement.` });
  }

  // CLS
  if (metrics.cls !== null) {
    const clsStatus = metrics.cls < 0.1 ? 'pass' : metrics.cls < 0.25 ? 'warn' : 'fail';
    checks.push({ id: 'cls', label: 'Cumulative Layout Shift (< 0.1)', status: clsStatus, value: metrics.cls.toFixed(3), details: clsStatus === 'pass' ? 'Minimal layout shift.' : `CLS of ${metrics.cls.toFixed(3)} causes poor user experience.` });
  }

  // Page load time
  if (metrics.loadTime > 0) {
    const loadStatus = metrics.loadTime < 3000 ? 'pass' : metrics.loadTime < 5000 ? 'warn' : 'fail';
    checks.push({ id: 'load-time', label: 'Page load time (< 3s)', status: loadStatus, value: `${(metrics.loadTime / 1000).toFixed(2)}s`, details: loadStatus === 'pass' ? 'Page loads quickly.' : `Page takes ${(metrics.loadTime / 1000).toFixed(2)}s to load.` });
  }

  // Page size
  const totalKB = Math.round(metrics.totalResourceSize / 1024);
  const sizeStatus = totalKB < 1500 ? 'pass' : totalKB < 3000 ? 'warn' : 'fail';
  checks.push({ id: 'page-size', label: 'Total page size (< 1.5 MB)', status: sizeStatus, value: `${totalKB} KB`, details: sizeStatus === 'pass' ? 'Page size is within recommended limits.' : `Large page size (${totalKB} KB) slows load times.` });

  // Request count
  const reqStatus = metrics.resourceCount < 50 ? 'pass' : metrics.resourceCount < 100 ? 'warn' : 'fail';
  checks.push({ id: 'request-count', label: 'HTTP request count (< 50)', status: reqStatus, value: `${metrics.resourceCount} requests`, details: reqStatus === 'pass' ? 'Reasonable number of requests.' : `${metrics.resourceCount} HTTP requests — consider reducing.` });

  if (checks.length === 0) {
    checks.push({ id: 'perf-unavailable', label: 'Performance metrics', status: 'warn', value: 'Unavailable', details: 'Performance API did not return data for this page.' });
  }

  const passed = checks.filter(c => c.status === 'pass').length;
  return { checks, score: Math.round((passed / checks.length) * 100), raw: metrics };
}

// ─── Score calculator ──────────────────────────────────────────────────────────

function calculateScore(categories) {
  return Math.round(
    Object.entries(WEIGHTS).reduce((total, [cat, weight]) => {
      return total + (categories[cat]?.score || 0) * weight;
    }, 0)
  );
}

// ─── Main audit orchestrator ───────────────────────────────────────────────────

async function runAudit(url) {
  logger.info('Starting audit', { url });
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--ignore-certificate-errors'],
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent('Mozilla/5.0 (compatible; SEOAuditBot/1.0; +https://seoaudit.app)');

    // Collect insecure resource URLs (for mixed content check)
    const insecureResources = [];
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol === 'https:') {
      page.on('request', req => {
        if (req.url().startsWith('http://')) insecureResources.push(req.url());
      });
    }

    // Inject LCP and CLS observers before navigation
    await page.evaluateOnNewDocument(() => {
      window.__lcp = 0;
      window.__cls = 0;
      try {
        new PerformanceObserver(list => {
          list.getEntries().forEach(e => { window.__lcp = e.startTime; });
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(list => {
          list.getEntries().forEach(e => { window.__cls += e.value; });
        }).observe({ type: 'layout-shift', buffered: true });
      } catch (e) { /* Browser may not support these observers */ }
    });

    // Navigate with a hard timeout race
    const gotoPromise = page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    const response = await Promise.race([
      gotoPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Navigation timeout')), 32000)),
    ]);

    // Run all checks in parallel
    const [meta, headings, images, security, links, performance] = await Promise.all([
      checkMeta(page, response),
      checkHeadings(page),
      checkImages(page),
      checkSecurity(page, url, response, insecureResources),
      checkLinks(page, url),
      checkPerformance(page),
    ]);

    const categories = { meta, headings, images, security, links, performance };
    const score = calculateScore(categories);

    logger.info('Audit complete', { url, score });

    return {
      url,
      crawledAt: new Date().toISOString(),
      score,
      categories,
    };
  } finally {
    if (browser) await browser.close();
  }
}

module.exports = { runAudit, checkMeta, checkHeadings, checkImages };
