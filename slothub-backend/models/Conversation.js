const mongoose = require('mongoose');

const conversationSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['STUDENT_VENDOR', 'VENDOR_ADMIN'],
        required: true
    },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    vendorOwner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    lastMessage: { type: String, default: '' },
    lastMessageAt: { type: Date, default: Date.now },

    /**
     * Chủ quầy nhờ Ban quản lý hỗ trợ một cuộc trò chuyện với khách (chỉ dùng cho STUDENT_VENDOR).
     *  NONE      — chưa nhờ: admin KHÔNG xem được cuộc trò chuyện
     *  REQUESTED — chủ quầy đã cho phép + gửi yêu cầu: admin xem được lịch sử để quyết định tham gia
     *  ACTIVE    — admin đã tham gia: xem và nhắn được trong cuộc trò chuyện
     *  CLOSED    — đã kết thúc hỗ trợ (chủ quầy / admin bấm kết thúc): admin mất quyền xem
     */
    adminSupport: {
        status: { type: String, enum: ['NONE', 'REQUESTED', 'ACTIVE', 'CLOSED'], default: 'NONE' },
        reason: { type: String, default: '', maxlength: 500 },
        requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        requestedAt: { type: Date, default: null },
        acceptedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        acceptedAt: { type: Date, default: null },
        closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        closedAt: { type: Date, default: null },
    }
}, { timestamps: true });

// Admin lọc nhanh các cuộc trò chuyện đang nhờ hỗ trợ
conversationSchema.index({ type: 1, 'adminSupport.status': 1 });

conversationSchema.index({ type: 1, student: 1, vendor: 1 }, { unique: true, partialFilterExpression: { type: 'STUDENT_VENDOR' } });
conversationSchema.index({ type: 1, vendorOwner: 1 }, { unique: true, partialFilterExpression: { type: 'VENDOR_ADMIN' } });

module.exports = mongoose.model('Conversation', conversationSchema);
