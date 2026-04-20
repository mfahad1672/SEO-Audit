const Anthropic = require('@anthropic-ai/sdk');
const logger = require('./logger');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SYSTEM_PROMPT = `You are an expert SEO consultant analyzing structured audit data.
Analyze the provided SEO audit JSON and return ONLY a valid JSON object with this exact structure:
{
  "summary": "2-3 sentence executive summary of the site's SEO health",
  "scoreInterpretation": "one sentence explaining what the score means for this site",
  "recommendations": [
    {
      "priority": "critical|high|medium|low",
      "category": "meta|headings|performance|security|images|links",
      "title": "Short action title (max 60 chars)",
      "problem": "What is wrong and why it matters for SEO",
      "action": "Specific step-by-step fix",
      "impact": "Expected outcome after fixing",
      "effort": "easy|medium|hard"
    }
  ],
  "quickWins": ["array of exactly 3 quick wins as plain strings"],
  "positives": ["array of up to 3 things the site is doing well as plain strings"]
}
Rules:
- Include 5-8 recommendations ordered by priority (critical first)
- Focus on business impact, not just technical severity
- Keep titles under 60 characters
- Output ONLY the JSON object — no markdown, no explanation, no code blocks`;

async function getRecommendations(auditData) {
  try {
    return await withRetry(() => callClaude(auditData));
  } catch (err) {
    logger.warn('Claude API failed after retries, using fallback recommendations', { error: err.message });
    return getDefaultRecommendations(auditData);
  }
}

async function callClaude(auditData) {
  const response = await client.messages.create({
    model: 'claude-haiku-4-5',
    max_tokens: 2048,
    temperature: 0,
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: `Analyze this SEO audit and provide recommendations:\n\n${JSON.stringify(auditData, null, 2)}`,
    }],
  });

  const text = response.content[0].text.trim();

  try {
    return JSON.parse(text);
  } catch (parseErr) {
    // Retry once with a fix-the-JSON prompt
    logger.warn('Claude returned invalid JSON, requesting correction');
    const fixResponse = await client.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 2048,
      temperature: 0,
      system: SYSTEM_PROMPT,
      messages: [
        { role: 'user', content: `Analyze this SEO audit:\n\n${JSON.stringify(auditData, null, 2)}` },
        { role: 'assistant', content: text },
        { role: 'user', content: 'The response was not valid JSON. Please return ONLY the valid JSON object, no other text.' },
      ],
    });
    return JSON.parse(fixResponse.content[0].text.trim());
  }
}

async function withRetry(fn, attempts = 3, baseDelay = 1000) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts - 1) throw err;
      const delay = baseDelay * Math.pow(2, i);
      logger.warn(`Retry ${i + 1}/${attempts} in ${delay}ms`, { error: err.message });
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

// Fallback: generate recommendations from raw audit data without AI
function getDefaultRecommendations(auditData) {
  const recommendations = [];
  const { categories, score } = auditData;

  const failedChecks = [];
  for (const [cat, data] of Object.entries(categories)) {
    for (const check of data.checks || []) {
      if (check.status === 'fail' || check.status === 'warn') {
        failedChecks.push({ ...check, category: cat });
      }
    }
  }

  const checkRecommendations = {
    'title-present': { priority: 'critical', title: 'Add a title tag', problem: 'Missing title tag hurts rankings and click-through rates.', action: 'Add a <title> tag with 20–70 characters describing the page.', impact: 'Improved rankings and SERP visibility.', effort: 'easy' },
    'title-length': { priority: 'high', title: 'Fix title tag length (20–70 chars)', problem: 'Title tag length is outside optimal range for search results.', action: 'Rewrite the title to be between 20 and 70 characters.', impact: 'Better click-through rates from search results.', effort: 'easy' },
    'desc-present': { priority: 'critical', title: 'Add a meta description', problem: 'Missing meta description reduces click-through from search results.', action: 'Add a meta description of 70–170 characters summarizing the page.', impact: 'Higher click-through rate from search results.', effort: 'easy' },
    'desc-length': { priority: 'high', title: 'Fix meta description length', problem: 'Meta description length is outside the optimal 70–170 character range.', action: 'Rewrite the meta description to fit within 70–170 characters.', impact: 'Description will display fully in search results.', effort: 'easy' },
    'og-tags': { priority: 'medium', title: 'Add Open Graph meta tags', problem: 'Missing OG tags result in poor social media sharing previews.', action: 'Add og:title, og:description, and og:image meta tags to the page head.', impact: 'Better social media sharing appearance.', effort: 'easy' },
    'h1-count': { priority: 'high', title: 'Fix H1 tag (exactly one required)', problem: 'Missing or multiple H1 tags confuse search engines about page topic.', action: 'Ensure exactly one H1 tag per page that describes the main topic.', impact: 'Clearer page relevance signals to search engines.', effort: 'easy' },
    'https': { priority: 'critical', title: 'Switch to HTTPS', problem: 'HTTP sites are marked insecure by browsers and rank lower.', action: 'Install an SSL certificate and redirect all HTTP to HTTPS.', impact: 'Security trust signal, ranking boost.', effort: 'medium' },
    'mixed-content': { priority: 'high', title: 'Fix mixed content', problem: 'Insecure HTTP resources on an HTTPS page trigger browser warnings.', action: 'Update all resource URLs to use HTTPS.', impact: 'Eliminates security warnings for users.', effort: 'medium' },
    'security-headers': { priority: 'medium', title: 'Add security headers', problem: 'Missing security headers expose the site to common attacks.', action: 'Configure CSP, X-Frame-Options, HSTS, and X-Content-Type-Options headers.', impact: 'Improved security and trust signals.', effort: 'medium' },
    'robots-txt': { priority: 'medium', title: 'Create a robots.txt file', problem: 'No robots.txt means search engines cannot read crawl directives.', action: 'Create /robots.txt with appropriate allow/disallow rules.', impact: 'Better control over what search engines crawl.', effort: 'easy' },
    'sitemap': { priority: 'medium', title: 'Create an XML sitemap', problem: 'No sitemap makes it harder for search engines to discover pages.', action: 'Generate and submit an XML sitemap to Google Search Console.', impact: 'Faster indexing of all pages.', effort: 'easy' },
    'img-alt': { priority: 'high', title: 'Add alt text to images', problem: 'Images without alt text are invisible to search engines.', action: 'Add descriptive alt attributes to all images.', impact: 'Images become indexed and contribute to SEO.', effort: 'medium' },
    'fcp': { priority: 'high', title: 'Improve First Contentful Paint', problem: 'Slow FCP harms user experience and Core Web Vitals scores.', action: 'Optimize critical rendering path: defer JS, inline critical CSS, reduce server response time.', impact: 'Better Core Web Vitals, improved rankings.', effort: 'hard' },
    'lcp': { priority: 'high', title: 'Improve Largest Contentful Paint', problem: 'Slow LCP is a key ranking factor in Google\'s Core Web Vitals.', action: 'Preload the largest image/text block, reduce server response time, optimize images.', impact: 'Improved ranking and user experience.', effort: 'hard' },
    'page-size': { priority: 'medium', title: 'Reduce page size', problem: 'Large page size slows load time especially on mobile.', action: 'Compress images, minify CSS/JS, enable Gzip/Brotli compression.', impact: 'Faster load times, better mobile experience.', effort: 'medium' },
    'broken-links': { priority: 'high', title: 'Fix broken links', problem: 'Broken links harm user experience and waste crawl budget.', action: 'Update or remove all links returning non-2xx status codes.', impact: 'Better user experience, preserved link equity.', effort: 'medium' },
  };

  for (const check of failedChecks.slice(0, 8)) {
    const rec = checkRecommendations[check.id];
    if (rec) {
      recommendations.push({ ...rec, category: check.category });
    }
  }

  // Positives: passing checks
  const positives = [];
  for (const [cat, data] of Object.entries(categories)) {
    const passing = (data.checks || []).filter(c => c.status === 'pass');
    if (passing.length > 0 && positives.length < 3) {
      positives.push(`${passing.length} ${cat} checks passing`);
    }
  }

  return {
    summary: `This site scored ${score}/100 in the SEO audit. ${score >= 70 ? 'The site has a solid foundation but there are opportunities to improve.' : score >= 50 ? 'There are several important SEO issues that need attention.' : 'Significant SEO issues were found that are likely impacting search visibility.'}`,
    scoreInterpretation: `A score of ${score}/100 ${score >= 80 ? 'indicates good SEO health' : score >= 60 ? 'indicates moderate SEO health with room for improvement' : 'indicates significant SEO issues requiring attention'}.`,
    recommendations: recommendations.slice(0, 8),
    quickWins: [
      'Add or optimize your meta description (5 minutes)',
      'Ensure your title tag is 20–70 characters',
      'Add alt text to all images',
    ],
    positives: positives.length > 0 ? positives : ['Site is accessible and crawlable'],
  };
}

module.exports = { getRecommendations };
