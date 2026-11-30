const mongoose = require('mongoose');

/** Nhãn (lớp) ảnh món ăn do admin định nghĩa, VD "Phở bò", "Trà sữa", "Bánh mì" */
const imageLabelSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 80 },
    // Tên bỏ dấu, chữ thường — chống trùng nhãn ("Phở bò" = "pho bo")
    normalizedName: { type: String, required: true, unique: true },
    description: { type: String, default: '', maxlength: 300 },
    // Món trong thực đơn thuộc nhãn này (tự thêm khi gán nhãn cho ảnh của món)
    menuItems: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem' }],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

module.exports = mongoose.model('ImageLabel', imageLabelSchema);
