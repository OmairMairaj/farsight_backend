// Pure helpers (no framework imports) for Cloudinary asset ownership rules.
import { randomBytes } from 'node:crypto';
import { COMPANIES, DEFAULT_COMPANY, cloudinaryFolder } from './companies.js';

// Shared assets (e.g. the placeholder image used by categories/products without a picture)
// that must never be deleted, whichever company's record references them.
export const PROTECTED_IMAGE_PUBLIC_IDS = ['categories/tww1osnw4knfvstndywz'];

// Base folders the backend uploads into (see upload / upload-attachments routes).
export const ASSET_BASE_FOLDERS = ['categories', 'stock_attachments'];

export function isProtectedPublicId(publicId) {
    return PROTECTED_IMAGE_PUBLIC_IDS.includes(publicId);
}

// Normalises a client supplied public_id. Returns null when it is unsafe:
// non-string, undecodable, backslashes, control chars, leading/trailing slash,
// empty / '.' / '..' segments (also when hidden behind repeated URL encoding).
export function normalizePublicId(raw) {
    if (typeof raw !== 'string') return null;
    let value = raw.trim();
    for (let i = 0; ; i++) {
        if (i > 3) return null; // keeps changing after several decodes: reject
        let decoded;
        try {
            decoded = decodeURIComponent(value);
        } catch {
            return null;
        }
        if (decoded === value) break;
        value = decoded;
    }
    if (!value || /[\\\u0000-\u001f]/.test(value)) return null;
    if (value.startsWith('/') || value.endsWith('/')) return null;
    if (value.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
    return value;
}

// Folder prefixes (with trailing slash) a company may own.
export function companyAssetPrefixes(company) {
    return ASSET_BASE_FOLDERS.map((f) => `${cloudinaryFolder(company, f)}/`);
}

export function companyOwnsPublicId(company, publicId) {
    if (!COMPANIES.includes(company) || typeof publicId !== 'string') return false;
    return companyAssetPrefixes(company).some((prefix) => publicId.startsWith(prefix));
}

// Non-default companies live under `<company>/`; add the prefix when the client omitted it.
export function scopePublicId(company, publicId) {
    if (company === DEFAULT_COMPANY) return publicId;
    return publicId.startsWith(`${company}/`) ? publicId : `${company}/${publicId}`;
}

// Derives { publicId, resourceType } from a Cloudinary delivery URL, e.g.
//   https://res.cloudinary.com/<cloud>/image/upload/v123/categories/abc.jpg -> categories/abc (image)
//   https://res.cloudinary.com/<cloud>/raw/upload/v123/stock_attachments/a.pdf -> stock_attachments/a.pdf (raw)
// Images/videos drop the extension; raw files keep it. Returns null for non-Cloudinary URLs.
export function parseCloudinaryUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.hostname !== 'res.cloudinary.com') return null;

    const segments = parsed.pathname.split('/').filter(Boolean);
    // First path segment is the cloud name: must be ours.
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME || 'dtgniimdc';
    if (segments[0] !== cloudName) return null;
    const uploadIdx = segments.indexOf('upload');
    if (uploadIdx < 1) return null;

    const resourceType = segments[uploadIdx - 1]; // image | raw | video
    if (!['image', 'raw', 'video'].includes(resourceType)) return null;

    let rest = segments.slice(uploadIdx + 1);
    if (rest.length && /^v\d+$/.test(rest[0])) rest = rest.slice(1);
    if (rest.length === 0) return null;

    try {
        rest = rest.map((s) => decodeURIComponent(s));
    } catch {
        return null;
    }
    if (rest.some((s) => s === '' || s === '.' || s === '..' || /[\\\u0000-\u001f]/.test(s))) return null;

    let publicId = rest.join('/');
    if (resourceType !== 'raw') {
        const lastSlash = publicId.lastIndexOf('/');
        const lastDot = publicId.lastIndexOf('.');
        if (lastDot > lastSlash) publicId = publicId.slice(0, lastDot);
    }
    return { publicId, resourceType };
}

// Cloudinary asset a company may delete for this URL, or null (not Cloudinary,
// protected, or outside the company's folders).
export function assetDeletionTarget(url, company) {
    const info = parseCloudinaryUrl(url);
    if (!info) return null;
    if (isProtectedPublicId(info.publicId)) return null;
    if (!companyOwnsPublicId(company, info.publicId)) return null;
    return info;
}

// Write-time validation of a stored asset URL: empty, the protected placeholder,
// a Cloudinary URL inside the company's folders, or a value already stored on the record.
export function isAllowedAssetUrl(value, company, existing = []) {
    if (value === undefined || value === null || value === '') return true;
    if (typeof value !== 'string') return false;
    if (existing.includes(value)) return true;
    const info = parseCloudinaryUrl(value);
    if (!info) return false;
    return isProtectedPublicId(info.publicId) || companyOwnsPublicId(company, info.publicId);
}

// public_id for an uploaded attachment: sanitised base name + short random suffix.
export function buildAttachmentPublicId(fileName) {
    const base = String(fileName || '').replace(/\.[^/.]+$/, '');
    const clean = base
        .normalize('NFKD')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/^[._-]+/, '')
        .slice(0, 100) || 'file';
    return `${clean}_${randomBytes(4).toString('hex')}`;
}

// Stock attachment types the app can upload AND later delete (matches the file picker).
export const ATTACHMENT_EXTENSIONS = ['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'gif', 'webp'];

export function isAllowedAttachmentName(fileName) {
    const name = String(fileName || '');
    const dot = name.lastIndexOf('.');
    if (dot < 1) return false;
    return ATTACHMENT_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

export function sanitizeFormat(fileName) {
    const ext = String(fileName || '').split('.').pop().replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
    return ext || undefined;
}
