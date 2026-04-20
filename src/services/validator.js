const dns = require('dns').promises;
const { Address4, Address6 } = require('ip-address');
const logger = require('./logger');

const PRIVATE_RANGES_V4 = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '0.0.0.0/8',
  '100.64.0.0/10',
];

function isPrivateIp(ip) {
  try {
    const addr = new Address4(ip);
    return PRIVATE_RANGES_V4.some(range => {
      try { return addr.isInSubnet(new Address4(range)); }
      catch { return false; }
    });
  } catch {
    // Try IPv6
    try {
      const addr = new Address6(ip);
      return addr.isLoopback() || addr.isLinkLocal() || addr.isPrivate();
    } catch {
      return true; // Block if we can't parse
    }
  }
}

async function isSafeUrl(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return { safe: false, reason: 'Invalid URL format' };
  }

  // Only allow http/https
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { safe: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  // Block credentials in URL
  if (parsed.username || parsed.password) {
    return { safe: false, reason: 'URLs with credentials are not allowed' };
  }

  // Block localhost by name
  if (['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(parsed.hostname)) {
    return { safe: false, reason: 'Localhost URLs are not allowed' };
  }

  // Resolve hostname and check all IPs
  try {
    const [ips4, ips6] = await Promise.all([
      dns.resolve4(parsed.hostname).catch(() => []),
      dns.resolve6(parsed.hostname).catch(() => []),
    ]);

    const allIps = [...ips4, ...ips6];

    if (allIps.length === 0) {
      return { safe: false, reason: 'Could not resolve hostname' };
    }

    for (const ip of allIps) {
      if (isPrivateIp(ip)) {
        logger.warn('SSRF attempt blocked', { url: urlString, ip });
        return { safe: false, reason: 'URL resolves to a private/internal IP address' };
      }
    }
  } catch (err) {
    return { safe: false, reason: 'Failed to resolve hostname' };
  }

  return { safe: true };
}

module.exports = { isSafeUrl };
