const crypto = require('crypto');
const os = require('os');
const Order = require('../models/Order');
const Vendor = require('../models/Vendor');
const User = require('../models/User');
const sendEmail = require('../utils/sendEmail');
const { getPickupCodeExpiresAt } = require('../utils/pickupCode');
const { finishStock } = require('../utils/orderStock');
const { logOrderStatus, logPickupVerification, logAudit, notifyStudent } = require('../utils/persistence');

const eligible = { paymentStatus: 'Paid', status: { $in: ['Processing', 'Ready'] } };
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const shortId = id => '#' + String(id).slice(-6).toUpperCase();
const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function confirmationOrigin() {
    // Never use a request Host, Origin or Referer to build a secret link.
    const configured = process.env.PICKUP_CONFIRM_ORIGIN || process.env.RENDER_EXTERNAL_URL;
    if (configured) {
        const url = new URL(configured);
        if (url.protocol !== 'https:') throw new Error('HTTPS required');
        return url.origin;
    }
    if (process.env.NODE_ENV === 'production') throw new Error('Missing PICKUP_CONFIRM_ORIGIN');
    const lan = Object.values(os.networkInterfaces()).flat().find(n =>
        n.family === 'IPv4' && !n.internal && /^192\.168\./.test(n.address));
    return 'http://' + (lan?.address || 'localhost') + ':' + (process.env.PORT || 5000);
}

function waiting(res, orderId, request) {
    return res.status(202).json({
        pending: true, orderId, requestId: request.id, expiresAt: request.expiresAt,
        message: 'Chờ sinh viên xác nhận qua email. Chưa giao món.',
    });
}

async function requestPickup(req, res, order, vendor, method) {
    const student = await User.findById(order.user).select('email');
    if (!student?.email) return res.status(409).json({ message: 'Tài khoản chưa có email. Chưa thể giao món.' });
    let origin;
    try { origin = confirmationOrigin(); }
    catch { return res.status(503).json({ message: 'Chưa cấu hình địa chỉ xác nhận email. Vui lòng liên hệ quản trị viên.' }); }
    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expiresAt = new Date(Math.min(now.getTime() + 120000, getPickupCodeExpiresAt(order).getTime()));
    const request = { id: crypto.randomUUID(), hash: digest(token), expiresAt, method,
        staff: req.user.id, state: 'pending', sentAt: now };
    const claimed = await Order.updateOne({
        _id: order._id, ...eligible,
        $or: [
            { 'pickupRequest.id': { $exists: false } },
            { 'pickupRequest.expiresAt': { $lte: now } },
        ],
    }, { $set: { pickupRequest: request } });
    if (!claimed.modifiedCount) {
        const current = await Order.findOne({ _id: order._id, ...eligible }).select('+pickupRequest');
        if (current?.pickupRequest?.state === 'pending') return waiting(res, order._id, current.pickupRequest);
        return res.status(409).json({ message: 'Yêu cầu đã kết thúc. Không giao món. Vui lòng kiểm tra lại đơn hoặc đợi 2 phút để thử lại.' });
    }
    const code = shortId(order._id);
    const link = origin + '/api/orders/pickup/confirm#' + order._id + '.' + token;
    const details = vendor.name + ' · ' + code + ' · ' + order.totalPrice.toLocaleString('vi-VN') + 'đ';
    const warning = 'Chỉ xác nhận khi bạn đang ở quầy và chuẩn bị nhận món. Không chuyển tiếp email này.';
    try {
        await sendEmail({
            email: student.email,
            subject: '[SlotHub] Xác nhận nhận món ' + code,
            message: details + '\n' + warning + '\nXác nhận hoặc từ chối trong 2 phút: ' + link,
            html: `<div style="font:16px/1.6 Arial;color:#182235;max-width:480px;margin:auto">
              <b style="color:#bf4809">SlotHub</b><h2>Bạn đang nhận món tại quầy?</h2>
              <p>${escapeHtml(details)}</p><p>${warning}</p>
              <a style="display:inline-block;background:#bd4609;color:white;padding:12px 20px;border-radius:12px;text-decoration:none" href="${link}">Xác nhận hoặc từ chối</a>
              <p>Liên kết chỉ dùng một lần, hết hạn lúc ${expiresAt.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} (giờ Việt Nam).</p></div>`,
        });
    } catch {
        await Order.updateOne({ _id: order._id, 'pickupRequest.id': request.id, 'pickupRequest.state': 'pending' },
            { $unset: { pickupRequest: 1 } });
        return res.status(502).json({ message: 'Không gửi được email xác nhận. Chưa giao món, vui lòng thử lại.' });
    }
    return waiting(res, order._id, request);
}

async function decidePickup(req, res) {
    const { orderId, token, decision } = req.body || {};
    const invalid = () => res.status(409).json({ message: 'Liên kết không hợp lệ, đã dùng hoặc đã hết hạn. Vui lòng hỏi lại quầy.' });
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        typeof orderId !== 'string' || !/^[a-f0-9]{24}$/.test(orderId) ||
        !['confirm', 'deny'].includes(decision)) return invalid();
    const confirmed = decision === 'confirm';
    try {
        // Consume the token and transition the order in the same atomic write.
        const order = await Order.findOneAndUpdate({
            _id: orderId, ...eligible, 'pickupRequest.hash': digest(token),
            'pickupRequest.state': 'pending', 'pickupRequest.expiresAt': { $gt: new Date() },
        }, {
            $set: { 'pickupRequest.state': confirmed ? 'confirmed' : 'denied',
                ...(confirmed ? { status: 'Completed' } : {}) },
            $unset: { 'pickupRequest.hash': 1 },
        }, { new: false }).select('+pickupRequest');
        if (!order) return invalid();
        const { staff, method } = order.pickupRequest;
        if (confirmed) {
            await finishStock(order, true);
            await logOrderStatus({ orderId, fromStatus: order.status, toStatus: 'Completed',
                changedBy: order.user, changedByRole: 'student', note: 'Xác nhận nhận món qua email sau khi quét ' + method });
        }
        await logPickupVerification({ order: orderId, vendor: order.vendor, student: order.user, verifiedBy: staff,
            method, success: confirmed, alreadyCompleted: false, note: confirmed ? 'Xác nhận qua email' : 'Từ chối qua email' });
        await logAudit({ actor: order.user, actorRole: 'student', action: confirmed ? 'ORDER_PICKUP_VERIFIED' : 'ORDER_PICKUP_DENIED',
            entityType: 'Order', entityId: orderId, metadata: { method, staff } });
        const message = confirmed ? 'Đã xác nhận đơn ' + shortId(orderId) + '. Bạn có thể nhận món tại quầy.'
            : 'Đã từ chối giao món. Đơn của bạn chưa hoàn thành.';
        await notifyStudent(req, { userId: order.user, title: confirmed ? 'Đã nhận món' : 'Từ chối nhận món',
            message, type: confirmed ? 'ORDER_COMPLETED' : 'SYSTEM', orderId });
        return res.status(200).json({ message });
    } catch (err) {
        console.error('Pickup confirmation failed', orderId, err.name);
        return res.status(500).json({ message: 'Vui lòng kiểm tra trạng thái đơn với quầy.' });
    }
}

async function pickupStatus(req, res) {
    try {
        const vendor = ['vendor', 'vendor_owner'].includes(req.user.role) && await Vendor.findOne({ owner: req.user.id });
        if (!vendor) return res.status(403).json({ message: 'Không có quyền xem.' });
        const order = await Order.findOne({ _id: req.params.id, vendor: vendor._id, 'pickupRequest.id': req.params.requestId })
            .select('+pickupRequest');
        if (!order) return res.status(404).json({ message: 'Yêu cầu không còn hiệu lực.' });
        const request = order.pickupRequest;
        if (request.state === 'confirmed' && order.status === 'Completed') {
            const detail = await Order.findById(order._id).select('user items totalPrice status')
                .populate('user', 'name').populate('items.menuItem', 'name');
            return res.json({ state: 'confirmed', order: detail, message: 'Sinh viên đã xác nhận qua email. Giao món cho sinh viên.' });
        }
        const pending = request.state === 'pending' && request.expiresAt > new Date()
            && order.paymentStatus === 'Paid' && ['Processing', 'Ready'].includes(order.status);
        return res.json({ state: pending ? 'pending' : request.state === 'denied' ? 'denied' : 'expired' });
    } catch {
        return res.status(500).json({ message: 'Chưa kiểm tra được xác nhận.' });
    }
}

module.exports = { requestPickup, decidePickup, pickupStatus };
