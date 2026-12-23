// Xử lý đơn hết ngày nhận món (giờ VN) — chạy mỗi phút, chỉ đụng đơn có ngày nhận đã qua.
//
// 1) Đơn "Sẵn sàng" (quầy đã làm xong) mà sinh viên không đến lấy trong ngày
//    → huỷ, KHÔNG hoàn tiền (món đã làm, tiền đã chia cho quầy lúc thanh toán). Món tính là đã bán.
// 2) Đơn "Đang làm" (quầy đã duyệt) mà hết ngày quầy vẫn chưa làm xong
//    → huỷ, hoàn 100% vào ví SlotHub + tặng sinh viên 1 voucher của quầy đó (quầy chịu).
// 3) Đơn đã thanh toán nhưng hết ngày quầy vẫn chưa duyệt (Chờ duyệt)
//    → huỷ, hoàn 100% vào ví SlotHub (không kèm voucher).
//
// Trong ngày, đơn quá khung giờ nhận chỉ bị gắn cờ "Quá giờ nhận" (pickupSchedule.isPickupOverdue)
// và vẫn nhận được tới 23:59.
const crypto = require('crypto');
const Order = require('../models/Order');
const Vendor = require('../models/Vendor');
const VendorVoucher = require('../models/VendorVoucher');
const Transaction = require('../models/Transaction');
const StudentWalletLog = require('../models/StudentWalletLog');
const { reverseOrderPayment } = require('./settleOrderPayment');
const { finishStock } = require('./orderStock');
const { vnDayStart } = require('./pickupSchedule');
const { logOrderStatus, logAudit, notifyStudent } = require('./persistence');
const { notifyAdmin } = require('./adminNotify');

const CHECK_INTERVAL_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Chỉ xử lý đơn có ngày nhận trong N ngày gần nhất (bù lúc server ngủ / tắt);
// đơn treo lâu hơn để quầy / admin tự xử lý, tránh hoàn tiền hàng loạt dữ liệu cũ khi mới bật tính năng.
const LOOKBACK_DAYS = 3;

// Voucher bồi thường: 20% giá trị đơn, làm tròn lên 1.000đ, tối thiểu 5.000đ, tối đa 20.000đ, dùng trong 14 ngày
const VOUCHER_PERCENT = 20;
const VOUCHER_MIN = 5000;
const VOUCHER_MAX = 20000;
const VOUCHER_VALID_DAYS = 14;

const shortCode = (id) => `#${String(id).slice(-6).toUpperCase()}`;
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;

const compensationAmount = (orderTotal) => {
    const raw = Math.ceil((Number(orderTotal) || 0) * VOUCHER_PERCENT / 100 / 1000) * 1000;
    return Math.min(VOUCHER_MAX, Math.max(VOUCHER_MIN, raw));
};

/** Đơn có ngày nhận đã kết thúc (trước 00:00 hôm nay, giờ VN) và còn trong khoảng xử lý */
const pastDayFilter = (now, lookbackDays = LOOKBACK_DAYS) => {
    const todayStart = vnDayStart(now);
    return { pickupSlotEndAt: { $lt: todayStart, $gte: new Date(todayStart.getTime() - lookbackDays * DAY_MS) } };
};

/** req giả để dùng lại notifyStudent / notifyAdmin (chúng lấy io qua req.app.get('socketio')) */
const reqFor = (io) => (io ? { app: { get: () => io } } : null);

const notifyVendor = async (io, order, { title, message }, opts = {}) => {
    if (opts.notify === false) return;
    try {
        const { notifyVendorOrderExpired } = require('./vendorNotify');
        await notifyVendorOrderExpired(io, order, { title, message });
    } catch (err) {
        console.error('[orderDayEnd] báo quầy', err.message);
    }
};

const newVoucherCode = async () => {
    for (;;) {
        const code = 'BT' + crypto.randomBytes(4).toString('hex').toUpperCase();
        if (!(await VendorVoucher.exists({ code }))) return code;
    }
};

/** Tặng voucher bồi thường (mỗi đơn tối đa 1 voucher, gọi lại không tạo thêm) */
const issueCompensationVoucher = async (order, now = new Date()) => {
    const existing = await VendorVoucher.findOne({ compensationOrder: order._id });
    if (existing) return existing;
    return VendorVoucher.create({
        vendor: order.vendor,
        code: await newVoucherCode(),
        discountAmount: compensationAmount(order.totalPrice),
        minOrder: 0,
        issuedTo: order.user,
        compensationOrder: order._id,
        status: 'active',
        expiresAt: new Date(now.getTime() + VOUCHER_VALID_DAYS * DAY_MS),
    });
};

// ---------- 1) Sẵn sàng nhưng không đến lấy ----------
const expireUncollectedOrder = async (id, now, io, opts = {}) => {
    const reason = 'Không đến nhận món trong ngày — đơn tự huỷ, không hoàn tiền';
    const order = await Order.findOneAndUpdate(
        { _id: id, status: 'Ready', 'pickupRequest.state': { $ne: 'confirmed' } },
        { $set: {
            status: 'Cancelled', cancelledBy: 'system', cancelledAt: now, cancelReason: reason,
            refundPercent: 0, refundAmount: 0,
        } },
        { returnDocument: 'after' },
    );
    if (!order) return false;
    // Món đã làm xong → tính là đã bán (không trả lại số lượng)
    await finishStock(order, true);
    await logOrderStatus({ orderId: order._id, fromStatus: 'Ready', toStatus: 'Cancelled', changedByRole: 'system', note: reason });
    if (opts.notify === false) return true;
    const vendor = await Vendor.findById(order.vendor).select('name');
    await notifyStudent(reqFor(io), {
        userId: order.user,
        title: 'Đơn đã bị huỷ do không đến nhận',
        message: `Đơn ${shortCode(order._id)} tại ${vendor?.name || 'quầy'} đã sẵn sàng nhưng bạn không đến nhận trong ngày (khung ${order.pickupSlot}). Đơn tự huỷ và không được hoàn tiền vì quầy đã làm xong món.`,
        type: 'ORDER_EXPIRED',
        orderId: order._id,
    });
    await notifyVendor(io, order, {
        title: `Khách không đến nhận đơn ${shortCode(order._id)}`,
        message: `Đơn ${shortCode(order._id)} (${vnd(order.totalPrice)}, khung ${order.pickupSlot}) đã sẵn sàng nhưng khách không đến nhận trong ngày — hệ thống đã huỷ, không hoàn tiền, quầy giữ doanh thu.`,
    });
    return true;
};

// ---------- 2) Đã duyệt nhưng quầy chưa làm xong / 3) Quầy chưa duyệt ----------
const REFUND_KINDS = {
    processing: {
        filter: { status: 'Processing' },
        reason: 'Quầy chưa làm xong đơn trong ngày — hoàn 100% + tặng voucher',
        voucher: true,
        refundNote: 'quầy chưa làm xong đơn trong ngày',
        studentLead: (vendorName, code) => `Rất tiếc, ${vendorName} chưa chuẩn bị xong đơn ${code} trong ngày.`,
        vendorTitle: (code) => `Đơn ${code} bị huỷ: chưa làm xong trong ngày`,
        vendorLead: (code, total) => `Đơn ${code} (${total}) đã duyệt nhưng hết ngày vẫn ở "Đang làm"`,
        vendorTip: 'Nhớ bấm "Sẵn sàng giao" khi làm xong món.',
    },
    unapproved: {
        filter: { status: 'Pending', approvalStatus: 'PENDING' },
        reason: 'Quầy chưa duyệt đơn trong ngày — hoàn 100%',
        voucher: false,
        refundNote: 'quầy chưa duyệt đơn trong ngày',
        studentLead: (vendorName, code) => `${vendorName} chưa xác nhận đơn ${code} trong ngày nên đơn đã tự huỷ.`,
        vendorTitle: (code) => `Đơn ${code} bị huỷ: chưa duyệt trong ngày`,
        vendorLead: (code, total) => `Đơn ${code} (${total}) khách đã thanh toán nhưng hết ngày quầy vẫn chưa duyệt`,
        vendorTip: 'Nhớ duyệt hoặc từ chối đơn mới trong ngày.',
    },
};

/** opts.voucher = false: không tặng voucher; opts.notify = false: không gửi thông báo (dọn dữ liệu cũ) */
const refundExpiredOrder = async (id, now, io, kind = 'processing', opts = {}) => {
    const K = REFUND_KINDS[kind];
    const giveVoucher = K.voucher && opts.voucher !== false;
    const reason = giveVoucher || !K.voucher ? K.reason : K.reason.replace(' + tặng voucher', '');
    const claimed = await Order.findOneAndUpdate(
        { _id: id, ...K.filter, paymentStatus: 'Paid', refundStatus: { $nin: ['PROCESSING', 'SUCCESS'] },
            'pickupRequest.state': { $ne: 'confirmed' } },
        { $set: {
            status: 'Cancelled', cancelledBy: 'system', cancelledAt: now, cancelReason: reason, refundStatus: 'PROCESSING',
        }, $inc: { refundAttempts: 1 } },
        { returnDocument: 'after' },
    );
    if (!claimed) return false;
    const code = shortCode(claimed._id);
    await logOrderStatus({ orderId: claimed._id, fromStatus: K.filter.status, toStatus: 'Cancelled', changedByRole: 'system', note: reason });
    await finishStock(claimed);

    let refundAmount = claimed.totalPrice;
    try {
        // Lần trước có thể đã cộng ví rồi mới lỗi ở bước sau → không cộng lần 2
        const alreadyCredited = await StudentWalletLog.findOne({ order: claimed._id, type: 'REFUND' })
            || await Transaction.findOne({ orderId: claimed._id, type: 'REFUND', status: 'SUCCESS' });
        if (!alreadyCredited) {
            ({ refundAmount } = await reverseOrderPayment(claimed, {
                description: `Hoàn 100% đơn ${code} — ${K.refundNote}`,
            }));
        }
        await Order.updateOne({ _id: claimed._id }, { $set: {
            refundStatus: 'SUCCESS', refundMethod: 'WALLET', refundedAt: new Date(), refundError: '',
            paymentStatus: 'Refunded', refundPercent: 100, refundAmount,
        } });
    } catch (error) {
        await Order.updateOne({ _id: claimed._id }, { $set: { refundStatus: 'FAILED', refundError: String(error.message || error).slice(0, 300) } });
        await notifyAdmin(reqFor(io), {
            title: 'Hoàn tiền thất bại',
            message: `Đơn ${code} (${vnd(claimed.totalPrice)}) ${K.refundNote} — hoàn tiền lỗi: ${error.message}. Cần xử lý lại.`,
            type: 'REFUND_FAILED',
            actionLink: 'transactions',
        });
        return true;
    }

    let voucher = null;
    if (giveVoucher) {
        try {
            voucher = await issueCompensationVoucher(claimed, now);
            await Order.updateOne({ _id: claimed._id }, { $set: { compensationVoucherCode: voucher.code } });
        } catch (error) {
            console.error('[orderDayEnd] tặng voucher', error.message);
        }
    }
    await logAudit({
        actorRole: 'system', action: 'ORDER_EXPIRED_REFUNDED', entityType: 'Order', entityId: claimed._id,
        metadata: { kind, refundAmount, voucherCode: voucher?.code || null },
    });

    if (opts.notify === false) return true;
    const vendor = await Vendor.findById(claimed.vendor).select('name');
    const voucherText = voucher
        ? ` Kèm voucher ${voucher.code} giảm ${vnd(voucher.discountAmount)} tại ${vendor?.name || 'quầy'} (dùng đến ${voucher.expiresAt.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}) để xin lỗi bạn.`
        : '';
    await notifyStudent(reqFor(io), {
        userId: claimed.user,
        title: voucher ? 'Đã hoàn tiền + tặng voucher' : 'Đã hoàn tiền',
        message: `${K.studentLead(vendor?.name || 'Quầy', code)} Đã hoàn ${vnd(refundAmount)} vào ví SlotHub.${voucherText}`,
        type: 'REFUND_SUCCESS',
        orderId: claimed._id,
    });
    await notifyVendor(io, claimed, {
        title: K.vendorTitle(code),
        message: `${K.vendorLead(code, vnd(claimed.totalPrice))} — hệ thống đã hoàn 100% cho sinh viên (trừ vào ví quầy)${voucher ? ` và tặng voucher ${voucher.code} giảm ${vnd(voucher.discountAmount)} tại quầy` : ''}. ${K.vendorTip}`,
    });
    return true;
};

/** Một lượt xử lý; trả về số đơn đã huỷ / hoàn tiền */
const runDayEnd = async ({ now = new Date(), io = null, lookbackDays = LOOKBACK_DAYS, voucher = true, notify = true } = {}) => {
    const past = pastDayFilter(now, lookbackDays);
    const opts = { voucher, notify };
    const result = { expired: 0, refunded: 0, unapproved: 0 };
    for await (const o of Order.find({ status: 'Ready', ...past }).select('_id')) {
        try { if (await expireUncollectedOrder(o._id, now, io, opts)) result.expired += 1; } catch (e) { console.error('[orderDayEnd] Ready', o._id, e.message); }
    }
    for await (const o of Order.find({ status: 'Processing', paymentStatus: 'Paid', ...past }).select('_id')) {
        try { if (await refundExpiredOrder(o._id, now, io, 'processing', opts)) result.refunded += 1; } catch (e) { console.error('[orderDayEnd] Processing', o._id, e.message); }
    }
    for await (const o of Order.find({ status: 'Pending', approvalStatus: 'PENDING', paymentStatus: 'Paid', ...past }).select('_id')) {
        try { if (await refundExpiredOrder(o._id, now, io, 'unapproved', opts)) result.unapproved += 1; } catch (e) { console.error('[orderDayEnd] Pending', o._id, e.message); }
    }
    return result;
};

const startOrderDayEnd = (io) => {
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const r = await runDayEnd({ io });
            if (r.expired || r.refunded || r.unapproved) console.log(`🕛 [Hết ngày] Huỷ ${r.expired} đơn không đến nhận, hoàn tiền ${r.refunded} đơn quầy chưa làm, ${r.unapproved} đơn quầy chưa duyệt`);
        } catch (err) {
            console.error('[orderDayEnd]', err.message);
        } finally {
            running = false;
        }
    };
    tick();
    return setInterval(tick, CHECK_INTERVAL_MS);
};

module.exports = {
    runDayEnd, startOrderDayEnd, pastDayFilter, compensationAmount, issueCompensationVoucher,
    LOOKBACK_DAYS, VOUCHER_PERCENT, VOUCHER_MIN, VOUCHER_MAX, VOUCHER_VALID_DAYS,
};
