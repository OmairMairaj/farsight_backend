import connectDB from "@/config/db";
import User from "@/models/userModel";
import bcrypt from "bcrypt";
import { corsHeaders } from "@/config/cors";
import { requireAdmin } from "@/config/auth";
import { isRateLimited, recordFailure, clearFailures } from "@/config/rateLimit";

// ✅ Handle CORS preflight requests
export async function OPTIONS(req) {
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    return new Response(null, {
        headers: corsHeaders(origin),
        status: 204,
    });
}

// ✅ Re-verifies the CALLER's own password (caller must be an authenticated admin)
export async function PUT(req) {
    const { user: caller, error } = await requireAdmin(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { password } = await req.json();

        if (typeof password !== 'string' || !password) {
            return new Response(JSON.stringify({ message: "Admin password is required" }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const key = `verify-admin:${caller._id}`;
        if (isRateLimited(key)) {
            return new Response(JSON.stringify({ message: "Too many failed attempts. Try again later." }), {
                headers: corsHeaders(origin),
                status: 429,
            });
        }

        const user = await User.findById(caller._id).select("+password");
        if (!user || user.role !== "admin") {
            return new Response(JSON.stringify({ message: "Unauthorized request" }), {
                headers: corsHeaders(origin),
                status: 401,
            });
        }

        // ✅ Compare Password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            recordFailure(key);
            return new Response(JSON.stringify({ message: "Incorrect password" }), {
                headers: corsHeaders(origin),
                status: 401,
            });
        }

        clearFailures(key);
        return new Response(JSON.stringify({ message: "Password verified" }), {
            headers: corsHeaders(origin),
            status: 200,
        });

    } catch (error) {
        console.error("🚨 Error verifying admin:", error.message);
        return new Response(JSON.stringify({ message: "Server error" }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}
