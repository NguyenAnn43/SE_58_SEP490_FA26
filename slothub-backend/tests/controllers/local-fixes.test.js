// Các sửa lỗi bảo mật / kiểm tra dữ liệu: sức chứa khung giờ, quyền khiếu nại, quyền xoá món,
// quyền xem dòng tiền quầy, kiểm tra đăng ký quầy, xoá giỏ chưa tồn tại, đăng xuất thu hồi token.
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const MenuItem = require('../../models/MenuItem');
const orders = require('../../controllers/orderController');
const cart = require('../../controllers/cartController');
const reports = require('../../controllers/reportController');
const vendorCtrl = require('../../controllers/vendorController');
const tx = require('../../controllers/transactionController');
const auth = require('../../controllers/authController');
const users = require('../../controllers/userController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, call } = require('../helpers/factory');

useTestDb();

const order = (sv, dish, slot) => call(orders.createOrder, {
  user: sv,
  body: { paymentMethod: 'wallet', pickupSlot: String(slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(dish._id)] },
});

describe('Sửa lỗi chép từ bản local', () => {
  test('FIX-01 Khung giờ đủ số đơn (maxCapacity) → từ chối đơn mới', async () => {
    await makeUser('admin');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const slot = await makeSlot({ maxCapacity: 1 });
    const a = await makeUser('student', { walletBalance: 100000 });
    const b = await makeUser('student', { walletBalance: 100000 });
    await fillCart(a, [[dish, 1]]);
    expect((await order(a, dish, slot)).statusCode).toBe(201);
    await fillCart(b, [[dish, 1]]);
    const r = await order(b, dish, slot);
    expect(r.statusCode).toBe(400);
    expect(r.body.message).toMatch(/đủ số đơn/);
  });

  test('FIX-02 Khiếu nại đơn của người khác → 403', async () => {
    await makeUser('admin');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const slot = await makeSlot();
    const owner = await makeUser('student', { walletBalance: 100000 });
    const other = await makeUser('student');
    await fillCart(owner, [[dish, 1]]);
    const o = await order(owner, dish, slot);
    const r = await call(reports.createReport, { user: other, body: { orderId: String(o.body.order._id), reason: 'x', description: 'x' } });
    expect(r.statusCode).toBe(403);
  });

  test('FIX-03 Chủ quầy xoá món của quầy khác → 403, món vẫn còn', async () => {
    const { vendor: vA } = await makeVendor();
    const { owner: ownerB } = await makeVendor();
    const dish = await makeItem(vA);
    const r = await call(vendorCtrl.deleteMenuItem, { user: ownerB, params: { id: String(dish._id) } });
    expect(r.statusCode).toBe(403);
    expect(await MenuItem.exists({ _id: dish._id })).toBeTruthy();
  });

  test('FIX-04 Xem dòng tiền quầy khác → 403; chủ quầy xem quầy mình → 200', async () => {
    const { vendor: vA, owner: ownerA } = await makeVendor();
    const { owner: ownerB } = await makeVendor();
    expect((await call(tx.getVendorTransactions, { user: ownerB, params: { vendorId: String(vA._id) } })).statusCode).toBe(403);
    expect((await call(tx.getVendorTransactions, { user: ownerA, params: { vendorId: String(vA._id) } })).statusCode).toBe(200);
  });

  test('FIX-05 Đăng ký quầy thiếu thông tin / email sai / mật khẩu ngắn → 400, không tạo tài khoản', async () => {
    const bad = [
      { name: '', vendorName: 'Q', email: 'a@b.vn', password: '123456' },
      { name: 'A', vendorName: 'Q', email: 'khong-phai-email', password: '123456' },
      { name: 'A', vendorName: 'Q', email: 'a@b.vn', password: '123' },
    ];
    for (const body of bad) expect((await call(auth.registerVendor, { body })).statusCode).toBe(400);
    expect(await User.countDocuments({ role: 'vendor_owner' })).toBe(0);
    expect(await Vendor.countDocuments()).toBe(0);
  });

  test('FIX-06 Xoá giỏ khi chưa có giỏ → 200 (không lỗi 500)', async () => {
    const sv = await makeUser('student');
    const r = await call(cart.clearCart, { user: sv });
    expect(r.statusCode).toBe(200);
  });

  test('FIX-07 Cập nhật hồ sơ với họ tên rỗng → 400', async () => {
    const sv = await makeUser('student');
    const r = await call(users.updateProfile, { user: sv, body: { name: '   ' } });
    expect(r.statusCode).toBe(400);
  });

  test('FIX-09 API admin: sinh viên bị chặn (403), vẫn đọc được STK hệ thống; admin vào được', async () => {
    const express = require('express');
    const { tokenFor } = require('../helpers/factory');
    const app = express();
    app.use(express.json());
    app.use('/api/admin', require('../../routes/adminRoutes'));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}/api/admin`;
    try {
      const sv = await makeUser('student');
      const admin = await makeUser('admin');
      const as = (u) => ({ headers: { Authorization: `Bearer ${tokenFor(u)}`, 'Content-Type': 'application/json' } });
      expect((await fetch(`${base}/pending-vendors`, as(sv))).status).toBe(403);
      expect((await fetch(`${base}/bank-info`, { ...as(sv), method: 'PUT', body: '{}' })).status).toBe(403);
      expect((await fetch(`${base}/bank-info`, as(sv))).status).not.toBe(403);
      expect((await fetch(`${base}/pending-vendors`, as(admin))).status).toBe(200);
    } finally {
      server.close();
    }
  });

  test('FIX-08 Đăng xuất → tokenVersion tăng (token cũ bị thu hồi)', async () => {
    const sv = await makeUser('student');
    const r = await call(auth.logout, { user: await User.findById(sv._id) });
    expect(r.statusCode).toBe(200);
    expect((await User.findById(sv._id)).tokenVersion).toBe(1);
  });
});
