import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import connectDB from '@/config/db';
import User from '@/models/userModel';
import { corsHeaders } from '@/config/cors';
import { getCompany, CompanyError } from '@/config/companies';

function jsonResponse(req, status, body) {
    const origin = req.headers.get('origin') || req.headers.get('referer') || '';
    return new Response(JSON.stringify(body), { status, headers: corsHeaders(origin) });
}

// Requires a valid Bearer JWT belonging to a user with role 'admin'.
// Returns `{ user }` on success or `{ error }` (a Response: 401 / 403) on failure.
export async function requireAdmin(req) {
    const token = req.headers.get('authorization')?.split(' ')[1];
    if (!token) {
        return { error: jsonResponse(req, 401, { message: 'Unauthorized, no token' }) };
    }

    if (!process.env.JWT_SECRET) {
        console.error('JWT_SECRET is not configured');
        return { error: jsonResponse(req, 500, { message: 'Server configuration error' }) };
    }

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
        return { error: jsonResponse(req, 401, { message: 'Invalid token' }) };
    }

    if (!decoded || typeof decoded.id !== 'string' || !mongoose.isValidObjectId(decoded.id)) {
        return { error: jsonResponse(req, 401, { message: 'Invalid token' }) };
    }

    // Only real lookup failures reach the catch: report them as 500 so the client does not log the user out.
    try {
        await connectDB();
        const user = await User.findById(decoded.id).select('-password');
        if (!user) {
            return { error: jsonResponse(req, 401, { message: 'Invalid token' }) };
        }
        if (user.role !== 'admin') {
            return { error: jsonResponse(req, 403, { message: 'Forbidden, admin access required' }) };
        }
        return { user };
    } catch (e) {
        console.error('Auth check failed:', e.message);
        return { error: jsonResponse(req, 500, { message: 'Authentication check failed' }) };
    }
}

// requireAdmin + company resolution. Returns `{ user, company }` or `{ error }`.
export async function requireAdminCompany(req) {
    const auth = await requireAdmin(req);
    if (auth.error) return auth;
    try {
        return { user: auth.user, company: getCompany(req) };
    } catch (e) {
        if (e instanceof CompanyError) {
            return { error: jsonResponse(req, 400, { message: e.message }) };
        }
        throw e;
    }
}
