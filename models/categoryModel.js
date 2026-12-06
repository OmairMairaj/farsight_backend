import mongoose from 'mongoose';
import { COMPANIES } from '../config/companies.js';
import './productModel.js'; // ✅ Ensure Product model is loaded before Category

const CategorySchema = new mongoose.Schema({
    category_name: { type: String, required: true },
    category_image_path: { type: String, default: '' },
    comments: { type: String, default: '' },
    order: { type: Number, required: true },
    company: { type: String, enum: COMPANIES },
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }] // Reference Product IDs
});

const Category = mongoose.models.Category || mongoose.model("Category", CategorySchema);
export default Category;
