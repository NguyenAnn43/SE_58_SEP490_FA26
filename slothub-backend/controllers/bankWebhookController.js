const Transaction = require('../models/Transaction');
const User = require('../models/User');
const { notifyAdmin } = require('../utils/adminNotify');
const { logAudit } = require('../utils/persistence');
const { findWithdrawCode, withdrawCodeOf } = require('../utils/withdrawCode');
const { emitWithdrawUpdated, notifyWithdrawSuccess } = require('../utils/withdrawNotify');

/**
 * [POST] /api/payment/sepay_webhook — SePay báo biến động số dư tài khoản ngân hàng của admin.
 *
 * Admin quét VietQR của lệnh rút (nội dung CK = mã SHRUTxxxxxxxx) và chuyển tiền bằng app ngân hàng.
 * Khi tiền RỜI tài khoản (transferType = 'out'), SePay gọi webhook này → tìm lệnh rút theo mã,
 * kiểm tra đúng số tiền rồi tự duyệt + báo realtime cho sinh viên / chủ quầy. Admin không cần bấm gì.
 *
 * Bảo mật: SePay gửi header "Authorization: Apikey <SEPAY_WEBHOOK_KEY>".
 * Luôn trả 200 { success: true } cho giao dịch không liên quan để SePay không gửi lại.
 */
const sepayWebhook = async (req, res) => {
    try {
        const key = (process.env.SEPAY_WEBHOOK_KEY || '').trim();
        if (!key) {
            return res.status(503).json({ success: false, message: 'Chưa cấu hình SEPAY_WEBHOOK_KEY' });
        }
        const auth = String(req.headers?.authorization || '').trim();
        if (auth !== `Apikey ${key}`) {
            return res.status(401).json({ success: false, message: 'Sai API key webhook' });
        }

        const body = req.body || {};
        // Chỉ quan tâm tiền ra (admin chuyển cho người rút)
        if (String(body.transferType || '').toLowerCase() !== 'out') {
            return res.status(200).json({ success: true, ignored: 'not_outgoing' });
        }

        const code = findWithdrawCode(`${body.content || ''} ${body.description || ''} ${body.code || ''}`);
        if (!code) return res.status(200).json({ success: true, ignored: 'no_withdraw_code' });

        const pending = await Transaction.find({ type: { $in: ['WITHDRAW', 'PAYOUT'] }, status: 'PENDING' })
            .select('_id amount type userId');
        const match = pending.find((t) => withdrawCodeOf(t._id) === code);
        if (!match) return res.status(200).json({ success: true, ignored: 'no_pending_withdraw' });

        const paid = Number(body.transferAmount || 0);
        if (paid !== Number(match.amount)) {
            await notifyAdmin(req, {
                title: 'Chuyển khoản rút tiền lệch số tiền',
                message: `Lệnh ${code} cần chuyển ${Number(match.amount).toLocaleString('vi-VN')}đ nhưng ngân hàng ghi nhận ${paid.toLocaleString('vi-VN')}đ. Lệnh chưa được tự duyệt — vui lòng kiểm tra và xác nhận thủ công.`,
                type: match.type,
                actionLink: 'transactions',
            });
            return res.status(200).json({ success: true, ignored: 'amount_mismatch' });
        }

        const bankRef = String(body.referenceCode || body.id || '').trim();
        // Chốt nguyên tử: SePay có thể gửi lại webhook / admin cùng lúc bấm từ chối
        const transaction = await Transaction.findOneAndUpdate(
            { _id: match._id, status: 'PENDING' },
            {
                $set: {
                    status: 'SUCCESS',
                    processedAt: new Date(),
                    transferRef: bankRef,
                    adminNote: 'Tự động xác nhận khi ngân hàng báo đã chuyển khoản (SePay)',
                },
            },
            { new: true }
        );
        if (!transaction) return res.status(200).json({ success: true, ignored: 'already_processed' });

        const user = await User.findById(transaction.userId);
        if (user) await notifyWithdrawSuccess(req, transaction, user);
        emitWithdrawUpdated(req, transaction, 'bank');

        await logAudit({
            actorRole: 'system',
            action: 'TRANSACTION_AUTO_APPROVED',
            entityType: 'Transaction',
            entityId: transaction._id,
            metadata: { type: transaction.type, amount: transaction.amount, bankRef, gateway: body.gateway || '' },
        });

        return res.status(200).json({ success: true, transactionId: transaction._id });
    } catch (error) {
        console.error('[sepayWebhook]', error.message);
        return res.status(500).json({ success: false, message: 'Lỗi xử lý webhook ngân hàng' });
    }
};

module.exports = { sepayWebhook };
