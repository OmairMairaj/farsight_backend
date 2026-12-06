import connectDB from '@/config/db';
import Stock from '@/models/stockModel';
import Product from '@/models/productModel';
import { corsHeaders } from '@/config/cors';
import { isAllowedAssetUrl, badAssetResponse, deleteCloudinaryAssetsByUrl } from '@/config/cloudinaryAssets';
import { requireAdminCompany } from '@/config/auth';
import { companyFilter } from '@/config/companies';

export async function PUT(req, context) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { stockId } = await context.params; // ✅ Directly access params without await
        console.log("🛠️ Stock ID from Params:", stockId);

        const { quantity, unit_cost, date, description, attachments } = await req.json();

        if (quantity === undefined || quantity === null || quantity === '' || unit_cost === undefined || unit_cost === null || unit_cost === '') {
            return new Response(JSON.stringify({ message: 'Quantity and Unit Cost are required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const stockEntry = await Stock.findOne({ _id: stockId, ...companyFilter(company) });
        if (!stockEntry) {
            return new Response(JSON.stringify({ message: 'Stock entry not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        console.log("✅ Stock Entry Found:", stockEntry);

        if (attachments !== undefined && (!Array.isArray(attachments) ||
            !attachments.every((u) => typeof u === 'string' && u !== '' && isAllowedAssetUrl(u, company, stockEntry.attachments || [])))) {
            return badAssetResponse(origin);
        }

        // ✅ Validate the date before changing anything (a missing date keeps the current one)
        let newDate = stockEntry.date;
        if (date !== undefined && date !== null && date !== '') {
            newDate = new Date(date);
            if (Number.isNaN(newDate.getTime())) {
                return new Response(JSON.stringify({ message: 'Invalid date' }), {
                    headers: corsHeaders(origin),
                    status: 400,
                });
            }
        }

        const product = await Product.findOne({ _id: stockEntry.product_id, ...companyFilter(company) });
        if (!product) {
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        console.log("🛒 Product Before Update:", product);

        const quantityDiff = quantity - stockEntry.quantity;

        if (stockEntry.stock_type === "Stock In") {
            product.quantity += quantityDiff;
        } else {
            product.quantity -= quantityDiff;
        }

        if (product.quantity < 0) {
            return new Response(JSON.stringify({ message: 'Stock cannot be negative' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        console.log("🔄 Updating Product Quantity:", product.quantity);

        const previousAttachments = [...(stockEntry.attachments || [])];
        stockEntry.quantity = quantity;
        stockEntry.unit_cost = unit_cost;
        stockEntry.date = newDate;
        stockEntry.description = description;
        if (attachments !== undefined) stockEntry.attachments = attachments;

        // Save the entry first: if it fails, the product quantity is left untouched
        await stockEntry.save();
        await product.save();

        // ✅ Only now that the entry is saved: remove attachments it no longer lists (kept if another entry uses them)
        if (attachments !== undefined) {
            await deleteCloudinaryAssetsByUrl(previousAttachments.filter((u) => !attachments.includes(u)), company);
        }

        console.log("✅ Stock Updated Successfully!");

        return new Response(JSON.stringify({
            message: 'Stock entry updated successfully',
            stock: stockEntry,
            product
        }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('🚨 Error updating stock entry:', error);
        return new Response(JSON.stringify({ message: 'Error updating stock entry' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

export async function DELETE(req, { params }) {
    const { error, company } = await requireAdminCompany(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const resolvedParams = await params;
        const stockId = resolvedParams?.stockId || resolvedParams?.id; // Ensure correct ID extraction
        console.log("🗑️ Deleting Stock with ID:", stockId);

        if (!stockId) {
            return new Response(JSON.stringify({ message: 'Stock ID is required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const stock = await Stock.findOne({ _id: stockId, ...companyFilter(company) });
        if (!stock) {
            console.log("❌ Stock entry not found.");
            return new Response(JSON.stringify({ message: 'Stock entry not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        console.log("📦 Stock Found:", stock);

        // ✅ Find the associated product
        const product = await Product.findOne({ _id: stock.product_id, ...companyFilter(company) });
        if (!product) {
            console.log("❌ Product not found.");
            return new Response(JSON.stringify({ message: 'Product not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }

        console.log("🛒 Product Before Deletion:", product);

        // ✅ Adjust product quantity before deleting stock
        if (stock.stock_type === "Stock In") {
            product.quantity -= stock.quantity;
        } else {
            product.quantity += stock.quantity;
        }

        // ✅ Prevent negative stock
        if (product.quantity < 0) {
            console.log("❌ Stock cannot be negative.");
            return new Response(JSON.stringify({ message: 'Stock cannot be negative' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        console.log("🔄 Updating Product Quantity:", product.quantity);

        // ✅ Delete stock entry & update product
        // Delete the entry first: if it fails, the product quantity is left untouched
        const deleted = await Stock.findOneAndDelete({ _id: stockId, ...companyFilter(company) });
        if (!deleted) {
            return new Response(JSON.stringify({ message: 'Stock entry not found' }), {
                headers: corsHeaders(origin),
                status: 404,
            });
        }
        await product.save();

        // ✅ Only after the entry is gone: remove its files (kept if another entry uses them)
        await deleteCloudinaryAssetsByUrl(deleted.attachments || [], company);

        console.log("✅ Stock Deleted Successfully!");

        return new Response(JSON.stringify({
            message: 'Stock entry deleted successfully',
            product: { quantity: product.quantity }
        }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error('🚨 Error deleting stock entry:', error);
        return new Response(JSON.stringify({ message: 'Error deleting stock entry' }), {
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
