import connectDB from '@/config/db';
// import { Category, Product } from '../model';
import Category from '@/models/categoryModel';
import Product from '@/models/productModel';
import { isAllowedAssetUrl, badAssetResponse } from '@/config/cloudinaryAssets';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';

function seedDisabled() {
    return new Response(JSON.stringify({ message: 'Seeding is disabled in production' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
    });
}

export async function POST(req) {
    if (process.env.NODE_ENV === 'production') return seedDisabled();
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();

    try {
        const body = await req.json(); // Parse request body

        // ✅ Validate every image URL before writing anything
        if (!Array.isArray(body)) {
            return new Response(JSON.stringify({ message: 'Invalid data format' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        for (const category of body) {
            const urls = [category.category_image_path, ...(category.products || []).map((p) => p.image_path)];
            if (!urls.every((u) => isAllowedAssetUrl(u, company))) return badAssetResponse('');
        }

        for (const category of body) {
            // Check if category exists
            let existingCategory = await Category.findOne({ category_name: category.category_name, ...companyFilter(company) });

            if (!existingCategory) {
                // order is globally unique (see category POST): take the next free value
                const lastCategory = await Category.findOne({}).sort({ order: -1 });
                existingCategory = new Category({
                    category_name: category.category_name,
                    category_image_path: category.category_image_path || '',
                    products: [], // Initialize empty array for products
                    order: lastCategory ? lastCategory.order + 1 : 1,
                    company,
                });
                await existingCategory.save();
            }

            // Insert products and store their ObjectIds in category.products
            const productIds = [];
            for (const product of category.products) {
                let existingProduct = await Product.findOne({ model: product.model, ...companyFilter(company) });

                if (!existingProduct) {
                    // Never trust client-supplied identity/ownership/stock fields
                    const safeProduct = { ...product };
                    for (const key of ['_id', 'quantity', 'order', 'company']) delete safeProduct[key];
                    const lastProduct = await Product.findOne({ category_id: existingCategory._id, ...companyFilter(company) }).sort({ order: -1 });
                    existingProduct = new Product({
                        ...safeProduct,
                        quantity: 0,
                        order: lastProduct ? lastProduct.order + 1 : 1,
                        company,
                        category_id: existingCategory._id, // Link product to category ObjectId
                    });
                    await existingProduct.save();
                }

                // ✅ **Fix: Push only ObjectId, not full product object**
                productIds.push(existingProduct._id);
            }

            // Update category with correct product ObjectIds
            existingCategory.products = productIds;
            await existingCategory.save();
        }

        return new Response(JSON.stringify({ message: 'Data seeded successfully!' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
        });

    } catch (error) {
        console.error('Error inserting data:', error);
        return new Response(JSON.stringify({ message: 'Error seeding data' }), {
            status: 500,
        });
    }
}

export async function DELETE(req) {
    if (process.env.NODE_ENV === 'production') return seedDisabled();
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    try {
        // Delete all documents from collections
        await Category.deleteMany(companyFilter(company));
        await Product.deleteMany(companyFilter(company));

        return new Response(JSON.stringify({ message: 'Database cleared successfully' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    } catch (error) {
        console.error('Error clearing database:', error);
        return new Response(JSON.stringify({ message: 'Error clearing database' }), {
            status: 500,
        });
    }
}
