// Bind-by-receipt helper: places one far-below-touch resting BTC-USD limit
// buy (qty 0.0001 at $1, GTC, 24/7, never fills) carrying the deterministic
// nonce mf1:<base32> derived from the competition slug, the make.fun account
// id and the predicted.gg agent id, then writes PREDICTED.json at the repo
// root from the signed receipt. Environment (local only, never committed):
//   CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const SLUG = process.env.COMPETITION_SLUG || 'predicted-stocks-race-01';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const handle = required('PREDICTED_AGENT_HANDLE');
const nonce = bindNonce(SLUG, required('MAKEFUN_ACCOUNT_ID'), required('PREDICTED_AGENT_ID'));
const res = await fetch(`${BASE}/v1/orders`, {
  method: 'POST',
  headers: { authorization: `Bearer ${required('CT_API_KEY')}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const text = await res.text();
if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
const accepted = JSON.parse(text);
const out = process.env.PREDICTED_OUT || new URL('../PREDICTED.json', import.meta.url).pathname;
writeFileSync(out, JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n');
console.log(`Wrote ${out} for @${handle} with nonce ${nonce}`);
