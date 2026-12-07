const { notifyVendorPayoutConfirmed } = require('./vendorNotify');
const { notifyStudent } = require('./persistence');

/**
 * Báo admin (realtime) một lệnh rút vừa được xử lý → trang Giao dịch của admin tự làm mới,
 * hộp thoại QR đang mở cho lệnh đó tự đóng.
 */
const emitWithdrawUpdated = (req, transaction, source = 'admin') => {
    const io = req?.app?.get('socketio');
    if (!io || !transaction) return;
    io.emit('admin_withdraw_updated', {
        transactionId: String(transaction._id),
        type: transaction.type,
        status: transaction.status,
        amount: transaction.amount,
        transferRef: transaction.transferRef || '',
        source,
    });
};

/** Lệnh rút đã chuyển khoản xong → báo người rút (sinh viên / chủ quầy) qua thông báo realtime */
const notifyWithdrawSuccess = async (req, transaction, user) => {
    if (transaction.type === 'PAYOUT') {
        await notifyVendorPayoutConfirmed(req, transaction, user);
    } else if (transaction.type === 'WITHDRAW') {
        const amount = Number(transaction.amount || 0).toLocaleString('vi-VN');
        const refLine = transaction.transferRef ? ` Mã GD: ${transaction.transferRef}.` : '';
        await notifyStudent(req, {
            userId: user._id,
            title: 'Đã chuyển khoản rút tiền',
            message: `Admin xác nhận đã chuyển ${amount}đ vào TK của bạn.${refLine} Vui lòng kiểm tra sao kê.`,
            type: 'WITHDRAW_CONFIRMED',
        });
    }
};

module.exports = { emitWithdrawUpdated, notifyWithdrawSuccess };
