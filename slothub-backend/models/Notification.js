const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
    audience: {
        type: String,
        enum: ['admin', 'vendor', 'student'],
        default: 'admin'
    },
    recipientId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    orderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order',
        default: null
    },
    transactionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Transaction',
        default: null
    },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: {
        type: String,
        enum: [
            'DEPOSIT', 'WITHDRAW', 'PAYOUT', 'NEW_VENDOR', 'NEW_USER', 'NEW_ORDER',
            'NEW_REVIEW', 'REPORT', 'SYSTEM', 'ORDER_READY', 'ORDER_COMPLETED', 'PICKUP',
            'PAYOUT_CONFIRMED', 'WITHDRAW_CONFIRMED',
            // Admin từ chối lệnh rút → tiền đã hoàn lại ví
            'PAYOUT_REJECTED', 'WITHDRAW_REJECTED',
            // Duyệt / từ chối đơn + hoàn tiền
            'ORDER_APPROVED', 'ORDER_REJECTED', 'REFUND_SUCCESS', 'REFUND_FAILED',
            // Gói ăn tuần / tháng
            'MEAL_PLAN',
            // Số lượng món: sắp hết / đã bán hết định mức hôm nay
            'LOW_STOCK', 'SOLD_OUT',
            // Hết ngày nhận món: đơn không đến lấy bị huỷ / đơn quầy chưa làm được hoàn tiền + voucher
            'ORDER_EXPIRED'
        ],
        default: 'SYSTEM'
    },
    isRead: { type: Boolean, default: false },
    actionLink: { type: String, default: '' }
}, {
    timestamps: true
});

notificationSchema.index({ audience: 1, recipientId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
