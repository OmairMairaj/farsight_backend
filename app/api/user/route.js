import connectDB from '@/config/db';
import User from '@/models/userModel';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { corsHeaders } from '@/config/cors';
import { requireAdmin } from '@/config/auth';

export async function POST(req) {
    const { error } = await requireAdmin(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { name, email, password } = await req.json();

        if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string' || !name || !email || !password) {
            return new Response(JSON.stringify({ message: 'All fields are required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return new Response(JSON.stringify({ message: 'User already exists' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        // Hash password before storing
        const hashedPassword = await bcrypt.hash(password, 10);

        const newUser = await User.create({ name, email, password: hashedPassword });

        const data = newUser.toObject();
        delete data.password; // never return the password hash

        return new Response(JSON.stringify({ message: 'User registered successfully', data }), {
            headers: corsHeaders(origin),
            status: 201,
        });
    } catch (error) {
        console.error('🚨 Error registering user:', error.message);
        return new Response(JSON.stringify({ message: 'Server error' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

export async function PUT(req) {
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    try {
        const { email, password } = await req.json();

        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
            return new Response(JSON.stringify({ message: 'Email and password are required' }), {
                headers: corsHeaders(origin),
                status: 400,
            });
        }

        // Find user and explicitly select password field
        const user = await User.findOne({ email }).select("+password");
        if (!user) {
            return new Response(JSON.stringify({ message: 'Invalid credentials' }), {
                headers: corsHeaders(origin),
                status: 401,
            });
        }

        // Compare passwords securely
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return new Response(JSON.stringify({ message: 'Invalid credentials' }), {
                headers: corsHeaders(origin),
                status: 401,
            });
        }

        // Generate JWT token
        const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '30d' });

        return new Response(JSON.stringify({ _id: user._id, name: user.name, email: user.email, token, role: user.role }), {
            headers: corsHeaders(origin),
            status: 200,
        });
    } catch (error) {
        console.error('🚨 Error logging in:', error.message);
        return new Response(JSON.stringify({ message: 'Server error' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

export async function GET(req) {
    const { error, user } = await requireAdmin(req);
    if (error) return error;
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";

    return new Response(JSON.stringify({ _id: user._id, name: user.name, email: user.email, role: user.role }), {
        headers: corsHeaders(origin),
        status: 200,
    });
}

export async function DELETE(req) {
    const { error, user } = await requireAdmin(req);
    if (error) return error;
    await connectDB();
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";

    try {
        await User.findByIdAndDelete(user._id);
        return new Response(JSON.stringify({ message: 'User deleted successfully.' }), {
            headers: corsHeaders(origin),
            status: 200,
        });
    } catch (error) {
        console.error('🚨 Error deleting user:', error.message);
        return new Response(JSON.stringify({ message: 'Error deleting user' }), {
            headers: corsHeaders(origin),
            status: 500,
        });
    }
}

export async function OPTIONS(req) {
    const origin = req.headers.get("origin") || req.headers.get("referer") || "";
    return new Response(null, {
        headers: corsHeaders(origin),
        status: 204,
    });
}
