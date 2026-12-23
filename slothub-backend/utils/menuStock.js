// Số lượng món theo định mức mỗi ngày.
// - Đầu mỗi ngày (giờ VN) nạp lại countInStock = dailyQuota cho mọi món (job chạy mỗi phút, chỉ món chưa nạp hôm nay).
// - Đặt đơn trừ countInStock (utils/orderStock.reserveStock); về 0 thì món tự "Hết món" tới khi quầy nạp thêm hoặc sang ngày mới.
// - Món tụt xuống ngưỡng sắp hết / về 0 → báo chủ quầy (thông báo + realtime).
const MenuItem = require('../models/MenuItem');
const { vnDateKey } = require('./mealPlanRules');

const LOW_STOCK_THRESHOLD = 5;
const MAX_STOCK = 10000;
const CHECK_INTERVAL_MS = 60 * 1000;

let stockIo = null;
/** index.js gán socket.io để báo realtime; test không gán → chỉ lưu thông báo vào DB */
const setStockIo = (io) => { stockIo = io || null; };

/** Mức cảnh báo khi số còn lại đi từ `before` xuống `after` (null = không cần báo) */
const stockAlertKind = (before, after) => {
    if (after <= 0 && before > 0) return 'SOLD_OUT';
    if (after > 0 && after <= LOW_STOCK_THRESHOLD && before > LOW_STOCK_THRESHOLD) return 'LOW_STOCK';
    return null;
};

/** Số nguyên 0…10000 (rỗng/không gửi → undefined). Dùng cho countInStock và dailyQuota. */
const parseStockNumber = (value, label) => {
    if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > MAX_STOCK) {
        return { ok: false, message: `${label} phải là số nguyên từ 0 đến ${MAX_STOCK.toLocaleString('vi-VN')}.` };
    }
    return { ok: true, value: n };
};

/** Nạp lại định mức cho các món chưa được nạp trong ngày hôm nay (giờ VN). Gọi lại nhiều lần trong ngày không sao. */
const restockDaily = async (now = new Date()) => {
    const today = vnDateKey(now);
    const result = await MenuItem.updateMany(
        { stockDay: { $ne: today } },
        [{ $set: { countInStock: { $max: [0, { $ifNull: ['$dailyQuota', 0] }] }, stockDay: today } }],
        { updatePipeline: true },
    );
    return result.modifiedCount || 0;
};

const runRestock = async () => {
    try {
        const n = await restockDaily();
        if (n > 0) console.log(`📦 [Kho] Đã nạp lại định mức hôm nay cho ${n} món`);
    } catch (err) {
        console.error('[menuStock]', err.message);
    }
};

const startDailyRestock = () => {
    runRestock();
    return setInterval(runRestock, CHECK_INTERVAL_MS);
};

/**
 * Gửi các cảnh báo số lượng đã ghi trên hold/đơn (reserveStock gắn vào `stockAlerts`).
 * Chỉ gọi SAU khi đơn đã lưu thành công. Lỗi không được làm hỏng luồng đặt món.
 */
const flushStockAlerts = async (holds) => {
    const alerts = [];
    for (const h of holds || []) {
        if (h?.stockAlerts?.length) alerts.push(...h.stockAlerts.splice(0));
    }
    if (!alerts.length) return;
    try {
        const { notifyVendorStock } = require('./vendorNotify');
        await notifyVendorStock(stockIo, alerts);
    } catch (err) {
        console.error('[menuStock] báo số lượng', err.message);
    }
};

module.exports = {
    LOW_STOCK_THRESHOLD, MAX_STOCK,
    setStockIo, stockAlertKind, parseStockNumber,
    restockDaily, startDailyRestock, flushStockAlerts,
};
