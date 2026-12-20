import { createHash, randomBytes } from 'node:crypto';

const edgeId = process.argv[2];
const ownerUsername = (process.argv[3] ?? 'admin').toLowerCase();
const name = process.argv[4] ?? edgeId;

if (!edgeId || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(edgeId)) {
  console.error('Usage: node scripts/provision-edge.mjs <edge_id> [owner_username] [display name]');
  console.error('edge_id must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
  process.exit(1);
}

const token = randomBytes(32).toString('base64url');
const tokenHash = createHash('sha256').update(token).digest('hex');
const sqlId = edgeId.replaceAll("'", "''");
const sqlOwner = ownerUsername.replaceAll("'", "''");
const sqlName = name.replaceAll("'", "''");
const sql = `INSERT INTO edges (id, owner_user_id, name, token_hash) VALUES ('${sqlId}', (SELECT id FROM users WHERE username = '${sqlOwner}'), '${sqlName}', '${tokenHash}') ON CONFLICT(id) DO UPDATE SET name = excluded.name, token_hash = excluded.token_hash;`;

console.log('Tip: you can also provision edges directly in the web app under Settings -> Greenhouses.');
console.log('');
console.log('1) Register edge in D1 (local):');
console.log(`   pnpm exec cf d1 query <database-id> --local --sql "${sql}"`);
console.log('');
console.log('2) Register edge in D1 (remote / production):');
console.log(`   pnpm exec cf d1 query <database-id> --sql "${sql}"`);
console.log('');
console.log('3) Add to /etc/greenhouse/edge.env on the Raspberry Pi (then restart greenhouse-edge):');
console.log('   CLOUD_ENABLED=true');
console.log('   CLOUD_URL=https://smart-greenhouse-cloud.<your-subdomain>.workers.dev');
console.log(`   CLOUD_EDGE_ID=${edgeId}`);
console.log(`   CLOUD_API_KEY=${token}`);
