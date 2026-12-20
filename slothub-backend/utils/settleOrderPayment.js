const User = require('../models/User');
const Vendor = require('../models/Vendor');
const Transaction = require('../models/Transaction');
const { logStudentWallet } = require('./persistence');

const PLATFORM_FEE_RATE = 0.05;

/**
 * Phân bổ tiền sau khi đơn đã thanh toán:
 * - 95% → ví chủ quầy (có thể rút qua lệnh admin duyệt)
 * - 5%  → ví admin (quỹ nền tảng / tiền thực tế hệ thống giữ)
 */
const settleOrderPayment = async ({ orderId, studentUserId, vendorDocId, vendorOwnerId, adminId, totalAmount, paymentMethod = 'wallet' }) => {
    const vendorShare = Math.round(totalAmount * (1 - PLATFORM_FEE_RATE));
    const platformShare = totalAmount - vendorShare;

    const ownerId = vendorOwnerId === undefined ? (await Vendor.findById(vendorDocId))?.owner : vendorOwnerId;
    if (ownerId) {
        await User.findByIdAndUpdate(ownerId, {
            $inc: { walletBalance: vendorShare }
        });
    }

    const platformUserId = adminId === undefined ? (await User.findOne({ role: 'admin' }))?._id : adminId;
    if (platformUserId && platformShare > 0) {
        await User.findByIdAndUpdate(platformUserId, {
            $inc: { walletBalance: platformShare }
        });
    }

    const orderRef = String(orderId).slice(-6);

    const transactions = [{
        orderId,
        userId: studentUserId,
        vendorId: vendorDocId,
        amount: totalAmount,
        type: 'PAYMENT',
        status: 'SUCCESS',
        paymentMethod: paymentMethod === 'vnpay' ? 'VNPAY' : 'WALLET',
        description: `Thanh toán đơn hàng #${orderRef}`
    }];
    if (platformUserId && platformShare > 0) {
        transactions.push({
            orderId,
            userId: platformUserId,
            vendorId: vendorDocId,
            amount: platformShare,
            type: 'PLATFORM_FEE',
            status: 'SUCCESS',
            description: `Phí sàn 5% đơn #${orderRef}`
        });
    }
    await Transaction.insertMany(transactions);
};

/**
 * Hoàn tiền khi hủy đơn đã thanh toán (toàn bộ hoặc một phần)
 */
const reverseOrderPayment = async (order, options = {}) => {
    const refundAmount = options.refundAmount != null
        ? Math.min(order.totalPrice, Math.max(0, Math.round(options.refundAmount)))
        : order.totalPrice;

    if (refundAmount <= 0) return { refundAmount: 0 };

    const vendorShare = Math.round(order.totalPrice * (1 - PLATFORM_FEE_RATE));
    const platformShare = order.totalPrice - vendorShare;
    const ratio = refundAmount / order.totalPrice;
    const refundVendor = Math.round(vendorShare * ratio);
    const refundPlatform = refundAmount - refundVendor;

    const [student, vendorOwnerId, adminId] = await Promise.all([
        User.findById(order.user),
        refundVendor > 0
            ? options.vendorOwnerId === undefined
                ? Vendor.findById(order.vendor).select('owner').then((vendor) => vendor?.owner)
                : options.vendorOwnerId
            : null,
        refundPlatform > 0 ? User.findOne({ role: 'admin' }).select('_id').then((admin) => admin?._id) : null
    ]);
    let walletLog;
    if (student) {
        student.walletBalance += refundAmount;
        await student.save();
        walletLog = logStudentWallet({
            userId: order.user,
            amount: refundAmount,
            balanceAfter: student.walletBalance,
            type: 'REFUND',
            orderId: order._id,
            description: options.description
                || `Hoàn tiền đơn #${String(order._id).slice(-6)}`
        });
    }

    if (vendorOwnerId) {
        await User.findByIdAndUpdate(vendorOwnerId, {
            $inc: { walletBalance: -refundVendor }
        });
    }

    if (adminId) {
        await User.findByIdAndUpdate(adminId, {
            $inc: { walletBalance: -refundPlatform }
        });
    }

    const refundTransaction = Transaction.create({
        orderId: order._id,
        userId: order.user,
        vendorId: order.vendor,
        amount: refundAmount,
        type: 'REFUND',
        status: 'SUCCESS',
        description: options.description
            || `Hoàn tiền đơn #${String(order._id).slice(-6)}`
    });

    await Promise.all([refundTransaction, walletLog]);
    return { refundAmount, refundVendor, refundPlatform, walletBalance: student?.walletBalance };
};

module.exports = { settleOrderPayment, reverseOrderPayment, PLATFORM_FEE_RATE };
