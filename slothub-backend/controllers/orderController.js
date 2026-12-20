const Order = require('../models/Order');
const MenuItem = require('../models/MenuItem');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const Cart = require('../models/Cart');
const Vendor = require('../models/Vendor');
const TimeSlot = require('../models/TimeSlot');
const crypto = require('crypto');
const { settleOrderPayment, reverseOrderPayment } = require('../utils/settleOrderPayment');
const { getVendorStatus } = require('../utils/vendorHours');
const { getEffectivePrice } = require('../utils/pricing');
const { notifyVendorNewOrder } = require('../utils/vendorNotify');
const { validateVoucherForOrder, markVoucherUsed, lookupUserVoucher, normalizeVendorId } = require('../utils/forumHelpers');
const {
    issuePickupCode,
    isPickupCodeExpired,
    pickupCodeExpiredMessage
} = require('../utils/pickupCode');
const {
    logOrderStatus,
    logPickupVerification,
    logAudit,
    notifyStudent,
    logStudentWallet
} = require('../utils/persistence');
const {
    evaluateCancellation,
    getCancellationPolicy,
    formatPolicyForDisplay,
} = require('../utils/cancellationPolicy');
const {
    resolvePickupSchedule,
    validatePickupSchedule,
} = require('../utils/pickupSchedule');
const mongoose = require('mongoose');

const isVendorRole = (role) => ['vendor', 'vendor_owner'].includes(role);

const parseOrderIdFromQr = (raw) => {
    const text = String(raw || '').trim();
    if (mongoose.Types.ObjectId.isValid(text) && String(new mongoose.Types.ObjectId(text)) === text) {
        return text;
    }
    const match = text.match(/[a-fA-F0-9]{24}/);
    if (match && mongoose.Types.ObjectId.isValid(match[0])) {
        return match[0];
    }
    return null;
};

/** Mã đơn ngắn như trên app sinh viên, VD "#3628E7" */
const shortOrderCode = (id) => `#${String(id).slice(-6).toUpperCase()}`;

const applyOrderCompletion = async (order, meta = {}) => {
    if (order.status === 'Completed') {
        return { alreadyCompleted: true };
    }
    const prevStatus = order.status;
    if (order.items.length) {
        await MenuItem.bulkWrite(order.items.map(({ menuItem, quantity }) => ({
            updateOne: {
                filter: { _id: menuItem?._id || menuItem },
                update: { $inc: { countInStock: -quantity, totalSold: quantity } }
            }
        })));
    }
    order.status = 'Completed';
    await order.save();
    await logOrderStatus({
        orderId: order._id,
        fromStatus: prevStatus,
        toStatus: 'Completed',
        changedBy: meta.changedBy,
        changedByRole: meta.changedByRole || 'vendor',
        note: meta.note || 'Nhận món tại quầy'
    });
    if (meta.req && order.user) {
        const vendorName = meta.vendorName
            || (await Vendor.findById(order.vendor).select('name'))?.name
            || 'quầy';
        const methodLabel = { QR: 'quét mã QR', OTP: 'mã OTP' }[meta.method] || 'quầy xác nhận';
        const pickedAt = new Date().toLocaleTimeString('vi-VN', {
            hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh'
        });
        await notifyStudent(meta.req, {
            userId: order.user,
            title: 'Đã nhận món',
            message: `Bạn đã nhận đơn ${shortOrderCode(order._id)} tại ${vendorName} lúc ${pickedAt} (${methodLabel}). Chúc bạn ngon miệng! Đừng quên đánh giá món nhé ⭐`,
            type: 'ORDER_COMPLETED',
            orderId: order._id
        });
    }
    return { alreadyCompleted: false };
};

const CART_POPULATE = {
    path: 'items.menuItem',
    select: 'vendor name price discountPercent discountStartAt discountEndAt isAvailable countInStock calories',
    populate: { path: 'vendor', select: 'owner name openTime closeTime isActive isPaused pauseReason pausedUntil' }
};

const ORDER_RESPONSE_POPULATE = [
    { path: 'vendor', select: 'name' },
    { path: 'items.menuItem', select: 'name price imageUrl' }
];

const orderResponse = async (orders, view) => {
    if (view === 'checkout') {
        return orders.map(({ _id, totalPrice, status, paymentStatus, approvalStatus }) => ({
            _id, totalPrice, status, paymentStatus, approvalStatus
        }));
    }
    return Order.populate(orders, ORDER_RESPONSE_POPULATE);
};

const buildVendorGroups = (cartItems, selectedMenuItemIds) => {
    const selectedSet = Array.isArray(selectedMenuItemIds) && selectedMenuItemIds.length
        ? new Set(selectedMenuItemIds.map(String))
        : null;

    const itemsToProcess = cartItems.filter((ci) => {
        const id = ci.menuItem?._id?.toString() || ci.menuItem?.toString();
        return selectedSet ? selectedSet.has(id) : true;
    });

    const vendorGroups = new Map();
    for (const cartItem of itemsToProcess) {
        const vendorId = String(cartItem.menuItem?.vendor?._id || cartItem.menuItem?.vendor || '');
        if (!vendorId) continue;
        if (!vendorGroups.has(vendorId)) vendorGroups.set(vendorId, []);
        vendorGroups.get(vendorId).push(cartItem);
    }

    return { itemsToProcess, vendorGroups };
};

const processVendorGroup = (cartItems, slotOpts) => {
    let totalAmount = 0;
    const processedItems = [];
    const vendor = cartItems[0].menuItem.vendor;

    for (const cartItem of cartItems) {
        const itemDb = cartItem.menuItem;
        if (!itemDb || itemDb.isAvailable === false || itemDb.countInStock < cartItem.quantity) {
            return {
                error: `Món ${itemDb ? itemDb.name : 'không xác định'} đã hết hoặc không đủ số lượng!`
            };
        }
        // Giá chốt tại thời điểm đặt (đã trừ giảm giá món nếu đang áp dụng) — tính ở server
        const unitPrice = getEffectivePrice(itemDb);
        totalAmount += unitPrice * cartItem.quantity;
        processedItems.push({
            menuItem: itemDb._id,
            quantity: cartItem.quantity,
            price: unitPrice,
            ...(itemDb.calories != null && { calories: itemDb.calories })
        });
    }

    const vendorCheck = getVendorStatus(vendor, slotOpts);
    if (!vendorCheck.isOpen) {
        return { error: vendorCheck.message };
    }

    return { vendorId: normalizeVendorId(vendor), vendor, totalAmount, processedItems };
};

const removeProcessedCartItems = async (cart, processedMenuItemIds) => {
    const processedSet = new Set(processedMenuItemIds.map(String));
    cart.items = cart.items.filter((ci) => {
        const id = ci.menuItem?._id?.toString() || ci.menuItem?.toString();
        return !processedSet.has(id);
    });
    await cart.save();
};

// 1. [POST] Sinh viên đặt đồ ăn (hỗ trợ chọn món + nhiều quầy)
const loadDraftItems = async (items) => {
    const menuItems = await MenuItem.find(
        { _id: { $in: items.map((item) => item._id) } },
        CART_POPULATE.select
    ).populate(CART_POPULATE.populate).lean();
    const byId = new Map(menuItems.map((item) => [String(item._id), item]));
    return items.map(({ _id, quantity }) => ({ menuItem: byId.get(_id), quantity }));
};

const createOrderCore = async (req, res, idempotencyKey, fromDraft) => {
    try {
        const { paymentMethod, note, pickupSlot, pickupDate, selectedMenuItemIds, voucherCode, items } = req.body;
        const responseView = fromDraft ? 'checkout' : req.body.responseView;
        const userId = req.user.id;

        if (!pickupSlot) return res.status(400).json({ message: 'Vui lòng chọn khung giờ nhận hàng!' });
        if (fromDraft && (
            !Array.isArray(items) || !items.length
            || items.some((item) => !mongoose.isObjectIdOrHexString(item?._id)
                || typeof item._id !== 'string' || item._id !== item._id.toLowerCase()
                || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50)
            || new Set(items.map((item) => item._id)).size !== items.length
        )) {
            return res.status(400).json({ message: 'Món ăn hoặc số lượng trong đơn nháp không hợp lệ!' });
        }
        const [slot, source] = await Promise.all([
            TimeSlot.findById(pickupSlot),
            fromDraft ? loadDraftItems(items) : Cart.findOne({ user: userId }).populate(CART_POPULATE)
        ]);
        if (!slot || slot.isActive === false) return res.status(400).json({ message: 'Khung giờ không hợp lệ!' });

        const scheduleCheck = validatePickupSchedule({
            startTime: slot.startTime,
            endTime: slot.endTime,
            pickupDate,
        });
        if (scheduleCheck.error) {
            return res.status(400).json({ message: scheduleCheck.error });
        }

        const pickupSchedule = resolvePickupSchedule({
            startTime: slot.startTime,
            endTime: slot.endTime,
            pickupDate,
        });
        const pickupSlotLabel = `${slot.startTime} - ${slot.endTime}`;
        const { pickupSlotStartAt, pickupSlotEndAt, pickupDay } = pickupSchedule;
        const slotOpts = { slotStart: slot.startTime, slotEnd: slot.endTime };

        const cart = fromDraft ? null : source;
        const orderItems = fromDraft ? source : cart?.items;
        if (!orderItems?.length) {
            return res.status(400).json({ message: 'Giỏ hàng đang trống!' });
        }

        if (fromDraft && orderItems.some((item) => !item.menuItem?.vendor)) {
            return res.status(400).json({ message: 'Một món trong đơn nháp không còn được bán.' });
        }
        const { itemsToProcess, vendorGroups } = buildVendorGroups(orderItems, fromDraft ? null : selectedMenuItemIds);
        if (itemsToProcess.length === 0) {
            return res.status(400).json({ message: 'Vui lòng chọn ít nhất một món để thanh toán!' });
        }

        const groupEntries = [];
        let grandTotal = 0;
        const processedMenuItemIds = [];

        for (const groupItems of vendorGroups.values()) {
            const result = processVendorGroup(groupItems, slotOpts);
            if (result.error) {
                return res.status(400).json({ message: result.error });
            }
            grandTotal += result.totalAmount;
            groupItems.forEach((ci) => {
                processedMenuItemIds.push(ci.menuItem._id.toString());
            });
            groupEntries.push(result);
        }

        const code = voucherCode?.trim();
        const isWalletPayment = paymentMethod === 'wallet';
        // Mỗi đơn của một quầy chiếm một chỗ trong khung giờ của ngày đã chọn.
        const [usedSlots, voucher, user, admin] = await Promise.all([
            slot.maxCapacity > 0 ? Order.countDocuments({
                pickupSlotId: slot._id,
                pickupSlotStartAt,
                status: { $nin: ['Cancelled', 'Rejected'] },
                paymentStatus: { $ne: 'Failed' },
            }) : 0,
            code ? lookupUserVoucher({ code, userId }) : null,
            isWalletPayment ? User.findById(userId) : null,
            isWalletPayment ? User.findOne({ role: 'admin' }).select('_id') : null
        ]);
        if (slot.maxCapacity > 0 && usedSlots + vendorGroups.size > slot.maxCapacity) {
            return res.status(400).json({
                message: 'Khung giờ này đã đủ số đơn. Vui lòng chọn khung giờ khác.',
            });
        }

        const checkoutBatchId = vendorGroups.size > 1 ? crypto.randomUUID() : undefined;
        const createdOrders = [];

        let voucherApplied = null;
        if (code) {
            if (!voucher) {
                return res.status(400).json({
                    message: 'Mã voucher không hợp lệ hoặc bạn không sở hữu mã này.',
                });
            }

            const voucherVendorId = normalizeVendorId(voucher.vendor);
            const targetGroup = groupEntries.find(
                (g) => normalizeVendorId(g.vendorId) === voucherVendorId
            );

            if (!targetGroup) {
                const vendorDoc = await Vendor.findById(voucher.vendor).select('name');
                return res.status(400).json({
                    message: `Voucher chỉ dùng cho quầy "${vendorDoc?.name || 'này'}". Vui lòng chọn món của quầy đó trong giỏ.`,
                });
            }

            const vResult = validateVoucherForOrder({
                voucher,
                vendorId: voucherVendorId,
                orderTotal: targetGroup.totalAmount,
            });
            if (vResult.error) {
                return res.status(400).json({ message: vResult.error });
            }

            targetGroup.voucherDiscount = vResult.discount;
            targetGroup.totalAmount -= vResult.discount;
            grandTotal -= vResult.discount;
            voucherApplied = vResult.voucher;
        }

        // --- XỬ LÝ THANH TOÁN VÍ NỘI BỘ ---
        if (isWalletPayment) {
            if (user.walletBalance < grandTotal) {
                return res.status(400).json({ message: 'Số dư ví không đủ!' });
            }

            user.walletBalance -= grandTotal;
            await user.save();
            let runningBalance = user.walletBalance + grandTotal;

            for (const group of groupEntries) {
                const newOrder = new Order({
                    user: userId,
                    vendor: group.vendorId,
                    items: group.processedItems,
                    totalPrice: group.totalAmount,
                    discountAmount: group.voucherDiscount || 0,
                    voucherCode: group.voucherDiscount ? voucherApplied?.code : '',
                    voucherId: group.voucherDiscount ? voucherApplied?._id : null,
                    note,
                    pickupSlot: pickupSlotLabel,
                    pickupSlotId: slot._id,
                    pickupSlotStartAt,
                    pickupSlotEndAt,
                    pickupDay,
                    // Đã thanh toán → chờ chủ quầy duyệt (Approve/Reject)
                    status: 'Pending',
                    approvalStatus: 'PENDING',
                    paymentStatus: 'Paid',
                    paymentMethod: 'wallet',
                    checkoutBatchId,
                    idempotencyKey: idempotencyKey || undefined
                });
                issuePickupCode(newOrder);
                await newOrder.save();
                if (group.voucherDiscount && voucherApplied) {
                    await markVoucherUsed(voucherApplied._id, newOrder._id);
                    voucherApplied = null;
                }

                const statusLog = logOrderStatus({
                    orderId: newOrder._id,
                    fromStatus: '',
                    toStatus: 'Pending',
                    changedBy: userId,
                    changedByRole: 'student',
                    note: 'Đặt đơn & thanh toán ví — chờ quầy duyệt'
                });
                const settlement = settleOrderPayment({
                    orderId: newOrder._id,
                    studentUserId: userId,
                    vendorDocId: group.vendorId,
                    vendorOwnerId: group.vendor.owner ?? null,
                    adminId: admin?._id ?? null,
                    totalAmount: group.totalAmount,
                    paymentMethod: 'wallet'
                });
                await Promise.all([statusLog, settlement]);
                const walletLog = logStudentWallet({
                    userId,
                    amount: -group.totalAmount,
                    balanceAfter: (runningBalance -= group.totalAmount),
                    type: 'PAYMENT',
                    orderId: newOrder._id,
                    description: `Thanh toán đơn #${String(newOrder._id).slice(-6)}`
                });

                await Promise.all([walletLog, notifyVendorNewOrder(req, newOrder, user, group.vendor)]);
                createdOrders.push(newOrder);
            }

            if (cart) await removeProcessedCartItems(cart, processedMenuItemIds);

            const responseOrders = await orderResponse(createdOrders, responseView);

            // Email mã nhận món được gửi khi chủ quầy XÁC NHẬN đơn (orderApprovalController.approveOrder)

            return res.status(201).json({
                message: createdOrders.length > 1
                    ? `Đặt ${createdOrders.length} đơn tại ${createdOrders.length} quầy thành công!`
                    : 'Đặt đơn thành công!',
                orders: responseOrders,
                order: responseOrders[0],
                walletBalance: user.walletBalance,
                checkoutBatchId
            });
        }

        // --- XỬ LÝ PAYOS ---
        if (paymentMethod === 'payos') {
            for (const group of groupEntries) {
                const newOrder = new Order({
                    user: userId,
                    vendor: group.vendorId,
                    items: group.processedItems,
                    totalPrice: group.totalAmount,
                    discountAmount: group.voucherDiscount || 0,
                    voucherCode: group.voucherDiscount ? voucherApplied?.code : '',
                    voucherId: group.voucherDiscount ? voucherApplied?._id : null,
                    note,
                    pickupSlot: pickupSlotLabel,
                    pickupSlotId: slot._id,
                    pickupSlotStartAt,
                    pickupSlotEndAt,
                    pickupDay,
                    status: 'Pending',
                    paymentStatus: 'Unpaid',
                    paymentMethod: 'payos',
                    checkoutBatchId,
                    idempotencyKey: idempotencyKey || undefined
                });
                await newOrder.save();
                await logOrderStatus({
                    orderId: newOrder._id,
                    fromStatus: '',
                    toStatus: 'Pending',
                    changedBy: userId,
                    changedByRole: 'student',
                    note: 'Khởi tạo đơn PayOS'
                });
                createdOrders.push(newOrder);
            }

            if (cart) await removeProcessedCartItems(cart, processedMenuItemIds);

            const responseOrders = await orderResponse(createdOrders, responseView);

            return res.status(201).json({
                message: createdOrders.length > 1
                    ? `Khởi tạo ${createdOrders.length} đơn PayOS`
                    : 'Khởi tạo đơn PayOS',
                orders: responseOrders,
                order: responseOrders[0],
                checkoutBatchId,
                isPayOS: true
            });
        }

        // --- XỬ LÝ VNPay (Giữ lại dự phòng) ---
        if (paymentMethod === 'vnpay') {
            for (const group of groupEntries) {
                const newOrder = new Order({
                    user: userId,
                    vendor: group.vendorId,
                    items: group.processedItems,
                    totalPrice: group.totalAmount,
                    note,
                    pickupSlot: pickupSlotLabel,
                    pickupSlotId: slot._id,
                    pickupSlotStartAt,
                    pickupSlotEndAt,
                    pickupDay,
                    status: 'Pending',
                    paymentStatus: 'Unpaid',
                    paymentMethod: 'vnpay',
                    checkoutBatchId
                });
                await newOrder.save();
                await logOrderStatus({
                    orderId: newOrder._id,
                    fromStatus: '',
                    toStatus: 'Pending',
                    changedBy: userId,
                    changedByRole: 'student',
                    note: 'Khởi tạo đơn VNPay'
                });
                createdOrders.push(newOrder);
            }

            if (cart) await removeProcessedCartItems(cart, processedMenuItemIds);

            const responseOrders = await orderResponse(createdOrders, responseView);

            return res.status(201).json({
                message: 'Khởi tạo đơn VNPay',
                orders: responseOrders,
                order: responseOrders[0],
                checkoutBatchId,
                isVNPay: true
            });
        }

        return res.status(400).json({ message: 'Phương thức thanh toán không hợp lệ!' });

    } catch (error) {
        res.status(500).json({ message: 'Lỗi tạo đơn', error: error.message });
    }
};


// Khoá chống tạo đơn trùng: request đang xử lý (trong tiến trình) + tra DB theo idempotencyKey
const inFlightOrderKeys = new Set();

const submitOrder = async (req, res, fromDraft) => {
    const raw = req.body?.idempotencyKey;
    const idempotencyKey = typeof raw === 'string' ? raw.trim().slice(0, 100) : '';
    if (!idempotencyKey) return createOrderCore(req, res, '', fromDraft);

    const userId = String(req.user.id);
    const lockKey = `${userId}:${idempotencyKey}`;
    if (inFlightOrderKeys.has(lockKey)) {
        return res.status(409).json({ message: 'Đơn đang được xử lý, vui lòng đợi trong giây lát.' });
    }
    inFlightOrderKeys.add(lockKey);
    try {
        const query = Order.find({ user: userId, idempotencyKey });
        const compact = fromDraft || req.body?.responseView === 'checkout';
        const existing = await (compact
            ? query.select('totalPrice status paymentStatus approvalStatus checkoutBatchId paymentMethod').lean()
            : query.populate('vendor', 'name').populate('items.menuItem', 'name price imageUrl'));
        if (existing.length) {
            const responseOrders = compact ? await orderResponse(existing, 'checkout') : existing;
            return res.status(200).json({
                message: 'Đơn này đã được tạo trước đó (không tạo trùng).',
                duplicate: true,
                orders: responseOrders,
                order: responseOrders[0],
                checkoutBatchId: existing[0].checkoutBatchId,
                isPayOS: existing[0].paymentMethod === 'payos'
            });
        }
        return await createOrderCore(req, res, idempotencyKey, fromDraft);
    } catch (error) {
        return res.status(500).json({ message: 'Lỗi kiểm tra đơn trùng', error: error.message });
    } finally {
        inFlightOrderKeys.delete(lockKey);
    }
};

const createOrder = (req, res) => submitOrder(req, res, false);
const createOrderFromDraft = (req, res) => {
    if (req.user.role !== 'student') {
        return res.status(403).json({ message: 'Chỉ tài khoản sinh viên có thể đặt đơn từ SlotAI.' });
    }
    return submitOrder(req, res, true);
};

// 2. [PUT] Cập nhật trạng thái (Dùng cho Vendor)
const updateOrderStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const order = await Order.findById(req.params.id);
        if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });

        if (isVendorRole(req.user.role)) {
            const vendor = await Vendor.findOne({ owner: req.user.id });
            if (!vendor || order.vendor.toString() !== vendor._id.toString()) {
                return res.status(403).json({ message: 'Bạn không có quyền sửa đơn của quầy khác!' });
            }
            // Chủ quầy chỉ đi theo luồng: (Duyệt) → Đang làm → Sẵn sàng → Hoàn thành.
            // Duyệt/Từ chối dùng API riêng (bắt buộc lý do khi từ chối); không huỷ tuỳ ý đơn đã nhận.
            const VENDOR_TRANSITIONS = {
                Processing: ['Ready', 'Completed'],
                Ready: ['Completed'],
            };
            if (order.status === 'Pending') {
                return res.status(400).json({ message: 'Đơn đang chờ duyệt — dùng nút Duyệt hoặc Từ chối.' });
            }
            if (!(VENDOR_TRANSITIONS[order.status] || []).includes(status)) {
                return res.status(400).json({
                    message: `Không thể chuyển đơn từ "${order.status}" sang "${status}".`,
                });
            }
        }

        // Logic hủy đơn -> Hoàn tiền (vendor/admin: hoàn 100%)
        if (status === 'Cancelled' && order.status !== 'Cancelled') {
            if (req.user.role === 'student') {
                return res.status(400).json({
                    message: 'Vui lòng dùng nút "Hủy đơn" để áp dụng chính sách hoàn tiền theo thời gian.',
                    useCancelEndpoint: true,
                });
            }
            const prev = order.status;
            if (order.paymentStatus === 'Paid') {
                await reverseOrderPayment(order, {
                    description: `Hoàn 100% đơn #${String(order._id).slice(-6)} (hủy bởi quầy/hệ thống)`,
                });
                order.paymentStatus = 'Refunded';
                order.refundPercent = 100;
                order.refundAmount = order.totalPrice;
            }
            order.status = status;
            order.cancelledBy = isVendorRole(req.user.role) ? 'vendor' : (req.user.role === 'admin' ? 'admin' : 'system');
            order.cancelledAt = new Date();
            await order.save();
            await logOrderStatus({
                orderId: order._id,
                fromStatus: prev,
                toStatus: 'Cancelled',
                changedBy: req.user.id,
                changedByRole: req.user.role,
                note: 'Hủy đơn'
            });
            return res.status(200).json({ message: 'Cập nhật thành công', order });
        }

        if (status === 'Completed') {
            if (order.paymentStatus === 'Paid' && isPickupCodeExpired(order)) {
                return res.status(400).json({ message: pickupCodeExpiredMessage() });
            }
            await applyOrderCompletion(order, {
                req,
                changedBy: req.user.id,
                changedByRole: req.user.role,
                note: 'Hoàn thành thủ công'
            });
            if (req.body.responseView === 'status') {
                const { _id, status, paymentStatus, updatedAt } = order;
                return res.status(200).json({ message: 'Cập nhật thành công', order: { _id, status, paymentStatus, updatedAt } });
            }
            const populated = await Order.findById(order._id)
                .populate('user', 'name')
                .populate('items.menuItem', 'name price imageUrl');
            return res.status(200).json({ message: 'Cập nhật thành công', order: populated });
        }

        const prev = order.status;
        order.status = status;
        await order.save();
        await logOrderStatus({
            orderId: order._id,
            fromStatus: prev,
            toStatus: status,
            changedBy: req.user.id,
            changedByRole: req.user.role
        });
        if (status === 'Ready' && order.user) {
            const readyVendor = await Vendor.findById(order.vendor).select('name');
            await notifyStudent(req, {
                userId: order.user,
                title: 'Đơn sẵn sàng',
                message: `Đơn ${shortOrderCode(order._id)} tại ${readyVendor?.name || 'quầy'} đã chuẩn bị xong — mở "Mã nhận món" và đến quầy nhận nhé!`,
                type: 'ORDER_READY',
                orderId: order._id
            });
        }
        res.status(200).json({ message: 'Cập nhật thành công', order });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi cập nhật', error: error.message });
    }
};

// 2b. [POST] Vendor quét QR xác nhận sinh viên nhận món
const verifyVendorPickup = async (req, res) => {
    try {
        if (!isVendorRole(req.user.role)) {
            return res.status(403).json({ message: 'Chỉ chủ quầy mới quét mã nhận đơn!' });
        }

        const vendor = await Vendor.findOne({ owner: req.user.id });
        if (!vendor) {
            return res.status(404).json({ message: 'Bạn chưa có gian hàng!' });
        }

        const { qrData, orderId, otpCode } = req.body;
        let parsedId = parseOrderIdFromQr(orderId || qrData);

        let order;
        if (parsedId) {
            order = await Order.findById(parsedId);
        } else if (otpCode && String(otpCode).trim()) {
            order = await Order.findOne({
                vendor: vendor._id,
                otpCode: String(otpCode).trim(),
                paymentStatus: 'Paid',
                status: { $nin: ['Cancelled', 'Rejected'] }
            }).sort({ createdAt: -1 });
        }

        if (!parsedId && !order) {
            return res.status(400).json({
                message: 'Mã không hợp lệ. Quét QR trên app sinh viên hoặc nhập mã OTP 4 số.'
            });
        }

        if (!order) {
            return res.status(404).json({ message: 'Không tìm thấy đơn hàng!' });
        }

        if (order.vendor.toString() !== vendor._id.toString()) {
            return res.status(403).json({ message: 'Đơn hàng không thuộc quầy của bạn!' });
        }

        if (order.paymentStatus !== 'Paid') {
            return res.status(400).json({ message: 'Đơn chưa thanh toán, không thể giao món.' });
        }

        if (order.status === 'Cancelled') {
            return res.status(400).json({ message: 'Đơn đã bị hủy.' });
        }

        if (order.status === 'Completed') {
            const populatedDone = await Order.findById(order._id)
                .populate('user', 'name phone')
                .populate('items.menuItem', 'name price imageUrl');
            return res.status(200).json({
                success: true,
                alreadyCompleted: true,
                message: 'Đơn đã được xác nhận nhận món trước đó.',
                order: populatedDone
            });
        }

        if (order.status === 'Pending') {
            return res.status(400).json({ message: 'Đơn chưa được quầy duyệt — vui lòng duyệt đơn trước khi giao món.' });
        }
        if (order.status === 'Rejected') {
            return res.status(400).json({ message: 'Đơn đã bị từ chối, không thể giao món.' });
        }
        const pickupAllowed = ['Processing', 'Ready'];
        if (!pickupAllowed.includes(order.status)) {
            return res.status(400).json({ message: `Trạng thái đơn không hợp lệ: ${order.status}` });
        }

        if (otpCode && order.otpCode && String(otpCode).trim() !== order.otpCode) {
            return res.status(400).json({ message: 'Mã OTP không khớp với đơn hàng.' });
        }

        if (isPickupCodeExpired(order)) {
            return res.status(400).json({ message: pickupCodeExpiredMessage(), expired: true });
        }

        const method = parsedId ? 'QR' : (otpCode ? 'OTP' : 'MANUAL_STATUS');
        const { alreadyCompleted } = await applyOrderCompletion(order, {
            req,
            changedBy: req.user.id,
            changedByRole: req.user.role,
            note: `Xác nhận nhận món (${method})`,
            vendorName: vendor.name,
            method
        });

        await logPickupVerification({
            order: order._id,
            vendor: vendor._id,
            student: order.user,
            verifiedBy: req.user.id,
            method,
            success: true,
            alreadyCompleted,
            otpMatched: otpCode ? String(otpCode).trim() === order.otpCode : undefined,
            note: alreadyCompleted ? 'Đơn đã hoàn thành trước đó' : 'Xác nhận thành công'
        });
        await logAudit({
            actor: req.user.id,
            actorRole: req.user.role,
            action: 'ORDER_PICKUP_VERIFIED',
            entityType: 'Order',
            entityId: order._id,
            metadata: { method, alreadyCompleted }
        });

        const populated = await Order.findById(order._id)
            .populate('user', 'name phone')
            .populate('items.menuItem', 'name price imageUrl');

        res.status(200).json({
            success: true,
            alreadyCompleted,
            message: alreadyCompleted
                ? 'Đơn đã được xác nhận nhận món trước đó.'
                : 'Xác nhận nhận món thành công!',
            order: populated
        });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi xác nhận nhận món', error: error.message });
    }
};


const getMyOrders = async (req, res) => {
    try {
        const orders = await Order.find({ user: req.user.id })
            .populate('vendor', 'name')
            .populate('items.menuItem', 'name price imageUrl')
            .sort({ createdAt: -1 });
        res.status(200).json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Lỗi lấy đơn hàng', error: error.message });
    }
};

const getCancellationPolicyPublic = async (req, res) => {
    try {
        const policy = await getCancellationPolicy();
        return res.json(formatPolicyForDisplay(policy));
    } catch (error) {
        return res.status(500).json({ message: 'Lỗi tải chính sách hủy đơn' });
    }
};

const previewCancelOrder = async (req, res) => {
    try {
        const order = await Order.findById(req.params.id);
        if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
        if (String(order.user) !== String(req.user.id)) {
            return res.status(403).json({ message: 'Không có quyền' });
        }
        if (order.status === 'Cancelled') {
            return res.status(400).json({ message: 'Đơn đã được hủy' });
        }
        if (order.status === 'Completed') {
            return res.status(400).json({ message: 'Đơn đã hoàn thành, không thể hủy' });
        }
        if (!['Pending', 'Processing', 'Ready'].includes(order.status)) {
            return res.status(400).json({ message: 'Đơn không thể hủy ở trạng thái hiện tại' });
        }

        if (order.paymentStatus !== 'Paid') {
            return res.json({
                unpaid: true,
                refundPercent: 100,
                refundAmount: 0,
                forfeitAmount: 0,
                message: 'Đơn chưa thanh toán — hủy miễn phí, không bị trừ tiền.',
                canCancel: true,
            });
        }

        const evaluation = await evaluateCancellation(order);
        return res.json({
            unpaid: false,
            pickupSlot: order.pickupSlot,
            pickupStartAt: evaluation.pickupStartAt,
            minutesUntilPickup: evaluation.minutesUntilPickup,
            refundPercent: evaluation.refundPercent,
            refundAmount: evaluation.refundAmount,
            forfeitAmount: evaluation.forfeitAmount,
            totalPrice: order.totalPrice,
            message: evaluation.message,
            canCancel: evaluation.canCancel,
            policy: formatPolicyForDisplay(evaluation.policy),
        });
    } catch (error) {
        return res.status(500).json({ message: 'Lỗi xem trước hủy đơn', error: error.message });
    }
};

const cancelMyOrder = async (req, res) => {
    try {
        if (req.user.role !== 'student') {
            return res.status(403).json({ message: 'Chỉ sinh viên mới hủy đơn qua chức năng này' });
        }

        const order = await Order.findById(req.params.id);
        if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
        if (String(order.user) !== String(req.user.id)) {
            return res.status(403).json({ message: 'Không có quyền hủy đơn này' });
        }
        if (order.status === 'Cancelled') {
            return res.status(400).json({ message: 'Đơn đã được hủy' });
        }
        if (order.status === 'Completed') {
            return res.status(400).json({ message: 'Đơn đã hoàn thành, không thể hủy' });
        }
        if (!['Pending', 'Processing', 'Ready'].includes(order.status)) {
            return res.status(400).json({ message: 'Đơn không thể hủy ở trạng thái hiện tại' });
        }

        const { reason, expectedRefundAmount, responseView } = req.body || {};
        const prev = order.status;
        let refundPercent = 0;
        let refundAmount = 0;
        let message = 'Đã hủy đơn thành công.';

        let evaluation = null;
        if (order.paymentStatus === 'Paid') {
            evaluation = await evaluateCancellation(order);
            if (!evaluation.canCancel) {
                return res.status(400).json({ message: evaluation.message });
            }
            refundPercent = evaluation.refundPercent;
            refundAmount = evaluation.refundAmount;
            message = evaluation.message;
        } else {
            message = 'Đã hủy đơn chưa thanh toán.';
        }
        if (expectedRefundAmount !== undefined && expectedRefundAmount !== refundAmount) {
            return res.status(409).json({ code: 'REFUND_QUOTE_CHANGED', message: 'Mức hoàn tiền đã thay đổi. Vui lòng xem lại trước khi hủy đơn.' });
        }
        const io = req.app.get('socketio');

        // Chiếm đơn nguyên tử: chỉ huỷ được nếu trạng thái chưa bị quầy đổi (duyệt/từ chối) cùng lúc
        const claimed = await Order.findOneAndUpdate(
            {
                _id: order._id,
                user: req.user.id,
                status: prev,
                paymentStatus: order.$isDefault?.('paymentStatus') ? { $in: [order.paymentStatus, null] } : order.paymentStatus,
            },
            {
                $set: {
                    status: 'Cancelled',
                    cancelledBy: 'student',
                    cancelledAt: new Date(),
                    cancelReason: reason?.trim() || '',
                    refundPercent,
                    refundAmount,
                    refundStatus: refundAmount > 0 ? 'PROCESSING' : 'NOT_REQUIRED',
                },
            },
            { returnDocument: 'after' }
        );
        if (!claimed) {
            return res.status(409).json({ message: 'Trạng thái đơn vừa thay đổi (quầy đã xử lý). Vui lòng tải lại.' });
        }
        const vendorRequest = io || refundAmount > 0 ? Vendor.findById(order.vendor).select('owner').exec() : null;
        let walletBalance;
        if (evaluation && refundAmount > 0) {
            const vendor = await vendorRequest;
            const refunded = await reverseOrderPayment(claimed, {
                refundAmount,
                vendorOwnerId: vendor?.owner ?? null,
                description: `Hoàn ${refundPercent}% (${refundAmount.toLocaleString('vi-VN')}đ) đơn #${String(order._id).slice(-6)}`,
            });
            walletBalance = refunded.walletBalance;
            const fields = {
                paymentStatus: refundPercent >= 100 ? 'Refunded' : 'PartialRefunded',
                refundStatus: 'SUCCESS',
                refundMethod: 'WALLET',
                refundedAt: new Date(),
            };
            await Order.updateOne({ _id: order._id }, {
                $set: fields,
            });
            Object.assign(claimed, fields);
        }

        const statusLog = logOrderStatus({
            orderId: order._id,
            fromStatus: prev,
            toStatus: 'Cancelled',
            changedBy: req.user.id,
            changedByRole: 'student',
            note: `Sinh viên hủy — hoàn ${refundPercent}%`,
        });

        const responseOrder = responseView === 'status'
            ? Object.fromEntries(['_id', 'status', 'paymentStatus', 'cancelledBy', 'cancelledAt', 'cancelReason',
                'refundPercent', 'refundAmount', 'refundStatus', 'refundMethod', 'refundedAt'].map((field) => [field, claimed[field]]))
            : Order.populate(claimed, ORDER_RESPONSE_POPULATE);
        const [updated, vendor] = await Promise.all([responseOrder, vendorRequest, statusLog]);
        if (io && vendor?.owner) {
            io.emit(`notification_${vendor.owner}`, {
                title: 'Khách hủy đơn',
                message: `Đơn #${String(order._id).slice(-6)} đã bị hủy${refundAmount ? ` - hoàn ${refundPercent}%` : ' - không hoàn tiền'}.`,
                type: 'ORDER_CANCELLED',
                orderId: order._id,
            });
        }

        return res.json({
            message,
            refundPercent,
            refundAmount,
            forfeitAmount: order.totalPrice - refundAmount,
            order: updated,
            walletBalance,
        });
    } catch (error) {
        return res.status(500).json({ message: 'Lỗi hủy đơn', error: error.message });
    }
};

module.exports = {
    createOrder,
    createOrderFromDraft,
    getMyOrders,
    updateOrderStatus,
    verifyVendorPickup,
    getCancellationPolicyPublic,
    previewCancelOrder,
    cancelMyOrder,
};
