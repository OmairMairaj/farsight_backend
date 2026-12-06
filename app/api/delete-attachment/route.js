import cloudinary from '@/config/cloudinary';
import connectDB from '@/config/db';
import { corsHeaders } from '@/config/cors';
import { isAssetInUse } from '@/config/cloudinaryAssets';
import { requireAdminCompany } from '@/config/auth';
import { isProtectedPublicId, normalizePublicId, scopePublicId, companyOwnsPublicId } from '@/config/assetRules';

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
                headers: corsHeaders(origin),
            });
        }

        // ✅ Decode (handles spaces & special characters) and reject traversal / encoded tricks
        const normalized = normalizePublicId(rawPublicId);
        if (!normalized) {
            return new Response(JSON.stringify({ message: 'Invalid public_id' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Non-default companies live under `<company>/`; add the prefix if the client omitted it
        const publicId = scopePublicId(company, normalized);
        console.log("🗑️ Normalized Public ID for Deletion:", publicId);

        if (isProtectedPublicId(publicId)) {
            return new Response(JSON.stringify({ message: 'File is protected and was not deleted' }), {
                status: 200,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Keep each company inside its own Cloudinary folders
        if (!companyOwnsPublicId(company, publicId)) {
            return new Response(JSON.stringify({ message: 'public_id does not belong to this company' }), {
                status: 403,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Determine resource type based on file extension
        let resourceType = "image"; // Default to image
        if (publicId.match(/\.(pdf|doc|docx)$/i)) {
            resourceType = "raw";
        }

        console.log(`🔍 Deleting as resource_type: ${resourceType}`);

        // ✅ Only unsaved uploads are deleted here. A file a saved stock entry still uses is
        // kept: the server removes it itself once no entry points at it any more.
        await connectDB();
        if (await isAssetInUse(publicId, resourceType)) {
            return new Response(JSON.stringify({ message: 'File is still used by a saved record and was kept', kept: true }), {
                status: 200,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Delete the file from Cloudinary ('not found' = already gone, which is fine)
        const result = await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });

        console.log("✅ Delete Result:", result);

        if (result.result === 'not found') console.warn(`Cloudinary asset ${publicId} (${resourceType}) was not found; nothing deleted`);
        if (result.result !== 'ok' && result.result !== 'not found') {
            return new Response(JSON.stringify({ message: 'Failed to delete file from Cloudinary' }), {
                status: 500,
                headers: corsHeaders(origin),
            });
        }

        return new Response(JSON.stringify({ message: 'File deleted successfully' }), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('🚨 Delete File Error:', error);
        return new Response(JSON.stringify({ message: 'Failed to delete file' }), {
            status: 500,
            headers: corsHeaders(origin),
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
};
