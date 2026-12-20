// Unit test bổ sung theo tài liệu slothub_unit_test_info*.md — module ORDER (SH-056..077, B của SH-058/SH-062).
// Tên test = <UTCID> <mô tả>. Case đánh dấu (bổ sung) là case thêm ngoài bảng thiết kế.
const mongoose = require('mongoose');
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const Order = require('../../models/Order');
const SystemConfig = require('../../models/SystemConfig');
const orders = require('../../controllers/orderController');
const approval = require('../../controllers/orderApprovalController');
const pickupCode = require('../../utils/pickupCode');
const policy = require('../../utils/cancellationPolicy');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, tokenFor, call } = require('../helpers/factory');
const { httpCall, makeOrder, NO_TOKEN_MSG } = require('../helpers/http');

useTestDb();
afterEach(() => jest.restoreAllMocks());

const orderRoutes = () => require('../../routes/orderRoutes');
const MIN = 60 * 1000;
/** Giờ nhận cách hiện tại `minutes` phút (+30 giây đệm để floor() ra đúng số phút) */
const inMinutes = (minutes) => new Date(Date.now() + minutes * MIN + 30 * 1000);

const setup = async ({ order = {}, balance = 0 } = {}) => {
  await makeUser('admin');
  const sv = await makeUser('student', { walletBalance: balance });
  const { owner, vendor } = await makeVendor();
  const item = await makeItem(vendor, { price: 40000 });
  const o = await makeOrder({ user: sv, vendor, item, totalPrice: 40000, ...order });
  return { sv, owner, vendor, item, order: o };
};

describe('SH-056 orderController.getCancellationPolicyPublic', () => {
  test('SH-056-01 Chưa cấu hình → trả chính sách mặc định (60 phút, 3 bậc)', async () => {
    const sv = await makeUser('student');
    const res = await call(orders.getCancellationPolicyPublic, { user: sv });
    expect(res.statusCode).toBe(200);
    expect(res.body.noRefundWithinMinutes).toBe(60);
    expect(res.body.tiers.map((t) => [t.minMinutesBefore, t.refundPercent])).toEqual([[240, 100], [120, 75], [60, 50]]);
  });
  test('SH-056-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/orders', orderRoutes(), { path: '/cancellation-policy' });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-056-03 Lỗi DB → 500 "Lỗi tải chính sách hủy đơn"', async () => {
    const sv = await makeUser('student');
    jest.spyOn(SystemConfig, 'findOne').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(orders.getCancellationPolicyPublic, { user: sv });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi tải chính sách hủy đơn');
  });
});

describe('SH-057 orderController.previewCancelOrder', () => {
  test('SH-057-01 Đơn chưa thanh toán → hủy miễn phí, canCancel true', async () => {
    const { sv, order } = await setup({ order: { paymentStatus: 'Unpaid' } });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ unpaid: true, canCancel: true, refundAmount: 0 }));
  });
  test('SH-057-02 Đơn đã thanh toán, còn 5 giờ → hoàn 100%', async () => {
    const { sv, order } = await setup({ order: { paymentStatus: 'Paid', pickupSlotStartAt: inMinutes(300) } });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.refundPercent).toBe(100);
    expect(res.body.refundAmount).toBe(40000);
    expect(res.body.canCancel).toBe(true);
  });
  test('SH-057-03 Không gửi token → 401', async () => {
    const res = await httpCall('/api/orders', orderRoutes(), { path: `/${new mongoose.Types.ObjectId()}/cancel-preview` });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-057-04 Đơn không tồn tại → 404 "Không tìm thấy đơn hàng"', async () => {
    const sv = await makeUser('student');
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn hàng');
  });
  test('SH-057-05 Đơn của người khác → 403 "Không có quyền"', async () => {
    const { order } = await setup();
    const other = await makeUser('student');
    const res = await call(orders.previewCancelOrder, { user: other, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Không có quyền');
  });
  test('SH-057-06 Đơn đã hủy → 400 "Đơn đã được hủy"', async () => {
    const { sv, order } = await setup({ order: { status: 'Cancelled' } });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Đơn đã được hủy');
  });
  test('SH-057-07 Đơn đã hoàn thành → 400 "Đơn đã hoàn thành, không thể hủy"', async () => {
    const { sv, order } = await setup({ order: { status: 'Completed' } });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Đơn đã hoàn thành, không thể hủy');
  });
  test('SH-057-08 Đơn bị từ chối → 400 "Đơn không thể hủy ở trạng thái hiện tại"', async () => {
    const { sv, order } = await setup({ order: { status: 'Rejected' } });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Đơn không thể hủy ở trạng thái hiện tại');
  });
  test('SH-057-09 Lỗi DB → 500 "Lỗi xem trước hủy đơn"', async () => {
    const sv = await makeUser('student');
    jest.spyOn(Order, 'findById').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi xem trước hủy đơn');
  });
  test('SH-057-10 (bổ sung) id sai định dạng ("abc") → mong đợi 404 "Không tìm thấy đơn hàng"', async () => {
    const sv = await makeUser('student');
    const res = await call(orders.previewCancelOrder, { user: sv, params: { id: 'abc' } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn hàng');
  });
});

describe('SH-058 orderController.cancelMyOrder – boundary thời gian', () => {
  const cancelAt = async (minutes) => {
    const { sv, order } = await setup({ order: { paymentStatus: 'Paid', status: 'Processing', approvalStatus: 'APPROVED', pickupSlotStartAt: inMinutes(minutes) } });
    const res = await call(orders.cancelMyOrder, { user: sv, params: { id: String(order._id) }, body: { reason: 'test' } });
    return { res, sv };
  };
  test('SH-058-12 Còn 0 phút trước giờ nhận → hủy được, hoàn 0%', async () => {
    const { res } = await cancelAt(0);
    expect(res.statusCode).toBe(200);
    expect(res.body.refundPercent).toBe(0);
  });
  test('SH-058-13 Đã quá giờ nhận 1 phút → 400 không cho hủy', async () => {
    const { res } = await cancelAt(-1);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Đã qua giờ nhận món — không thể hủy hoặc không được hoàn tiền.');
  });
  test('SH-058-14a Còn 240 phút → hoàn 100% vào ví', async () => {
    const { res, sv } = await cancelAt(240);
    expect(res.statusCode).toBe(200);
    expect(res.body.refundPercent).toBe(100);
    expect((await User.findById(sv._id)).walletBalance).toBe(40000);
  });
  test('SH-058-14b Còn 239 phút → hoàn 75%', async () => {
    const { res } = await cancelAt(239);
    expect(res.body.refundPercent).toBe(75);
    expect(res.body.refundAmount).toBe(30000);
  });
  test('SH-058-15a Còn 60 phút → hoàn 50%', async () => {
    const { res } = await cancelAt(60);
    expect(res.body.refundPercent).toBe(50);
  });
  test('SH-058-15b Còn 59 phút → hoàn 0%', async () => {
    const { res } = await cancelAt(59);
    expect(res.statusCode).toBe(200);
    expect(res.body.refundPercent).toBe(0);
  });
});

describe('SH-060 orderApprovalController.getVendorOrderDetail', () => {
  test('SH-060-01 Chủ quầy xem đơn của quầy mình → 200 {order, history}', async () => {
    const { owner, order } = await setup();
    const res = await call(approval.getVendorOrderDetail, { user: owner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(String(res.body.order._id)).toBe(String(order._id));
    expect(Array.isArray(res.body.history)).toBe(true);
  });
  test('SH-060-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/orders', orderRoutes(), { path: `/vendor/${new mongoose.Types.ObjectId()}` });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-060-03 Tài khoản chưa có quầy → 404 "Bạn chưa có gian hàng!"', async () => {
    const { order } = await setup();
    const sv = await makeUser('student');
    const res = await call(approval.getVendorOrderDetail, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Bạn chưa có gian hàng!');
  });
  test('SH-060-04 Đơn của quầy khác → 404 "Không tìm thấy đơn của quầy bạn."', async () => {
    const { order } = await setup();
    const { owner: otherOwner } = await makeVendor();
    const res = await call(approval.getVendorOrderDetail, { user: otherOwner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn của quầy bạn.');
  });
  test('SH-060-05 Lỗi DB → 500 "Lỗi lấy chi tiết đơn"', async () => {
    const { owner } = await makeVendor();
    jest.spyOn(Vendor, 'findOne').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(approval.getVendorOrderDetail, { user: owner, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi lấy chi tiết đơn');
  });
});

describe('SH-062 orderApprovalController.rejectOrder – boundary lý do', () => {
  const rejectWith = async (reason) => {
    const { owner, order, sv } = await setup({ order: { paymentStatus: 'Paid', status: 'Pending', approvalStatus: 'PENDING', refundStatus: 'NOT_REQUIRED' } });
    const res = await call(approval.rejectOrder, { user: owner, params: { id: String(order._id) }, body: { reason } });
    return { res, sv, order };
  };
  test('SH-062-10 Lý do 2 ký tự → 400 (tối thiểu 3)', async () => {
    const { res } = await rejectWith('ab');
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Vui lòng nhập lý do từ chối (tối thiểu 3 ký tự).');
  });
  test('SH-062-11 Lý do 3 ký tự → 200, đơn Rejected, hoàn 100% vào ví', async () => {
    const { res, sv, order } = await rejectWith('abc');
    expect(res.statusCode).toBe(200);
    expect((await Order.findById(order._id)).status).toBe('Rejected');
    expect((await User.findById(sv._id)).walletBalance).toBe(40000);
  });
  test('SH-062-12 Lý do 300 ký tự → 200', async () => {
    const { res } = await rejectWith('x'.repeat(300));
    expect(res.statusCode).toBe(200);
  });
  test('SH-062-13 Lý do 301 ký tự → 400 "Lý do tối đa 300 ký tự."', async () => {
    const { res } = await rejectWith('x'.repeat(301));
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Lý do tối đa 300 ký tự.');
  });
});

describe('SH-063 orderApprovalController.retryOrderRefund', () => {
  const failedRefundOrder = () => setup({ order: { paymentStatus: 'Paid', status: 'Rejected', approvalStatus: 'REJECTED', refundStatus: 'FAILED', rejectReason: 'Hết món' } });
  test('SH-063-01 Hoàn tiền lỗi trước đó → thử lại thành công, ví SV +40.000', async () => {
    const { owner, order, sv } = await failedRefundOrder();
    const res = await call(approval.retryOrderRefund, { user: owner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Hoàn tiền thành công.');
    expect((await User.findById(sv._id)).walletBalance).toBe(40000);
    expect((await Order.findById(order._id)).refundStatus).toBe('SUCCESS');
  });
  test('SH-063-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/orders', orderRoutes(), { method: 'POST', path: `/${new mongoose.Types.ObjectId()}/refund/retry` });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-063-03 Đơn không tồn tại → 404 "Không tìm thấy đơn."', async () => {
    const admin = await makeUser('admin');
    const res = await call(approval.retryOrderRefund, { user: admin, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn.');
  });
  test('SH-063-04 Chủ quầy khác → 403 "Không có quyền với đơn này."', async () => {
    const { order } = await failedRefundOrder();
    const { owner: other } = await makeVendor();
    const res = await call(approval.retryOrderRefund, { user: other, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Không có quyền với đơn này.');
  });
  test('SH-063-05 refundStatus = SUCCESS → 409 "Không thể thử lại — trạng thái hoàn tiền: SUCCESS."', async () => {
    const { owner, order } = await setup({ order: { paymentStatus: 'Refunded', status: 'Rejected', refundStatus: 'SUCCESS' } });
    const res = await call(approval.retryOrderRefund, { user: owner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe('Không thể thử lại — trạng thái hoàn tiền: SUCCESS.');
  });
  test('SH-063-06 Lỗi DB → 500 "Lỗi thử lại hoàn tiền"', async () => {
    const admin = await makeUser('admin');
    jest.spyOn(Order, 'findById').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(approval.retryOrderRefund, { user: admin, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi thử lại hoàn tiền');
  });
});

describe('SH-064 orderApprovalController.getOrderRefundStatus', () => {
  test('SH-064-01 SV chủ đơn xem trạng thái hoàn tiền → 200, ẩn refundError', async () => {
    const { sv, order } = await setup({ order: { refundStatus: 'FAILED', refundError: 'timeout' } });
    const res = await call(approval.getOrderRefundStatus, { user: sv, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.refundStatus).toBe('FAILED');
    expect(res.body.refundError).toBeUndefined();
  });
  test('SH-064-02 Không gửi token → 401', async () => {
    const res = await httpCall('/api/orders', orderRoutes(), { path: `/${new mongoose.Types.ObjectId()}/refund` });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe(NO_TOKEN_MSG);
  });
  test('SH-064-03 Đơn không tồn tại → 404 "Không tìm thấy đơn."', async () => {
    const sv = await makeUser('student');
    const res = await call(approval.getOrderRefundStatus, { user: sv, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('Không tìm thấy đơn.');
  });
  test('SH-064-04 SV khác xem → 403 "Không có quyền xem đơn này."', async () => {
    const { order } = await setup();
    const other = await makeUser('student');
    const res = await call(approval.getOrderRefundStatus, { user: other, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('Không có quyền xem đơn này.');
  });
  test('SH-064-05 Lỗi DB → 500 "Lỗi tra cứu hoàn tiền"', async () => {
    const sv = await makeUser('student');
    jest.spyOn(Order, 'findById').mockImplementationOnce(() => { throw new Error('DB down'); });
    const res = await call(approval.getOrderRefundStatus, { user: sv, params: { id: String(new mongoose.Types.ObjectId()) } });
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toBe('Lỗi tra cứu hoàn tiền');
  });
  test('SH-064-06 (bổ sung) Chủ quầy của đơn xem được (thấy cả refundError)', async () => {
    const { owner, order } = await setup({ order: { refundStatus: 'FAILED', refundError: 'timeout' } });
    const res = await call(approval.getOrderRefundStatus, { user: owner, params: { id: String(order._id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.refundError).toBe('timeout');
  });
});

describe('SH-066 / SH-068 pickupCode', () => {
  test('SH-066-01 Đơn đã có pickupCodeExpiresAt → trả đúng giá trị đó', () => {
    const at = new Date('2026-12-11T05:00:00Z');
    expect(pickupCode.getPickupCodeExpiresAt({ pickupCodeExpiresAt: at }).getTime()).toBe(at.getTime());
  });
  test('SH-066-02 Đơn Paid có giờ kết thúc khung → hết khung + 30 phút', () => {
    const end = new Date('2026-12-11T04:30:00Z');
    const r = pickupCode.getPickupCodeExpiresAt({ paymentStatus: 'Paid', pickupSlotEndAt: end });
    expect(r.getTime()).toBe(end.getTime() + 30 * MIN);
  });
  test('SH-066-03 Đơn Paid không có giờ khung → createdAt + 2 giờ', () => {
    const created = new Date('2026-12-11T01:00:00Z');
    const r = pickupCode.getPickupCodeExpiresAt({ paymentStatus: 'Paid', createdAt: created });
    expect(r.getTime()).toBe(created.getTime() + 120 * MIN);
  });
  test('SH-066-04 Phát mã khi khung đã qua → hạn không sớm hơn 30 phút sau lúc phát', () => {
    const issuedAt = new Date('2026-12-11T06:00:00Z');
    const order = { paymentStatus: 'Paid', pickupSlotStartAt: new Date('2026-12-11T04:00:00Z'), pickupSlotEndAt: new Date('2026-12-11T04:30:00Z') };
    pickupCode.issuePickupCode(order, issuedAt);
    expect(order.pickupCodeExpiresAt.getTime()).toBe(issuedAt.getTime() + 30 * MIN);
    expect(order.otpCode).toMatch(/^\d{4}$/);
  });
  test('SH-066-05 (bổ sung) Đơn chưa thanh toán, chưa có mã → null', () => {
    expect(pickupCode.getPickupCodeExpiresAt({ paymentStatus: 'Unpaid', pickupSlotEndAt: new Date() })).toBeNull();
  });
  test('SH-068-01 pickupCodeExpiredMessage → đúng câu thông báo', () => {
    expect(pickupCode.pickupCodeExpiredMessage()).toBe('Mã nhận món đã hết hạn (quá 30 phút sau khung giờ nhận). Vui lòng liên hệ quầy.');
  });
});

describe('SH-069..077 cancellationPolicy', () => {
  test('SH-069-01 normalizePolicy: sắp bậc giảm dần, kẹp % về 0–100, bỏ bậc 0 phút', () => {
    const p = policy.normalizePolicy({ noRefundWithinMinutes: 30, tiers: [{ minMinutesBefore: 60, refundPercent: 40 }, { minMinutesBefore: 300, refundPercent: 150 }, { minMinutesBefore: 0, refundPercent: 10 }] });
    expect(p.noRefundWithinMinutes).toBe(30);
    expect(p.tiers).toEqual([{ minMinutesBefore: 300, refundPercent: 100 }, { minMinutesBefore: 60, refundPercent: 40 }]);
  });
  test('SH-069-02 (bổ sung, B) noRefundWithinMinutes = 0 (admin muốn luôn hoàn theo bậc) → giữ 0', () => {
    expect(policy.normalizePolicy({ noRefundWithinMinutes: 0, tiers: policy.DEFAULT_POLICY.tiers }).noRefundWithinMinutes).toBe(0);
  });
  test('SH-069-03 (bổ sung, B) tiers rỗng → dùng 3 bậc mặc định', () => {
    expect(policy.normalizePolicy({ tiers: [] }).tiers).toEqual(policy.DEFAULT_POLICY.tiers);
  });
  test('SH-070-01 getCancellationPolicy: chưa cấu hình → mặc định', async () => {
    expect(await policy.getCancellationPolicy()).toEqual(policy.normalizePolicy(null));
  });
  test('SH-071-01 saveCancellationPolicy: lưu bản đã chuẩn hoá, đọc lại đúng', async () => {
    const saved = await policy.saveCancellationPolicy({ noRefundWithinMinutes: 45, tiers: [{ minMinutesBefore: 180, refundPercent: 80 }] });
    expect(saved.tiers).toEqual([{ minMinutesBefore: 180, refundPercent: 80 }]);
    const doc = await SystemConfig.findOne({ key: 'cancellation_policy' }).lean();
    expect(doc.value.noRefundWithinMinutes).toBe(45);
    expect((await policy.getCancellationPolicy()).tiers).toEqual([{ minMinutesBefore: 180, refundPercent: 80 }]);
  });
  test('SH-072-01 computePickupStartAt dayOffset = 1 → ngày mai cùng giờ', () => {
    const ref = new Date(2026, 11, 11, 9, 0);
    const d = policy.computePickupStartAt('11:00', ref, 1);
    expect([d.getDate(), d.getHours()]).toEqual([12, 11]);
  });
  test('SH-072-02 (bổ sung, B) Giờ khung đã qua ≤ 12 giờ → vẫn tính hôm nay', () => {
    const d = policy.computePickupStartAt('11:00', new Date(2026, 11, 11, 22, 0), 0);
    expect(d.getDate()).toBe(11);
  });
  test('SH-072-03 (bổ sung, B) Giờ khung đã qua > 12 giờ → chuyển sang ngày mai', () => {
    const d = policy.computePickupStartAt('07:00', new Date(2026, 11, 11, 19, 30), 0);
    expect(d.getDate()).toBe(12);
  });
  test('SH-073-01 getPickupStartAt: có pickupSlotStartAt → dùng giá trị đó; không có → đọc giờ từ nhãn khung', () => {
    const at = new Date(2026, 11, 11, 11, 30);
    expect(policy.getPickupStartAt({ pickupSlotStartAt: at }).getTime()).toBe(at.getTime());
    const d = policy.getPickupStartAt({ pickupSlot: '13:00 - 13:30', createdAt: new Date(2026, 11, 11, 9, 0) });
    expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([11, 13, 0]);
  });
  test('SH-074-01 getMinutesUntilPickup: giờ nhận sau 90 phút → 90', () => {
    const now = new Date(2026, 11, 11, 9, 0);
    expect(policy.getMinutesUntilPickup({ pickupSlotStartAt: new Date(2026, 11, 11, 10, 30) }, now)).toBe(90);
  });
  test('SH-076-01 evaluateCancellation: còn 300 phút → hoàn 100%, canCancel true', async () => {
    const now = new Date(2026, 11, 11, 6, 0);
    const r = await policy.evaluateCancellation({ totalPrice: 40000, pickupSlotStartAt: new Date(2026, 11, 11, 11, 0) }, now);
    expect(r).toEqual(expect.objectContaining({ refundPercent: 100, refundAmount: 40000, forfeitAmount: 0, canCancel: true }));
  });
  test('SH-076-02 minutesUntilPickup = 0 → cho phép hủy (hoàn 0%)', async () => {
    const at = new Date(2026, 11, 11, 11, 0);
    const r = await policy.evaluateCancellation({ totalPrice: 40000, pickupSlotStartAt: at }, at);
    expect(r.canCancel).toBe(true);
    expect(r.refundPercent).toBe(0);
  });
  test('SH-076-03 minutesUntilPickup = -1 → không cho hủy', async () => {
    const r = await policy.evaluateCancellation({ totalPrice: 40000, pickupSlotStartAt: new Date(2026, 11, 11, 11, 0) }, new Date(2026, 11, 11, 11, 1));
    expect(r.canCancel).toBe(false);
    expect(r.message).toBe('Đã qua giờ nhận món — không thể hủy hoặc không được hoàn tiền.');
  });
  test('SH-077-01 formatPolicyForDisplay: nhãn hiển thị đúng chính sách mặc định', () => {
    const f = policy.formatPolicyForDisplay(null);
    expect(f.noRefundLabel).toBe('Dưới 60 phút trước giờ nhận món: không hoàn tiền');
    expect(f.tiers.map((t) => t.label)).toEqual(['Trước ≥ 4 giờ: hoàn 100%', 'Trước ≥ 120 phút: hoàn 75%', 'Trước ≥ 60 phút: hoàn 50%']);
  });
});
