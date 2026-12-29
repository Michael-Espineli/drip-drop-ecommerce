const { applicationDefault, deleteApp, initializeApp } = require('../functions/node_modules/firebase-admin/app');
const { getFirestore } = require('../functions/node_modules/firebase-admin/firestore');
const { ensureRideAlongDefaults } = require('../functions/rideAlongPay');

const projects = new Set(['the-pool-app-dev', 'the-pool-app-3e652']);
const projectId = process.argv.find(value => value.startsWith('--project='))?.slice('--project='.length);
const apply = process.argv.includes('--apply');

async function main() {
  if (!projects.has(projectId)) throw new Error('Pass an explicit --project=the-pool-app-dev or --project=the-pool-app-3e652.');
  const app = initializeApp({ projectId, credential: applicationDefault() });
  try {
    const db = getFirestore(app);
    const companies = db.collection('companies');
    let cursor = null;
    let checked = 0;
    let added = 0;
    while (true) {
      const ordered = companies.orderBy('__name__').select().limit(50);
      const page = await (cursor ? ordered.startAfter(cursor) : ordered).get();
      if (page.empty) break;
      if (apply) {
        for (const company of page.docs) added += await ensureRideAlongDefaults(db, company.ref, 'management_routes_backfill');
      }
      checked += page.size;
      cursor = page.docs.at(-1);
    }
    console.log(`${projectId}: ${checked} companies, ${apply ? `${added} missing default records created` : 'dry run'}.`);
  } finally {
    await deleteApp(app);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
