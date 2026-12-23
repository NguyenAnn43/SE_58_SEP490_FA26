const { timeToMinutes } = require('./vendorHours');

const PICKUP_CODE_AFTER_SLOT_MS = 30 * 60 * 1000;

// Ngày nhận món tính theo giờ Việt Nam (server Render chạy UTC)
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 00:00 (giờ VN) của ngày chứa thời điểm `date` */
const vnDayStart = (date) => {
    const t = new Date(date).getTime();
    return new Date(Math.floor((t + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS);
};
/** 23:59:59.999 (giờ VN) của ngày chứa thời điểm `date` — hạn chót nhận món trong ngày */
const vnDayEnd = (date) => new Date(vnDayStart(date).getTime() + DAY_MS - 1);

const parsePickupDate = (pickupDate) => {
    const v = String(pickupDate || 'today').toLowerCase().trim();
    if (['tomorrow', 'ngay_mai', 'mai', '1'].includes(v)) return 1;
    return 0;
};

const computeSlotDateTime = (timeStr, dayOffset = 0, referenceDate = new Date()) => {
    const [h, m] = String(timeStr || '00:00').split(':').map(Number);
    const d = new Date(referenceDate);
    d.setSeconds(0, 0);
    d.setMilliseconds(0);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h || 0, m || 0, 0, 0);
    return d;
};

const resolvePickupSchedule = ({ startTime, endTime, pickupDate, referenceDate = new Date() }) => {
    const dayOffset = parsePickupDate(pickupDate);
    const pickupSlotStartAt = computeSlotDateTime(startTime, dayOffset, referenceDate);
    const pickupSlotEndAt = computeSlotDateTime(endTime, dayOffset, referenceDate);
    return {
        dayOffset,
        pickupDay: dayOffset === 1 ? 'tomorrow' : 'today',
        pickupSlotStartAt,
        pickupSlotEndAt,
    };
};

const validatePickupSchedule = ({ startTime, endTime, pickupDate, referenceDate = new Date() }) => {
    const dayOffset = parsePickupDate(pickupDate);
    if (dayOffset === 0) {
        const endAt = computeSlotDateTime(endTime || startTime, 0, referenceDate);
        if (endAt.getTime() <= referenceDate.getTime()) {
            return {
                error: 'Khung giờ này đã hết. Vui lòng chọn khung khác hoặc đặt nhận vào ngày mai.',
            };
        }
    }
    return { ok: true };
};

const isSlotPastForToday = (slot, now = new Date()) => {
    if (!slot?.startTime) return true;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return timeToMinutes(slot.startTime) <= nowMin;
};

/**
 * Hạn mã nhận món = hết ngày nhận món (23:59 giờ VN).
 * Qua khung giờ nhận mà chưa lấy → đơn bị gắn cờ "Quá giờ nhận" nhưng vẫn nhận được tới hết ngày;
 * sang ngày hôm sau hệ thống tự xử lý (utils/orderDayEnd).
 */
const computePickupCodeExpiresAt = (order, issuedAt = new Date()) => {
    const pickupEndAt = order.pickupSlotEndAt ? new Date(order.pickupSlotEndAt) : null;
    if (pickupEndAt) {
        const startAt = order.pickupSlotStartAt ? new Date(order.pickupSlotStartAt) : null;
        return vnDayEnd(startAt && startAt > pickupEndAt ? startAt : pickupEndAt);
    }
    return new Date(issuedAt.getTime() + 2 * 60 * 60 * 1000);
};

/** Đã qua khung giờ nhận mà đơn còn chờ lấy (Đang làm / Sẵn sàng) */
const isPickupOverdue = (order, now = new Date()) =>
    (['Processing', 'Ready'].includes(order?.status) || (order?.status === 'Pending' && order.paymentStatus === 'Paid'))
    && !!order.pickupSlotEndAt && new Date(now).getTime() > new Date(order.pickupSlotEndAt).getTime();

module.exports = {
    PICKUP_CODE_AFTER_SLOT_MS,
    parsePickupDate,
    computeSlotDateTime,
    resolvePickupSchedule,
    validatePickupSchedule,
    isSlotPastForToday,
    computePickupCodeExpiresAt,
    isPickupOverdue,
    vnDayStart,
    vnDayEnd,
};
