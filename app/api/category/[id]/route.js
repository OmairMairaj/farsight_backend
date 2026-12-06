import connectDB from '@/config/db';
import { Category, Product, Stock } from '@/models/index';
import { corsHeaders } from '@/config/cors';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';
import { deleteCloudinaryAssetByUrl, deleteCloudinaryAssetsByUrl, isAllowedAssetUrl, badAssetResponse } from '@/config/cloudinaryAssets';

export async function GET(req, context) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { id } = await context.params; // ✅ Extract category ID

        if (!id) {
            return new Response(JSON.stringify({ message: 'Category ID is required' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        const category = await Category.findOne({ _id: id, ...companyFilter(company) });

        if (!category) {
            return new Response(JSON.stringify({ message: 'Category not found' }), {
                status: 404,
                headers: corsHeaders(origin),
            });
        }

        return new Response(JSON.stringify(category), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('🚨 Error fetching category:', error);
        return new Response(JSON.stringify({ message: 'Error fetching category' }), {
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
        const id = req.nextUrl.pathname.split('/').pop(); // ✅ Extract category ID from request URL
        const { category_name, category_image_path, comments } = await req.json();

        if (!id) {
            return new Response(JSON.stringify({ message: 'Category ID is required' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        // ✅ Find the category by ID
        const category = await Category.findOne({ _id: id, ...companyFilter(company) });

        if (!category) {
            return new Response(JSON.stringify({ message: 'Category not found' }), {
                status: 404,
                headers: corsHeaders(origin),
            });
        }

        if (category_image_path !== undefined && !isAllowedAssetUrl(category_image_path, company, [category.category_image_path])) {
            return badAssetResponse(origin);
        }

        // ✅ Update category fields
        category.category_name = category_name || category.category_name;
        category.comments = comments || category.comments;

        // ✅ Picture changed (a new upload, the placeholder or removed). A missing field keeps the current picture.
        const previousImage = category.category_image_path;
        if (category_image_path !== undefined && category_image_path != previousImage) {
            category.category_image_path = category_image_path;
        }

        await category.save(); // ✅ Save updated category

        // ✅ Only now that the new picture is saved: remove the old one (kept if anything else still uses it)
        if (previousImage && previousImage !== category.category_image_path) {
            await deleteCloudinaryAssetByUrl(previousImage, company);
        }

        return new Response(JSON.stringify(category), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('Error updating category:', error);
        return new Response(JSON.stringify({ message: 'Error updating category' }), {
            status: 500,
            headers: corsHeaders(origin),
        });
    }
}

export async function DELETE(req, context) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { id } = await context.params; // ✅ Extract category ID

        if (!id) {
            return new Response(JSON.stringify({ message: 'Category ID is required' }), {
                status: 400,
                headers: corsHeaders(origin),
            });
        }

        console.log("🗑️ Deleting Category with ID:", id);

        // ✅ Step 1: Find the category first
        const category = await Category.findOne({ _id: id, ...companyFilter(company) });
        if (!category) {
            console.log("❌ Category not found.");
            return new Response(JSON.stringify({ message: 'Category not found' }), {
                status: 404,
                headers: corsHeaders(origin),
            });
        }

        console.log("📦 Category Found:", category);

        // ✅ Step 2: Note every file to remove; files are removed only after the records are gone
        const filesToRemove = [category.category_image_path];

        // ✅ Step 3: Find all products under this category
        const products = await Product.find({ category_id: id, ...companyFilter(company) });

        if (products.length > 0) {
            console.log(`🔄 Found ${products.length} products under this category.`);

            // ✅ Step 4: Note the product pictures
            filesToRemove.push(...products.map((product) => product.image_path));

            // ✅ Step 5: Find all stock entries for these products (one query for all of them)
            const productIds = products.map((product) => product._id);
            const stockFilter = { product_id: { $in: productIds }, ...companyFilter(company) };
            const relatedStocks = await Stock.find(stockFilter, { attachments: 1 }).lean();

            if (relatedStocks.length > 0) {
                console.log(`📊 Found ${relatedStocks.length} stock entries under this category.`);

                // ✅ Note the attachments
                filesToRemove.push(...relatedStocks.flatMap((stock) => stock.attachments || []));

                // ✅ Delete all stock entries for these products
                const deletedStocks = await Stock.deleteMany(stockFilter);

                if (deletedStocks.deletedCount === 0) {
                    console.log("⚠️ Failed to delete stocks under this category.");
                    return new Response(JSON.stringify({ message: 'Error deleting stock records' }), {
                        status: 500,
                        headers: corsHeaders(origin),
                    });
                }

                console.log(`🗑️ Deleted ${deletedStocks.deletedCount} stock entries under this category.`);
            } else {
                console.log("✅ No stock entries found under this category.");
            }

            // ✅ Delete all products under this category
            const deletedProducts = await Product.deleteMany({ category_id: id, ...companyFilter(company) });

            if (deletedProducts.deletedCount === 0) {
                console.log("⚠️ Failed to delete products under this category.");
                return new Response(JSON.stringify({ message: 'Error deleting products' }), {
                    status: 500,
                    headers: corsHeaders(origin),
                });
            }

            console.log(`🗑️ Deleted ${deletedProducts.deletedCount} products under this category.`);
        } else {
            console.log("✅ No products found under this category.");
        }

        // ✅ Finally, delete the category itself
        const deletedCategory = await Category.findOneAndDelete({ _id: id, ...companyFilter(company) });

        if (!deletedCategory) {
            console.log("⚠️ Failed to delete the category.");
            return new Response(JSON.stringify({ message: 'Error deleting category' }), {
                status: 500,
                headers: corsHeaders(origin),
            });
        }

        console.log("✅ Category Deleted Successfully!");

        // ✅ Remove the files no record uses any more (best effort, never throws)
        await deleteCloudinaryAssetsByUrl(filesToRemove, company);

        return new Response(JSON.stringify({
            message: 'Category, products, and stocks deleted successfully',
            deletedProducts: products.length,
            deletedStocks: products.reduce((acc, product) => acc + product.quantity, 0), // Total stock records deleted
        }), {
            status: 200,
            headers: corsHeaders(origin),
        });

    } catch (error) {
        console.error('🚨 Error deleting category:', error);
        return new Response(JSON.stringify({ message: 'Error deleting category' }), {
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
