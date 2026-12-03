// Quầy (thực đơn, tạm nghỉ), đánh giá, admin (duyệt quầy, ngân hàng, thống kê)
// (controllers/vendorController, menuItemController, reviewController, adminController)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const MenuItem = require('../../models/MenuItem');
const Order = require('../../models/Order');
const vendorCtl = require('../../controllers/vendorController');
const menuCtl = require('../../controllers/menuItemController');
const reviewCtl = require('../../controllers/reviewController');
const adminCtl = require('../../controllers/adminController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, call } = require('../helpers/factory');

useTestDb();

describe('Thực đơn của quầy (UC-33 / UC-34)', () => {
  test('VEND-04 Thêm món hợp lệ → món xuất hiện trong thực đơn', async () => {
    const { owner, vendor } = await makeVendor();
    const res = await call(vendorCtl.addMenuItem, { user: owner, body: { name: 'Cơm gà', price: 35000, category: 'Cơm' } });
    expect(res.statusCode).toBe(201);
    expect(await MenuItem.countDocuments({ vendor: vendor._id })).toBe(1);
  });
  test('VEND-05 Giá âm → bị từ chối', async () => {
    const { owner } = await makeVendor();
    const res = await call(vendorCtl.addMenuItem, { user: owner, body: { name: 'Lỗi', price: -1000, category: 'Cơm' } });
    expect(res.statusCode).toBe(400);
  });
  test('VEND-16 Thiếu tên món → không lưu được', async () => {
    const { owner } = await makeVendor();
    const res = await call(vendorCtl.addMenuItem, { user: owner, body: { price: 20000 } });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await MenuItem.countDocuments({})).toBe(0);
  });
  test('VEND-17 Giảm giá ngoài 0–90% → bị từ chối', async () => {
    const { owner } = await makeVendor();
    const res = await call(vendorCtl.addMenuItem, { user: owner, body: { name: 'X', price: 20000, discountPercent: 120 } });
    expect(res.statusCode).toBe(400);
  });
  test('VEND-06 Tắt món (tạm hết) → sinh viên vẫn thấy món nhưng gắn "hết", không đặt được', async () => {
    const { owner, vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const upd = await call(vendorCtl.updateMenuItem, { user: owner, params: { id: String(dish._id), itemId: String(dish._id) }, body: { isAvailable: false } });
    expect(upd.statusCode).toBe(200);
    const list = await call(menuCtl.getAllMenuItems, {});
    const shown = list.body.find((m) => String(m._id) === String(dish._id));
    expect(shown).toBeDefined();
    expect(shown.isAvailable).toBe(false);
  });
  test('VEND-18 Quầy khác không sửa được món của quầy này', async () => {
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor, { price: 30000 });
    const { owner: other } = await makeVendor();
    const res = await call(vendorCtl.updateMenuItem, { user: other, params: { id: String(dish._id), itemId: String(dish._id) }, body: { price: 1 } });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await MenuItem.findById(dish._id)).price).toBe(30000);
  });
  test('FOOD-01 Danh sách món công khai trả về món kèm trạng thái quầy', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor);
    const res = await call(menuCtl.getAllMenuItems, {});
    expect(res.statusCode).toBe(200);
    expect(res.body[0]).toHaveProperty('vendorOpenNow');
  });
  test('FOOD-04 Xem chi tiết 1 món', async () => {
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor, { name: 'Phở bò', calories: 450 });
    const res = await call(menuCtl.getMenuItemById, { params: { id: String(dish._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.name || res.body.item?.name).toBe('Phở bò');
  });
});

describe('Quầy tạm nghỉ / mở lại (UC-36)', () => {
  test('VEND-19 Chủ quầy bật tạm nghỉ → quầy chuyển trạng thái nghỉ', async () => {
    const { owner, vendor } = await makeVendor();
    const res = await call(vendorCtl.toggleStorePause, { user: owner, body: { isPaused: true, pauseReason: 'Hết hàng' } });
    expect(res.statusCode).toBe(200);
    expect((await Vendor.findById(vendor._id)).isPaused).toBe(true);
  });
  test('VEND-20 Hẹn giờ mở lại ở quá khứ → bị từ chối', async () => {
    const { owner } = await makeVendor();
    const res = await call(vendorCtl.toggleStorePause, { user: owner, body: { isPaused: true, pausedUntil: new Date(Date.now() - 3600e3).toISOString() } });
    expect(res.statusCode).toBe(400);
  });
  test('VEND-21 Sinh viên không bật/tắt quầy được', async () => {
    const sv = await makeUser('student');
    const res = await call(vendorCtl.toggleStorePause, { user: sv, body: { isPaused: true } });
    expect(res.statusCode).toBe(403);
  });
});

describe('Đánh giá quầy (UC-27 / UC-28)', () => {
  test('REV-01 Chưa từng nhận món ở quầy → không được đánh giá', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const res = await call(reviewCtl.createReview, { user: sv, body: { vendorId: String(vendor._id), rating: 5, comment: 'Ngon' } });
    expect(res.statusCode).toBe(403);
  });
  test('REV-02 Đã nhận món → đánh giá được; đánh giá lần 2 bị chặn', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    await Order.create({
      user: sv._id, vendor: vendor._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30',
      status: 'Completed', paymentStatus: 'Paid', paymentMethod: 'wallet',
    });
    const first = await call(reviewCtl.createReview, { user: sv, body: { vendorId: String(vendor._id), rating: 5, comment: 'Ngon' } });
    expect(first.statusCode).toBe(201);
    const second = await call(reviewCtl.createReview, { user: sv, body: { vendorId: String(vendor._id), rating: 4, comment: 'Lần 2' } });
    expect(second.statusCode).toBe(400);
  });
  test('REV-03 Số sao ngoài 1–5 → bị từ chối', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const res = await call(reviewCtl.createReview, { user: sv, body: { vendorId: String(vendor._id), rating: 7, comment: 'x' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('Admin (UC-43 / UC-48 / UC-50) & phân quyền', () => {
  test('ADM-01 Admin duyệt quầy → chủ quầy đăng nhập được', async () => {
    const admin = await makeUser('admin');
    const owner = await makeUser('vendor_owner', { isApproved: false });
    const res = await call(adminCtl.approveVendor, { user: admin, params: { userId: String(owner._id) } });
    expect(res.statusCode).toBe(200);
    expect((await User.findById(owner._id)).isApproved).toBe(true);
  });
  test('ADM-02 Sinh viên KHÔNG duyệt quầy được', async () => {
    const sv = await makeUser('student');
    const owner = await makeUser('vendor_owner', { isApproved: false });
    const res = await call(adminCtl.approveVendor, { user: sv, params: { userId: String(owner._id) } });
    expect(res.statusCode).toBe(403);
    expect((await User.findById(owner._id)).isApproved).toBe(false);
  });
  test('ADM-03 Sinh viên KHÔNG xoá được tài khoản người khác qua "từ chối quầy"', async () => {
    const sv = await makeUser('student');
    const victim = await makeUser('student');
    const res = await call(adminCtl.rejectVendor, { user: sv, params: { userId: String(victim._id) } });
    expect(res.statusCode).toBe(403);
    expect(await User.countDocuments({ _id: victim._id })).toBe(1);
  });
  test('ADM-04 Admin lưu tài khoản ngân hàng nhận tiền nạp → sinh viên thấy đúng thông tin', async () => {
    const admin = await makeUser('admin');
    const bank = { bankName: 'VCB', accountNumber: '0011223344', accountName: 'SLOTHUB' };
    expect((await call(adminCtl.updateAdminBankInfo, { user: admin, body: bank })).statusCode).toBe(200);
    const res = await call(adminCtl.getAdminBankInfo, { user: await makeUser('student') });
    expect(res.body).toMatchObject(bank);
  });
  test('ADM-05 Người không phải admin không sửa được cấu hình ngân hàng hệ thống', async () => {
    const sv = await makeUser('student');
    const res = await call(adminCtl.updateAdminBankInfo, { user: sv, body: { bankName: 'X', accountNumber: '1', accountName: 'X' } });
    expect(res.statusCode).toBe(403);
  });
  test('ADM-06 Thống kê dashboard chỉ dành cho admin', async () => {
    const admin = await makeUser('admin');
    expect((await call(adminCtl.getDashboardStats, { user: admin })).statusCode).toBe(200);
    expect((await call(adminCtl.getDashboardStats, { user: await makeUser('student') })).statusCode).toBe(403);
  });
});
