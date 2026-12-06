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
        const { fieldName, defaultValue } = await req.json(); // ✅ Field & Default Value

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

        // ✅ Debugging: Check if categories exist before update
        const categories = await Category.find(companyFilter(company));
        console.log("📌 Categories in DB before update:", categories);

        if (categories.length === 0) {
            return new Response(JSON.stringify({ message: "No categories found in the database" }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        // ✅ Add the field to all records
        const result = await Category.updateMany(companyFilter(company), { $set: { [fieldName]: defaultValue } });
        console.log("✅ MongoDB Update Result:", result);

        if (result.modifiedCount === 0) {
            return new Response(JSON.stringify({ message: `No documents were modified. The field '${fieldName}' may already exist.` }), {
                headers: corsHeaders(origin),
                status: 200,
            });
        }

        return new Response(JSON.stringify({
            message: `Field '${fieldName}' added to all categories`,
            modifiedCount: result.modifiedCount
        }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('🚨 Error adding field:', error);
        return new Response(JSON.stringify({ message: 'Error adding field' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}