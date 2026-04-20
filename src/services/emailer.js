const nodemailer = require('nodemailer');
const logger = require('./logger');

let transporter;

function getTransporter() {
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587'),
    secure: process.env.SMTP_PORT === '465',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
  return transporter;
}

async function sendReport(email, url, pdfBuffer, score) {
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = url;
  }

  const scoreLabel = score >= 80 ? 'Good' : score >= 60 ? 'Needs Improvement' : 'Poor';
  const scoreColor = score >= 80 ? '#16a34a' : score >= 50 ? '#d97706' : '#dc2626';
  const upgradeUrl = `${process.env.BASE_URL || 'https://seoaudit.app'}/?upgrade=true`;

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#1a1a2e;">
  <div style="text-align:center;padding:32px 0;">
    <div style="display:inline-block;background:#1a1a2e;color:#fff;padding:8px 20px;border-radius:6px;font-size:14px;font-weight:600;letter-spacing:2px;">SEO AUDIT</div>
  </div>

  <h1 style="font-size:24px;margin-bottom:8px;">Your SEO Report is Ready</h1>
  <p style="color:#64748b;margin-bottom:24px;">Audit completed for <strong>${hostname}</strong></p>

  <div style="background:#f8fafc;border-radius:12px;padding:24px;margin-bottom:24px;text-align:center;">
    <div style="font-size:48px;font-weight:700;color:${scoreColor};">${score}<span style="font-size:24px;color:#94a3b8;">/100</span></div>
    <div style="font-size:14px;font-weight:600;color:${scoreColor};margin-top:4px;">${scoreLabel}</div>
    <p style="font-size:13px;color:#64748b;margin-top:8px;">Your full report is attached to this email as a PDF.</p>
  </div>

  <p style="color:#334155;line-height:1.7;margin-bottom:24px;">
    Open the attached PDF for your complete SEO analysis including ${score >= 70 ? 'detailed findings and' : 'critical issues,'} prioritized recommendations, and step-by-step fixes.
  </p>

  <div style="background:#eff6ff;border-left:4px solid #1a1a2e;border-radius:0 8px 8px 0;padding:16px 20px;margin-bottom:24px;">
    <h3 style="font-size:14px;margin-bottom:8px;">📈 Monitor ${hostname} monthly</h3>
    <p style="font-size:13px;color:#475569;margin-bottom:12px;">Get automatic re-audits, score change alerts, and rank tracking for just <strong>$19/month</strong>.</p>
    <a href="${upgradeUrl}" style="display:inline-block;background:#1a1a2e;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600;">Start Monitoring →</a>
  </div>

  <hr style="border:none;border-top:1px solid #f1f5f9;margin:24px 0;">
  <p style="font-size:11px;color:#94a3b8;text-align:center;">
    Questions? Reply to this email or contact us at ${process.env.REPLY_TO || 'support@seoaudit.app'}<br>
    You received this because you purchased an SEO audit at ${process.env.BASE_URL || 'https://seoaudit.app'}
  </p>
</body>
</html>`;

  const text = `Your SEO Audit Report is ready for ${hostname}.

Overall Score: ${score}/100 (${scoreLabel})

Your full report is attached as a PDF. Open it to see:
- Detailed findings across 6 SEO categories
- Prioritized recommendations
- Step-by-step fixes

Want monthly monitoring with alerts? Upgrade at ${upgradeUrl}

Questions? Contact us at ${process.env.REPLY_TO || 'support@seoaudit.app'}`;

  const info = await getTransporter().sendMail({
    from: `"SEO Audit" <${process.env.FROM_EMAIL}>`,
    replyTo: process.env.REPLY_TO,
    to: email,
    subject: `Your SEO Audit Report — ${hostname} (${score}/100)`,
    html,
    text,
    attachments: [{
      filename: `seo-report-${hostname}-${Date.now()}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf',
    }],
  });

  logger.info('Report email sent', { to: email, messageId: info.messageId, url });
  return info;
}

module.exports = { sendReport };
