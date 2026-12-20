// Unit test bổ sung theo tài liệu slothub_unit_test_info*.md — module PAY (SH-078..094, B của SH-082) + voucher SH-128.
// payOS được mock (không gọi mạng). Tên test = <UTCID> <mô tả>. Case (bổ sung) là case thêm ngoài bảng thiết kế.
const mockPayos = {
  paymentRequests: { create: jest.fn(), get: jest.fn() },
  webhooks: { verify: jest.fn() },
};
jest.mock('@payos/node', () => ({ PayOS: jest.fn().mockImplementation(() => mockPayos) }));

const mongoose = require('mongoose');
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const Order = require('../../models/Order');
const Transaction = require('../../models/Transaction');
const VendorVoucher = require('../../models/VendorVoucher');
const payment = require('../../controllers/paymentController');
const tx = require('../../controllers/transactionController');
const refund = require('../../controllers/refundController');
const topup = require('../../utils/walletTopup');
const settle = require('../../utils/settleOrderPayment');
const { validateVoucherForOrder } = require('../../utils/forumHelpers');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, tokenFor, call } = require('../helpers/factory');
const { httpCall, makeOrder, NO_TOKEN_MSG } = require('../helpers/http');

useTestDb();
beforeEach(() => {
  mockPayos.paymentRequests.create.mockReset().mockResolvedValue({ checkoutUrl: 'https://pay.payos.vn/web/test' });
  mockPayos.paymentRequests.get.mockReset();
  mockPayos.webhooks.verify.mockReset();
});
afterEach(() => jest.restoreAllMocks());

const BANK = { bankName: 'MB', accountNumber: '0123456789', accountName: 'NGUYEN VAN A' };
const base = async ({ order = {}, balance = 0 } = {}) => {
  const admin = await makeUser('admin');
  const sv = await makeUser('student', { walletBalance: balance });
  const { owner, vendor } = await makeVendor();
  const item = await makeItem(vendor, { price: 100000 });
  const o = await makeOrder({ user: sv, vendor, item, totalPrice: 100000, ...order });
  return { admin, sv, owner, vendor, item, order: o };
};
const deposit = (user, extra = {}) => Transaction.create({ userId: user._id, amount: 50000, type: 'DEPOSIT', paymentMethod: 'PAYOS', status: 'PENDING', orderCode: 123456789, ...extra });
const bal = async (u) => (await User.findById(u._id)).walletBalance;

describe('SH-078 paymentController.createPaymentLink', () => {
  test('SH-078-01 Đơn payOS chưa thanh toán → 200 trả paymentUrl và tổng tiền', async () => {
    const { sv, order } = await base({ order: { paymentMethod: 'payos', paymentStatus: 'Unpaid' } });
    const res = await call(payment.createPaymentLink, { user: sv, body: { orderId: String(order._id), origin: 'http://localhost:3000' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ paymentUrl: 'https://pay.payos.vn/web/test', orderCount: 1, totalAmount: 100000 });
  });
  test('SH-078-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/payment', require('../../routes/paymentRoutes'), { method: 'POST', path: '/create_payment_link', body: {} });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-078-03 Đơn không tồn tại → 404 "Không tìm thấy đơn hàng"', async () => {
    const sv = await makeUser('student');
    const res = await call(payment.createPaymentLink, { user: sv, body: { orderId: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn hàng');
  });
  test('SH-078-04 payOS lỗi khi tạo link → 500 "Lỗi tạo thanh toán"', async () => {
    const { sv, order } = await base({ order: { paymentMethod: 'payos' } });
    mockPayos.paymentRequests.create.mockRejectedValueOnce(new Error('payOS down'));
    const res = await call(payment.createPaymentLink, { user: sv, body: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi tạo thanh toán');
  });
  test('SH-078-05 (bổ sung) SV khác tạo link thanh toán cho đơn không phải của mình → mong đợi 403', async () => {
    const { order } = await base({ order: { paymentMethod: 'payos' } });
    const other = await makeUser('student');
    const res = await call(payment.createPaymentLink, { user: other, body: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(403);
  });
  test('SH-078-06 (bổ sung) Đơn đã thanh toán (Paid) → mong đợi 400, không tạo link mới', async () => {
    const { sv, order } = await base({ order: { paymentMethod: 'payos', paymentStatus: 'Paid' } });
    const res = await call(payment.createPaymentLink, { user: sv, body: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(400);
    expect(mockPayos.paymentRequests.create).not.toHaveBeenCalled();
  });
});

describe('SH-079 paymentController.createDepositLink', () => {
  const dep = async (amount, role = 'student') => {
    const u = await makeUser(role);
    const res = await call(payment.createDepositLink, { user: u, body: { amount, origin: 'http://localhost:3000' } });
    return { u, res };
  };
  test('SH-079-01 SV nạp 50.000đ → 200 trả link, tạo giao dịch DEPOSIT PENDING', async () => {
    const { u, res } = await dep(50000);
    expect(res.statusCode).toBe(200);
    expect(res.body.paymentUrl).toBe('https://pay.payos.vn/web/test');
    const t = await Transaction.findOne({ userId: u._id });
    expect([t.type, t.status, t.paymentMethod, t.amount]).toEqual(['DEPOSIT', 'PENDING', 'PAYOS', 50000]);
  });
  test('SH-079-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/payment', require('../../routes/paymentRoutes'), { method: 'POST', path: '/create_deposit_link', body: { amount: 50000 } });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-079-03 Chủ quầy nạp ví → 403 "Chỉ tài khoản sinh viên mới nạp ví."', async () => {
    const { res } = await dep(50000, 'vendor_owner');
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Chỉ tài khoản sinh viên mới nạp ví.');
  });
  test('SH-079-04 amount = "abc" → 400 "Số tiền nạp phải từ 10.000đ đến 10.000.000đ."', async () => {
    const { res } = await dep('abc');
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số tiền nạp phải từ 10.000đ đến 10.000.000đ.');
  });
  test('SH-079-05 payOS lỗi → 500, giao dịch chuyển FAILED', async () => {
    mockPayos.paymentRequests.create.mockRejectedValueOnce(new Error('payOS down'));
    const { u, res } = await dep(50000);
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Không tạo được link nạp tiền, vui lòng thử lại!');
    expect((await Transaction.findOne({ userId: u._id })).status).toBe('FAILED');
  });
  test('SH-079-06 amount = 9.999 → 400', async () => {
    const { res } = await dep(9999);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số tiền nạp phải từ 10.000đ đến 10.000.000đ.');
  });
  test('SH-079-07 amount = 10.000 (MIN_TOPUP) → 200', async () => {
    const { res } = await dep(10000);
    expect(res.statusCode).toBe(200);
  });
  test('SH-079-08 amount = 10.000.000 (MAX_TOPUP) → 200', async () => {
    const { res } = await dep(10000000);
    expect(res.statusCode).toBe(200);
  });
  test('SH-079-09 amount = 10.000.001 → 400', async () => {
    const { res } = await dep(10000001);
    expect(res.statusCode).toBe(400);
  });
});

describe('SH-080 paymentController.payosWebhook', () => {
  test('SH-080-01 Webhook code "00" cho đơn payOS → 200, đơn Paid + chờ duyệt, chia tiền 95/5', async () => {
    const { owner, admin, order } = await base({ order: { paymentMethod: 'payos', paymentStatus: 'Unpaid', orderCode: 555001 } });
    mockPayos.webhooks.verify.mockReturnValue({ code: '00', data: { orderCode: 555001, amount: 100000, reference: 'FT1' } });
    const res = await call(payment.payosWebhook, { body: { any: 'payload' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true });
    const o = await Order.findById(order._id);
    expect([o.paymentStatus, o.status, o.approvalStatus]).toEqual(['Paid', 'Pending', 'PENDING']);
    expect(await bal(owner)).toBe(95000);
    expect(await bal(admin)).toBe(5000);
  });
  test('SH-080-02 orderCode không phải đơn, cũng không phải nạp ví → 404 "Không tìm thấy đơn hàng"', async () => {
    mockPayos.webhooks.verify.mockReturnValue({ code: '00', data: { orderCode: 999999, amount: 1000 } });
    const res = await call(payment.payosWebhook, { body: {} });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn hàng');
  });
  test('SH-080-03 Webhook code khác "00" → 400 "Giao dịch bị lỗi hoặc hủy"', async () => {
    mockPayos.webhooks.verify.mockReturnValue({ code: '01', data: {} });
    const res = await call(payment.payosWebhook, { body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Giao dịch bị lỗi hoặc hủy');
  });
  test('SH-080-04 Sai chữ ký (verify ném lỗi) → 500', async () => {
    mockPayos.webhooks.verify.mockImplementation(() => { throw new Error('Invalid signature'); });
    const res = await call(payment.payosWebhook, { body: {} });
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Invalid signature' });
  });
  test('SH-080-05 (bổ sung) Webhook nạp ví → cộng ví, trả topup "credited"', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    mockPayos.webhooks.verify.mockReturnValue({ code: '00', data: { orderCode: 123456789, amount: 50000, reference: 'FT2' } });
    const res = await call(payment.payosWebhook, { body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.topup).toBe('credited');
    expect(await bal(sv)).toBe(50000);
  });
});

describe('SH-081 paymentController.verifyPaymentReturn', () => {
  const ret = (query, user) => call(payment.verifyPaymentReturn, { query, headers: user ? { authorization: `Bearer ${tokenFor(user)}` } : {} });
  test('SH-081-01 Nạp ví: payOS báo PAID → 200 "Nạp 50.000đ thành công!..." và ví +50.000', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PAID', amountPaid: 50000, transactions: [{ reference: 'FT3' }] });
    const res = await ret({ orderCode: '123456789' }, sv);
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Nạp 50.000đ thành công! Tiền đã vào ví SlotHub.');
    expect(res.body.newBalance).toBe(50000);
  });
  test('SH-081-02 Đơn payOS: payOS báo PAID → 200 "Giao dịch thành công!" và đơn Paid', async () => {
    const { order } = await base({ order: { paymentMethod: 'payos', orderCode: 555002 } });
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PAID', transactions: [{ reference: 'FT4' }] });
    const res = await ret({ orderCode: '555002' });
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Giao dịch thành công!');
    expect((await Order.findById(order._id)).paymentStatus).toBe('Paid');
  });
  test('SH-081-03 Khách huỷ nạp ví → 400, giao dịch FAILED', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    const res = await ret({ orderCode: '123456789', cancel: 'true' });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Bạn đã huỷ nạp tiền. Ví chưa bị trừ hay cộng tiền nào.');
    expect((await Transaction.findOne({ orderCode: 123456789 })).status).toBe('FAILED');
  });
  test('SH-081-04 Không gọi được payOS khi xác nhận nạp ví → 502', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    mockPayos.paymentRequests.get.mockRejectedValue(new Error('timeout'));
    const res = await ret({ orderCode: '123456789' });
    expect(res.statusCode).toBe(502);
    expect(res.body.message).toBe('Chưa xác thực được với payOS. Nếu bạn đã chuyển khoản, tiền sẽ tự vào ví trong ít phút.');
  });
  test('SH-081-05 payOS chưa ghi nhận thanh toán nạp ví → 400', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PENDING' });
    const res = await ret({ orderCode: '123456789' });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('payOS chưa ghi nhận thanh toán. Nếu bạn đã chuyển khoản, tiền sẽ tự vào ví trong ít phút.');
  });
  test('SH-081-06 Số tiền payOS khác số tiền nạp → 409, ví không đổi', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PAID', amountPaid: 10000 });
    const res = await ret({ orderCode: '123456789' });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe('Số tiền thanh toán không khớp, vui lòng liên hệ admin.');
    expect(await bal(sv)).toBe(0);
  });
  test('SH-081-07 Khách huỷ thanh toán đơn → 400, đơn Cancelled/Failed', async () => {
    const { order } = await base({ order: { paymentMethod: 'payos', orderCode: 555003 } });
    const res = await ret({ orderCode: '555003', cancel: 'true' });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Giao dịch đã bị hủy bởi người dùng.');
    const o = await Order.findById(order._id);
    expect([o.status, o.paymentStatus]).toEqual(['Cancelled', 'Failed']);
  });
  test('SH-081-08 payOS báo đơn chưa thanh toán → 400', async () => {
    await base({ order: { paymentMethod: 'payos', orderCode: 555004 } });
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PENDING' });
    const res = await ret({ orderCode: '555004' });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Đơn hàng chưa được thanh toán thành công trên PayOS.');
  });
  test('SH-081-09 Lỗi gọi payOS khi xác minh đơn → 500 "Không thể xác thực trạng thái thanh toán từ PayOS."', async () => {
    await base({ order: { paymentMethod: 'payos', orderCode: 555005 } });
    mockPayos.paymentRequests.get.mockRejectedValue(new Error('timeout'));
    const res = await ret({ orderCode: '555005' });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Không thể xác thực trạng thái thanh toán từ PayOS.');
  });
  test('SH-081-10 Lỗi DB → 500 "Lỗi xác minh thanh toán"', async () => {
    jest.spyOn(Transaction, 'findOne').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await ret({ orderCode: '1' });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi xác minh thanh toán');
  });
  test('SH-081-11 (bổ sung) orderCode không tồn tại (không phải đơn, không phải nạp ví) → mong đợi 404, không báo thành công', async () => {
    const res = await ret({ orderCode: '424242' });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).not.toBe('Giao dịch thành công!');
  });
});

describe('SH-082 transactionController.requestTransaction – boundary số tiền (rút tiền SV)', () => {
  const withdraw = async (amount, balance = 100000) => {
    const sv = await makeUser('student', { walletBalance: balance, bankAccount: BANK });
    const res = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount } });
    return { sv, res };
  };
  test('SH-082-12 amount = 0 → 400 "Số tiền không hợp lệ!"', async () => {
    const { res } = await withdraw(0);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số tiền không hợp lệ!');
  });
  test('SH-082-13 amount = 1 → 201', async () => {
    const { res, sv } = await withdraw(1);
    expect(res.statusCode).toBe(201);
    expect(await bal(sv)).toBe(99999);
  });
  test('SH-082-14 amount = walletBalance (100.000) → 201, ví còn 0', async () => {
    const { res, sv } = await withdraw(100000);
    expect(res.statusCode).toBe(201);
    expect(res.body.message).toMatch(/^Yêu cầu .* tiền đã được gửi\. Admin sẽ duyệt và chuyển khoản sớm nhất!$/);
    expect(await bal(sv)).toBe(0);
  });
  test('SH-082-15 amount = walletBalance + 1 → 400 "Số dư ví không đủ để rút!"', async () => {
    const { res, sv } = await withdraw(100001);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số dư ví không đủ để rút!');
    expect(await bal(sv)).toBe(100000);
  });
  test('SH-082-16 (bổ sung, A) amount = "abc" (không phải số) → mong đợi 400 "Số tiền không hợp lệ!"', async () => {
    const { res } = await withdraw('abc');
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Số tiền không hợp lệ!');
  });
});

describe('SH-087 transactionController.getVendorWalletSummary', () => {
  test('SH-087-01 Chủ quầy → 200 trả số dư, STK, quầy và giao dịch', async () => {
    const { owner, vendor } = await makeVendor({}, { walletBalance: 95000, bankAccount: BANK });
    const buyer = await makeUser('student');
    await Transaction.create({ userId: buyer._id, vendorId: vendor._id, amount: 100000, type: 'PAYMENT', status: 'SUCCESS' });
    const res = await call(tx.getVendorWalletSummary, { user: owner });
    expect(res.statusCode).toBe(200);
    expect(res.body.balance).toBe(95000);
    expect(res.body.transactions).toHaveLength(1);
    expect(String(res.body.vendor._id)).toBe(String(vendor._id));
  });
  test('SH-087-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/transactions', require('../../routes/transactionRoutes'), { path: '/vendor-wallet/me' });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-087-03 Sinh viên → 403 "Chỉ chủ quầy mới truy cập được!"', async () => {
    const sv = await makeUser('student');
    const res = await call(tx.getVendorWalletSummary, { user: sv });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Chỉ chủ quầy mới truy cập được!');
  });
  test('SH-087-04 Lỗi DB → 500 "Lỗi lấy ví quầy"', async () => {
    const { owner } = await makeVendor();
    jest.spyOn(Vendor, 'findOne').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(tx.getVendorWalletSummary, { user: owner });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy ví quầy');
  });
});

describe('SH-088 / SH-089 refundController', () => {
  test('SH-088-01 Admin hoàn đơn đã thanh toán → 200, ví SV +100.000, đơn Cancelled/Refunded', async () => {
    const { admin, sv, order } = await base({ order: { paymentStatus: 'Paid', status: 'Processing' } });
    const res = await call(refund.requestRefund, { user: admin, params: { orderId: String(order._id) }, body: { reason: 'Quầy đóng cửa' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ message: 'Hoàn tiền thành công vào ví nội bộ!', refundAmount: 100000 });
    expect(await bal(sv)).toBe(100000);
    const o = await Order.findById(order._id);
    expect([o.status, o.paymentStatus, o.refundStatus]).toEqual(['Cancelled', 'Refunded', 'SUCCESS']);
  });
  test('SH-088-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/refunds', require('../../routes/refundRoutes'), { method: 'POST', path: `/${new mongoose.Types.ObjectId()}` });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-088-03 Sinh viên gọi → 403 "Chỉ quản trị viên được hoàn tiền thủ công."', async () => {
    const { sv, order } = await base({ order: { paymentStatus: 'Paid' } });
    const res = await call(refund.requestRefund, { user: sv, params: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Chỉ quản trị viên được hoàn tiền thủ công.');
  });
  test('SH-088-04 Đơn chưa thanh toán → 409', async () => {
    const { admin, order } = await base({ order: { paymentStatus: 'Unpaid' } });
    const res = await call(refund.requestRefund, { user: admin, params: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe('Đơn không tồn tại, chưa thanh toán, đã hoàn thành hoặc đã được hoàn tiền.');
  });
  test('SH-088-05 Lỗi khi cộng ví (sau khi đã chiếm đơn) → 500, refundStatus FAILED', async () => {
    const { admin, order } = await base({ order: { paymentStatus: 'Paid' } });
    jest.spyOn(User, 'findById').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(refund.requestRefund, { user: admin, params: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Hoàn tiền lỗi — có thể thử lại qua /api/orders/:id/refund/retry');
    expect((await Order.findById(order._id)).refundStatus).toBe('FAILED');
  });
  test('SH-088-06 Lỗi DB khi chiếm đơn → 500 "Lỗi hoàn tiền"', async () => {
    const admin = await makeUser('admin');
    jest.spyOn(Order, 'findOneAndUpdate').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(refund.requestRefund, { user: admin, params: { orderId: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi hoàn tiền');
  });
  test('SH-089-01 Admin xem lịch sử → chỉ giao dịch REFUND', async () => {
    const admin = await makeUser('admin');
    await Transaction.create({ userId: admin._id, amount: 1000, type: 'REFUND', status: 'SUCCESS' });
    await Transaction.create({ userId: admin._id, amount: 2000, type: 'PAYMENT', status: 'SUCCESS' });
    const res = await call(refund.getRefundHistory, { user: admin });
    expect(res.statusCode).toBe(200);
    expect(res.body.map((t) => t.type)).toEqual(['REFUND']);
  });
  test('SH-089-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/refunds', require('../../routes/refundRoutes'), { path: '/history' });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-089-03 Sinh viên → 403 "Quyền hạn không đủ!"', async () => {
    const sv = await makeUser('student');
    const res = await call(refund.getRefundHistory, { user: sv });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Quyền hạn không đủ!');
  });
  test('SH-089-04 Lỗi DB → 500 "Lỗi lấy lịch sử"', async () => {
    const admin = await makeUser('admin');
    jest.spyOn(Transaction, 'find').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(refund.getRefundHistory, { user: admin });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy lịch sử');
  });
});

describe('SH-090..092 walletTopup', () => {
  test('SH-090-01 findPayosDeposit: tìm theo orderCode dạng chuỗi, bỏ qua giao dịch không phải PAYOS', async () => {
    const sv = await makeUser('student');
    await deposit(sv, { paymentMethod: 'VNPAY', orderCode: 111 });
    const t = await deposit(sv, { orderCode: 222 });
    expect(String((await topup.findPayosDeposit('222'))._id)).toBe(String(t._id));
    expect(await topup.findPayosDeposit('111')).toBeNull();
  });
  test('SH-091-01 creditPayosDeposit: cộng ví, giao dịch SUCCESS', async () => {
    const sv = await makeUser('student', { walletBalance: 5000 });
    await deposit(sv);
    const r = await topup.creditPayosDeposit(null, { orderCode: 123456789, paidAmount: 50000, reference: 'FT5' });
    expect(r.credited).toBe(true);
    expect(r.newBalance).toBe(55000);
    expect((await Transaction.findOne({ orderCode: 123456789 })).status).toBe('SUCCESS');
  });
  test('SH-091-02 Webhook gọi 2 lần cùng orderCode → chỉ cộng 1 lần', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    const [a, b] = await Promise.all([
      topup.creditPayosDeposit(null, { orderCode: 123456789, paidAmount: 50000 }),
      topup.creditPayosDeposit(null, { orderCode: 123456789, paidAmount: 50000 }),
    ]);
    expect([a.credited, b.credited].filter(Boolean)).toHaveLength(1);
    expect(await bal(sv)).toBe(50000);
  });
  test('SH-091-03 (bổ sung, A) orderCode không tồn tại → NOT_FOUND; sai số tiền → AMOUNT_MISMATCH', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    expect((await topup.creditPayosDeposit(null, { orderCode: 1 })).reason).toBe('NOT_FOUND');
    expect((await topup.creditPayosDeposit(null, { orderCode: 123456789, paidAmount: 49999 })).reason).toBe('AMOUNT_MISMATCH');
    expect(await bal(sv)).toBe(0);
  });
  test('SH-092-01 cancelPayosDeposit: PENDING → FAILED; giao dịch đã SUCCESS không bị đổi', async () => {
    const sv = await makeUser('student');
    await deposit(sv);
    await deposit(sv, { orderCode: 333, status: 'SUCCESS' });
    expect((await topup.cancelPayosDeposit('123456789')).status).toBe('FAILED');
    expect(await topup.cancelPayosDeposit('333')).toBeNull();
    expect((await Transaction.findOne({ orderCode: 333 })).status).toBe('SUCCESS');
  });
});

describe('SH-093 / SH-094 settleOrderPayment', () => {
  test('SH-093-01 Settle đơn ví → tạo giao dịch PAYMENT + PLATFORM_FEE', async () => {
    const { sv, vendor, order } = await base();
    await settle.settleOrderPayment({ orderId: order._id, studentUserId: sv._id, vendorDocId: vendor._id, totalAmount: 100000 });
    const types = (await Transaction.find({ orderId: order._id })).map((t) => t.type).sort();
    expect(types).toEqual(['PAYMENT', 'PLATFORM_FEE']);
  });
  test('SH-093-02 totalPrice = 100.000 → chủ quầy +95.000, admin +5.000', async () => {
    const { sv, owner, admin, vendor, order } = await base();
    await settle.settleOrderPayment({ orderId: order._id, studentUserId: sv._id, vendorDocId: vendor._id, totalAmount: 100000 });
    expect(await bal(owner)).toBe(95000);
    expect(await bal(admin)).toBe(5000);
  });
  test('SH-093-03 Gọi settle 2 lần cùng đơn → mong đợi chỉ cộng 1 lần (chủ quầy vẫn 95.000)', async () => {
    const { sv, owner, vendor, order } = await base();
    const args = { orderId: order._id, studentUserId: sv._id, vendorDocId: vendor._id, totalAmount: 100000 };
    await settle.settleOrderPayment(args);
    await settle.settleOrderPayment(args);
    expect(await bal(owner)).toBe(95000);
  });
  test('SH-093-04 (bổ sung) Đơn thanh toán qua payOS → giao dịch PAYMENT ghi phương thức PAYOS', async () => {
    const { sv, vendor, order } = await base();
    await settle.settleOrderPayment({ orderId: order._id, studentUserId: sv._id, vendorDocId: vendor._id, totalAmount: 100000, paymentMethod: 'payos' });
    expect((await Transaction.findOne({ orderId: order._id, type: 'PAYMENT' })).paymentMethod).toBe('PAYOS');
  });
  test('SH-094-01 reverseOrderPayment hoàn 100% → SV +100.000, chủ quầy −95.000, admin −5.000', async () => {
    const { sv, owner, admin, vendor, order } = await base();
    await settle.settleOrderPayment({ orderId: order._id, studentUserId: sv._id, vendorDocId: vendor._id, totalAmount: 100000 });
    const r = await settle.reverseOrderPayment(order);
    expect(r).toEqual({ refundAmount: 100000, refundVendor: 95000, refundPlatform: 5000 });
    expect([await bal(sv), await bal(owner), await bal(admin)]).toEqual([100000, 0, 0]);
  });
  test('SH-094-02 (bổ sung, B) Hoàn 50% → SV +50.000, chủ quầy −47.500, admin −2.500', async () => {
    const { order } = await base();
    expect(await settle.reverseOrderPayment(order, { refundAmount: 50000 })).toEqual({ refundAmount: 50000, refundVendor: 47500, refundPlatform: 2500 });
  });
  test('SH-094-03 (bổ sung, B) refundAmount = 0 → không hoàn; refundAmount > tổng → kẹp về tổng', async () => {
    const { order, sv } = await base();
    expect(await settle.reverseOrderPayment(order, { refundAmount: 0 })).toEqual({ refundAmount: 0 });
    expect(await bal(sv)).toBe(0);
    expect((await settle.reverseOrderPayment(order, { refundAmount: 999999 })).refundAmount).toBe(100000);
  });
});

describe('SH-128 forumHelpers.validateVoucherForOrder', () => {
  const mkVoucher = async (extra = {}) => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const v = await VendorVoucher.create({ vendor: vendor._id, code: `V${Date.now()}${Math.floor(Math.random() * 1000)}`, discountAmount: 20000, minOrder: 50000, issuedTo: sv._id, expiresAt: new Date(Date.now() + 86400000), ...extra });
    return { sv, vendor, v };
  };
  test('SH-128-01 Voucher hợp lệ, đơn 80.000 → giảm 20.000', async () => {
    const { sv, vendor, v } = await mkVoucher();
    const r = await validateVoucherForOrder({ code: v.code.toLowerCase(), userId: sv._id, vendorId: vendor._id, orderTotal: 80000 });
    expect(r.discount).toBe(20000);
  });
  test('SH-128-02 Mã không tồn tại / đã hết hạn → "Mã voucher không hợp lệ hoặc đã hết hạn."', async () => {
    const { sv, vendor, v } = await mkVoucher({ expiresAt: new Date(Date.now() - 1000) });
    expect(await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: vendor._id, orderTotal: 80000 })).toEqual({ error: 'Mã voucher không hợp lệ hoặc đã hết hạn.' });
  });
  test('SH-128-03 Voucher của quầy khác → "Voucher không áp dụng cho quầy này."', async () => {
    const { sv, v } = await mkVoucher();
    const { vendor: other } = await makeVendor();
    expect(await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: other._id, orderTotal: 80000 })).toEqual({ error: 'Voucher không áp dụng cho quầy này.' });
  });
  test('SH-128-04 Đơn dưới mức tối thiểu → lỗi "Đơn hàng tối thiểu..."', async () => {
    const { sv, vendor, v } = await mkVoucher();
    const r = await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: vendor._id, orderTotal: 10000 });
    expect(r.error).toBe('Đơn hàng tối thiểu để áp dụng voucher này là 50.000đ.');
  });
  test('SH-128-05 orderTotal = minOrder − 1 (49.999) → lỗi tối thiểu', async () => {
    const { sv, vendor, v } = await mkVoucher();
    expect((await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: vendor._id, orderTotal: 49999 })).error).toMatch(/^Đơn hàng tối thiểu/);
  });
  test('SH-128-06 orderTotal = minOrder (50.000) → hợp lệ', async () => {
    const { sv, vendor, v } = await mkVoucher();
    expect((await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: vendor._id, orderTotal: 50000 })).discount).toBe(20000);
  });
  test('SH-128-07 discountAmount > orderTotal → giảm tối đa bằng tổng đơn', async () => {
    const { sv, vendor, v } = await mkVoucher({ discountAmount: 30000, minOrder: 0 });
    expect((await validateVoucherForOrder({ code: v.code, userId: sv._id, vendorId: vendor._id, orderTotal: 25000 })).discount).toBe(25000);
  });
});
