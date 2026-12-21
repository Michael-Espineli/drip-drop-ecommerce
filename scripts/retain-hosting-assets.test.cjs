const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { HISTORY_FILE, stageRetainedAssets } = require('./retain-hosting-assets.cjs');

function fixture(hash) {
  const main = `/static/js/main.${hash}.js`;
  const chunk = `/static/js/123.${hash}.chunk.js`;
  const css = `/static/css/main.${hash}.css`;
  const image = `/static/media/pool.${hash}.svg`;
  const license = main + '.LICENSE.txt';
  const manifest = { files: { 'main.js': main, chunk, css, image, index: '/index.html', map: main + '.map' } };
  return { main, chunk, css, image, license, manifest, files: [main, chunk, css, image, license] };
}

async function writeBuild(dir, build) {
  for (const file of build.files) {
    const destination = path.join(dir, file.slice(1));
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, file);
  }
  await fs.writeFile(path.join(dir, 'asset-manifest.json'), JSON.stringify(build.manifest));
  await fs.writeFile(path.join(dir, 'index.html'), 'latest HTML');
}

function serving(current, history, missing) {
  const files = new Set(history.flatMap(build => build.files));
  return async url => {
    if (url.pathname === '/asset-manifest.json') return Response.json(current.manifest);
    if (url.pathname === '/' + HISTORY_FILE) return Response.json({ builds: history });
    if (url.pathname === missing || !files.has(url.pathname)) return new Response('missing', { status: 404 });
    return new Response(url.pathname);
  };
}

test('retains two preceding builds and keeps the current HTML and manifest', async t => {
  const older = fixture('aaaaaaaa');
  const oldestRetained = fixture('bbbbbbbb');
  const live = fixture('cccccccc');
  const next = fixture('dddddddd');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-assets-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writeBuild(dir, next);
  // A retry can reuse the build directory from a prior staging attempt.
  await fs.writeFile(path.join(dir, older.chunk.slice(1)), 'previously copied');
  await fs.writeFile(path.join(dir, HISTORY_FILE), JSON.stringify({ builds: [live, oldestRetained, older] }));
  const request = serving(live, [live, oldestRetained, older]);
  const options = { buildDir: dir, origin: 'https://live.example', request };
  assert.equal(await stageRetainedAssets(options), 10);
  assert.equal(await stageRetainedAssets(options), 10);
  const published = JSON.parse(await fs.readFile(path.join(dir, HISTORY_FILE), 'utf8'));
  assert.deepEqual(published.builds.map(build => build.main), [next.main, live.main, oldestRetained.main]);
  for (const file of [...next.files, ...live.files, ...oldestRetained.files]) {
    assert.equal(await fs.readFile(path.join(dir, file.slice(1)), 'utf8'), file);
  }
  await assert.rejects(fs.access(path.join(dir, older.chunk.slice(1))), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(dir, 'index.html'), 'utf8'), 'latest HTML');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'asset-manifest.json'), 'utf8')), next.manifest);
});

test('a same-build redeploy preserves the retention window', async t => {
  const builds = ['eeeeeeee', 'ffffffff', '11111111'].map(fixture);
  const [current] = builds;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-assets-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writeBuild(dir, current);
  const count = await stageRetainedAssets({ buildDir: dir, origin: 'https://live.example', request: serving(current, builds) });
  assert.equal(count, 10);
  const history = JSON.parse(await fs.readFile(path.join(dir, HISTORY_FILE), 'utf8'));
  assert.deepEqual(history.builds.map(build => build.main), builds.map(build => build.main));
});

test('a missing previous chunk aborts before staging any files', async t => {
  const current = fixture('22222222');
  const live = fixture('33333333');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-assets-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writeBuild(dir, current);
  const request = serving(live, [live], live.chunk);
  await assert.rejects(stageRetainedAssets({ buildDir: dir, origin: 'https://live.example', request }), /Could not retain/);
  await assert.rejects(fs.access(path.join(dir, live.main.slice(1))), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(dir, HISTORY_FILE)), { code: 'ENOENT' });
});
