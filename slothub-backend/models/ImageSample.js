const mongoose = require('mongoose');

/**
 * Một ảnh trong bộ dữ liệu nhận dạng món.
 * embeddings: vector đặc trưng MobileNet của ảnh gốc + các bản tăng cường (lật ngang, cắt giữa)
 * label = null → ảnh CHƯA gán nhãn (VD ảnh khách dùng để tìm kiếm) chờ admin gán nhãn.
 */
const imageSampleSchema = new mongoose.Schema({
    imageUrl: { type: String, required: true },
    embeddings: { type: [[Number]], required: true },
    embeddingModel: { type: String, required: true, index: true },
    label: { type: mongoose.Schema.Types.ObjectId, ref: 'ImageLabel', default: null, index: true },
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem', default: null, index: true },
    source: { type: String, enum: ['menu', 'upload', 'search'], required: true, index: true },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    labeledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    labeledAt: { type: Date, default: null },
    // Mô hình đoán gì lúc khách tìm kiếm — giúp admin gán nhãn nhanh hơn
    prediction: {
        label: { type: mongoose.Schema.Types.ObjectId, ref: 'ImageLabel', default: null },
        name: { type: String, default: '' },
        confidence: { type: Number, default: null },
    },
    // Dự phòng Gemini đoán gì (khi mô hình tự huấn luyện chưa chắc chắn)
    aiGuess: {
        name: { type: String, default: '' },
        label: { type: mongoose.Schema.Types.ObjectId, ref: 'ImageLabel', default: null },
        confidence: { type: Number, default: null },
        model: { type: String, default: '' },
    },
}, { timestamps: true });

module.exports = mongoose.model('ImageSample', imageSampleSchema);
