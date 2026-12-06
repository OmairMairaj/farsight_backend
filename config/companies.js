export const COMPANIES = ['farsight', 'vibroz'];
export const DEFAULT_COMPANY = 'farsight';

export class CompanyError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CompanyError';
        this.status = 400;
    }
}

// Reads the company from the `X-Company` header or `company` query param.
// Absent -> DEFAULT_COMPANY (keeps the currently deployed frontend working).
// Present but unknown -> throws CompanyError (HTTP 400).
export function getCompany(req) {
    let value = req.headers.get('x-company');
    if (value === null || value === undefined || value === '') {
        try {
            value = new URL(req.url).searchParams.get('company');
        } catch {
            value = null;
        }
    }
    if (value === null || value === undefined || value === '') return DEFAULT_COMPANY;

    const company = String(value).trim().toLowerCase();
    if (!COMPANIES.includes(company)) {
        throw new CompanyError(`Invalid company. Allowed values: ${COMPANIES.join(', ')}`);
    }
    return company;
}

// Mongo filter scoping a query to one company. Legacy FarSight documents have no
// `company` field yet (`null` in $in also matches missing fields).
export function companyFilter(company) {
    if (company === DEFAULT_COMPANY) {
        return { company: { $in: [DEFAULT_COMPANY, null] } };
    }
    return { company };
}

// Cloudinary folder for a company. FarSight keeps its original folders.
export function cloudinaryFolder(company, baseFolder) {
    return company === DEFAULT_COMPANY ? baseFolder : `${company}/${baseFolder}`;
}
