import connectDB from '@/config/db';
import Product from '@/models/productModel';
import Category from '@/models/categoryModel';
import Stock from '@/models/stockModel';
import { corsHeaders } from '@/config/cors';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';
import { deleteCloudinaryAssetByUrl, deleteCloudinaryAssetsByUrl, isAllowedAssetUrl, badAssetResponse } from '@/config/cloudinaryAssets';

export async function GET(req, { params }) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";

    try {
        const { id } = await params; // ✅ Await params.id properly
        const productId = id; // ✅ Await params.id properly

        // ✅ Validate required fields
        if (!productId) {
            return new Response(JSON.stringify({ message: 'Product ID is required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const product = await Product.findOne({ _id: productId, ...companyFilter(company) }).populate({
            path: 'category_id',
            model: 'Category', // ✅ Explicitly reference Category model
            match: companyFilter(company),
            select: 'category_name', // ✅ Fetch only needed fields
        });

        if (!product) {
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        return new Response(JSON.stringify(product), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('Error fetching product:', error);
        return new Response(JSON.stringify({ message: 'Error fetching product' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

export async function PUT(req, { params }) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { id } = await params; // ✅ Await params.id properly
        const productId = id; // ✅ Await params.id properly
        const body = await req.json();

        // ✅ Validate required fields
        if (!productId) {
            return new Response(JSON.stringify({ message: 'Product ID is required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const existingProduct = await Product.findOne({ _id: productId, ...companyFilter(company) });
        if (!existingProduct) {
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        // ✅ Allow-list: ownership (company, _id), quantity (stock routes) and order (reorder endpoints) are never client-settable
        const ALLOWED_FIELDS = ['model', 'image_path', 'type', 'deflection', 'supplier', 'unit_cost', 'comments', 'category_id'];
        const update = {};
        for (const field of ALLOWED_FIELDS) {
            if (body && Object.prototype.hasOwnProperty.call(body, field)) update[field] = body[field];
        }

        if (update.image_path !== undefined && !isAllowedAssetUrl(update.image_path, company, [existingProduct.image_path])) {
            return badAssetResponse(origin);
        }

        // ✅ A product can only be moved into a category of the same company
        if (update.category_id) {
            const targetCategory = await Category.findOne({ _id: update.category_id, ...companyFilter(company) });
            if (!targetCategory) {
                return new Response(JSON.stringify({ message: 'Category not found' }), {
                    headers: corsHeaders(origin),
                    status: 404,
                });
            }
        }

        const updatedProduct = await Product.findOneAndUpdate(
            { _id: productId, ...companyFilter(company) },
            { $set: update }, // ✅ Only allow-listed fields
            { new: true } // ✅ Return updated product
        );

        if (!updatedProduct) {
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        // ✅ Only now that the new picture is saved: remove the old one (kept if anything else still uses it)
        const previousImage = existingProduct.image_path;
        if (previousImage && previousImage !== updatedProduct.image_path) {
            await deleteCloudinaryAssetByUrl(previousImage, company);
        }

        return new Response(JSON.stringify({ message: 'Product updated successfully', product: updatedProduct }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('Error updating product:', error);
        return new Response(JSON.stringify({ message: 'Error updating product' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

// ✅ Delete Product by ID API (Ensures all related stock data is deleted)
export async function DELETE(req, context) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { id: productId } = await context.params; // ✅ Extract product ID properly
        console.log("🗑️ Deleting Product with ID:", productId); // ✅ Debugging

        // ✅ Validate that the product ID exists
        if (!productId) {
            return new Response(JSON.stringify({ message: 'Product ID is required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        // ✅ Find the product to ensure it exists
        const product = await Product.findOne({ _id: productId, ...companyFilter(company) });
        if (!product) {
            console.log("❌ Product not found.");
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        console.log("📦 Product Found:", product);

        // ✅ Step 1: Note the picture and stock attachments (files are removed after the records)
        const relatedStocks = await Stock.find({ product_id: productId, ...companyFilter(company) });
        const filesToRemove = [product.image_path, ...relatedStocks.flatMap(stock => stock.attachments || [])];

        // ✅ Step 2: Delete all related stock entries
        const deletedStock = await Stock.deleteMany({ product_id: productId, ...companyFilter(company) });
        console.log(`🗑️ Deleted ${deletedStock.deletedCount} stock entries`);

        // ✅ Ensure all related stock records were deleted before deleting the product
        const deletedProduct = await Product.findOneAndDelete({ _id: productId, ...companyFilter(company) });
        if (!deletedProduct) {
            console.log("❌ Failed to delete product.");
            return new Response(JSON.stringify({ message: 'Error deleting product' }), {
                headers: corsHeaders(origin),
                status: 500,
            });
        }

        console.log("✅ Product Deleted Successfully!");

        // ✅ Step 3: Remove the files no record uses any more (best effort, never throws)
        await deleteCloudinaryAssetsByUrl(filesToRemove, company);

        return new Response(JSON.stringify({
            message: 'Product and related stock entries deleted successfully',
            deletedStockCount: deletedStock.deletedCount,
        }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('🚨 Error deleting product:', error);
        return new Response(JSON.stringify({ message: 'Error deleting product' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}


// ✅ Handle CORS for preflight requests
export async function OPTIONS(req) {
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    return new Response(null, {
        headers: corsHeaders(origin),
        status: 204,
    });
}

