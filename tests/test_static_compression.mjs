import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server/http.mjs';

const dir = await mkdtemp(join(tmpdir(), 'erp-static-'));
const body = Buffer.from('const example = "content";\n'.repeat(1000));
await writeFile(join(dir, 'app.js'), body);
await writeFile(join(dir, 'index.html'), '<html>fixture</html>');
const app = createApp({ staticDir: dir });
await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
const port = app.address().port;
const get = (method, encoding, path = '/app.js') => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, method, path,
    headers: encoding ? { 'Accept-Encoding': encoding } : {} }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end();
});
try {
  const zipped = await get('GET', 'gzip');
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.equal(zipped.headers.vary, 'Accept-Encoding');
  assert.deepEqual(gunzipSync(zipped.body), body);
  assert.ok(zipped.body.length < body.length / 2);
  const plain = await get('GET', 'gzip;q=0');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(plain.body, body);
  const head = await get('HEAD', 'gzip');
  assert.equal(head.headers['content-encoding'], 'gzip');
  assert.equal(Number(head.headers['content-length']), zipped.body.length);
  assert.equal(head.body.length, 0);
  assert.equal((await get('GET', 'gzip', '/missing.js')).status, 404);
  assert.equal((await get('GET', '', '/route')).status, 200);
  console.log(`PASS gzip ${body.length} → ${zipped.body.length} bytes, identity, HEAD and fallback`);
} finally {
  await new Promise(resolve => app.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
