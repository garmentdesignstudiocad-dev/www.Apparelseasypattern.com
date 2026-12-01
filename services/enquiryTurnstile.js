'use strict';

const endpoint = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const action = 'aep_enquiry';
const testKey = /^[123]x0{20,}(?:AA|AB|BB|FF)$/;
const failure = (status, message) => Object.assign(new Error(message), { status, enquiryProtection: true });

function configuration(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const mode = env.TURNSTILE_MODE || (production ? 'production' : 'disabled');
  const enabled = production || mode !== 'disabled';
  const testing = !production && mode === 'test';
  const siteKey = String(env[testing ? 'TURNSTILE_TEST_SITE_KEY' : 'TURNSTILE_SITE_KEY'] || '').trim();
  const secret = String(env[testing ? 'TURNSTILE_TEST_SECRET_KEY' : 'TURNSTILE_SECRET_KEY'] || '').trim();
  const hostnames = String(env.TURNSTILE_ALLOWED_HOSTNAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const validMode = testing || mode === 'production' || (!production && mode === 'disabled');
  const ready = !enabled || Boolean(validMode && siteKey && secret &&
    (testing ? testKey.test(siteKey) && testKey.test(secret) : hostnames.length && !testKey.test(siteKey) && !testKey.test(secret)));
  return { enabled, testing, ready, siteKey, secret, hostnames };
}

function publicConfiguration() {
  const config = configuration();
  return { enabled: config.enabled, ready: config.ready, siteKey: config.ready ? config.siteKey : '', action };
}

async function verify(token, ip, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = configuration(env);
  if (!config.enabled) return;
  if (!config.ready) throw failure(503, 'Enquiry verification is temporarily unavailable. Please try again later.');
  if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
    throw failure(400, 'Please complete the security check and submit again.');
  }
  let result;
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: config.secret, response: token, remoteip: ip })
    });
    if (!response.ok) throw new Error('Verification unavailable');
    result = await response.json();
  } catch {
    throw failure(503, 'The security check could not be completed. Please try again.');
  }
  if (result?.success !== true) throw failure(400, 'Security check failed or expired. Please complete it again.');
  // Cloudflare's official test keys return example.com and omit action/timestamp validation.
  if (!config.testing) {
    const age = Date.now() - Date.parse(result.challenge_ts);
    if (!config.hostnames.includes(String(result.hostname || '').toLowerCase()) || result.action !== action ||
        !Number.isFinite(age) || age < -30000 || age > 300000) {
      throw failure(400, 'Security check failed. Please reload this form and try again.');
    }
  }
}

module.exports = { configuration, publicConfiguration, verify, failure };
