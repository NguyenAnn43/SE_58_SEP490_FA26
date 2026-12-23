const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true },
    avatar: { type: String }, 
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true }
}, { timestamps: true });

const menuItemSchema = new mongoose.Schema({
    name: { type: String, required: [true, 'Vui lòng nhập tên món!'], trim: true },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true }, 
    price: { type: Number, required: [true, 'Vui lòng nhập giá món!'], min: [0, 'Giá món không được âm!'] },
    description: { type: String },
    imageUrl: { type: String }, 
    category: { type: String, default: 'Cơm' }, 
    isAvailable: { type: Boolean, default: true }, 
    
    // Sức khỏe
    calories: { type: Number, min: 0 },
    // Dinh dưỡng thêm (gram/phần) — tuỳ chọn, chatbot chỉ dùng khi quầy đã nhập
    protein: { type: Number, min: 0 },
    carbs: { type: Number, min: 0 },
    fat: { type: Number, min: 0 },
    
    // Kho
    stockHolds: { type: [mongoose.Schema.Types.ObjectId], select: false, default: undefined },
    // Số phần còn bán được hôm nay — đặt đơn trừ ngay (utils/orderStock), về 0 thì món tự "Hết món"
    countInStock: { type: Number, default: 30, min: 0 }, 
    // Định mức mỗi ngày: đầu ngày (giờ VN) hệ thống nạp lại countInStock = dailyQuota (utils/menuStock).
    // Mặc định 30 phần/món/ngày — chủ quầy sửa được trong Quản lý thực đơn.
    dailyQuota: { type: Number, default: 30, min: 0 }, 
    // Ngày (YYYY-MM-DD, giờ VN) countInStock được nạp / chỉnh tay gần nhất
    stockDay: { type: String, default: null },
    totalSold: { type: Number, default: 0 },

    // Giảm giá món (giá bán thực tế tính trong utils/pricing.js)
    // discountPercent 0 = không giảm; bỏ trống ngày bắt đầu/kết thúc = áp dụng ngay / không hạn
    discountPercent: { type: Number, default: 0, min: 0, max: 90 },
    discountStartAt: { type: Date, default: null },
    discountEndAt: { type: Date, default: null },

    // Đánh giá
    reviews: [reviewSchema], 
    rating: { type: Number, default: 0 }, 
    numReviews: { type: Number, default: 0 } 
}, { timestamps: true });

module.exports = mongoose.model('MenuItem', menuItemSchema);
