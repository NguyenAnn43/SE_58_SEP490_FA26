const Order = require('../models/Order');

/**
 * Món bán chạy theo tuần (giờ Việt Nam, tuần bắt đầu thứ Hai 00:00) — dùng cho vòng quay "Hôm nay ăn gì".
 * Đếm số phần đã bán ở đơn đã thanh toán, không tính đơn huỷ / bị từ chối.
 * weekQty: số phần bán trong tuần hiện tại (tự làm mới mỗi thứ Hai);
 * pastQty: số phần bán trong LOOKBACK_WEEKS tuần trước đó — dùng để bù khi tuần này còn ít dữ liệu.
 */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_WEEKS = 4;

/** Thứ Hai 00:00 (giờ VN) của tuần chứa thời điểm now */
const weekStartVN = (now = new Date()) => {
    const vn = new Date(now.getTime() + VN_OFFSET_MS);
    const daysSinceMonday = (vn.getUTCDay() + 6) % 7;
    const mondayVN = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() - daysSinceMonday);
    return new Date(mondayVN - VN_OFFSET_MS);
};

/** @returns {Promise<Array<{ menuItem: string, weekQty: number, pastQty: number }>>} xếp theo tuần này rồi tới các tuần trước */
const getWeeklyBestSellers = async ({ now = new Date(), lookbackWeeks = LOOKBACK_WEEKS } = {}) => {
    const weekStart = weekStartVN(now);
    const from = new Date(weekStart.getTime() - lookbackWeeks * 7 * DAY_MS);
    const rows = await Order.aggregate([
        {
            $match: {
                createdAt: { $gte: from, $lte: now },
                paymentStatus: 'Paid',
                status: { $nin: ['Cancelled', 'Rejected'] },
            },
        },
        { $unwind: '$items' },
        {
            $group: {
                _id: '$items.menuItem',
                weekQty: { $sum: { $cond: [{ $gte: ['$createdAt', weekStart] }, '$items.quantity', 0] } },
                pastQty: { $sum: { $cond: [{ $lt: ['$createdAt', weekStart] }, '$items.quantity', 0] } },
            },
        },
        { $sort: { weekQty: -1, pastQty: -1 } },
    ]);
    return rows.map((r) => ({ menuItem: String(r._id), weekQty: r.weekQty, pastQty: r.pastQty }));
};

module.exports = { weekStartVN, getWeeklyBestSellers, LOOKBACK_WEEKS };
