import cloudinary from '@/config/cloudinary';
import connectDB from '@/config/db';
import { corsHeaders } from '@/config/cors';
import { isAssetInUse } from '@/config/cloudinaryAssets';
import { requireAdminCompany } from '@/config/auth';
import { cloudinaryFolder } from '@/config/companies';
import { isProtectedPublicId, normalizePublicId, companyOwnsPublicId } from '@/config/assetRules';

export async function DELETE(req) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { searchParams } = new URL(req.url);
        const rawPublicId = searchParams.get('public_id');

        if (!rawPublicId) {
            return new Response(JSON.stringify({ message: 'Missing public_id' }), {
                status: 400,
                headers: corsHeaders(origin), // ✅ Ensure CORS headers are included
            });
        }

        // ✅ Reject traversal / encoded tricks before building the full public id
        const publicId = normalizePublicId(rawPublicId);
        if (!publicId) {
            return new Response(JSON.stringify({ message: 'Invalid public_id' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        const fullPublicId = `${cloudinaryFolder(company, 'categories')}/${publicId}`;

        // ✅ Never delete shared assets (e.g. the placeholder image)
        if (isProtectedPublicId(fullPublicId)) {
            return new Response(JSON.stringify({ message: 'Image is protected and was not deleted' }), {
                status: 200,
                headers: corsHeaders(origin),
            });
        }

        if (!companyOwnsPublicId(company, fullPublicId)) {
            return new Response(JSON.stringify({ message: 'public_id does not belong to this company' }), {
                status: 403,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Only unsaved uploads are deleted here. A picture a saved record still uses is
        // kept: the server removes it itself once the record no longer points at it.
        await connectDB();
        if (await isAssetInUse(fullPublicId, 'image')) {
            return new Response(JSON.stringify({ message: 'Image is still used by a saved record and was kept', kept: true }), {
                status: 200,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Delete the image from Cloudinary ('not found' = already gone, which is fine)
        const result = await cloudinary.uploader.destroy(fullPublicId);

        if (result.result === 'not found') console.warn(`Cloudinary asset ${fullPublicId} was not found; nothing deleted`);
        if (result.result !== 'ok' && result.result !== 'not found') {
            return new Response(JSON.stringify({ message: 'Failed to delete image from Cloudinary' }), {
                status: 500,
                headers: corsHeaders(origin),
            });
        }

        return new Response(JSON.stringify({ message: 'Image deleted successfully' }), {
            status: 200,
            headers: corsHeaders(origin), // ✅ Fix: Include CORS headers in the success response
        });

    } catch (error) {
        console.error('Delete Image Error:', error);
        return new Response(JSON.stringify({ message: 'Failed to delete image' }), {
            status: 500,
            headers: corsHeaders(origin), // ✅ Fix: Include CORS headers in the error response
        });
    }
}

// ✅ Ensure CORS for preflight requests
export async function OPTIONS(req) {
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    return new Response(null, {
        status: 204,
        headers: corsHeaders(origin),
    });
}
