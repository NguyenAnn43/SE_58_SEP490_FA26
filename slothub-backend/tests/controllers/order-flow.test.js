// Giỏ hàng → đặt đơn → quầy duyệt → sẵn sàng → nhận món bằng OTP/QR → huỷ đơn & hoàn tiền
// (controllers/cartController, orderController, orderApprovalController)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const User = require('../../models/User');
const Order = require('../../models/Order');
const AuditLog = require('../../models/AuditLog');
const MenuItem = require('../../models/MenuItem');
const Cart = require('../../models/Cart');
const cart = require('../../controllers/cartController');
const orders = require('../../controllers/orderController');
const approval = require('../../controllers/orderApprovalController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, call } = require('../helpers/factory');

useTestDb();

/** Sinh viên có ví + 1 quầy mở cả ngày + 1 món + khung giờ; đặt cho ngày mai để không phụ thuộc giờ chạy test */
const setup = async ({ balance = 200000, item = {}, slot = {}, vendor = {} } = {}) => {
  const admin = await makeUser('admin');
  const sv = await makeUser('student', { walletBalance: balance });
  const { owner, vendor: v } = await makeVendor(vendor);
  const dish = await makeItem(v, { price: 30000, ...item });
  const s = await makeSlot(slot);
  return { admin, sv, owner, vendor: v, dish, slot: s };
};
const placeOrder = (sv, dish, slot, extra = {}) => call(orders.createOrder, {
  user: sv,
  body: { paymentMethod: 'wallet', pickupSlot: String(slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(dish._id)], ...extra },
});
/** Đặt + quầy duyệt → đơn ở trạng thái Đang làm */
const approvedOrder = async (ctx) => {
  await fillCart(ctx.sv, [[ctx.dish, 1]]);
  const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
  await call(approval.approveOrder, { user: ctx.owner, params: { id: String(r.body.order._id) } });
  return Order.findById(r.body.order._id);
};
/** Quầy duyệt rồi bấm "Sẵn sàng giao" → lúc này sinh viên mới có mã nhận món */
const readyOrder = async (ctx) => {
  const order = await approvedOrder(ctx);
  await call(orders.updateOrderStatus, { user: ctx.owner, params: { id: String(order._id) }, body: { status: 'Ready' } });
  return Order.findById(order._id);
};

describe('Giỏ hàng (UC-15 / UC-16 / UC-17)', () => {
  test('ORDER-01 Thêm món và tăng số lượng → giỏ cập nhật đúng', async () => {
    const { sv, dish } = await setup();
    await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 1 } });
    const res = await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 2 } });
    expect(res.statusCode).toBe(200);
    expect((await Cart.findOne({ user: sv._id })).items[0].quantity).toBe(3);
  });
  test('ORDER-12 Thêm vượt tồn kho → báo "Kho không đủ"', async () => {
    const { sv, dish } = await setup({ item: { countInStock: 2 } });
    const res = await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 3 } });
    expect(res.statusCode).toBe(400);
  });
  test('FOOD-06 Món quầy đã tắt (tạm hết) → không thêm được vào giỏ', async () => {
    const { sv, dish } = await setup({ item: { isAvailable: false } });
    const res = await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 1 } });
    expect(res.statusCode).toBe(400);
  });
  test('ORDER-05 Số lượng 0 hoặc không phải số → từ chối', async () => {
    const { sv, dish } = await setup();
    expect((await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 0 } })).statusCode).toBe(400);
    expect((await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: 'abc' } })).statusCode).toBe(400);
  });
  test('ORDER-04 Xoá món khỏi giỏ → món biến mất', async () => {
    const { sv, dish } = await setup();
    await fillCart(sv, [[dish, 2]]);
    const res = await call(cart.removeFromCart, { user: sv, params: { itemId: String(dish._id) } });
    expect(res.statusCode).toBe(200);
    expect((await Cart.findOne({ user: sv._id })).items).toHaveLength(0);
  });
  test('ORDER-13 Giảm số lượng về 0 → món tự bỏ khỏi giỏ', async () => {
    const { sv, dish } = await setup();
    await fillCart(sv, [[dish, 1]]);
    await call(cart.addToCart, { user: sv, body: { menuItemId: String(dish._id), quantity: -1 } });
    expect((await Cart.findOne({ user: sv._id })).items).toHaveLength(0);
  });
});

describe('Đặt đơn & thanh toán bằng ví (UC-19)', () => {
  test('PAY-01 Đặt đơn bằng ví → tạo đơn chờ duyệt, ví bị trừ đúng 1 lần', async () => {
    const { sv, dish, slot } = await setup();
    await fillCart(sv, [[dish, 2]]);
    const res = await placeOrder(sv, dish, slot);
    expect(res.statusCode).toBe(201);
    expect(res.body.order.paymentStatus).toBe('Paid');
    expect(res.body.order.approvalStatus).toBe('PENDING');
    expect((await User.findById(sv._id)).walletBalance).toBe(200000 - 60000);
  });
  test('PAY-09 Tiền chia: chủ quầy nhận 95%, nền tảng (admin) nhận 5%', async () => {
    const { sv, owner, admin, dish, slot } = await setup();
    await fillCart(sv, [[dish, 2]]);
    await placeOrder(sv, dish, slot);
    expect((await User.findById(owner._id)).walletBalance).toBe(57000);
    expect((await User.findById(admin._id)).walletBalance).toBe(3000);
  });
  test('PAY-03 Ví không đủ tiền → không tạo đơn, ví giữ nguyên', async () => {
    const { sv, dish, slot } = await setup({ balance: 10000 });
    await fillCart(sv, [[dish, 1]]);
    const res = await placeOrder(sv, dish, slot);
    expect(res.statusCode).toBe(400);
    expect(await Order.countDocuments({})).toBe(0);
    expect((await User.findById(sv._id)).walletBalance).toBe(10000);
  });
  test('ORDER-08 Giỏ trống → không thanh toán được', async () => {
    const { sv, dish, slot } = await setup();
    const res = await placeOrder(sv, dish, slot);
    expect(res.statusCode).toBe(400);
  });
  test('ORDER-06 Tổng tiền = giá × số lượng, tính theo giá hiện tại (có giảm giá)', async () => {
    const { sv, dish, slot } = await setup({ item: { price: 40000, discountPercent: 25 } });
    await fillCart(sv, [[dish, 2]]);
    const res = await placeOrder(sv, dish, slot);
    expect(res.body.order.totalPrice).toBe(60000);
  });
  test('PAY-02 Gửi lại cùng mã idempotency → không tạo đơn / trừ tiền lần 2', async () => {
    const { sv, dish, slot } = await setup();
    await fillCart(sv, [[dish, 1]]);
    await placeOrder(sv, dish, slot, { idempotencyKey: 'checkout-abc' });
    await fillCart(sv, [[dish, 1]]);
    const again = await placeOrder(sv, dish, slot, { idempotencyKey: 'checkout-abc' });
    expect(again.body.duplicate).toBe(true);
    expect(await Order.countDocuments({})).toBe(1);
    expect((await User.findById(sv._id)).walletBalance).toBe(170000);
  });
  test('SLOT-02 Quầy đóng cửa/tạm nghỉ → không đặt được', async () => {
    const { sv, dish, slot } = await setup({ vendor: { isPaused: true } });
    await fillCart(sv, [[dish, 1]]);
    const res = await placeOrder(sv, dish, slot);
    expect(res.statusCode).toBe(400);
  });
  test('ORDER-03 Khung giờ đã đủ sức chứa → không nhận thêm đơn', async () => {
    const { sv, dish, slot } = await setup({ slot: { maxCapacity: 1 } });
    const sv2 = await makeUser('student', { walletBalance: 200000 });
    await fillCart(sv, [[dish, 1]]);
    await placeOrder(sv, dish, slot);
    await fillCart(sv2, [[dish, 1]]);
    const res = await placeOrder(sv2, dish, slot);
    expect(res.statusCode).toBe(400);
  });
  test('ORDER-14 Sinh viên chỉ thấy đơn của chính mình', async () => {
    const { sv, dish, slot } = await setup();
    const other = await makeUser('student');
    await fillCart(sv, [[dish, 1]]);
    await placeOrder(sv, dish, slot);
    expect((await call(orders.getMyOrders, { user: sv })).body).toHaveLength(1);
    expect((await call(orders.getMyOrders, { user: other })).body).toHaveLength(0);
  });
});

describe('Quầy duyệt / từ chối đơn (UC-39 / UC-40)', () => {
  test('VEND-01 Quầy thấy đơn mới trong mục "Chờ duyệt"', async () => {
    const ctx = await setup();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const res = await call(approval.getVendorOrders, { user: ctx.owner, query: { status: 'awaiting' } });
    const list = Array.isArray(res.body) ? res.body : res.body.orders;
    expect(list).toHaveLength(1);
  });
  test('VEND-13 Duyệt đơn → chuyển "Đang làm"', async () => {
    const order = await approvedOrder(await setup());
    expect(order.approvalStatus).toBe('APPROVED');
    expect(order.status).toBe('Processing');
  });
  test('VEND-14 Từ chối phải có lý do; từ chối → hoàn 100% về ví sinh viên', async () => {
    const ctx = await setup();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const id = String(r.body.order._id);
    expect((await call(approval.rejectOrder, { user: ctx.owner, params: { id }, body: { reason: '' } })).statusCode).toBe(400);
    const res = await call(approval.rejectOrder, { user: ctx.owner, params: { id }, body: { reason: 'Hết nguyên liệu' } });
    expect(res.statusCode).toBe(200);
    expect((await MenuItem.findById(ctx.dish._id)).countInStock).toBe(ctx.dish.countInStock);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(200000);
  });
  test('VEND-09 Quầy khác không duyệt / sửa được đơn của quầy này', async () => {
    const ctx = await setup();
    const { owner: otherOwner } = await makeVendor();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const res = await call(approval.approveOrder, { user: otherOwner, params: { id: String(r.body.order._id) } });
    expect([403, 404]).toContain(res.statusCode);
    expect((await Order.findById(r.body.order._id)).approvalStatus).toBe('PENDING');
  });
  test('VEND-15 Duyệt lại đơn đã duyệt → báo đã xử lý (409)', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const res = await call(approval.approveOrder, { user: ctx.owner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(409);
  });
});

describe('Cập nhật trạng thái & nhận món (UC-22 / UC-41)', () => {
  test('VEND-02 Đang làm → Sẵn sàng', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const res = await call(orders.updateOrderStatus, { user: ctx.owner, params: { id: String(order._id) }, body: { status: 'Ready' } });
    expect(res.statusCode).toBe(200);
    expect((await Order.findById(order._id)).status).toBe('Ready');
  });
  test('VEND-12 Không cho chuyển trạng thái sai luồng (Đang làm → Chờ duyệt)', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const res = await call(orders.updateOrderStatus, { user: ctx.owner, params: { id: String(order._id) }, body: { status: 'Pending' } });
    expect(res.statusCode).toBe(400);
  });
  test('PICK-02 Nhập đúng OTP → popup → quầy xác nhận giao → hoàn thành đơn, không trừ kho lần hai & cộng số đã bán', async () => {
    const ctx = await setup();
    const order = await readyOrder(ctx);
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { otpCode: order.otpCode } });
    expect(res.statusCode).toBe(200);
    expect(res.body.needConfirm).toBe(true);
    expect(res.body.order.user.name).toBe(ctx.sv.name);
    expect((await Order.findById(order._id)).status).toBe('Ready');
    const attempts = await Promise.all([confirmPickup(ctx, { otpCode: order.otpCode }), confirmPickup(ctx, { otpCode: order.otpCode })]);
    expect(attempts.map(r => r.statusCode)).toEqual([200, 200]);
    expect(attempts.filter(r => r.body.alreadyCompleted === false)).toHaveLength(1);
    expect((await Order.findById(order._id)).status).toBe('Completed');
    const dish = await MenuItem.findById(ctx.dish._id);
    expect([dish.countInStock, dish.totalSold]).toEqual([19, 1]);
    expect(await doneMails(order)).toHaveLength(1);
  });
  test('PICK-08 Quét mã QR (mã đơn) → quầy xác nhận → hoàn thành đơn + email cho sinh viên', async () => {
    const ctx = await setup();
    const order = await readyOrder(ctx);
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: `SLOTHUB:${order._id}` } });
    expect([res.statusCode, res.body.needConfirm, res.body.method]).toEqual([200, true, 'QR']);
    const done = await confirmPickup(ctx, { qrData: `SLOTHUB:${order._id}` });
    expect([done.statusCode, done.body.order.status]).toEqual([200, 'Completed']);
    expect([done.body.emailQueued, done.body.message]).toEqual([true, 'Đã giao món thành công.']);
    const [mail] = await doneMails(order);
    expect(mail.email).toBe(ctx.sv.email);
    const log = await emailLog('EMAIL_SENT', order);
    expect(log.metadata).toMatchObject({ kind: 'PICKUP_COMPLETED', attempts: 1 });
    expect(mail.subject).toContain('Đã giao món thành công');
    expect(mail.html).toContain(ctx.vendor.name);
    expect(mail.html).toContain(ctx.dish.name);
  });
  test('PICK-03 Nhập sai OTP → không nhận được món', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const wrong = order.otpCode === '1111' ? '2222' : '1111';
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { otpCode: wrong } });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await Order.findById(order._id)).status).toBe('Processing');
  });
  test('PICK-04 Quét lại mã đã dùng → không hoàn thành lần 2, không trừ kho lần 2', async () => {
    const ctx = await setup();
    const order = await readyOrder(ctx);
    await confirmPickup(ctx, { otpCode: order.otpCode });
    const again = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id) } });
    expect(again.body.alreadyCompleted).toBe(true);
    expect((await MenuItem.findById(ctx.dish._id)).countInStock).toBe(19);
  });
  test('PICK-05 Quầy khác quét mã của đơn này → bị từ chối', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const { owner: otherOwner } = await makeVendor();
    const res = await call(orders.verifyVendorPickup, { user: otherOwner, body: { qrData: String(order._id) } });
    expect(res.statusCode).toBe(403);
  });
  test('PICK-09 Đơn chưa được duyệt → không giao món', async () => {
    const ctx = await setup();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(r.body.order._id) } });
    expect(res.statusCode).toBe(400);
  });
  test('VEND-03b Mã đã quá hạn → không nhận món', async () => {
    const ctx = await setup();
    const order = await readyOrder(ctx);
    await Order.updateOne({ _id: order._id }, { pickupCodeExpiresAt: new Date(Date.now() - 60 * 1000) });
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id) } });
    expect(res.statusCode).toBe(400);
    expect(res.body.expired).toBe(true);
  });
});

describe('Sinh viên huỷ đơn theo chính sách hoàn tiền', () => {
  test('ORDER-09 Huỷ đơn đặt cho ngày mai (≥ 4 giờ trước) → hoàn 100%, trạng thái Đã huỷ', async () => {
    const ctx = await setup();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const res = await call(orders.cancelMyOrder, { user: ctx.sv, params: { id: String(r.body.order._id) }, body: { reason: 'Đổi ý' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.refundPercent).toBe(100);
    expect((await Order.findById(r.body.order._id)).status).toBe('Cancelled');
    expect((await MenuItem.findById(ctx.dish._id)).countInStock).toBe(ctx.dish.countInStock);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(200000);
  });
  test('ORDER-15 Không huỷ được đơn của người khác', async () => {
    const ctx = await setup();
    const other = await makeUser('student');
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const r = await placeOrder(ctx.sv, ctx.dish, ctx.slot);
    const res = await call(orders.cancelMyOrder, { user: other, params: { id: String(r.body.order._id) } });
    expect(res.statusCode).toBe(403);
  });
  test('ORDER-16 Đơn đã hoàn thành → không huỷ được', async () => {
    const ctx = await setup();
    const order = await readyOrder(ctx);
    await confirmPickup(ctx, { otpCode: order.otpCode });
    const res = await call(orders.cancelMyOrder, { user: ctx.sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(400);
  });
});

describe('Stock reservations', () => {
  test('two students competing for the last serving: only one order and debit', async () => {
    const { sv, dish, slot } = await setup({ item: { countInStock: 1 } });
    const other = await makeUser('student', { walletBalance: 200000 });
    const buyers = [sv, other];
    await Promise.all(buyers.map(user => fillCart(user, [[dish, 1]])));
    const results = await Promise.all(buyers.map(user => placeOrder(user, dish, slot)));
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 400]);
    expect(await Order.countDocuments()).toBe(1);
    for (const [i, user] of buyers.entries()) {
      expect((await User.findById(user._id)).walletBalance).toBe(results[i].statusCode === 201 ? 170000 : 200000);
    }
    const item = await MenuItem.findById(dish._id);
    expect([item.countInStock, item.totalSold]).toEqual([0, 0]);
  });

  test('failed order save restores wallet and inventory', async () => {
    const { sv, dish, slot } = await setup({ item: { countInStock: 1 } });
    await fillCart(sv, [[dish, 1]]);
    const save = jest.spyOn(Order.prototype, 'save').mockRejectedValueOnce(new Error('save failure'));
    try {
      expect((await placeOrder(sv, dish, slot)).statusCode).toBe(500);
    } finally { save.mockRestore(); }
    expect((await MenuItem.findById(dish._id)).countInStock).toBe(1);
    expect((await User.findById(sv._id)).walletBalance).toBe(200000);
  });

  test('stock contention on a later item rolls back prior holds', async () => {
    const { sv, vendor, dish, slot } = await setup();
    const last = await makeItem(vendor, { countInStock: 1 });
    await fillCart(sv, [[dish, 1], [last, 1]]);
    // reserveStock giữ hàng bằng findOneAndUpdate (để biết số còn lại → báo sắp hết / hết món)
    const reserve = MenuItem.findOneAndUpdate.bind(MenuItem);
    const spy = jest.spyOn(MenuItem, 'findOneAndUpdate').mockImplementation((filter, change, opts) => {
      if (change?.$push && String(filter._id) === String(last._id)) {
        return MenuItem.updateOne({ _id: last._id }, { $set: { countInStock: 0 } }).then(() => reserve(filter, change, opts));
      }
      return reserve(filter, change, opts);
    });
    try {
      const r = await placeOrder(sv, dish, slot, { selectedMenuItemIds: [String(dish._id), String(last._id)] });
      expect(r.statusCode).toBe(400);
      expect((await MenuItem.findById(dish._id)).countInStock).toBe(dish.countInStock);
      expect((await User.findById(sv._id)).walletBalance).toBe(200000);
      expect(await Order.countDocuments()).toBe(0);
    } finally { spy.mockRestore(); }
  });

  test('expired unpaid checkout releases stock only once', async () => {
    const { expireUnpaid } = require('../../utils/orderStock');
    const { sv, dish, slot } = await setup({ item: { countInStock: 1 } });
    await fillCart(sv, [[dish, 1]]);
    const r = await placeOrder(sv, dish, slot, { paymentMethod: 'payos' });
    expect(r.statusCode).toBe(201);
    expect((await MenuItem.findById(dish._id)).countInStock).toBe(0);
    await Order.updateOne({ _id: r.body.order._id }, { pickupSlotEndAt: new Date(0) });
    await Order.updateOne({ _id: r.body.order._id }, { orderCode: 123456 });
    await expireUnpaid(async () => ({ status: 'PAID' }));
    expect((await MenuItem.findById(dish._id)).countInStock).toBe(0);
    const cancelled = async () => ({ status: 'CANCELLED', amountPaid: 0 });
    await Promise.all([expireUnpaid(cancelled), expireUnpaid(cancelled)]);
    expect((await MenuItem.findById(dish._id)).countInStock).toBe(1);
    expect((await Order.findById(r.body.order._id)).paymentStatus).toBe('Failed');
  });
});

const sendEmail = require('../../utils/sendEmail');

const confirmPickup = (ctx, body) => call(orders.verifyVendorPickup, { user: ctx.owner, body: { ...body, confirm: true } });
/** Email "đã giao món" gửi nền sau khi trả kết quả cho quầy → chờ tối đa ~1s */
// Email "Đã giao món" gửi nền → chờ AuditLog ghi kết quả gửi
const emailLog = async (action, order) => {
  for (let i = 0; i < 100; i += 1) {
    const log = await AuditLog.findOne({ action, entityId: order._id, 'metadata.kind': 'PICKUP_COMPLETED' });
    if (log) return log;
    await new Promise(r => setTimeout(r, 20));
  }
  return null;
};

const doneMails = async (order, wait = true) => {
  const find = () => sendEmail.mock.calls.map(([m]) => m)
    .filter(m => m.subject?.includes('Đã giao món thành công') && m.subject.includes(String(order._id).slice(-6).toUpperCase()));
  for (let i = 0; wait && i < 50 && !find().length; i += 1) await new Promise(r => setTimeout(r, 20));
  return find();
};

test('PICK-13 Đơn mới "Đang làm" (quầy chưa bấm Sẵn sàng) → quét không giao được món', async () => {
  const ctx = await setup();
  const order = await approvedOrder(ctx);
  const id = String(order._id);
  for (const body of [{ qrData: id }, { otpCode: order.otpCode }, { qrData: id, confirm: true }]) {
    const res = await call(orders.verifyVendorPickup, { user: ctx.owner, body });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/chưa sẵn sàng/i);
  }
  expect((await Order.findById(id)).status).toBe('Processing');
  expect((await MenuItem.findById(ctx.dish._id)).totalSold).toBe(0);
});

test('PICK-14 Duyệt đơn chưa có mã; bấm Sẵn sàng mới hiện OTP + gửi email mã nhận món', async () => {
  const ctx = await setup();
  sendEmail.mockClear();
  const order = await approvedOrder(ctx);
  const code = String(order._id).slice(-6).toUpperCase();
  const codeMails = () => sendEmail.mock.calls.map(([m]) => m).filter(m => /mã nhận món/i.test(m.subject || '') && m.subject.includes(code));
  await new Promise(r => setTimeout(r, 100));
  expect(codeMails()).toHaveLength(0);
  let mine = await call(orders.getMyOrders, { user: ctx.sv });
  expect(mine.body.find(o => String(o._id) === String(order._id)).otpCode).toBeUndefined();

  await call(orders.updateOrderStatus, { user: ctx.owner, params: { id: String(order._id) }, body: { status: 'Ready' } });
  for (let i = 0; i < 50 && !codeMails().length; i += 1) await new Promise(r => setTimeout(r, 20));
  const [mail] = codeMails();
  expect(mail.email).toBe(ctx.sv.email);
  expect(mail.subject).toContain('đã sẵn sàng');
  expect(mail.html).toContain(order.otpCode);
  for (let i = 0; i < 50 && !(await AuditLog.exists({ action: 'EMAIL_SENT', entityId: order._id })); i += 1) await new Promise(r => setTimeout(r, 20));
  expect((await AuditLog.findOne({ action: 'EMAIL_SENT', entityId: order._id })).metadata.kind).toBe('PICKUP_CODE_READY');
  mine = await call(orders.getMyOrders, { user: ctx.sv });
  expect(mine.body.find(o => String(o._id) === String(order._id)).otpCode).toBe(order.otpCode);
});

test('PICK-10 Quét mã chỉ mở popup: chưa giao món, chưa gửi email; giao thủ công không qua quét bị chặn', async () => {
  const ctx = await setup();
  const order = await readyOrder(ctx);
  const id = String(order._id);
  const manual = await call(orders.updateOrderStatus, { user: ctx.owner, params: { id }, body: { status: 'Completed' } });
  expect(manual.statusCode).toBe(409);
  const preview = await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: id } });
  expect(preview.body.needConfirm).toBe(true);
  expect((await Order.findById(id)).status).toBe('Ready');
  expect((await MenuItem.findById(ctx.dish._id)).totalSold).toBe(0);
  expect(await doneMails(order, false)).toHaveLength(0);
  const otherOwner = (await makeVendor()).owner;
  expect((await call(orders.verifyVendorPickup, { user: otherOwner, body: { qrData: id, confirm: true } })).statusCode).toBe(403);
  expect((await Order.findById(id)).status).toBe('Ready');
});

test('PICK-11 Đơn bị huỷ trong lúc popup đang mở → bấm xác nhận không giao được', async () => {
  const ctx = await setup();
  const order = await readyOrder(ctx);
  const id = String(order._id);
  await call(orders.verifyVendorPickup, { user: ctx.owner, body: { qrData: id } });
  await Order.updateOne({ _id: id }, { status: 'Cancelled' });
  const res = await confirmPickup(ctx, { qrData: id });
  expect(res.statusCode).toBe(400);
  expect((await Order.findById(id)).status).toBe('Cancelled');
  expect(await doneMails(order, false)).toHaveLength(0);
});

test('PICK-12 Gửi email lỗi vẫn giao món thành công ngay, ghi lý do vào AuditLog', async () => {
  const ctx = await setup();
  const order = await readyOrder(ctx);
  const id = String(order._id);
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  sendEmail.mockImplementation(async (m) => { if (/Đã giao món/.test(m.subject)) throw new Error('Brevo trả lỗi 401: Key not found'); });
  const res = await confirmPickup(ctx, { qrData: id });
  expect([res.statusCode, res.body.alreadyCompleted, res.body.message]).toEqual([200, false, 'Đã giao món thành công.']);
  expect((await Order.findById(id)).status).toBe('Completed');
  const log = await emailLog('EMAIL_FAILED', order);
  sendEmail.mockImplementation(async () => ({}));
  spy.mockRestore();
  expect(log.metadata).toMatchObject({ kind: 'PICKUP_COMPLETED', attempts: 1, error: 'Brevo trả lỗi 401: Key not found' }); // sai khoá → không thử lại
  expect(log.metadata.to).toMatch(/^.{2}\*\*\*@/);
});

test('PICK-16 Gửi email bị treo (Brevo/SMTP không phản hồi) → quầy nhận "đã giao" ngay, không chờ email', async () => {
  const ctx = await setup();
  const order = await readyOrder(ctx);
  process.env.EMAIL_SEND_TIMEOUT_MS = '600';
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  sendEmail.mockImplementation((m) => (/Đã giao món/.test(m.subject) ? new Promise(() => {}) : Promise.resolve({})));
  const started = Date.now();
  const res = await confirmPickup(ctx, { qrData: String(order._id) });
  expect(Date.now() - started).toBeLessThan(500); // không chờ hết 600ms của email
  expect([res.statusCode, res.body.emailQueued, res.body.message]).toEqual([200, true, 'Đã giao món thành công.']);
  expect((await Order.findById(order._id)).status).toBe('Completed');
  expect(await AuditLog.exists({ entityId: order._id, 'metadata.kind': 'PICKUP_COMPLETED' })).toBeNull(); // email vẫn đang gửi
  const log = await emailLog('EMAIL_FAILED', order);
  sendEmail.mockImplementation(async () => ({}));
  delete process.env.EMAIL_SEND_TIMEOUT_MS;
  spy.mockRestore();
  expect(log.metadata).toMatchObject({ attempts: 1, error: expect.stringContaining('không xong') });
});

test('PICK-15 Lỗi gửi lần 1 → tự thử lại, sinh viên vẫn nhận email', async () => {
  const ctx = await setup();
  const order = await readyOrder(ctx);
  let failed = false;
  sendEmail.mockImplementation(async (m) => { if (/Đã giao món/.test(m.subject) && !failed) { failed = true; throw new Error('Brevo trả lỗi 502'); } });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const res = await confirmPickup(ctx, { qrData: String(order._id) });
  expect(res.body.emailQueued).toBe(true);
  const log = await emailLog('EMAIL_SENT', order);
  sendEmail.mockImplementation(async () => ({}));
  spy.mockRestore();
  expect(log.metadata.attempts).toBe(2);
});

test.each(['wallet', 'payos'])('Checkout concurrent retry %s', async paymentMethod => {
  const { sv, dish, slot } = await setup();
  await fillCart(sv, [[dish, 1]]);
  const line = (await Cart.findOne({ user: sv._id })).items[0];
  const send = () => placeOrder(sv, dish, slot, { paymentMethod, idempotencyKey: 'cart:' + line._id + '.1' });
  const results = await Promise.all([send(), send(), send()]);
  expect(results.map(r => r.statusCode)).toEqual(expect.arrayContaining([201]));
  expect(results.every(r => [200, 201, 409].includes(r.statusCode))).toBe(true);
  const retry = await send();
  expect(retry.body.duplicate).toBe(true);
  expect(await Order.countDocuments({ user: sv._id })).toBe(1);
  expect((await User.findById(sv._id)).walletBalance).toBe(paymentMethod === 'wallet' ? 170000 : 200000);
  expect((await MenuItem.findById(dish._id)).countInStock).toBe(dish.countInStock - 1);
});
