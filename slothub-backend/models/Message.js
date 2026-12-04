const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true },
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, maxlength: 2000 },
    messageType: {
        type: String,
        // SYSTEM: tin hệ thống trong hội thoại (VD chủ quầy mời / admin tham gia / kết thúc hỗ trợ)
        enum: ['TEXT', 'REPORT', 'SYSTEM'],
        default: 'TEXT'
    },
    reportId: { type: mongoose.Schema.Types.ObjectId, ref: 'Report' },
    readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
}, { timestamps: true });

messageSchema.index({ conversation: 1, createdAt: 1 });

module.exports = mongoose.model('Message', messageSchema);
