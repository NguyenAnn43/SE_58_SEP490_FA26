const Transaction = require('../models/Transaction');
const User = require('../models/User');
const { logStudentWallet, notifyStudent, logAudit } = require('./persistence');

/**
 * NẠP VÍ TỰ ĐỘNG QUA payOS — không cần admin duyệt.
 * Tiền chỉ được cộng khi payOS xác nhận đã nhận tiền (webhook có chữ ký, hoặc tra trạng thái PAID
 * trực tiếp từ payOS ở trang kết quả). Hai nguồn có thể đến cùng lúc nên việc cộng tiền phải nguyên tử:
 * chỉ request nào đổi được giao dịch PENDING → SUCCESS mới cộng ví → không bao giờ cộng 2 lần.
 */

const MIN_TOPUP = 10000;
const MAX_TOPUP = 10000000;

const findPayosDeposit = (orderCode) => Transaction.findOne({
    orderCode: Number(orderCode),
    type: 'DEPOSIT',
    paymentMethod: 'PAYOS',
});

/**
 * @returns {{ credited: boolean, transaction, newBalance?: number, reason?: string }}
 */
const creditPayosDeposit = async (req, { orderCode, paidAmount, reference }) => {
    const tx = await findPayosDeposit(orderCode);
    if (!tx) return { credited: false, reason: 'NOT_FOUND' };
    if (tx.status === 'SUCCESS') return { credited: false, transaction: tx, reason: 'ALREADY_CREDITED' };
    if (paidAmount != null && Number(paidAmount) !== Number(tx.amount)) {
        console.error(`❌ [Topup] Số tiền payOS (${paidAmount}) khác số tiền nạp (${tx.amount}) — orderCode ${orderCode}`);
        return { credited: false, transaction: tx, reason: 'AMOUNT_MISMATCH' };
    }

    // Chiếm giao dịch nguyên tử (PENDING hoặc FAILED do khách bấm huỷ nhưng thực tế vẫn trả tiền)
    const claimed = await Transaction.findOneAndUpdate(
        { _id: tx._id, status: { $in: ['PENDING', 'FAILED'] } },
        { $set: { status: 'SUCCESS', processedAt: new Date(), transferRef: reference || '', adminNote: 'Tự động xác nhận qua payOS' } },
        { returnDocument: 'after' },
    );
    if (!claimed) return { credited: false, transaction: tx, reason: 'ALREADY_CREDITED' };

    const user = await User.findByIdAndUpdate(claimed.userId, { $inc: { walletBalance: claimed.amount } }, { returnDocument: 'after' });
    const newBalance = user?.walletBalance ?? null;

    await logStudentWallet({
        userId: claimed.userId,
        amount: claimed.amount,
        balanceAfter: newBalance,
        type: 'DEPOSIT',
        transactionId: claimed._id,
        description: claimed.description || 'Nạp ví qua payOS',
    });
    await notifyStudent(req, {
        userId: claimed.userId,
        title: 'Nạp tiền thành công',
        message: `Đã cộng ${Number(claimed.amount).toLocaleString('vi-VN')}đ vào ví SlotHub. Số dư: ${Number(newBalance || 0).toLocaleString('vi-VN')}đ.`,
        type: 'DEPOSIT',
    });
    await logAudit({
        actor: claimed.userId,
        actorRole: 'system',
        action: 'WALLET_TOPUP_PAYOS',
        entityType: 'Transaction',
        entityId: claimed._id,
        metadata: { amount: claimed.amount, orderCode: claimed.orderCode, reference },
    });
    const io = req?.app?.get('socketio');
    if (io) io.to(`user_${claimed.userId}`).emit('wallet_updated', { balance: newBalance, amount: claimed.amount });

    return { credited: true, transaction: claimed, newBalance };
};

/** Khách huỷ trên trang payOS → đánh dấu thất bại (chỉ khi chưa được cộng tiền) */
const cancelPayosDeposit = async (orderCode) => Transaction.findOneAndUpdate(
    { orderCode: Number(orderCode), type: 'DEPOSIT', paymentMethod: 'PAYOS', status: 'PENDING' },
    { $set: { status: 'FAILED', processedAt: new Date(), adminNote: 'Khách huỷ thanh toán payOS' } },
    { returnDocument: 'after' },
);

module.exports = { MIN_TOPUP, MAX_TOPUP, findPayosDeposit, creditPayosDeposit, cancelPayosDeposit };
