// Smoke test for admin auth + multi-company support.
//
// DESTRUCTIVE: wipes categories, products, stocks and users in the target database.
// Safe usage (separate DB + separate dev server on port 3100, see .env.smoke.local):
//   1. node --env-file=.env.smoke.local node_modules/next/dist/bin/next dev -p 3100
//        (process env wins over .env.local, so the server uses the farsight_smoke DB)
//   2. SMOKE_TEST_ALLOW_WIPE=1 SMOKE_BASE_URL=http://localhost:3100 //        node --env-file=.env.smoke.local scripts/smoke-test.mjs
// Refuses to run unless: host is 127.0.0.1/localhost, database is `farsight_smoke`,
// and SMOKE_TEST_ALLOW_WIPE=1 is set.
import { MongoClient, ObjectId } from 'mongodb';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { execFileSync } from 'node:child_process';
import {
    normalizePublicId, parseCloudinaryUrl, assetDeletionTarget, isAllowedAssetUrl,
    companyOwnsPublicId, scopePublicId, buildAttachmentPublicId,
} from '../config/assetRules.js';

const BASE = process.env.SMOKE_BASE_URL || 'http://localhost:3100';
const URI = process.env.MONGODB_URI;
const SECRET = process.env.JWT_SECRET;

if (!URI || !SECRET) throw new Error('MONGODB_URI and JWT_SECRET are required');
{
    let u;
    try { u = new URL(URI); } catch { throw new Error('Refusing to run: MONGODB_URI is not parseable'); }
    const dbName = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (u.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`Refusing to run: host "${u.hostname}" is not local`);
    if (dbName !== 'farsight_smoke') throw new Error(`Refusing to run: database must be "farsight_smoke" (got "${dbName}")`);
    if (process.env.SMOKE_TEST_ALLOW_WIPE !== '1') throw new Error('Refusing to run: set SMOKE_TEST_ALLOW_WIPE=1 to allow wiping the smoke database');
}

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
    if (cond) { passed++; console.log(`  PASS ${name}`); }
    else { failed++; console.log(`  FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); }
}

async function api(method, path, { token, company, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (company) headers['X-Company'] = company;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
}

const client = new MongoClient(URI);
await client.connect();
const db = client.db();
console.log(`DB: ${db.databaseName}`);

// ---- reset + seed -------------------------------------------------------
for (const c of ['categories', 'products', 'stocks', 'users']) await db.collection(c).deleteMany({});

const hash = await bcrypt.hash('secret123', 10);
const adminId = new ObjectId();
const userId = new ObjectId();
await db.collection('users').insertMany([
    { _id: adminId, name: 'Smoke Admin', email: 'admin@smoke.test', password: hash, role: 'admin', createdAt: new Date(), updatedAt: new Date() },
    { _id: userId, name: 'Smoke User', email: 'user@smoke.test', password: hash, role: 'user', createdAt: new Date(), updatedAt: new Date() },
]);
const admin = jwt.sign({ id: adminId }, SECRET, { expiresIn: '1h' });
const normal = jwt.sign({ id: userId }, SECRET, { expiresIn: '1h' });

// Legacy FarSight docs: NO company field, inserted directly.
const legacyCat = new ObjectId();
const legacyProd = new ObjectId();
await db.collection('categories').insertOne({ _id: legacyCat, category_name: 'Legacy Cat', category_image_path: '', comments: '', order: 1, products: [legacyProd], __v: 0 });
await db.collection('products').insertOne({ _id: legacyProd, model: 'Legacy Prod', type: 'T', quantity: 5, unit_cost: 10, category_id: legacyCat, order: 1, __v: 0 });
await db.collection('stocks').insertOne({ _id: new ObjectId(), product_id: legacyProd, stock_type: 'Stock In', quantity: 5, unit_cost: 10, date: new Date(), attachments: [], __v: 0 });

const LC = String(legacyCat), LP = String(legacyProd);

// The server under test must use the same (smoke) database, otherwise the admin user is unknown to it.
{
    const probe = await api('GET', '/api/category', { token: admin });
    if (probe.status !== 200) throw new Error(`Server at ${BASE} does not see the smoke DB (GET /api/category -> ${probe.status}). Start it as documented.`);
}

// ---- 1. auth ------------------------------------------------------------
console.log('Auth');
const routes = [
    ['GET', '/api/category'], ['POST', '/api/category'], ['PUT', '/api/category'],
    ['GET', `/api/category/${LC}`], ['PUT', `/api/category/${LC}`], ['DELETE', `/api/category/${LC}`],
    ['PATCH', '/api/category/fix-category-order'],
    ['GET', '/api/product'], ['POST', '/api/product'], ['PUT', '/api/product'],
    ['GET', `/api/product/${LP}`], ['PUT', `/api/product/${LP}`], ['DELETE', `/api/product/${LP}`],
    ['PATCH', '/api/product/fix-order'], ['PUT', '/api/product/reset-quantities'], ['DELETE', '/api/product/clear-stock'],
    ['GET', `/api/stock?product_id=${LP}`], ['POST', '/api/stock'],
    ['PUT', `/api/stock/${new ObjectId()}`], ['DELETE', `/api/stock/${new ObjectId()}`],
    ['POST', '/api/upload'], ['POST', '/api/upload-attachments'],
    ['DELETE', '/api/delete-image?public_id=x'], ['DELETE', '/api/delete-attachment?public_id=x'],
    ['PUT', '/api/add-field'], ['PUT', '/api/remove-field'],
    ['POST', '/api/seed'], ['DELETE', '/api/seed'],
    ['POST', '/api/user'],
];
let allUnauth = true, allForbidden = true, bad = [];
for (const [m, p] of routes) {
    const noTok = await api(m, p, { body: m === 'GET' || m === 'DELETE' ? undefined : {} });
    if (noTok.status !== 401) { allUnauth = false; bad.push(`${m} ${p} noToken=${noTok.status}`); }
    const badTok = await api(m, p, { token: 'garbage' });
    if (badTok.status !== 401) { allUnauth = false; bad.push(`${m} ${p} badToken=${badTok.status}`); }
    const userTok = await api(m, p, { token: normal, body: m === 'GET' || m === 'DELETE' ? undefined : {} });
    if (userTok.status !== 403) { allForbidden = false; bad.push(`${m} ${p} user=${userTok.status}`); }
}
check(`all ${routes.length} protected routes: no/invalid token -> 401`, allUnauth, bad);
check(`all ${routes.length} protected routes: non-admin -> 403`, allForbidden, bad);
check('legacy data untouched after unauthenticated DELETEs',
    (await db.collection('categories').countDocuments()) === 1 && (await db.collection('products').countDocuments()) === 1);

const login = await api('PUT', '/api/user', { body: { email: 'admin@smoke.test', password: 'secret123' } });
check('login (PUT /api/user) is public and returns token', login.status === 200 && !!login.data?.token && login.data.role === 'admin');
const reg = await api('POST', '/api/user', { token: admin, body: { name: 'New Person', email: 'new@smoke.test', password: 'abcdef1' } });
check('admin can register a user', reg.status === 201, reg);

// ---- 2. company validation ----------------------------------------------
console.log('Company validation');
check('invalid X-Company header -> 400', (await api('GET', '/api/category', { token: admin, company: 'acme' })).status === 400);
check('invalid ?company= param -> 400', (await api('GET', '/api/category?company=acme', { token: admin })).status === 400);
const viaQuery = await api('GET', '/api/category?company=vibroz', { token: admin });
check('?company=vibroz works and is empty', viaQuery.status === 200 && viaQuery.data.length === 0, viaQuery);

// ---- 3. farsight (default, legacy visible) -------------------------------
console.log('FarSight (no header, legacy docs)');
let r = await api('GET', '/api/category', { token: admin });
check('legacy category visible without header', r.status === 200 && r.data.length === 1 && r.data[0]._id === LC);
check('legacy category populate includes legacy product', r.data[0].products?.length === 1 && r.data[0].products[0]._id === LP);
r = await api('GET', '/api/category', { token: admin, company: 'farsight' });
check('explicit X-Company: farsight same result', r.status === 200 && r.data.length === 1);

r = await api('POST', '/api/category', { token: admin, body: { category_name: 'FS Cat 2' } });
const fsCat2 = r.data?._id;
check('create farsight category (order continues after legacy)', r.status === 201 && r.data.company === 'farsight' && r.data.order === 2, r.data);
r = await api('POST', '/api/product', { token: admin, body: { model: 'FS Prod 2', type: 'T', category_id: fsCat2 } });
const fsProd2 = r.data?.product?._id;
check('create farsight product', r.status === 201 && r.data.product.company === 'farsight' && r.data.product.order === 1, r.data);
r = await api('POST', '/api/product', { token: admin, body: { model: 'FS Prod 3', type: 'T', category_id: LC } });
check('product in legacy category gets next order (2)', r.status === 201 && r.data.product.order === 2, r.data);
const fsProd3 = r.data?.product?._id;

// stock math
r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock In', quantity: 10, unit_cost: 2 } });
check('stock in on legacy product: 5 + 10 = 15', r.status === 201 && r.data.product.quantity === 15 && r.data.stock.company === 'farsight', r.data);
const stockInId = r.data?.stock?._id;
r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock Out', quantity: 4, unit_cost: 2 } });
check('stock out: 15 - 4 = 11', r.status === 201 && r.data.product.quantity === 11, r.data);
r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock Out', quantity: 100, unit_cost: 2 } });
check('stock out beyond quantity -> 400', r.status === 400, r);
r = await api('PUT', `/api/stock/${stockInId}`, { token: admin, body: { quantity: 20, unit_cost: 2, date: new Date().toISOString(), description: 'x', attachments: [] } });
check('edit stock in 10 -> 20: product 21', r.status === 200 && r.data.product.quantity === 21, r.data);
r = await api('GET', `/api/stock?product_id=${LP}`, { token: admin });
check('list stock for legacy product (legacy entry + 2 new)', r.status === 200 && r.data.length === 3, r.data?.length);
r = await api('DELETE', `/api/stock/${stockInId}`, { token: admin });
check('delete stock in 20: product 1', r.status === 200 && r.data.product.quantity === 1, r.data);
r = await api('PUT', `/api/product/${LP}`, { token: admin, body: { comments: 'edited', company: 'vibroz', _id: String(new ObjectId()) } });
check('PUT product ignores client company/_id', r.status === 200 && r.data.product.comments === 'edited' && r.data.product._id === LP, r.data);
check('  ...and DB still has no vibroz owner for it', (await db.collection('products').findOne({ _id: legacyProd })).company !== 'vibroz');

// ---- 4. vibroz ----------------------------------------------------------
console.log('Vibroz');
const V = 'vibroz';
r = await api('GET', '/api/category', { token: admin, company: V });
check('vibroz sees no farsight categories', r.status === 200 && r.data.length === 0);
r = await api('GET', '/api/product', { token: admin, company: V });
check('vibroz sees no farsight products', r.status === 200 && r.data.length === 0);
r = await api('POST', '/api/category', { token: admin, company: V, body: { category_name: 'V Cat' } });
const vCat = r.data?._id;
check('create vibroz category (global order 3, company vibroz)', r.status === 201 && r.data.company === V && r.data.order === 3, r.data);
r = await api('POST', '/api/product', { token: admin, company: V, body: { model: 'V Prod', type: 'T', category_id: vCat } });
const vProd = r.data?.product?._id;
check('create vibroz product', r.status === 201 && r.data.product.company === V, r.data);
r = await api('POST', '/api/product', { token: admin, company: V, body: { model: 'Bad', type: 'T', category_id: LC } });
check('vibroz cannot create product in farsight category -> 404', r.status === 404, r);
r = await api('POST', '/api/product', { token: admin, body: { model: 'Bad', type: 'T', category_id: vCat } });
check('farsight cannot create product in vibroz category -> 404', r.status === 404, r);
r = await api('POST', '/api/stock', { token: admin, company: V, body: { product_id: vProd, stock_type: 'Stock In', quantity: 7, unit_cost: 3 } });
check('vibroz stock in 7', r.status === 201 && r.data.product.quantity === 7 && r.data.stock.company === V, r.data);
const vStock = r.data?.stock?._id;
r = await api('POST', '/api/stock', { token: admin, company: V, body: { product_id: LP, stock_type: 'Stock In', quantity: 1, unit_cost: 3 } });
check('vibroz stock on farsight product -> 404', r.status === 404, r);
r = await api('POST', '/api/stock', { token: admin, body: { product_id: vProd, stock_type: 'Stock In', quantity: 1, unit_cost: 3 } });
check('farsight stock on vibroz product -> 404', r.status === 404, r);

r = await api('GET', '/api/category', { token: admin, company: V });
check('vibroz category list = 1, populate only vibroz products', r.data.length === 1 && r.data[0].products.length === 1 && r.data[0].products[0]._id === vProd, r.data);
r = await api('GET', '/api/category', { token: admin });
check('farsight category list = legacy + new (2), no vibroz', r.data.length === 2 && !r.data.some((c) => c._id === vCat), r.data.map((c) => c._id));
r = await api('GET', '/api/product', { token: admin });
check('farsight product list has no vibroz product', r.data.length === 3 && !r.data.some((p) => p._id === vProd), r.data.length);

// cross-company populate: farsight category holding a vibroz product id must not expose it
await db.collection('categories').updateOne({ _id: legacyCat }, { $push: { products: new ObjectId(vProd) } });
r = await api('GET', '/api/category', { token: admin });
const legacyView = r.data.find((c) => c._id === LC);
check('farsight populate excludes foreign-company product ids', legacyView.products.every((p) => p._id !== vProd), legacyView.products.map((p) => p._id));
await db.collection('categories').updateOne({ _id: legacyCat }, { $pull: { products: new ObjectId(vProd) } });

// by-id cross company -> 404
console.log('Cross-company by-id');
const xs = [
    ['GET', `/api/category/${LC}`, V], ['PUT', `/api/category/${LC}`, V, { category_name: 'hack' }], ['DELETE', `/api/category/${LC}`, V],
    ['GET', `/api/product/${LP}`, V], ['PUT', `/api/product/${LP}`, V, { comments: 'hack' }], ['DELETE', `/api/product/${LP}`, V],
    ['GET', `/api/category/${vCat}`, undefined], ['PUT', `/api/category/${vCat}`, undefined, { category_name: 'hack' }], ['DELETE', `/api/category/${vCat}`, undefined],
    ['GET', `/api/product/${vProd}`, undefined], ['PUT', `/api/product/${vProd}`, undefined, { comments: 'hack' }], ['DELETE', `/api/product/${vProd}`, undefined],
    ['PUT', `/api/stock/${vStock}`, undefined, { quantity: 1, unit_cost: 1, date: new Date().toISOString() }], ['DELETE', `/api/stock/${vStock}`, undefined],
];
let xbad = [];
for (const [m, p, c, b] of xs) {
    const res = await api(m, p, { token: admin, company: c, body: b });
    if (res.status !== 404) xbad.push(`${m} ${p} (${c || 'farsight'}) -> ${res.status}`);
}
check(`all ${xs.length} cross-company by-id operations -> 404`, xbad.length === 0, xbad);
r = await api('PUT', `/api/product/${vProd}`, { token: admin, company: V, body: { category_id: LC } });
check('vibroz cannot move product into farsight category -> 404', r.status === 404, r);
check('cross-company attempts changed nothing',
    (await db.collection('categories').findOne({ _id: legacyCat })).category_name === 'Legacy Cat' &&
    (await db.collection('products').findOne({ _id: new ObjectId(vProd) })).comments === '' &&
    (await db.collection('stocks').countDocuments({ company: V })) === 1);

// bulk / maintenance endpoints
console.log('Bulk / maintenance scoping');
r = await api('PUT', '/api/product/reset-quantities', { token: admin, company: V });
check('vibroz reset-quantities: only vibroz product', r.status === 200 && r.data.product === 1, r.data);
check('  farsight quantities intact', (await db.collection('products').findOne({ _id: legacyProd })).quantity === 1);
check('  vibroz quantity reset', (await db.collection('products').findOne({ _id: new ObjectId(vProd) })).quantity === 0);
await db.collection('products').updateOne({ _id: new ObjectId(vProd) }, { $set: { quantity: 9 } });
r = await api('PUT', '/api/product/reset-quantities', { token: admin });
check('farsight reset-quantities: modifies only the 1 non-zero farsight product', r.status === 200 && r.data.product === 1, r.data);
check('  vibroz quantity still 9', (await db.collection('products').findOne({ _id: new ObjectId(vProd) })).quantity === 9);
check('  legacy farsight quantity now 0', (await db.collection('products').findOne({ _id: legacyProd })).quantity === 0);

r = await api('PATCH', '/api/product/fix-order', { token: admin, company: V });
check('vibroz fix-order touches 1 product', r.status === 200 && /1 products/.test(r.data.message), r.data);
r = await api('PATCH', '/api/category/fix-category-order', { token: admin, company: V });
check('vibroz fix-category-order ok', r.status === 200, r.data);
r = await api('PUT', '/api/add-field', { token: admin, company: V, body: { fieldName: 'company', defaultValue: 'farsight' } });
check('add-field cannot target `company` -> 400', r.status === 400, r);
r = await api('PUT', '/api/remove-field', { token: admin, company: V, body: { fieldName: 'company' } });
check('remove-field cannot target `company` -> 400', r.status === 400, r);
r = await api('PUT', '/api/add-field', { token: admin, company: V, body: { fieldName: 'comments', defaultValue: 'x' } });
check('vibroz add-field modifies only vibroz categories', r.status === 200 && (r.data.modifiedCount === 1 || /No documents/.test(r.data.message)), r.data);
check('  farsight category comments untouched', (await db.collection('categories').findOne({ _id: legacyCat })).comments === '');

// reorder with foreign ids
const before = (await db.collection('categories').findOne({ _id: legacyCat })).order;
await api('PUT', '/api/category', { token: admin, company: V, body: { reorderedCategories: [{ _id: LC }, { _id: vCat }] } });
check('vibroz category reorder cannot touch farsight category', (await db.collection('categories').findOne({ _id: legacyCat })).order === before);
await api('PUT', '/api/product', { token: admin, company: V, body: { reorderedProducts: [{ _id: LP, order: 1 }] } });
check('vibroz product reorder cannot touch farsight product', (await db.collection('products').findOne({ _id: legacyProd })).order === 1);

// seed
r = await api('DELETE', '/api/seed', { token: admin, company: V });
check('vibroz seed DELETE succeeds', r.status === 200, r);
check('  farsight categories/products survive', (await db.collection('categories').countDocuments({ company: { $in: ['farsight', null] } })) === 2 && (await db.collection('products').countDocuments({ company: { $in: ['farsight', null] } })) === 3);
check('  vibroz categories/products gone', (await db.collection('categories').countDocuments({ company: V })) === 0 && (await db.collection('products').countDocuments({ company: V })) === 0);

// farsight clear-stock scope + delete cascade
r = await api('DELETE', `/api/product/${fsProd3}`, { token: admin });
check('farsight product delete (no cloudinary creds: still succeeds)', r.status === 200, r);
r = await api('DELETE', `/api/category/${fsCat2}`, { token: admin });
check('farsight category delete cascades', r.status === 200, r);
r = await api('DELETE', `/api/product/${fsProd2}`, { token: admin });
check('  (product already deleted by cascade -> 404)', r.status === 404, r);

// ---- 4b. security review fixes -------------------------------------------
console.log('Asset rules (pure functions)');
{
    const bad = ['../x', 'a/../b', '/abs', 'a//b', 'a\\b', '%2e%2e/x', '%252e%252e/x', 'a/%2e%2e/b', 'x/', '', 'a%00b', '.', 'a/./b', '%'];
    check('normalizePublicId rejects traversal/encoded/backslash variants', bad.every((b) => normalizePublicId(b) === null), bad.filter((b) => normalizePublicId(b) !== null));
    check('normalizePublicId accepts normal ids (and decodes once-encoded)', normalizePublicId('stock_attachments/a%20b.pdf') === 'stock_attachments/a b.pdf' && normalizePublicId('categories/x') === 'categories/x');
    const U = (p, t = 'image') => `https://res.cloudinary.com/dtgniimdc/${t}/upload/v1700000000/${p}`;
    check('farsight may delete its own folders', assetDeletionTarget(U('categories/x.png'), 'farsight')?.publicId === 'categories/x' && assetDeletionTarget(U('stock_attachments/a.png'), 'farsight')?.publicId === 'stock_attachments/a');
    check('farsight may not delete vibroz/ or unknown folders', assetDeletionTarget(U('vibroz/categories/x.png'), 'farsight') === null && assetDeletionTarget(U('other/x.png'), 'farsight') === null);
    check('vibroz may only delete under vibroz/', assetDeletionTarget(U('vibroz/categories/x.png'), 'vibroz')?.publicId === 'vibroz/categories/x' && assetDeletionTarget(U('categories/x.png'), 'vibroz') === null && assetDeletionTarget(U('stock_attachments/a.png'), 'vibroz') === null);
    const raw = assetDeletionTarget(U('vibroz/stock_attachments/a%20b.pdf', 'raw'), 'vibroz');
    check('raw pdf keeps extension, decoded, resource_type raw', raw?.publicId === 'vibroz/stock_attachments/a b.pdf' && raw.resourceType === 'raw', raw);
    check('placeholder is never a deletion target', assetDeletionTarget('https://res.cloudinary.com/dtgniimdc/image/upload/v1738739887/categories/tww1osnw4knfvstndywz.png', 'farsight') === null);
    check('non-cloudinary / traversal URLs are never deletion targets', assetDeletionTarget('http://evil.test/categories/x.png', 'farsight') === null && assetDeletionTarget(U('categories/%2e%2e/vibroz/x.png'), 'farsight') === null);
    check('parseCloudinaryUrl requires host res.cloudinary.com and our cloud name', parseCloudinaryUrl('https://evilcloudinary.com/dtgniimdc/image/upload/v1/categories/x.png') === null && parseCloudinaryUrl('https://res.cloudinary.com.evil.test/dtgniimdc/image/upload/v1/categories/x.png') === null && parseCloudinaryUrl('https://res.cloudinary.com/othercloud/image/upload/v1/categories/x.png') === null && parseCloudinaryUrl(U('categories/x.png'))?.publicId === 'categories/x');
    r = await api('PUT', '/api/add-field', { token: admin, company: V, body: { fieldName: 'order', defaultValue: 1 } });
    check('add-field rejects protected `order` -> 400', r.status === 400, r);
    r = await api('PUT', '/api/remove-field', { token: admin, company: V, body: { fieldName: 'products' } });
    check('remove-field rejects protected `products` -> 400', r.status === 400, r);
    check('scopePublicId prefixes only non-default companies', scopePublicId('vibroz', 'stock_attachments/x') === 'vibroz/stock_attachments/x' && scopePublicId('vibroz', 'vibroz/stock_attachments/x') === 'vibroz/stock_attachments/x' && scopePublicId('farsight', 'stock_attachments/x') === 'stock_attachments/x');
    check('isAllowedAssetUrl: empty/placeholder/own ok, foreign/non-cloudinary/non-string rejected',
        isAllowedAssetUrl('', 'vibroz') && isAllowedAssetUrl(null, 'vibroz') && isAllowedAssetUrl('https://res.cloudinary.com/dtgniimdc/image/upload/v1738739887/categories/tww1osnw4knfvstndywz.png', 'vibroz') &&
        isAllowedAssetUrl(U('vibroz/categories/x.png'), 'vibroz') && !isAllowedAssetUrl(U('categories/x.png'), 'vibroz') && !isAllowedAssetUrl(U('vibroz/categories/x.png'), 'farsight') &&
        !isAllowedAssetUrl('http://evil.test/x.png', 'farsight') && !isAllowedAssetUrl(5, 'farsight') && isAllowedAssetUrl('http://old.test/legacy.png', 'farsight', ['http://old.test/legacy.png']));
    const ids = new Set(Array.from({ length: 50 }, () => buildAttachmentPublicId('../ev il/Invoice (1).pdf')));
    check('attachment public_id: sanitised, suffixed, collision-free', ids.size === 50 && [...ids].every((i) => /^[A-Za-z0-9._-]+_[0-9a-f]{8}$/.test(i)), [...ids][0]);
}

console.log('delete-image / delete-attachment');
{
    const badIds = ['../x', 'a/../b', '/abs', 'a//b', 'a\\b', '%2e%2e/x', '%252e%252e/x'];
    let badRes = [];
    for (const c of [undefined, V]) {
        for (const id of badIds) {
            for (const ep of ['delete-image', 'delete-attachment']) {
                const res = await api('DELETE', `/api/${ep}?public_id=${encodeURIComponent(id)}`, { token: admin, company: c });
                if (res.status !== 400) badRes.push(`${ep} ${c || 'farsight'} ${id} -> ${res.status}`);
            }
        }
    }
    check('traversal/encoded/backslash public_ids -> 400 on both endpoints, both companies', badRes.length === 0, badRes);
    const reached = (res) => ![400, 401, 403, 404].includes(res.status); // got as far as Cloudinary (500 locally: no creds)
    r = await api('DELETE', '/api/delete-attachment?public_id=stock_attachments%2Fx.pdf', { token: admin, company: V });
    check('vibroz delete-attachment accepts unprefixed stock_attachments/<file> (prefix added server-side)', reached(r), r);
    r = await api('DELETE', '/api/delete-attachment?public_id=vibroz%2Fstock_attachments%2Fx.pdf', { token: admin, company: V });
    check('vibroz delete-attachment accepts already-prefixed id', reached(r), r);
    r = await api('DELETE', '/api/delete-attachment?public_id=stock_attachments%2Fx.pdf', { token: admin });
    check('farsight delete-attachment unchanged (stock_attachments/<file>)', reached(r), r);
    r = await api('DELETE', '/api/delete-attachment?public_id=vibroz%2Fstock_attachments%2Fx.pdf', { token: admin });
    check('farsight cannot delete under vibroz/ -> 403', r.status === 403, r);
    r = await api('DELETE', '/api/delete-attachment?public_id=elsewhere%2Fx.pdf', { token: admin });
    check('farsight cannot delete outside its folders -> 403', r.status === 403, r);
    r = await api('DELETE', '/api/delete-attachment?public_id=elsewhere%2Fx.pdf', { token: admin, company: V });
    check('vibroz unknown folder is scoped into vibroz/ and refused -> 403', r.status === 403, r);
    r = await api('DELETE', '/api/delete-image?public_id=abc', { token: admin, company: V });
    check('vibroz delete-image bare name reaches Cloudinary', reached(r), r);
}

console.log('Image / attachment URL validation on writes');
{
    const U = (p, t = 'image') => `https://res.cloudinary.com/dtgniimdc/${t}/upload/v1700000000/${p}`;
    const PH = 'https://res.cloudinary.com/dtgniimdc/image/upload/v1738739887/categories/tww1osnw4knfvstndywz.png';
    const farsightOwn = U('categories/own.png'), vibrozOwn = U('vibroz/categories/own.png');
    const mk = (path, c) => api('POST', '/api/category', { token: admin, company: c, body: { category_name: 'img', category_image_path: path } });
    check('category POST: farsight rejects vibroz-folder URL', (await mk(vibrozOwn)).status === 400);
    check('category POST: vibroz rejects farsight-folder URL', (await mk(farsightOwn, V)).status === 400);
    check('category POST: non-Cloudinary / non-string rejected', (await mk('http://evil.test/x.png')).status === 400 && (await mk({ a: 1 })).status === 400);
    const okFs = await mk(farsightOwn), okV = await mk(vibrozOwn, V);
    check('category POST: own-company URL ok', okFs.status === 201 && okV.status === 201, [okFs.status, okV.status]);
    check('category POST: placeholder and empty ok for both', (await mk(PH)).status === 201 && (await mk(PH, V)).status === 201 && (await mk('')).status === 201);
    r = await api('PUT', `/api/category/${okV.data._id}`, { token: admin, company: V, body: { category_name: 'img', category_image_path: farsightOwn } });
    check('category PUT: vibroz rejects farsight-folder URL', r.status === 400, r);
    r = await api('PUT', `/api/category/${okV.data._id}`, { token: admin, company: V, body: { category_name: 'img2', category_image_path: vibrozOwn } });
    check('category PUT: own URL ok', r.status === 200, r);

    r = await api('POST', '/api/product', { token: admin, company: V, body: { model: 'P', type: 'T', category_id: okV.data._id, image_path: farsightOwn } });
    check('product POST: vibroz rejects farsight-folder image', r.status === 400, r);
    r = await api('POST', '/api/product', { token: admin, company: V, body: { model: 'P', type: 'T', category_id: okV.data._id, image_path: vibrozOwn } });
    check('product POST: own image ok', r.status === 201, r);
    const vp = r.data?.product?._id;
    r = await api('PUT', `/api/product/${vp}`, { token: admin, company: V, body: { image_path: 'http://evil.test/x.png' } });
    check('product PUT: foreign image -> 400', r.status === 400, r);
    await db.collection('products').updateOne({ _id: legacyProd }, { $set: { image_path: 'http://old.test/legacy.png' } });
    r = await api('PUT', `/api/product/${LP}`, { token: admin, body: { image_path: 'http://old.test/legacy.png', comments: 'same legacy image' } });
    check('product PUT: unchanged legacy image_path still accepted (no regression for existing data)', r.status === 200, r);
    r = await api('PUT', `/api/product/${LP}`, { token: admin, body: { image_path: 'http://other.test/new.png' } });
    check('product PUT: changing to a non-owned URL -> 400', r.status === 400, r);

    const att = U('stock_attachments/doc_ab12cd34.pdf', 'raw');
    const qtyBefore = (await db.collection('products').findOne({ _id: legacyProd })).quantity;
    r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock In', quantity: 1, unit_cost: 1, attachments: [U('vibroz/stock_attachments/x.pdf', 'raw')] } });
    check('stock POST: farsight rejects vibroz-folder attachment', r.status === 400, r);
    check('  ...and product quantity unchanged (transaction aborted)', (await db.collection('products').findOne({ _id: legacyProd })).quantity === qtyBefore);
    r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock In', quantity: 1, unit_cost: 1, attachments: ['http://evil.test/a.pdf'] } });
    check('stock POST: non-Cloudinary attachment -> 400', r.status === 400, r);
    r = await api('POST', '/api/stock', { token: admin, body: { product_id: LP, stock_type: 'Stock In', quantity: 1, unit_cost: 1, attachments: [att] } });
    check('stock POST: own-company attachment ok', r.status === 201 && r.data.product.quantity === qtyBefore + 1, r);
    const sid = r.data?.stock?._id;
    r = await api('PUT', `/api/stock/${sid}`, { token: admin, body: { quantity: 1, unit_cost: 1, date: new Date().toISOString(), attachments: [att, U('vibroz/stock_attachments/x.pdf', 'raw')] } });
    check('stock PUT: foreign attachment -> 400', r.status === 400, r);
    r = await api('PUT', `/api/stock/${sid}`, { token: admin, body: { quantity: 1, unit_cost: 1, date: new Date().toISOString(), attachments: [att] } });
    check('stock PUT: kept own attachment ok', r.status === 200, r);

    r = await api('POST', '/api/seed', { token: admin, company: V, body: [{ category_name: 'S', category_image_path: farsightOwn, products: [] }] });
    check('seed POST: foreign category image -> 400', r.status === 400, r);
    r = await api('POST', '/api/seed', { token: admin, company: V, body: [{ category_name: 'S', products: [{ model: 'm', type: 't', order: 1, image_path: 'http://evil.test/x.png' }] }] });
    check('seed POST: foreign product image -> 400', r.status === 400, r);
    check('  ...and nothing was seeded', (await db.collection('categories').countDocuments({ category_name: 'S' })) === 0);
}

console.log('Product PUT allow-list');
{
    const before = await db.collection('products').findOne({ _id: legacyProd });
    r = await api('PUT', `/api/product/${LP}`, { token: admin, body: { model: 'Renamed', quantity: 999, order: 77, company: 'vibroz', _id: String(new ObjectId()), stock_data: [1] } });
    const after = await db.collection('products').findOne({ _id: legacyProd });
    check('PUT product: allowed field changes, response shape intact', r.status === 200 && r.data.message === 'Product updated successfully' && r.data.product.model === 'Renamed', r);
    check('PUT product: quantity, order, company, _id not settable', after.quantity === before.quantity && after.order === before.order && after.company !== 'vibroz' && String(after._id) === LP, [before.quantity, after.quantity, before.order, after.order, after.company]);
    r = await api('PUT', `/api/product/${LP}`, { token: admin, body: { unit_cost: 12.5, supplier: 'S', deflection: 'D', type: 'T2', comments: 'c' } });
    check('PUT product: unit_cost/supplier/deflection/type/comments editable', r.status === 200 && r.data.product.unit_cost === 12.5 && r.data.product.supplier === 'S' && r.data.product.type === 'T2');
}

console.log('verify-admin');
{
    const admin2Id = new ObjectId();
    await db.collection('users').insertOne({ _id: admin2Id, name: 'Second Admin', email: 'admin2@smoke.test', password: await bcrypt.hash('other456', 10), role: 'admin', createdAt: new Date(), updatedAt: new Date() });
    const admin2 = jwt.sign({ id: admin2Id }, SECRET, { expiresIn: '1h' });
    check('verify-admin without token -> 401', (await api('PUT', '/api/verify-admin', { body: { password: 'secret123' } })).status === 401);
    check('verify-admin with normal user -> 403', (await api('PUT', '/api/verify-admin', { token: normal, body: { password: 'secret123' } })).status === 403);
    r = await api('PUT', '/api/verify-admin', { token: admin, body: { password: 'secret123' } });
    check('verify-admin: caller password correct -> 200 "Password verified"', r.status === 200 && r.data.message === 'Password verified', r);
    r = await api('PUT', '/api/verify-admin', { token: admin, body: { password: 'wrong-one' } });
    check('verify-admin: wrong password -> 401 "Incorrect password"', r.status === 401 && r.data.message === 'Incorrect password', r);
    r = await api('PUT', '/api/verify-admin', { token: admin2, body: { password: 'secret123' } });
    check("verify-admin checks the CALLER's password, not another admin's -> 401", r.status === 401, r);
    r = await api('PUT', '/api/verify-admin', { token: admin2, body: { password: 'other456' } });
    check("verify-admin: second admin's own password -> 200", r.status === 200, r);
    check('verify-admin: non-string password -> 400', (await api('PUT', '/api/verify-admin', { token: admin, body: { password: { $ne: 1 } } })).status === 400);
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await api('PUT', '/api/verify-admin', { token: admin2, body: { password: 'nope' + i } })).status);
    r = await api('PUT', '/api/verify-admin', { token: admin2, body: { password: 'other456' } });
    check('verify-admin: 5 failures then even the correct password -> 429', codes.every((c) => c === 401) && r.status === 429, [codes, r.status]);
    r = await api('PUT', '/api/verify-admin', { token: admin, body: { password: 'secret123' } });
    check('verify-admin: rate limit is per user (other admin unaffected)', r.status === 200, r);
}

console.log('User route hardening / auth errors');
{
    r = await api('POST', '/api/user', { token: admin, body: { name: 'Another One', email: 'another@smoke.test', password: 'abcdef1' } });
    check('register response has no password hash, still has other fields', r.status === 201 && r.data.data && !('password' in r.data.data) && r.data.data.email === 'another@smoke.test' && r.data.data.role === 'user', r.data);
    check('login: object email -> 400', (await api('PUT', '/api/user', { body: { email: { $ne: null }, password: 'x' } })).status === 400);
    check('login: object password -> 400', (await api('PUT', '/api/user', { body: { email: 'admin@smoke.test', password: { $ne: null } } })).status === 400);
    check('login: wrong password -> 401 still', (await api('PUT', '/api/user', { body: { email: 'admin@smoke.test', password: 'bad' } })).status === 401);
    check('register: non-string fields -> 400', (await api('POST', '/api/user', { token: admin, body: { name: 'abc', email: { $ne: 1 }, password: 'abcdef1' } })).status === 400);
    check('token with a non-ObjectId id -> 401 (not 500)', (await api('GET', '/api/category', { token: jwt.sign({ id: 'garbage' }, SECRET) })).status === 401);
    check('token for deleted user -> 401', (await api('GET', '/api/category', { token: jwt.sign({ id: String(new ObjectId()) }, SECRET) })).status === 401);
}

// protected placeholder asset
r = await api('DELETE', '/api/delete-image?public_id=tww1osnw4knfvstndywz', { token: admin });
check('delete-image refuses protected placeholder (200, not deleted)', r.status === 200 && /protected/.test(r.data?.message), r);
r = await api('DELETE', '/api/delete-attachment?public_id=categories%2Ftww1osnw4knfvstndywz', { token: admin });
check('delete-attachment refuses protected placeholder', r.status === 200 && /protected/.test(r.data?.message), r);
r = await api('DELETE', '/api/delete-attachment?public_id=farsight-x/y', { token: admin, company: V });
check('vibroz delete-attachment outside vibroz/ folder -> 403', r.status === 403, r);

// ---- 5. backfill ---------------------------------------------------------
console.log('Backfill script');
// Re-create the legacy state (saving a legacy doc through mongoose stamps company='farsight'); only farsight docs remain here.
for (const c of ['categories', 'products', 'stocks']) await db.collection(c).updateMany({}, { $unset: { company: 1 } });
const missing = async () => (await db.collection('categories').countDocuments({ company: { $exists: false } })) +
    (await db.collection('products').countDocuments({ company: { $exists: false } })) +
    (await db.collection('stocks').countDocuments({ company: { $exists: false } }));
const missingBefore = await missing();
const runBackfill = (...args) => execFileSync(process.execPath, ['scripts/backfill-company.mjs', ...args], { env: process.env, encoding: 'utf8' });
const dry = runBackfill('--dry-run');
console.log(dry.split('\n').map((l) => '    ' + l).join('\n'));
check('dry-run changes nothing', (await missing()) === missingBefore && missingBefore >= 3, missingBefore);
const real = runBackfill();
console.log(real.split('\n').map((l) => '    ' + l).join('\n'));
check('real run sets company on all legacy docs', (await missing()) === 0);
check('  legacy docs are now company=farsight', (await db.collection('products').findOne({ _id: legacyProd })).company === 'farsight');
r = await api('GET', '/api/category', { token: admin });
check('legacy data still visible after backfill', r.status === 200 && r.data.some((c) => c._id === LC));

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
await client.close();
process.exit(failed ? 1 : 0);
