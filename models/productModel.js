import mongoose from 'mongoose';
import { COMPANIES } from '../config/companies.js';

const ProductSchema = new mongoose.Schema({
    model: { type: String, required: true },
    image_path: { type: String, default: null },
    type: { type: String, required: true },
    deflection: { type: String, default: '-' },
    quantity: { type: Number, default: 0 },
    supplier: { type: String, default: '' },
    unit_cost: { type: Number, default: 0 },
    comments: { type: String, default: '' },
    company: { type: String, enum: COMPANIES },
    category_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Category' },
    order: { type: Number, required: true },
});

const Product = mongoose.models.Product || mongoose.model("Product", ProductSchema);
export default Product;
