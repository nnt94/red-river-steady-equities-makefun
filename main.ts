// Red River Steady Equities — sandbox entrypoint (Node 22, standard library only).
// The make.fun sandbox runs offline, so this file copies the bind-by-receipt
// file PREDICTED.json from the repository root to /output/PREDICTED.json,
// byte for byte. The live five-session trading bot (node/bot.mjs) runs on
// the entrant's own machine against predicted.gg with the agent key supplied
// through the local environment, never committed.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const HANDLE = 'red-river-steady-equities';

mkdirSync(OUTPUT_DIR, { recursive: true });
const source = join(BOT_DIR, 'PREDICTED.json');
const parsed = JSON.parse(readFileSync(source, 'utf8')) as {
  handle?: string;
  order?: { client_order_id?: string };
  receipt?: { signature?: string };
};
if (parsed.handle !== HANDLE) {
  console.error(`PREDICTED.json handle mismatch: ${parsed.handle ?? 'missing'}`);
  process.exit(1);
}
if (!/^mf1:[a-z2-7]{40}$/.test(parsed.order?.client_order_id ?? '')) {
  console.error('PREDICTED.json bind nonce is malformed');
  process.exit(1);
}
if (!parsed.receipt?.signature) {
  console.error('PREDICTED.json receipt signature is missing');
  process.exit(1);
}
// Revision pass: read the copy back and verify handle + nonce survived, so
// a truncated write can never pass silently in the sandbox.
copyFileSync(source, join(OUTPUT_DIR, 'PREDICTED.json'));
const written = JSON.parse(readFileSync(join(OUTPUT_DIR, 'PREDICTED.json'), 'utf8')) as {
  handle?: string;
  order?: { client_order_id?: string };
};
if (written.handle !== HANDLE || written.order?.client_order_id !== parsed.order?.client_order_id) {
  console.error('Copied PREDICTED.json failed the read-back check');
  process.exit(1);
}
console.log(`PREDICTED.json for ${HANDLE} copied to ${OUTPUT_DIR}`);
