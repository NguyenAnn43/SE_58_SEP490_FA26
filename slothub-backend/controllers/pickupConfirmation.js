const Order = require('../models/Order');
const User = require('../models/User');
const { finishStock } = require('../utils/orderStock');
const { sendPickupCompletedEmail } = require('../utils/pickupEmail');
const { logOrderStatus, logPickupVerification, logAudit, notifyStudent } = require('../utils/persistence');

const shortId = id => '#' + String(id).slice(-6).toUpperCase();
const METHOD_LABEL = { QR: 'quét mã QR', OTP: 'mã OTP' };

const populatedOrder = id => Order.findById(id)
    .populate('user', 'name phone')
    .populate('items.menuItem', 'name price imageUrl');

/** Bước 1 sau khi quét: chỉ trả thông tin đơn để quầy kiểm tra trong popup — chưa đổi trạng thái */
async function previewPickup(res, order, method) {
    return res.status(200).json({
        success: true,
        needConfirm: true,
        method,
        message: 'Kiểm tra đúng sinh viên và món, rồi bấm "Xác nhận giao món".',
        order: await populatedOrder(order._id),
    });
}

/** Bước 2: quầy bấm "Xác nhận giao món" → hoàn thành đơn, báo + gửi email cho sinh viên */
async function completePickup(req, res, order, vendor, method) {
    // Chiếm đơn nguyên tử: 2 lần bấm / job hết ngày chạy cùng lúc thì chỉ 1 bên thắng
    const before = await Order.findOneAndUpdate(
        { _id: order._id, paymentStatus: 'Paid', status: { $in: ['Processing', 'Ready'] } },
        { $set: { status: 'Completed' } },
        { returnDocument: 'before' }
    );
    if (!before) {
        if (await Order.exists({ _id: order._id, status: 'Completed' })) {
            return res.status(200).json({
                success: true, alreadyCompleted: true,
                message: 'Đơn đã được giao trước đó.', order: await populatedOrder(order._id),
            });
        }
        return res.status(409).json({ message: 'Đơn vừa thay đổi trạng thái. Chưa giao món, vui lòng quét lại.' });
    }

    const now = new Date();
    await finishStock(before, true);
    await logOrderStatus({
        orderId: order._id, fromStatus: before.status, toStatus: 'Completed',
        changedBy: req.user.id, changedByRole: req.user.role, note: `Quầy xác nhận giao món (${method})`,
    });
    await logPickupVerification({
        order: order._id, vendor: vendor._id, student: before.user, verifiedBy: req.user.id,
        method, success: true, alreadyCompleted: false, note: 'Quầy xác nhận giao món',
    });
    await logAudit({
        actor: req.user.id, actorRole: req.user.role, action: 'ORDER_PICKUP_VERIFIED',
        entityType: 'Order', entityId: order._id, metadata: { method },
    });

    const pickedAt = now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
    await notifyStudent(req, {
        userId: before.user,
        title: 'Đã nhận món',
        message: `Bạn đã nhận đơn ${shortId(order._id)} tại ${vendor.name} lúc ${pickedAt} (${METHOD_LABEL[method] || 'quầy xác nhận'}). Chúc bạn ngon miệng! Đừng quên đánh giá món nhé ⭐`,
        type: 'ORDER_COMPLETED',
        orderId: order._id,
    });

    const done = await populatedOrder(order._id);
    // Email gửi nền — lỗi mail không được làm quầy phải chờ hay làm hỏng việc giao món
    User.findById(before.user).select('name email')
        .then(student => sendPickupCompletedEmail({ user: student, order: done, vendorName: vendor.name, method, completedAt: now }))
        .catch(err => console.error('[PickupCompletedEmail]', String(order._id), err.message));

    return res.status(200).json({
        success: true, alreadyCompleted: false,
        message: 'Đã giao món thành công. SlotHub đã gửi email xác nhận cho sinh viên.',
        order: done,
    });
}

module.exports = { previewPickup, completePickup };
