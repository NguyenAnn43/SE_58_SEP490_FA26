// Hết ngày nhận món (utils/orderDayEnd): đơn Sẵn sàng không đến lấy → huỷ, không hoàn;
// đơn Đang làm quầy quên → hoàn 100% + voucher. Trong ngày chỉ gắn cờ "Quá giờ nhận".
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const User = require('../../models/User');
const Order = require('../../models/Order');
const MenuItem = require('../../models/MenuItem');
const Notification = require('../../models/Notification');
const VendorVoucher = require('../../models/VendorVoucher');
const orders = require('../../controllers/orderController');
const approval = require('../../controllers/orderApprovalController');
const { runDayEnd, compensationAmount, LOOKBACK_DAYS } = require('../../utils/orderDayEnd');
const { isPickupOverdue, vnDayStart } = require('../../utils/pickupSchedule');
const { validateVoucherForOrder } = require('../../utils/forumHelpers');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, call } = require('../helpers/factory');

useTestDb();

const DAY = 24 * 60 * 60 * 1000;
const setup = async () => {
  const admin = await makeUser('admin');
  const sv = await makeUser('student', { walletBalance: 200000 });
  const { owner, vendor } = await makeVendor();
  const dish = await makeItem(vendor, { price: 30000, countInStock: 20 });
  const slot = await makeSlot();
  return { admin, sv, owner, vendor, dish, slot };
};
/** Đặt (nhận ngày mai) + quầy duyệt → Đang làm; ready=true thì quầy bấm Sẵn sàng giao */
const approvedOrder = async (ctx, { ready = false } = {}) => {
  await fillCart(ctx.sv, [[ctx.dish, 1]]);
  const r = await call(orders.createOrder, {
    user: ctx.sv,
    body: { paymentMethod: 'wallet', pickupSlot: String(ctx.slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(ctx.dish._id)] },
  });
  const id = String(r.body.order._id);
  await call(approval.approveOrder, { user: ctx.owner, params: { id } });
  if (ready) await call(orders.updateOrderStatus, { user: ctx.owner, params: { id }, body: { status: 'Ready' } });
  return Order.findById(id);
};
/** 01:00 sáng (giờ VN) ngày hôm sau ngày nhận món */
const nextDayOf = (order) => new Date(vnDayStart(order.pickupSlotEndAt).getTime() + DAY + 60 * 60 * 1000);
const wallet = async (u) => (await User.findById(u._id)).walletBalance;

describe('Hết ngày nhận món', () => {
  test('EXP-01 Sẵn sàng mà không đến lấy → sang hôm sau tự huỷ, KHÔNG hoàn tiền', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx, { ready: true });
    expect(order.status).toBe('Ready');
    const svBefore = await wallet(ctx.sv);
    const ownerBefore = await wallet(ctx.owner);

    const r = await runDayEnd({ now: nextDayOf(order) });
    expect(r).toEqual({ expired: 1, refunded: 0, unapproved: 0 });
    const after = await Order.findById(order._id);
    expect(after.status).toBe('Cancelled');
    expect(after.cancelledBy).toBe('system');
    expect(after.refundAmount).toBe(0);
    expect(after.paymentStatus).toBe('Paid');
    expect(await wallet(ctx.sv)).toBe(svBefore);
    expect(await wallet(ctx.owner)).toBe(ownerBefore); // quầy giữ doanh thu
    expect((await MenuItem.findById(ctx.dish._id)).totalSold).toBe(1); // món đã làm → tính đã bán
    expect(await Notification.countDocuments({ recipientId: ctx.sv._id, type: 'ORDER_EXPIRED' })).toBe(1);
    expect(await Notification.countDocuments({ recipientId: ctx.owner._id, type: 'ORDER_EXPIRED' })).toBe(1);
    expect(await VendorVoucher.countDocuments()).toBe(0);
  });

  test('EXP-02 Đã duyệt nhưng quầy quên làm → hoàn 100% + tặng voucher của quầy', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    expect(await wallet(ctx.sv)).toBe(170000);
    expect(await wallet(ctx.owner)).toBe(28500);

    const r = await runDayEnd({ now: nextDayOf(order) });
    expect(r).toEqual({ expired: 0, refunded: 1, unapproved: 0 });
    const after = await Order.findById(order._id);
    expect(after.status).toBe('Cancelled');
    expect(after.paymentStatus).toBe('Refunded');
    expect(after.refundStatus).toBe('SUCCESS');
    expect(after.refundPercent).toBe(100);
    expect(after.refundAmount).toBe(30000);
    expect(await wallet(ctx.sv)).toBe(200000);
    expect(await wallet(ctx.owner)).toBe(0);
    expect(await wallet(ctx.admin)).toBe(0);

    const voucher = await VendorVoucher.findOne({ compensationOrder: order._id });
    expect(voucher).toBeTruthy();
    expect(String(voucher.issuedTo)).toBe(String(ctx.sv._id));
    expect(String(voucher.vendor)).toBe(String(ctx.vendor._id));
    expect(voucher.discountAmount).toBe(6000);
    expect(after.compensationVoucherCode).toBe(voucher.code);
    const noti = await Notification.findOne({ recipientId: ctx.sv._id, type: 'REFUND_SUCCESS' });
    expect(noti.message).toContain(voucher.code);
    expect(await Notification.countDocuments({ recipientId: ctx.owner._id, type: 'ORDER_EXPIRED' })).toBe(1);

    // Voucher dùng được khi đặt món lần sau tại đúng quầy đó
    const check = await validateVoucherForOrder({ code: voucher.code, userId: ctx.sv._id, vendorId: ctx.vendor._id, orderTotal: 30000 });
    expect(check.discount).toBe(6000);
  });

  test('EXP-03 Trong ngày, quá khung giờ chỉ gắn cờ "Quá giờ nhận" — chưa huỷ, mã vẫn còn hạn', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx, { ready: true });
    const late = new Date(order.pickupSlotEndAt.getTime() + 60 * 1000);
    expect(isPickupOverdue(order, late)).toBe(true);
    expect(isPickupOverdue(order, new Date(order.pickupSlotEndAt.getTime() - 60 * 1000))).toBe(false);
    expect(await runDayEnd({ now: late })).toEqual({ expired: 0, refunded: 0, unapproved: 0 });
    expect((await Order.findById(order._id)).status).toBe('Ready');
    // Hạn mã = 23:59 của ngày nhận
    expect(order.pickupCodeExpiresAt.getTime()).toBe(vnDayStart(order.pickupSlotEndAt).getTime() + DAY - 1);
  });

  test('EXP-04 Chạy lại nhiều lần không hoàn / tặng voucher 2 lần', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const now = nextDayOf(order);
    await Promise.all([runDayEnd({ now }), runDayEnd({ now })]);
    await runDayEnd({ now });
    expect(await wallet(ctx.sv)).toBe(200000);
    expect(await VendorVoucher.countDocuments({ compensationOrder: order._id })).toBe(1);
  });

  test('EXP-05 Đơn quá cũ (ngoài khoảng xử lý) và đơn đã nhận / chờ duyệt không bị đụng', async () => {
    const ctx = await setup();
    const order = await approvedOrder(ctx);
    const old = new Date(nextDayOf(order).getTime() + (LOOKBACK_DAYS + 1) * DAY);
    expect(await runDayEnd({ now: old })).toEqual({ expired: 0, refunded: 0, unapproved: 0 });
    expect((await Order.findById(order._id)).status).toBe('Processing');

    await Order.updateOne({ _id: order._id }, { status: 'Completed' });
    expect(await runDayEnd({ now: nextDayOf(order) })).toEqual({ expired: 0, refunded: 0, unapproved: 0 });
  });

  test('EXP-07 Đã thanh toán nhưng quầy chưa duyệt tới hết ngày → hoàn 100%, không voucher', async () => {
    const ctx = await setup();
    await fillCart(ctx.sv, [[ctx.dish, 1]]);
    const placed = await call(orders.createOrder, {
      user: ctx.sv,
      body: { paymentMethod: 'wallet', pickupSlot: String(ctx.slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(ctx.dish._id)] },
    });
    const order = await Order.findById(placed.body.order._id);
    expect(order.status).toBe('Pending');
    expect(await wallet(ctx.sv)).toBe(170000);

    // Trong ngày: chưa đụng
    expect(await runDayEnd({ now: new Date(order.pickupSlotEndAt.getTime() + 60 * 1000) })).toEqual({ expired: 0, refunded: 0, unapproved: 0 });
    const r = await runDayEnd({ now: nextDayOf(order) });
    expect(r).toEqual({ expired: 0, refunded: 0, unapproved: 1 });
    const after = await Order.findById(order._id);
    expect(after.status).toBe('Cancelled');
    expect(after.cancelledBy).toBe('system');
    expect(after.paymentStatus).toBe('Refunded');
    expect(after.refundStatus).toBe('SUCCESS');
    expect(after.refundAmount).toBe(30000);
    expect(after.compensationVoucherCode).toBe('');
    expect(await wallet(ctx.sv)).toBe(200000);
    expect(await wallet(ctx.owner)).toBe(0);
    expect(await VendorVoucher.countDocuments()).toBe(0);
    expect(await Notification.countDocuments({ recipientId: ctx.sv._id, type: 'REFUND_SUCCESS' })).toBe(1);
    expect(await Notification.countDocuments({ recipientId: ctx.owner._id, type: 'ORDER_EXPIRED' })).toBe(1);
    // Quầy không duyệt được nữa
    const late = await call(approval.approveOrder, { user: ctx.owner, params: { id: String(order._id) } });
    expect(late.statusCode).toBe(409);
    // Chạy lại không hoàn thêm
    await runDayEnd({ now: nextDayOf(order) });
    expect(await wallet(ctx.sv)).toBe(200000);
  });

  test('EXP-08 Dọn đơn cũ (lookback dài, không voucher, không thông báo) vẫn hoàn đúng tiền', async () => {
    const ctx = await setup();
    const processing = await approvedOrder(ctx);
    const ready = await approvedOrder(ctx, { ready: true });
    const old = new Date(nextDayOf(processing).getTime() + 60 * DAY);
    expect(await runDayEnd({ now: old })).toEqual({ expired: 0, refunded: 0, unapproved: 0 });
    const r = await runDayEnd({ now: old, lookbackDays: 36500, voucher: false, notify: false });
    expect(r).toEqual({ expired: 1, refunded: 1, unapproved: 0 });
    const p = await Order.findById(processing._id);
    expect(p.paymentStatus).toBe('Refunded');
    expect(p.cancelReason).not.toContain('voucher');
    expect((await Order.findById(ready._id)).status).toBe('Cancelled');
    expect(await wallet(ctx.sv)).toBe(170000); // hoàn đơn Đang làm, đơn Sẵn sàng không hoàn
    expect(await VendorVoucher.countDocuments()).toBe(0);
    expect(await Notification.countDocuments({ type: { $in: ['ORDER_EXPIRED', 'REFUND_SUCCESS'] } })).toBe(0);
  });

  test('EXP-06 Voucher bồi thường: 20% đơn, tối thiểu 5.000đ, tối đa 20.000đ', () => {
    expect(compensationAmount(30000)).toBe(6000);
    expect(compensationAmount(12000)).toBe(5000);
    expect(compensationAmount(47000)).toBe(10000);
    expect(compensationAmount(500000)).toBe(20000);
  });
});
