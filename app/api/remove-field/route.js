import connectDB from '@/config/db';
import Category from '@/models/categoryModel';
import { corsHeaders } from '@/config/cors';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';

const PROTECTED_FIELDS = ['_id', '__v', 'company', 'order', 'products', 'category_id', 'product_id', 'quantity', 'stock_type', 'unit_cost', 'category_name', 'model', 'attachments', 'image_path', 'category_image_path', 'date'];

export async function PUT(req) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { fieldName } = await req.json(); // ✅ Field to remove (passed from frontend)

        if (!fieldName) {
            return new Response(JSON.stringify({ message: 'Field name is required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        // ✅ Ownership/identity fields can never be added or removed through this endpoint
        if (PROTECTED_FIELDS.includes(String(fieldName).trim())) {
            return new Response(JSON.stringify({ message: `Field '${fieldName}' is protected` }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        // ✅ Remove the field from all categories
        const result = await Category.updateMany(companyFilter(company), { $unset: { [fieldName]: 1 } });

        return new Response(JSON.stringify({
            message: `Field '${fieldName}' removed from all categories`,
            modifiedCount: result.modifiedCount
        }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('🚨 Error removing field:', error);
        return new Response(JSON.stringify({ message: 'Error removing field' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}
