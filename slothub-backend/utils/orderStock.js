const MenuItem = require('../models/MenuItem');
const Order = require('../models/Order');
const { Types } = require('mongoose');
const { PICKUP_CODE_AFTER_SLOT_MS } = require('./pickupSchedule');
const { stockAlertKind } = require('./menuStock');
const { vnDateKey } = require('./mealPlanRules');

class InsufficientStock extends Error {}

function quantities(items) {
    const totals = new Map();
    for (const { menuItem, quantity } of items) {
        if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new InsufficientStock();
        const key = String(menuItem._id || menuItem);
        totals.set(key, (totals.get(key) || 0) + quantity);
    }
    return totals;
}

// Each hold belongs to one order. Removing its ID and updating stock together
// makes duplicate releases harmless, even across separate server processes.
async function finishStock(order, sold = false) {
    if (!order.stockReserved && !sold) return;
    for (const [id, qty] of quantities(order.items)) {
        if (!order.stockReserved) {
            // Historical orders did not reserve at checkout.
            await MenuItem.updateOne({ _id: id }, { $inc: { countInStock: -qty, totalSold: qty } });
            continue;
        }
        if (sold) {
            await MenuItem.updateOne({ _id: id, stockHolds: order._id }, {
                $pull: { stockHolds: order._id }, $inc: { totalSold: qty },
            });
            continue;
        }
        // Trả lại phần đã giữ — chỉ khi đơn thuộc cùng "ngày định mức" với số đang còn.
        // Đơn hôm qua huỷ sau khi đã nạp lại định mức hôm nay thì không cộng dồn (tránh vượt định mức).
        const orderDay = vnDateKey(order.createdAt || new Date());
        await MenuItem.updateOne({ _id: id, stockHolds: order._id }, [{
            $set: {
                stockHolds: { $filter: { input: '$stockHolds', cond: { $ne: ['$$this', order._id] } } },
                countInStock: {
                    $cond: [{ $eq: [{ $ifNull: ['$stockDay', orderDay] }, orderDay] }, { $add: ['$countInStock', qty] }, '$countInStock'],
                },
            },
        }], { updatePipeline: true });
    }
}

// Món tụt xuống ngưỡng sắp hết / về 0 được ghi vào hold.stockAlerts;
// người gọi báo chủ quầy (menuStock.flushStockAlerts) sau khi đơn lưu thành công.
async function reserveStock(hold, vendor) {
    for (const [id, qty] of quantities(hold.items)) {
        const after = await MenuItem.findOneAndUpdate({
            _id: id, vendor, isAvailable: { $ne: false },
            countInStock: { $gte: qty },
        }, {
            $inc: { countInStock: -qty }, $push: { stockHolds: hold._id },
        }, { returnDocument: 'after', projection: { name: 1, vendor: 1, countInStock: 1, dailyQuota: 1 } });
        if (!after) throw new InsufficientStock();
        const kind = stockAlertKind(after.countInStock + qty, after.countInStock);
        if (kind) {
            if (!hold.stockAlerts) hold.stockAlerts = [];
            hold.stockAlerts.push({ kind, itemId: String(after._id), name: after.name, vendor: String(after.vendor),
                remaining: after.countInStock, dailyQuota: after.dailyQuota });
        }
    }
}

async function reserveGroups(groups, pending) {
    for (const group of groups) {
        const hold = { _id: new Types.ObjectId(), stockReserved: true, amount: group.totalAmount, items: group.processedItems };
        group.hold = hold;
        pending.add(hold);
        await reserveStock(hold, group.vendorId);
    }
}

async function cancelUnpaid(filter) {
    const orders = Order.find({ ...filter, paymentStatus: 'Unpaid', status: 'Pending' }).select('_id');
    for await (const candidate of orders) {
        const cancelled = await Order.findOneAndUpdate({
            _id: candidate._id, paymentStatus: 'Unpaid', status: 'Pending',
        }, { status: 'Cancelled', paymentStatus: 'Failed' }, { new: true });
        if (cancelled) await finishStock(cancelled);
    }
}

// Never release an online order on local time alone when a payment link exists.
// A delayed webhook can leave a paid checkout locally marked Unpaid.
async function expireUnpaid(checkPayment) {
    const overdue = Order.find({
        stockReserved: true, status: 'Pending', paymentStatus: 'Unpaid',
        pickupSlotEndAt: { $lte: new Date(Date.now() - PICKUP_CODE_AFTER_SLOT_MS) },
    }).select('checkoutBatchId orderCode');
    const seen = new Set();
    for await (const order of overdue) {
        const batch = order.checkoutBatchId;
        if (batch && seen.has(batch)) continue;
        if (batch) seen.add(batch);
        const filter = batch ? { checkoutBatchId: batch } : { _id: order._id };
        const primary = batch ? await Order.findOne({ ...filter, orderCode: { $gt: 0 } }) : order;
        if (primary?.orderCode) {
            if (!checkPayment) continue;
            try {
                const info = await checkPayment(primary.orderCode);
                if (!['CANCELLED', 'EXPIRED'].includes(info?.status) || info.amountPaid > 0) continue;
            } catch (error) {
                console.warn('Could not confirm payment expiry', primary._id);
                continue;
            }
        }
        await cancelUnpaid(filter);
    }
}

module.exports = { reserveStock, reserveGroups, finishStock, cancelUnpaid, expireUnpaid, InsufficientStock };
