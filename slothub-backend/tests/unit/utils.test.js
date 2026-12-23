// Unit test các hàm tính toán thuần (không cần database).
const pricing = require('../../utils/pricing');
const hours = require('../../utils/vendorHours');
const { normalizeTimeString } = require('../../utils/timeFormat');
const { getRefundPercent, DEFAULT_POLICY } = require('../../utils/cancellationPolicy');
const { validatePickupSchedule, computePickupCodeExpiresAt, parsePickupDate } = require('../../utils/pickupSchedule');
const { issuePickupCode, isPickupCodeExpired } = require('../../utils/pickupCode');
const { validateStudentBankAccount, normalizeBankAccount } = require('../../utils/studentBankAccount');
const R = require('../../utils/mealPlanRules');

const at = (iso) => new Date(iso);

describe('Giá bán & giảm giá (utils/pricing)', () => {
  test('DISC-01 Không giảm giá → giá bán = giá gốc', () => {
    expect(pricing.getEffectivePrice({ price: 35000 })).toBe(35000);
  });
  test('DISC-02 Giảm 20% đang hiệu lực → 28.000đ', () => {
    expect(pricing.getEffectivePrice({ price: 35000, discountPercent: 20 })).toBe(28000);
  });
  test('DISC-03 Giảm giá chưa tới ngày bắt đầu → chưa áp dụng', () => {
    const item = { price: 35000, discountPercent: 20, discountStartAt: at('2026-12-10T00:00:00+07:00') };
    expect(pricing.getEffectivePrice(item, at('2026-12-01T12:00:00+07:00'))).toBe(35000);
  });
  test('DISC-04 Đợt giảm giá đã kết thúc → về giá gốc', () => {
    const item = { price: 35000, discountPercent: 20, discountEndAt: at('2026-12-01T00:00:00+07:00') };
    expect(pricing.getEffectivePrice(item, at('2026-12-02T00:00:00+07:00'))).toBe(35000);
  });
  test('DISC-05 Không cho nhập giảm giá ngoài 0–90%', () => {
    expect(pricing.parseDiscountInput({ discountPercent: 95 }).ok).toBe(false);
    expect(pricing.parseDiscountInput({ discountPercent: -5 }).ok).toBe(false);
    expect(pricing.parseDiscountInput({ discountPercent: 15 }).ok).toBe(true);
  });
  test('DISC-06 Ngày kết thúc trước ngày bắt đầu bị từ chối', () => {
    const r = pricing.parseDiscountInput({
      discountPercent: 10, discountStartAt: '2030-01-10T00:00:00Z', discountEndAt: '2030-01-05T00:00:00Z',
    });
    expect(r.ok).toBe(false);
  });
});

describe('Giờ mở cửa quầy (utils/vendorHours)', () => {
  test('SLOT-05 Quầy 07:00–21:00 mở lúc 12:00, đóng lúc 22:00', () => {
    expect(hours.isVendorOpenNow('07:00', '21:00', at('2026-12-01T12:00:00+07:00'))).toBe(true);
    expect(hours.isVendorOpenNow('07:00', '21:00', at('2026-12-01T22:00:00+07:00'))).toBe(false);
  });
  test('SLOT-06 Quầy mở qua đêm 22:00–06:00 vẫn mở lúc 02:00', () => {
    expect(hours.isVendorOpenNow('22:00', '06:00', at('2026-12-01T02:00:00+07:00'))).toBe(true);
  });
  test('SLOT-07 Khung nhận 21:30–22:00 nằm ngoài giờ quầy 07:00–21:00', () => {
    expect(hours.isVendorOpenForTimeRange('07:00', '21:00', '21:30', '22:00')).toBe(false);
    expect(hours.isVendorOpenForTimeRange('07:00', '21:00', '11:00', '11:30')).toBe(true);
  });
  test('SLOT-08 Quầy tạm nghỉ có hẹn giờ mở lại: hết hẹn thì coi như đã mở', () => {
    const vendor = { isPaused: true, pausedUntil: at('2026-12-01T10:00:00+07:00') };
    expect(hours.isVendorPausedNow(vendor, at('2026-12-01T09:00:00+07:00'))).toBe(true);
    expect(hours.isVendorPausedNow(vendor, at('2026-12-01T10:01:00+07:00'))).toBe(false);
  });
  test('SLOT-09 Chuẩn hoá giờ "7:05" → "07:05", chuỗi sai → giá trị mặc định', () => {
    expect(normalizeTimeString('7:05')).toBe('07:05');
    expect(normalizeTimeString('abc', '07:00')).toBe('07:00');
  });
});

describe('Lịch nhận món & mã QR/OTP (utils/pickupSchedule, utils/pickupCode)', () => {
  test('ORDER-10 Khung giờ hôm nay đã qua → không đặt được, đặt cho ngày mai thì được', () => {
    const now = at('2026-12-01T12:00:00+07:00');
    expect(validatePickupSchedule({ startTime: '11:00', endTime: '11:30', pickupDate: 'today', referenceDate: now }).error).toBeTruthy();
    expect(validatePickupSchedule({ startTime: '11:00', endTime: '11:30', pickupDate: 'tomorrow', referenceDate: now }).ok).toBe(true);
  });
  test('ORDER-11 "mai" / "tomorrow" đều hiểu là ngày mai', () => {
    expect(parsePickupDate('mai')).toBe(1);
    expect(parsePickupDate('tomorrow')).toBe(1);
    expect(parsePickupDate('today')).toBe(0);
  });
  test('PICK-01 Mã nhận món có OTP 4 số, hết hạn = hết ngày nhận món (23:59 giờ VN)', () => {
    const order = {
      pickupSlotStartAt: at('2026-12-02T11:00:00+07:00'),
      pickupSlotEndAt: at('2026-12-02T11:30:00+07:00'),
    };
    issuePickupCode(order, at('2026-12-01T20:00:00+07:00'));
    expect(order.otpCode).toMatch(/^\d{4}$/);
    expect(order.pickupCodeExpiresAt.toISOString()).toBe(at('2026-12-02T23:59:59.999+07:00').toISOString());
  });
  test('VEND-03 Mã quá hạn bị coi là hết hạn', () => {
    const order = { pickupCodeExpiresAt: at('2026-12-02T12:00:00+07:00') };
    expect(isPickupCodeExpired(order, at('2026-12-02T11:59:00+07:00'))).toBe(false);
    expect(isPickupCodeExpired(order, at('2026-12-02T12:01:00+07:00'))).toBe(true);
  });
  test('PICK-07 Trả tiền sát giờ vẫn còn ít nhất 30 phút để nhận', () => {
    const order = { pickupSlotEndAt: at('2026-12-02T11:30:00+07:00') };
    const issued = at('2026-12-02T11:45:00+07:00');
    issuePickupCode(order, issued);
    expect(order.pickupCodeExpiresAt.getTime()).toBeGreaterThanOrEqual(issued.getTime() + 30 * 60 * 1000);
    expect(computePickupCodeExpiresAt(order, issued)).toBeInstanceOf(Date);
  });
});

describe('Chính sách huỷ đơn (utils/cancellationPolicy)', () => {
  test('CANCEL-01 Huỷ trước ≥ 4 giờ → hoàn 100%', () => {
    expect(getRefundPercent(300, DEFAULT_POLICY)).toBe(100);
  });
  test('CANCEL-02 Huỷ trước 2–4 giờ → hoàn 75%, 1–2 giờ → 50%', () => {
    expect(getRefundPercent(150, DEFAULT_POLICY)).toBe(75);
    expect(getRefundPercent(90, DEFAULT_POLICY)).toBe(50);
  });
  test('CANCEL-03 Huỷ trong 60 phút cuối → không hoàn tiền', () => {
    expect(getRefundPercent(30, DEFAULT_POLICY)).toBe(0);
  });
});

describe('Tài khoản ngân hàng sinh viên (utils/studentBankAccount)', () => {
  test('USER-07 Chuẩn hoá STK: bỏ ký tự lạ, tên viết hoa', () => {
    expect(normalizeBankAccount({ bankName: 'mb', accountNumber: '0123-456 789', accountName: 'nguyen van a' }))
      .toEqual({ bankName: 'MB', accountNumber: '0123456789', accountName: 'NGUYEN VAN A' });
  });
  test('USER-08 STK quá ngắn hoặc thiếu tên chủ TK bị từ chối', () => {
    expect(validateStudentBankAccount({ bankName: 'MB', accountNumber: '123', accountName: 'NGUYEN A' }).ok).toBe(false);
    expect(validateStudentBankAccount({ bankName: 'MB', accountNumber: '0123456789', accountName: '' }).ok).toBe(false);
    expect(validateStudentBankAccount({ bankName: 'MB', accountNumber: '0123456789', accountName: 'NGUYEN VAN A' }).ok).toBe(true);
  });
});

describe('Quy tắc gói ăn (utils/mealPlanRules)', () => {
  test('PLAN-01 Gói tuần: 5 bữa, giảm 10%; gói tháng: 20 bữa, giảm 14%', () => {
    const w = R.quotePlan('week', 40000);
    const m = R.quotePlan('month', 40000);
    expect([w.meals, w.unitPrice, w.total]).toEqual([5, 36000, 180000]);
    expect([m.meals, m.unitPrice, m.total]).toEqual([20, 34400, 688000]);
  });
  test('PLAN-02 Loại gói không tồn tại → không báo giá', () => {
    expect(R.quotePlan('year', 40000)).toBeNull();
  });
  test('PLAN-03 Hạn chót xếp bữa là 20:00 hôm trước', () => {
    expect(R.isSchedulable('2026-12-02', at('2026-12-01T19:59:00+07:00'))).toBe(true);
    expect(R.isSchedulable('2026-12-02', at('2026-12-01T20:00:00+07:00'))).toBe(false);
    expect(R.earliestSchedulableDate(at('2026-12-01T21:00:00+07:00'))).toBe('2026-12-03');
  });
  test('PLAN-04 Dời bữa: còn lượt miễn phí thì 0đ, hết lượt thì mất phần giảm giá', () => {
    const sub = { postponesUsed: 0, freePostpones: 1, retailUnitPrice: 40000, unitPrice: 38000 };
    expect(R.postponePenalty(sub, {})).toBe(0);
    expect(R.postponePenalty({ ...sub, postponesUsed: 1 }, {})).toBe(2000);
  });
});
