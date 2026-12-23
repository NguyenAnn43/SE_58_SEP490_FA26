const PICKUP_CODE_TTL_MS = 2 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 23:59:59 (giờ VN) của ngày chứa thời điểm `date` — mã nhận món còn hạn tới hết ngày nhận (khớp backend) */
const vnDayEnd = (date) => {
  const t = new Date(date).getTime();
  return new Date(Math.floor((t + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS + DAY_MS - 1);
};

export const getPickupCodeExpiresAt = (order) => {
  if (!order) return null;
  if (order.pickupCodeExpiresAt) {
    return new Date(order.pickupCodeExpiresAt);
  }
  if (order.paymentStatus === 'Paid' && order.pickupSlotEndAt) {
    return vnDayEnd(order.pickupSlotEndAt);
  }
  if (order.paymentStatus === 'Paid' && order.createdAt) {
    return new Date(new Date(order.createdAt).getTime() + PICKUP_CODE_TTL_MS);
  }
  return null;
};

/**
 * Đơn đã qua khung giờ nhận mà chưa lấy (Đang làm / Sẵn sàng) → gắn cờ "Quá giờ nhận".
 * Vẫn nhận được tới 23:59 cùng ngày; sang ngày hôm sau hệ thống tự xử lý.
 */
export const isPickupOverdue = (order, now = new Date()) =>
  !!order && !!order.pickupSlotEndAt
  && (['Processing', 'Ready'].includes(order.status) || (order.status === 'Pending' && order.paymentStatus === 'Paid'))
  && now.getTime() > new Date(order.pickupSlotEndAt).getTime();

export const isPickupCodeExpired = (order, now = new Date()) => {
  const expiresAt = getPickupCodeExpiresAt(order);
  if (!expiresAt) return true;
  return now.getTime() > expiresAt.getTime();
};

export const getPickupCodeRemainingMs = (order, now = new Date()) => {
  const expiresAt = getPickupCodeExpiresAt(order);
  if (!expiresAt) return 0;
  return Math.max(0, expiresAt.getTime() - now.getTime());
};

/** VD: "13:00 17/10" */
export const formatPickupCodeExpiry = (order) => {
  const expiresAt = getPickupCodeExpiresAt(order);
  if (!expiresAt) return '';
  const hh = String(expiresAt.getHours()).padStart(2, '0');
  const mm = String(expiresAt.getMinutes()).padStart(2, '0');
  const dd = String(expiresAt.getDate()).padStart(2, '0');
  const mo = String(expiresAt.getMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} ${dd}/${mo}`;
};

export const formatRemainingTime = (ms) => {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}g ${m}p`;
  if (m > 0) return `${m}p ${s}s`;
  return `${s}s`;
};
