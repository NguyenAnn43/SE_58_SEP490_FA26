// Ví SlotHub (nạp / rút / duyệt) và hồ sơ người dùng
// (controllers/transactionController, controllers/userController)
const User = require('../../models/User');
const Transaction = require('../../models/Transaction');
const Notification = require('../../models/Notification');
const tx = require('../../controllers/transactionController');
const userCtl = require('../../controllers/userController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, call } = require('../helpers/factory');

useTestDb();

const bank = { bankName: 'MB', accountNumber: '0123456789', accountName: 'NGUYEN VAN A' };

describe('Nạp tiền vào ví (UC-24)', () => {
  test('WAL-09 Sinh viên gửi yêu cầu nạp → giao dịch PENDING, ví chưa đổi', async () => {
    const sv = await makeUser('student');
    const res = await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 100000 } });
    expect(res.statusCode).toBe(201);
    expect(res.body.transaction.status).toBe('PENDING');
    expect((await User.findById(sv._id)).walletBalance).toBe(0);
  });
  test('WAL-05 Nạp 0đ hoặc số âm → bị từ chối', async () => {
    const sv = await makeUser('student');
    expect((await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 0 } })).statusCode).toBe(400);
    expect((await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: -5000 } })).statusCode).toBe(400);
  });
  test('WAL-10 Admin duyệt nạp → ví cộng đúng số tiền', async () => {
    const sv = await makeUser('student', { walletBalance: 50000 });
    const admin = await makeUser('admin');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 100000 } });
    const ok = await call(tx.updateTransactionStatus, { user: admin, params: { id: r.body.transaction._id }, body: { status: 'SUCCESS' } });
    expect(ok.statusCode).toBe(200);
    expect((await User.findById(sv._id)).walletBalance).toBe(150000);
  });
  test('WAL-11 Số tiền gửi dạng chuỗi ("100000") vẫn được cộng đúng', async () => {
    const sv = await makeUser('student', { walletBalance: 50000 });
    const admin = await makeUser('admin');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: '100000' } });
    await call(tx.updateTransactionStatus, { user: admin, params: { id: r.body.transaction._id }, body: { status: 'SUCCESS' } });
    expect((await User.findById(sv._id)).walletBalance).toBe(150000);
  });
  test('WAL-12 Một giao dịch chỉ duyệt được một lần (không cộng tiền 2 lần)', async () => {
    const sv = await makeUser('student');
    const admin = await makeUser('admin');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 100000 } });
    const id = r.body.transaction._id;
    await call(tx.updateTransactionStatus, { user: admin, params: { id }, body: { status: 'SUCCESS' } });
    const again = await call(tx.updateTransactionStatus, { user: admin, params: { id }, body: { status: 'SUCCESS' } });
    expect(again.statusCode).toBe(400);
    expect((await User.findById(sv._id)).walletBalance).toBe(100000);
  });
  test('WAL-13 Chỉ admin được duyệt giao dịch', async () => {
    const sv = await makeUser('student');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 100000 } });
    const res = await call(tx.updateTransactionStatus, { user: sv, params: { id: r.body.transaction._id }, body: { status: 'SUCCESS' } });
    expect(res.statusCode).toBe(403);
  });
  test('WAL-14 Chủ quầy không nạp tiền qua kênh của sinh viên', async () => {
    const { owner } = await makeVendor();
    const res = await call(tx.requestTransaction, { user: owner, body: { type: 'DEPOSIT', amount: 100000 } });
    expect(res.statusCode).toBe(400);
  });
});

describe('Rút tiền (UC-25)', () => {
  test('WAL-02 Rút nhiều hơn số dư → từ chối, ví không đổi', async () => {
    const sv = await makeUser('student', { walletBalance: 20000, bankAccount: bank });
    const res = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: 50000 } });
    expect(res.statusCode).toBe(400);
    expect((await User.findById(sv._id)).walletBalance).toBe(20000);
  });
  test('WAL-04 Rút số âm → từ chối', async () => {
    const sv = await makeUser('student', { walletBalance: 20000, bankAccount: bank });
    const res = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: -10000 } });
    expect(res.statusCode).toBe(400);
  });
  test('WAL-15 Chưa liên kết ngân hàng → không rút được', async () => {
    const sv = await makeUser('student', { walletBalance: 50000 });
    const res = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: 10000 } });
    expect(res.statusCode).toBe(400);
  });
  test('WAL-16 Rút hợp lệ → tạm giữ tiền; admin từ chối → hoàn lại ví', async () => {
    const sv = await makeUser('student', { walletBalance: 50000, bankAccount: bank });
    const admin = await makeUser('admin');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: 30000 } });
    expect(r.statusCode).toBe(201);
    expect((await User.findById(sv._id)).walletBalance).toBe(20000);
    await call(tx.updateTransactionStatus, { user: admin, params: { id: r.body.transaction._id }, body: { status: 'FAILED' } });
    expect((await User.findById(sv._id)).walletBalance).toBe(50000);
  });
  test('WAL-17 Duyệt rút tiền chỉ cần bấm xác nhận (không bắt nhập mã giao dịch / ghi chú)', async () => {
    const sv = await makeUser('student', { walletBalance: 50000, bankAccount: bank });
    const admin = await makeUser('admin');
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: 30000 } });
    const res = await call(tx.updateTransactionStatus, { user: admin, params: { id: r.body.transaction._id }, body: { status: 'SUCCESS' } });
    expect(res.statusCode).toBe(200);
    expect((await Transaction.findById(r.body.transaction._id)).status).toBe('SUCCESS');
    expect(await Notification.exists({ recipientId: sv._id, type: 'WITHDRAW_CONFIRMED' })).toBeTruthy();
    expect((await User.findById(sv._id)).walletBalance).toBe(20000);
  });
  test('WAL-18 Chủ quầy rút doanh thu → giao dịch loại PAYOUT', async () => {
    const { owner } = await makeVendor({}, { walletBalance: 80000, bankAccount: bank });
    const res = await call(tx.requestTransaction, { user: owner, body: { type: 'WITHDRAW', amount: 50000 } });
    expect(res.statusCode).toBe(201);
    expect(res.body.transaction.type).toBe('PAYOUT');
  });
  test('WAL-22 Admin duyệt lệnh rút của quầy → chủ quầy nhận thông báo đã chuyển khoản', async () => {
    const admin = await makeUser('admin');
    const { owner } = await makeVendor({}, { walletBalance: 80000, bankAccount: bank });
    const r = await call(tx.requestTransaction, { user: owner, body: { type: 'WITHDRAW', amount: 50000 } });
    const res = await call(tx.updateTransactionStatus, {
      user: admin, params: { id: r.body.transaction._id }, body: { status: 'SUCCESS', transferRef: 'FT123' },
    });
    expect(res.statusCode).toBe(200);
    const noti = await Notification.findOne({ recipientId: owner._id, type: 'PAYOUT_CONFIRMED' });
    expect(noti).not.toBeNull();
    expect(noti.message).toContain('FT123');
    expect((await User.findById(owner._id)).walletBalance).toBe(30000);
  });
  test('WAL-23 Admin từ chối lệnh rút của quầy → hoàn ví + chủ quầy nhận thông báo bị từ chối', async () => {
    const admin = await makeUser('admin');
    const { owner } = await makeVendor({}, { walletBalance: 80000, bankAccount: bank });
    const r = await call(tx.requestTransaction, { user: owner, body: { type: 'WITHDRAW', amount: 50000 } });
    const res = await call(tx.updateTransactionStatus, {
      user: admin, params: { id: r.body.transaction._id }, body: { status: 'FAILED' },
    });
    expect(res.statusCode).toBe(200);
    expect((await User.findById(owner._id)).walletBalance).toBe(80000);
    const noti = await Notification.findOne({ recipientId: owner._id, type: 'PAYOUT_REJECTED' });
    expect(noti).not.toBeNull();
    expect(noti.audience).toBe('vendor');
  });
  test('WAL-24 Admin từ chối lệnh rút của sinh viên → sinh viên nhận thông báo', async () => {
    const admin = await makeUser('admin');
    const sv = await makeUser('student', { walletBalance: 50000, bankAccount: bank });
    const r = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount: 30000 } });
    await call(tx.updateTransactionStatus, { user: admin, params: { id: r.body.transaction._id }, body: { status: 'FAILED' } });
    expect(await Notification.exists({ recipientId: sv._id, type: 'WITHDRAW_REJECTED' })).toBeTruthy();
  });
});

describe('Lịch sử giao dịch (UC-26)', () => {
  test('WAL-03 Sinh viên xem đúng lịch sử của mình', async () => {
    const sv = await makeUser('student');
    await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 10000 } });
    await call(tx.requestTransaction, { user: sv, body: { type: 'DEPOSIT', amount: 20000 } });
    const res = await call(tx.getMyTransactions, { user: sv });
    expect(res.body).toHaveLength(2);
  });
  test('WAL-07 Không xem được giao dịch của người khác', async () => {
    const a = await makeUser('student');
    const b = await makeUser('student');
    await call(tx.requestTransaction, { user: b, body: { type: 'DEPOSIT', amount: 10000 } });
    const res = await call(tx.getMyTransactions, { user: a });
    expect(res.body).toHaveLength(0);
  });
  test('WAL-19 Chỉ admin xem toàn bộ giao dịch hệ thống', async () => {
    const sv = await makeUser('student');
    expect((await call(tx.getAllTransactions, { user: sv })).statusCode).toBe(403);
  });
  test('WAL-20 Sinh viên không xem được dòng tiền của một quầy', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    await Transaction.create({ userId: sv._id, vendorId: vendor._id, amount: 30000, type: 'PAYMENT', status: 'SUCCESS' });
    const res = await call(tx.getVendorTransactions, { user: sv, params: { vendorId: String(vendor._id) } });
    expect(res.statusCode).toBe(403);
  });
});

describe('Hồ sơ cá nhân (UC-05 / UC-06)', () => {
  test('USER-01 Xem hồ sơ của chính mình', async () => {
    const sv = await makeUser('student', { phone: '0912345678' });
    const res = await call(userCtl.getMyProfile, { user: sv });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).toContain('0912345678');
  });
  test('USER-05 Cập nhật số điện thoại hợp lệ → lưu lại', async () => {
    const sv = await makeUser('student');
    const res = await call(userCtl.updateProfile, { user: sv, body: { phone: '0987654321' } });
    expect(res.statusCode).toBe(200);
    expect((await User.findById(sv._id)).phone).toBe('0987654321');
  });
  test('USER-02 Số điện thoại sai định dạng → từ chối', async () => {
    const sv = await makeUser('student');
    const res = await call(userCtl.updateProfile, { user: sv, body: { phone: '12ab' } });
    expect(res.statusCode).toBe(400);
  });
  test('USER-04 Xoá trống họ tên → bị chặn, giữ tên cũ', async () => {
    const sv = await makeUser('student', { name: 'Nguyễn Văn A' });
    const res = await call(userCtl.updateProfile, { user: sv, body: { name: '   ' } });
    expect(res.statusCode).toBe(400);
    expect((await User.findById(sv._id)).name).toBe('Nguyễn Văn A');
  });
});
