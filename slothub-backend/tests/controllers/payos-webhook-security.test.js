// Webhook payOS (đơn hàng + nạp ví) và các lỗ hổng thông báo realtime / tạo thông báo
// (controllers/paymentController, notificationController, utils/vendorNotify, utils/adminNotify)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const { PayOS } = require('@payos/node');
const User = require('../../models/User');
const Order = require('../../models/Order');
const Transaction = require('../../models/Transaction');
const orders = require('../../controllers/orderController');
const payment = require('../../controllers/paymentController');
const { createNotification } = require('../../controllers/notificationController');
const { notifyVendorNewOrder } = require('../../utils/vendorNotify');
const { notifyAdmin } = require('../../utils/adminNotify');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, call, mockReq, mockRes } = require('../helpers/factory');

useTestDb();

const signer = new PayOS({
  clientId: process.env.PAYOS_CLIENT_ID,
  apiKey: process.env.PAYOS_API_KEY,
  checksumKey: process.env.PAYOS_CHECKSUM_KEY,
});

/** Body webhook đúng định dạng payOS v2, ký bằng checksum key của test */
const webhookBody = async (orderCode, amount, extra = {}) => {
  const data = {
    orderCode, amount, description: 'test', accountNumber: '123', reference: 'REF' + orderCode,
    transactionDateTime: '2026-12-23 15:00:00', currency: 'VND', paymentLinkId: 'pl' + orderCode,
    code: '00', desc: 'success', counterAccountBankId: '', counterAccountBankName: '',
    counterAccountName: '', counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '',
    ...extra,
  };
  const signature = await signer.crypto.createSignatureFromObj(data, process.env.PAYOS_CHECKSUM_KEY);
  return { code: '00', desc: 'success', success: true, data, signature };
};

/** Đơn payOS chờ thanh toán, đã có orderCode như sau khi tạo link */
const unpaidPayosOrder = async () => {
  await makeUser('admin');
  const sv = await makeUser('student');
  const { owner, vendor } = await makeVendor();
  const dish = await makeItem(vendor);
  const slot = await makeSlot();
  await fillCart(sv, [[dish, 1]]);
  const r = await call(orders.createOrder, {
    user: sv,
    body: { paymentMethod: 'payos', pickupSlot: String(slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(dish._id)] },
  });
  expect(r.statusCode).toBe(201);
  await Order.updateOne({ _id: r.body.order._id }, { orderCode: 654321 });
  return { sv, owner, vendor, order: await Order.findById(r.body.order._id) };
};

describe('Webhook payOS', () => {
  test('PAYOS-01 Webhook hợp lệ → đơn chuyển sang Đã thanh toán', async () => {
    const { order } = await unpaidPayosOrder();
    const r = await call(payment.payosWebhook, { body: await webhookBody(654321, order.totalPrice) });
    expect(r.statusCode).toBe(200);
    expect(r.body.success).toBe(true);
    expect((await Order.findById(order._id)).paymentStatus).toBe('Paid');
  });

  test('PAYOS-02 Webhook nạp ví → cộng tiền đúng 1 lần dù payOS gửi lại', async () => {
    const sv = await makeUser('student', { walletBalance: 10000 });
    await Transaction.create({ userId: sv._id, amount: 50000, type: 'DEPOSIT', paymentMethod: 'PAYOS', status: 'PENDING', orderCode: 777001 });
    const body = await webhookBody(777001, 50000);
    const first = await call(payment.payosWebhook, { body });
    const again = await call(payment.payosWebhook, { body });
    expect(first.statusCode).toBe(200);
    expect(first.body.topup).toBe('credited');
    expect(again.statusCode).toBe(200);
    expect((await User.findById(sv._id)).walletBalance).toBe(60000);
  });

  test('PAYOS-03 Sai chữ ký / thiếu dữ liệu → 400, không ném lỗi ra ngoài, không cộng tiền', async () => {
    const { order } = await unpaidPayosOrder();
    const forged = await webhookBody(654321, order.totalPrice);
    forged.signature = 'deadbeef';
    const bad = await call(payment.payosWebhook, { body: forged });
    const empty = await call(payment.payosWebhook, { body: {} });
    expect(bad.statusCode).toBe(400);
    expect(empty.statusCode).toBe(400);
    expect((await Order.findById(order._id)).paymentStatus).toBe('Unpaid');
  });

  test('PAYOS-04 Mã không thuộc đơn / giao dịch nào (dữ liệu thử của payOS) → vẫn trả 200', async () => {
    const r = await call(payment.payosWebhook, { body: await webhookBody(123, 3000) });
    expect(r.statusCode).toBe(200);
  });
});

/** io giả: ghi lại room nào nhận sự kiện nào */
const fakeIo = () => {
  const sent = [];
  const io = {
    emit: (event) => sent.push({ room: '*', event }),
    to: (room) => ({ emit: (event) => [].concat(room).forEach((r) => sent.push({ room: r, event })) }),
  };
  return { io, sent };
};

describe('Thông báo realtime chỉ gửi đúng người', () => {
  test('SEC-01 Đơn mới chỉ gửi vào room của chủ quầy, không phát cho mọi kết nối', async () => {
    const { owner, vendor } = await makeVendor();
    const sv = await makeUser('student');
    const order = await Order.create({ user: sv._id, vendor: vendor._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30', status: 'Pending', paymentStatus: 'Paid' });
    const { io, sent } = fakeIo();
    const req = { ...mockReq({ user: sv }), app: { get: () => io } };
    await notifyVendorNewOrder(req, order, sv);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((s) => s.room === 'user_' + owner._id)).toBe(true);
  });

  test('SEC-02 Thông báo admin chỉ gửi tới tài khoản admin', async () => {
    const admin = await makeUser('admin');
    const { io, sent } = fakeIo();
    await notifyAdmin({ app: { get: () => io } }, { title: 'Quầy mới', message: 'Chờ duyệt' });
    expect(sent).toEqual([{ room: 'user_' + admin._id, event: 'admin_notification' }]);
  });

  test('SEC-03 Sinh viên không tạo được thông báo gửi người khác; admin thì được', async () => {
    const sv = await makeUser('student');
    const other = await makeUser('student');
    const admin = await makeUser('admin');
    const body = { userId: String(other._id), title: 'Giả mạo', message: 'Bấm link này' };
    const denied = await call(createNotification, { user: sv, body });
    const ok = await call(createNotification, { user: admin, body });
    expect(denied.statusCode).toBe(403);
    expect(ok.statusCode).toBe(201);
  });
});
