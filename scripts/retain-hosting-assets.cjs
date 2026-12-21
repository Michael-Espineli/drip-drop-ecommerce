const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const HISTORY_FILE = 'hosting-asset-history.json';
const PREVIOUS_BUILD_LIMIT = 2;
const DOWNLOAD_CONCURRENCY = 8;
const PRODUCTION_PROJECT = 'the-pool-app-3e652';

const isVersionedAsset = file => typeof file === 'string' &&
  /^\/static\/(?:(?:js|css)\/[\w.-]+\.[a-f0-9]{8,}(?:\.chunk)?\.(?:js(?:\.LICENSE\.txt)?|css)|media\/[\w.-]+\.[a-f0-9]{8,}\.[a-z0-9]+)$/.test(file);

function describeBuild(main, files) {
  if (!/^\/static\/js\/main\.[a-f0-9]{8,}\.js$/.test(main) || !Array.isArray(files) ||
      !files.includes(main) || !files.every(isVersionedAsset)) {
    throw new Error('Invalid Hosting asset history or build manifest.');
  }
  return { main, files: [...new Set(files)].sort() };
}

function fromManifest(manifest) {
  return describeBuild(manifest.files['main.js'], Object.values(manifest.files).filter(isVersionedAsset));
}

function readHistory(value) {
  if (!value) return [];
  if (!Array.isArray(value.builds) || value.builds.length > PREVIOUS_BUILD_LIMIT + 1) {
    throw new Error('Invalid Hosting asset history.');
  }
  return value.builds.map(build => describeBuild(build.main, build.files));
}

function versionKey(build) {
  return build.files.filter(file => !file.endsWith('.LICENSE.txt')).join('\n');
}

async function readLocalHistory(buildDir) {
  try {
    return readHistory(JSON.parse(await fs.readFile(path.join(buildDir, HISTORY_FILE), 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function stagingFiles(buildDir) {
  const manifest = JSON.parse(await fs.readFile(path.join(buildDir, 'asset-manifest.json'), 'utf8'));
  const current = fromManifest(manifest);
  const licenses = new Set(await fs.readdir(path.join(buildDir, 'static', 'js')));
  const knownLicenses = current.files.filter(file => file.endsWith('.js'))
    .map(file => file + '.LICENSE.txt').filter(file => licenses.has(path.basename(file)));
  return describeBuild(current.main, [...current.files, ...knownLicenses]);
}

async function runBatches(items, run) {
  for (let start = 0; start < items.length; start += DOWNLOAD_CONCURRENCY) {
    const results = await Promise.allSettled(items.slice(start, start + DOWNLOAD_CONCURRENCY).map(run));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

async function stageRetainedAssets({ buildDir, origin, request = fetch }) {
  const liveUrl = file => new URL(file, origin);
  const load = (file, cache) => request(liveUrl(file), {
    cache, redirect: 'error', signal: AbortSignal.timeout(25000),
  });
  const getJson = async (file, { optional = false } = {}) => {
    const response = await load(file, 'no-store');
    if (optional && (response.status === 404 || (response.ok && response.headers.get('content-type')?.includes('text/html')))) {
      return null;
    }
    if (!response.ok) throw new Error(`${file} returned HTTP ${response.status}`);
    return response.json();
  };
  const [current, localHistory, liveManifest, publishedHistory] = await Promise.all([
    stagingFiles(buildDir), readLocalHistory(buildDir), getJson('/asset-manifest.json'),
    getJson(`/${HISTORY_FILE}`, { optional: true }),
  ]);
  const live = fromManifest(liveManifest);
  const history = readHistory(publishedHistory);
  const liveWithLicenses = history.find(build => versionKey(build) === versionKey(live)) || live;
  // A redeploy of the same build keeps its position and does not age out a previous build.
  const builds = [];
  const seen = new Set();
  for (const build of [current, liveWithLicenses, ...history]) {
    const key = versionKey(build);
    if (seen.has(key)) continue;
    seen.add(key);
    builds.push(build);
    if (builds.length === PREVIOUS_BUILD_LIMIT + 1) break;
  }
  const currentFiles = new Set(current.files);
  const retained = new Set(builds.slice(1).flatMap(build => build.files).filter(file => !currentFiles.has(file)));
  const staged = await fs.mkdtemp(path.join(os.tmpdir(), 'dripdrop-hosting-assets-'));
  const localName = file => file.slice(1);

  try {
    await runBatches([...retained], async file => {
      const response = await load(file, 'default');
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
        throw new Error(`Could not retain ${file} (HTTP ${response.status}).`);
      }
      const destination = path.join(staged, localName(file));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, Buffer.from(await response.arrayBuffer()));
    });
    await runBatches([...retained], async file => {
      const destination = path.join(buildDir, localName(file));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(path.join(staged, localName(file)), destination);
    });
    const retired = [...new Set(localHistory.slice(1).flatMap(build => build.files))]
      .filter(file => !retained.has(file) && !currentFiles.has(file));
    await runBatches(retired, file => fs.rm(path.join(buildDir, localName(file)), { force: true }));
    await fs.writeFile(path.join(buildDir, HISTORY_FILE), JSON.stringify({ builds }) + '\n');
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
  return retained.size;
}

if (require.main === module && process.env.GCLOUD_PROJECT === PRODUCTION_PROJECT) {
  stageRetainedAssets({
    buildDir: process.env.RESOURCE_DIR || path.join(process.cwd(), 'build'),
    origin: `https://${PRODUCTION_PROJECT}.web.app`,
  }).then(count => process.stderr.write(`Staged ${count} assets from previous Hosting builds.\n`))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { HISTORY_FILE, isVersionedAsset, stageRetainedAssets };
