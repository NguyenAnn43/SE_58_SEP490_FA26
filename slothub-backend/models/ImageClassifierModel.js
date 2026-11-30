const mongoose = require('mongoose');

/** Một phiên bản mô hình phân loại ảnh đã huấn luyện (chỉ 1 bản isActive dùng để tìm kiếm) */
const imageClassifierModelSchema = new mongoose.Schema({
    embeddingModel: { type: String, required: true },
    dim: { type: Number, required: true },
    classes: [{
        label: { type: mongoose.Schema.Types.ObjectId, ref: 'ImageLabel' },
        name: String,
        _id: false,
    }],
    weights: { type: [[Number]], required: true }, // K × D
    bias: { type: [Number], required: true },
    mean: { type: [Number], required: true },
    std: { type: [Number], required: true },
    metrics: {
        trainAccuracy: Number,
        valAccuracy: Number,
        valTop3Accuracy: Number,
        trainSamples: Number,
        valSamples: Number,
        totalSamples: Number,
        vectors: Number,
        epochs: Number,
        finalLoss: Number,
        perClass: [{ label: mongoose.Schema.Types.ObjectId, name: String, samples: Number, val: Number, correct: Number, _id: false }],
    },
    durationMs: { type: Number, default: 0 },
    isActive: { type: Boolean, default: false, index: true },
    trainedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

module.exports = mongoose.model('ImageClassifierModel', imageClassifierModelSchema);
