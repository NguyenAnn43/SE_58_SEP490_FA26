// Unit test bổ sung theo tài liệu slothub_unit_test_info*.md — module ADMIN (SH-206), CART (SH-039, SH-040 B), SLOT (SH-043..049).
// Tên test = <UTCID> <mô tả>. Case đánh dấu (bổ sung) là case thêm ngoài bảng thiết kế.
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const Order = require('../../models/Order');
const Cart = require('../../models/Cart');
const TimeSlot = require('../../models/TimeSlot');
const dashboard = require('../../controllers/dashboardController');
const cart = require('../../controllers/cartController');
const slots = require('../../controllers/timeSlotController');
const sched = require('../../utils/pickupSchedule');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, tokenFor, call } = require('../helpers/factory');
const { httpCall, makeOrder, NO_TOKEN_MSG } = require('../helpers/http');

useTestDb();
afterEach(() => jest.restoreAllMocks());

const dashboardRoutes = () => require('../../routes/dashboardRoutes');

describe('SH-206 dashboardController.getAdminStats – GET /api/dashboard', () => {
  test('SH-206-01 Admin gọi GET /api/dashboard → 200 trả thống kê', async () => {
    const admin = await makeUser('admin');
    const res = await httpCall('/api/dashboard', dashboardRoutes(), { token: tokenFor(admin) });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ totalUsers: expect.any(Number), totalOrders: expect.any(Number) }));
  });

  test('SH-206-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/dashboard', dashboardRoutes());
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });

  test('SH-206-03 Sinh viên gọi dashboard → 403', async () => {
    const sv = await makeUser('student');
    const res = await httpCall('/api/dashboard', dashboardRoutes(), { token: tokenFor(sv) });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toMatch(/^Quyền truy cập bị từ chối! Tài khoản 'student'/);
  });

  test('SH-206-04 Lỗi DB khi tổng hợp → 500 "Lỗi lấy thống kê Dashboard"', async () => {
    const admin = await makeUser('admin');
    jest.spyOn(Order, 'aggregate').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(dashboard.getAdminStats, { user: admin });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy thống kê Dashboard');
  });

  test('SH-206-05 (bổ sung) Gọi thẳng controller: đếm SV, quầy, đơn và doanh thu đơn đã thanh toán', async () => {
    const admin = await makeUser('admin');
    const sv1 = await makeUser('student');
    await makeUser('student');
    const { vendor } = await makeVendor();
    const item = await makeItem(vendor, { price: 30000 });
    await makeOrder({ user: sv1, vendor, item, paymentStatus: 'Paid', totalPrice: 30000 });
    await makeOrder({ user: sv1, vendor, item, paymentStatus: 'Paid', totalPrice: 50000 });
    await makeOrder({ user: sv1, vendor, item, paymentStatus: 'Unpaid', totalPrice: 99000 });
    const res = await call(dashboard.getAdminStats, { user: admin });
    expect(res.statusCode).toBe(200);
    expect(res.body.totalUsers).toBe(2);
    expect(res.body.totalVendors).toBe(1);
    expect(res.body.totalOrders).toBe(3);
    expect(res.body.revenue).toBe(80000);
  });
});

describe('SH-039 cartController.getCart', () => {
  test('SH-039-01 Chưa có giỏ → tạo giỏ rỗng, trả items [] và totalPrice 0', async () => {
    const sv = await makeUser('student');
    const res = await call(cart.getCart, { user: sv });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ items: [], totalPrice: 0, vendorOpen: true, vendorStatusMessage: '' });
    expect(await Cart.countDocuments({ user: sv._id })).toBe(1);
  });

  test('SH-039-02 Giỏ có 2 món → totalPrice = Σ giá × số lượng', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const a = await makeItem(vendor, { price: 30000 });
    const b = await makeItem(vendor, { price: 15000 });
    await fillCart(sv, [[a, 2], [b, 1]]);
    const res = await call(cart.getCart, { user: sv });
    expect(res.statusCode).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.totalPrice).toBe(75000);
  });

  test('SH-039-03 Không gửi token → 401', async () => {
    const res = await httpCall('/api/cart', require('../../routes/cartRoutes'));
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });

  test('SH-039-04 Lỗi DB → 500 "Lỗi lấy giỏ hàng"', async () => {
    const sv = await makeUser('student');
    jest.spyOn(Cart, 'findOne').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(cart.getCart, { user: sv });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy giỏ hàng');
  });
});

describe('SH-040 cartController.addToCart – boundary', () => {
  const add = async (quantity, stock = 20) => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const item = await makeItem(vendor, { countInStock: stock });
    return call(cart.addToCart, { user: sv, body: { menuItemId: String(item._id), quantity } });
  };
  test('SH-040-09 quantity = 0 → 400 "Số lượng không hợp lệ!"', async () => {
    const res = await add(0);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số lượng không hợp lệ!');
  });
  test('SH-040-10 quantity = 1 → 200 "Đã thêm vào giỏ hàng!"', async () => {
    const res = await add(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Đã thêm vào giỏ hàng!');
  });
  test('SH-040-11 quantity = countInStock (20) → 200', async () => {
    const res = await add(20, 20);
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Đã thêm vào giỏ hàng!');
  });
  test('SH-040-12 quantity = countInStock + 1 (21) → 400 "Kho không đủ số lượng!"', async () => {
    const res = await add(21, 20);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Kho không đủ số lượng!');
  });
  test('SH-040-13 quantity = 1.5 → 400 "Số lượng không hợp lệ!"', async () => {
    const res = await add(1.5);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số lượng không hợp lệ!');
  });
});

describe('SH-043 timeSlotController.getActiveTimeSlots', () => {
  test('SH-043-01 Chỉ trả khung đang mở, sắp theo giờ bắt đầu', async () => {
    await makeSlot({ startTime: '13:00', endTime: '13:30' });
    await makeSlot({ startTime: '11:00', endTime: '11:30' });
    await makeSlot({ startTime: '09:00', endTime: '09:30', isActive: false });
    const res = await call(slots.getActiveTimeSlots, {});
    expect(res.statusCode).toBe(200);
    expect(res.body.map((s) => s.startTime)).toEqual(['11:00', '13:00']);
  });
  test('SH-043-02 Lỗi DB → 500 "Lỗi lấy danh sách khung giờ"', async () => {
    jest.spyOn(TimeSlot, 'find').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(slots.getActiveTimeSlots, {});
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy danh sách khung giờ');
  });
  test('SH-043-03 (bổ sung) Chưa có khung nào → tự tạo 4 khung mặc định', async () => {
    const res = await call(slots.getActiveTimeSlots, {});
    expect(res.statusCode).toBe(200);
    expect(res.body.map((s) => s.startTime)).toEqual(['09:00', '11:30', '13:00', '16:00']);
  });
});

describe('SH-044 timeSlotController.createTimeSlot', () => {
  test('SH-044-01 Admin tạo khung 11:00–11:30 → 201 "Tạo khung giờ thành công!"', async () => {
    const admin = await makeUser('admin');
    const res = await call(slots.createTimeSlot, { user: admin, body: { startTime: '11:00', endTime: '11:30', maxCapacity: 40 } });
    expect(res.statusCode).toBe(201);
    expect(res.body.message).toBe('Tạo khung giờ thành công!');
    expect(res.body.slot.maxCapacity).toBe(40);
  });
  test('SH-044-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/timeslots', require('../../routes/timeSlotRoutes'), { method: 'POST', body: { startTime: '11:00', endTime: '11:30' } });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-044-03 Sinh viên tạo khung → 403 "Chỉ Admin mới có quyền tạo Slot!"', async () => {
    const sv = await makeUser('student');
    const res = await call(slots.createTimeSlot, { user: sv, body: { startTime: '11:00', endTime: '11:30' } });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Chỉ Admin mới có quyền tạo Slot!');
  });
  test('SH-044-04 Thiếu startTime (lỗi validate schema) → 500 "Lỗi tạo khung giờ"', async () => {
    const admin = await makeUser('admin');
    const res = await call(slots.createTimeSlot, { user: admin, body: { endTime: '11:30' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi tạo khung giờ');
  });
  test('SH-044-05 (bổ sung) Giờ kết thúc trước giờ bắt đầu (12:00–11:00) → mong đợi 400, không tạo khung', async () => {
    const admin = await makeUser('admin');
    const res = await call(slots.createTimeSlot, { user: admin, body: { startTime: '12:00', endTime: '11:00', maxCapacity: 50 } });
    expect(res.statusCode).toBe(400);
    expect(await TimeSlot.countDocuments()).toBe(0);
  });
  test('SH-044-06 (bổ sung) maxCapacity = -5 → mong đợi 400', async () => {
    const admin = await makeUser('admin');
    const res = await call(slots.createTimeSlot, { user: admin, body: { startTime: '11:00', endTime: '11:30', maxCapacity: -5 } });
    expect(res.statusCode).toBe(400);
  });
});

describe('SH-046/047/049 pickupSchedule', () => {
  const ref = new Date(2026, 11, 11, 8, 0, 0); // 11/12/2026 08:00 giờ VN (TZ test)
  test('SH-046-01 computeSlotDateTime("11:30", 0) → cùng ngày 11:30:00', () => {
    const d = sched.computeSlotDateTime('11:30', 0, ref);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([2026, 11, 11, 11, 30, 0]);
  });
  test('SH-046-02 (bổ sung) dayOffset = 1 ở ngày cuối năm → sang 01/01 năm sau', () => {
    const d = sched.computeSlotDateTime('07:15', 1, new Date(2026, 11, 31, 22, 0));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2027, 0, 1, 7, 15]);
  });
  test('SH-047-01 resolvePickupSchedule(pickupDate = tomorrow) → dayOffset 1, start/end ngày mai', () => {
    const r = sched.resolvePickupSchedule({ startTime: '11:00', endTime: '11:30', pickupDate: 'tomorrow', referenceDate: ref });
    expect(r.dayOffset).toBe(1);
    expect(r.pickupDay).toBe('tomorrow');
    expect(r.pickupSlotStartAt.getDate()).toBe(12);
    expect(r.pickupSlotEndAt.getHours() * 60 + r.pickupSlotEndAt.getMinutes()).toBe(11 * 60 + 30);
  });
  test('SH-047-02 (bổ sung) pickupDate không hợp lệ ("abc") → mặc định hôm nay', () => {
    const r = sched.resolvePickupSchedule({ startTime: '11:00', endTime: '11:30', pickupDate: 'abc', referenceDate: ref });
    expect(r.dayOffset).toBe(0);
    expect(r.pickupDay).toBe('today');
  });
  test('SH-049-01 Khung 11:00, bây giờ 10:59 → chưa qua (false)', () => {
    expect(sched.isSlotPastForToday({ startTime: '11:00' }, new Date(2026, 11, 11, 10, 59))).toBe(false);
  });
  test('SH-049-02 (bổ sung, B) Khung 11:00, bây giờ đúng 11:00 → đã qua (true)', () => {
    expect(sched.isSlotPastForToday({ startTime: '11:00' }, new Date(2026, 11, 11, 11, 0))).toBe(true);
  });
  test('SH-049-03 (bổ sung, A) Khung không có startTime → true', () => {
    expect(sched.isSlotPastForToday({}, ref)).toBe(true);
  });
});
