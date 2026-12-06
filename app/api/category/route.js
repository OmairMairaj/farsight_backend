import connectDB from '@/config/db';
import { Category } from '@/models/index';
import { corsHeaders } from '@/config/cors';
import { isAllowedAssetUrl, badAssetResponse } from '@/config/cloudinaryAssets';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';
import mongoose from 'mongoose';

export async function GET(req) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const categories = await Category.find(companyFilter(company)).populate({ path: 'products', match: companyFilter(company) }).sort({ order: 1 });
        return new Response(JSON.stringify(categories), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('Error fetching categories:', error);
        return new Response(JSON.stringify({ message: 'Error fetching categories' }), {
            status: 500,
            headers: corsHeaders(origin),
        });
    }
}

// ✅ Create a new category (POST API)
export async function POST(req) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { category_name, category_image_path, comments } = await req.json();

        // ✅ Check for required fields
        if (!category_name) {
            return new Response(JSON.stringify({ message: 'Category name is required' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        if (!isAllowedAssetUrl(category_image_path, company)) return badAssetResponse(origin);

        // ✅ Next order is global, not per company: production has a unique
        // index on `order` across all categories, so each brand's categories
        // must hold distinct order values. Sorting within a brand still works.
        const lastCategory = await Category.findOne({}).sort({ order: -1 });
        const newOrder = lastCategory ? lastCategory.order + 1 : 1;

        // ✅ Create and save the new category
        const newCategory = new Category({
            category_name,
            category_image_path: category_image_path || '', // Default empty string if no image
            comments: comments || '',
            products: [], // Initialize empty array for products
            order: newOrder,
            company,
        });

        await newCategory.save();

        return new Response(JSON.stringify(newCategory), {
            status: 201,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('Error adding category:', error);
        return new Response(JSON.stringify({ message: 'Error adding category' }), {
            status: 500,
            headers: corsHeaders(origin),
        });
    }
}

export async function PUT(req) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";

    try {
        const { reorderedCategories } = await req.json();

        if (!Array.isArray(reorderedCategories)) {
            return new Response(JSON.stringify({ message: "Invalid data format" }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        // `order` is unique across ALL categories (production index), so a
        // brand's reorder permutes the order values that brand already holds
        // instead of renumbering 1..n, which would collide with the other brand.
        const ids = reorderedCategories.map((c) => c && c._id).filter(Boolean);
        const owned = await Category.find({ _id: { $in: ids }, ...companyFilter(company) }, { _id: 1, order: 1 }).lean();
        const ownedIds = new Set(owned.map((c) => String(c._id)));
        const orderedIds = [...new Set(ids.map(String))].filter((id) => ownedIds.has(id));
        const slots = owned.map((c) => c.order).sort((a, b) => a - b);

        if (orderedIds.length === 0) {
            return new Response(JSON.stringify({ message: "Categories reordered successfully" }), {
                status: 200,
                headers: corsHeaders(origin),
            });
        }

        // Temp values are the negated slots, so every slot must be a positive finite number
        if (slots.some((s) => typeof s !== 'number' || !Number.isFinite(s) || s <= 0)) {
            return new Response(JSON.stringify({ message: 'Cannot reorder: some categories have an invalid order value (must be a positive number)' }), {
                status: 409,
                headers: corsHeaders(origin),
            });
        }

        const session = await mongoose.startSession();
        try {
            await session.withTransaction(async () => {
                // Step 1️⃣: temporary values (negated target slots are globally unique)
                await Category.bulkWrite(orderedIds.map((id, index) => ({
                    updateOne: {
                        filter: { _id: id, ...companyFilter(company) },
                        update: { $set: { order: -slots[index] } }
                    }
                })), { session });

                // Step 2️⃣: final values
                await Category.bulkWrite(orderedIds.map((id, index) => ({
                    updateOne: {
                        filter: { _id: id, ...companyFilter(company) },
                        update: { $set: { order: slots[index] } }
                    }
                })), { session });
            });
        } finally {
            session.endSession();
        }

        return new Response(JSON.stringify({ message: "Categories reordered successfully" }), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('🚨 Error reordering categories:', error);
        return new Response(JSON.stringify({ message: 'Error reordering categories', error: error.message }), {
            status: 500,
            headers: corsHeaders(origin),
        });
    }
}




// ✅ Handle CORS for preflight requests
export async function OPTIONS(req) {
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    return new Response(null, {
        status: 204,
        headers: corsHeaders(origin),
    });
}
