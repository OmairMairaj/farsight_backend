import cloudinary from '@/config/cloudinary';
import { corsHeaders } from '@/config/cors';
import { assetDeletionTarget, parseCloudinaryUrl } from '@/config/assetRules';
import { Category, Product, Stock } from '@/models/index';

export {
    PROTECTED_IMAGE_PUBLIC_IDS,
    isProtectedPublicId,
    isAllowedAssetUrl,
    parseCloudinaryUrl,
} from '@/config/assetRules';

export function isCloudinaryConfigured() {
    return Boolean(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    );
}

// 400 response for image/attachment URLs that don't belong to the request's company.
export function badAssetResponse(origin) {
    return new Response(JSON.stringify({ message: 'Invalid image or attachment URL for this company' }), {
        status: 400,
        headers: corsHeaders(origin),
    });
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const assetKey = (publicId, resourceType) => `${resourceType}:${publicId}`;

// Longest plain run of the file name: identical whether the stored URL is %-encoded or not.
const nameFragment = (publicId) => {
    const base = publicId.split('/').pop();
    return (base.match(/[A-Za-z0-9_-]+/g) || []).sort((a, b) => b.length - a.length)[0] || '';
};

const IN_USE_BATCH = 50;       // file names per database query
const DELETE_CONCURRENCY = 5;  // Cloudinary delete calls running at once

// Returns the keys (see assetKey) of the given assets that any saved record (any company)
// still points at. Older uploads were named after the original file, so one file can be
// shared by several stock entries: such a file must survive until its last record is gone.
// One query per collection for each batch of names; candidates are confirmed by parsing
// their URLs exactly. Callers must have connected to the database.
async function findAssetsInUse(targets) {
    const wanted = new Set(targets.map((t) => assetKey(t.publicId, t.resourceType)));
    const inUse = new Set();
    const note = (url) => {
        const info = parseCloudinaryUrl(url);
        if (!info) return;
        const key = assetKey(info.publicId, info.resourceType);
        if (wanted.has(key)) inUse.add(key);
    };
    const fragments = [...new Set(targets.map((t) => nameFragment(t.publicId)))];
    for (let i = 0; i < fragments.length; i += IN_USE_BATCH) {
        const re = new RegExp(fragments.slice(i, i + IN_USE_BATCH).map(escapeRegex).join('|'));
        const [categories, products, stocks] = await Promise.all([
            Category.find({ category_image_path: re }, { category_image_path: 1 }).lean(),
            Product.find({ image_path: re }, { image_path: 1 }).lean(),
            Stock.find({ attachments: re }, { attachments: 1 }).lean(),
        ]);
        categories.forEach((c) => note(c.category_image_path));
        products.forEach((p) => note(p.image_path));
        stocks.forEach((s) => (s.attachments || []).forEach(note));
    }
    return inUse;
}

// True when any saved record (any company) still points at this Cloudinary asset.
export async function isAssetInUse(publicId, resourceType) {
    return (await findAssetsInUse([{ publicId, resourceType }])).has(assetKey(publicId, resourceType));
}

// Destroys one asset. Never throws. Returns true when it was deleted.
async function destroyAsset(info) {
    try {
        const result = await cloudinary.uploader.destroy(info.publicId, { resource_type: info.resourceType });
        if (result.result === 'ok') return true;
        if (result.result === 'not found') {
            // Already gone, or the id was wrong: log it so a mismatch leaves a trace.
            console.warn(`Cloudinary asset ${info.publicId} (${info.resourceType}) was not found; nothing deleted`);
        } else {
            console.error(`Failed to delete Cloudinary asset ${info.publicId}:`, result.result);
        }
    } catch (error) {
        console.error(`Error deleting Cloudinary asset ${info.publicId}:`, error.message);
    }
    return false;
}

// Best-effort delete of Cloudinary assets by URL. Never throws. Returns how many were deleted.
// Only assets inside the given company's folders are destroyed; everything else
// (other companies, protected placeholder, non-Cloudinary URLs) is skipped silently.
// Call it AFTER the database change is saved: a file still used by any record is kept.
export async function deleteCloudinaryAssetsByUrl(urls, company) {
    const targets = new Map();
    for (const url of urls || []) {
        if (!url) continue;
        const info = assetDeletionTarget(url, company);
        if (info) targets.set(assetKey(info.publicId, info.resourceType), info);
    }
    if (targets.size === 0) return 0;
    if (!isCloudinaryConfigured()) {
        console.warn('Cloudinary is not configured; skipping deletion of', targets.size, 'asset(s)');
        return 0;
    }
    try {
        const inUse = await findAssetsInUse([...targets.values()]);
        const queue = [];
        for (const [key, info] of targets) {
            if (inUse.has(key)) console.log(`Kept Cloudinary asset ${info.publicId}: still used by another record`);
            else queue.push(info);
        }
        let deleted = 0;
        const worker = async () => {
            while (queue.length > 0) {
                if (await destroyAsset(queue.shift())) deleted += 1;
            }
        };
        await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, queue.length) }, worker));
        return deleted;
    } catch (error) {
        console.error('Error removing Cloudinary assets:', error.message);
        return 0;
    }
}

// Single-URL form of deleteCloudinaryAssetsByUrl. Returns true when the asset was deleted.
export async function deleteCloudinaryAssetByUrl(url, company) {
    return (await deleteCloudinaryAssetsByUrl([url], company)) > 0;
}
