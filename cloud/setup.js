import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const local = new URL('./.env', import.meta.url);
const edge = new URL('../edge/.env.cloud', import.meta.url);
const token = () => randomBytes(32).toString('hex');
if (existsSync(local) || existsSync(edge)) {
  console.log(
    'Existing configuration preserved. Use the current local keys or configure both files manually.',
  );
} else {
  const ingest = token();
  const options = { flag: 'wx', mode: 0o600 };
  writeFileSync(
    local,
    [
      'NODE_ENV=development',
      'CLOUD_PORT=19090',
      'CLOUD_DB_PATH=data/cloud.sqlite',
      'CLOUD_VIEWER_KEY=' + token(),
      'CLOUD_EDGE_KEYS=' + JSON.stringify({ 'garden-1': ingest }),
      '',
    ].join('\n'),
    options,
  );
  writeFileSync(
    edge,
    [
      'CLOUD_ENABLED=true',
      'CLOUD_EDGE_ID=garden-1',
      'CLOUD_URL=http://127.0.0.1:19090',
      'CLOUD_TOKEN=' + ingest,
      '',
    ].join('\n'),
    options,
  );
  console.log('Local keys saved. Sign in with CLOUD_VIEWER_KEY from cloud/.env.');
}
