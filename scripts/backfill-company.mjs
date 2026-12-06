// Backfills `company: 'farsight'` on legacy documents that have no `company` field.
//
// Usage:
//   MONGODB_URI=mongodb://... node scripts/backfill-company.mjs [--db <name>] [--dry-run] [--create-indexes]
//   --db <name>       database to use (default: the one named in MONGODB_URI)
//   --create-indexes  also creates { company: 1 } on categories, products, stocks (default: off)
//
// Only adds the field to documents where it does not exist; nothing else is touched.
import { MongoClient } from 'mongodb';

const COLLECTIONS = ['categories', 'products', 'stocks'];
const dryRun = process.argv.includes('--dry-run');
const createIndexes = process.argv.includes('--create-indexes'); // opt-in: build { company: 1 } indexes after the backfill
const dbArgIndex = process.argv.indexOf('--db');
const dbName = dbArgIndex !== -1 ? process.argv[dbArgIndex + 1] : undefined;
const uri = process.env.MONGODB_URI;

if (!uri) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
}
if (dbArgIndex !== -1 && (!dbName || dbName.startsWith('--'))) {
    console.error('--db needs a database name, e.g. --db farsight');
    process.exit(1);
}

const client = new MongoClient(uri);

async function counts(db, name) {
    const col = db.collection(name);
    return {
        total: await col.countDocuments({}),
        missing: await col.countDocuments({ company: { $exists: false } }),
        farsight: await col.countDocuments({ company: 'farsight' }),
    };
}

try {
    await client.connect();
    const db = client.db(dbName);
    if (db.databaseName === 'test') {
        // The driver falls back to "test" when the URI names no database: refuse rather than touch the wrong one.
        console.error('Refusing to run on database "test". Name the database in MONGODB_URI or pass --db <name>.');
        process.exit(1);
    }
    console.log(`Database: ${db.databaseName}${dryRun ? ' (dry run, no writes)' : ''}`);

    for (const name of COLLECTIONS) {
        const before = await counts(db, name);
        console.log(`[${name}] before: total=${before.total} missing_company=${before.missing} company=farsight:${before.farsight}`);

        if (dryRun) {
            console.log(`[${name}] would update ${before.missing} document(s)`);
            continue;
        }

        const res = await db.collection(name).updateMany(
            { company: { $exists: false } },
            { $set: { company: 'farsight' } }
        );
        const after = await counts(db, name);
        console.log(`[${name}] updated=${res.modifiedCount}`);
        console.log(`[${name}] after:  total=${after.total} missing_company=${after.missing} company=farsight:${after.farsight}`);
    }

    if (createIndexes) {
        for (const name of COLLECTIONS) {
            if (dryRun) {
                console.log(`[${name}] would create index { company: 1 }`);
                continue;
            }
            const indexName = await db.collection(name).createIndex({ company: 1 });
            console.log(`[${name}] index ready: ${indexName}`);
        }
    }
} catch (error) {
    console.error('Backfill failed:', error.message);
    process.exitCode = 1;
} finally {
    await client.close();
}
