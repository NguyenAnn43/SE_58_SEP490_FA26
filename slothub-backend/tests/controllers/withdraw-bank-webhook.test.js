/**
 * Rút tiền: admin quét VietQR chuyển khoản → webhook ngân hàng (SePay) tự duyệt lệnh rút
 */
const User = require('../../models/User');
const Transaction = require('../../models/Transaction');
const Notification = require('../../models/Notification');
const tx = require('../../controllers/transactionController');
const { sepayWebhook } = require('../../controllers/bankWebhookController');
const { withdrawCodeOf, findWithdrawCode } = require('../../utils/withdrawCode');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, call } = require('../helpers/factory');

useTestDb();

const bank = { bankName: 'MB', accountNumber: '0123456789', accountName: 'NGUYEN VAN A' };
const AUTH = { authorization: 'Apikey test-sepay-key' };

const hook = (body, headers = AUTH) => call(sepayWebhook, { headers, body });

const studentWithdraw = async (amount = 30000) => {
  const sv = await makeUser('student', { walletBalance: 50000, bankAccount: bank });
  const r = await call(tx.requestTransaction, { user: sv, body: { type: 'WITHDRAW', amount } });
  return { sv, txId: r.body.transaction._id };
};

describe('Mã nội dung chuyển khoản rút tiền', () => {
  test('WDQ-01 Tìm được mã dù ngân hàng thêm chữ / bỏ dấu cách', () => {
    const code = withdrawCodeOf('665f1c2a9b1e4d0012ab34cd');
    expect(code).toBe('SHRUT12AB34CD');
    expect(findWithdrawCode('MBVCB.123.SHRUT12AB34CD.CT tu 0123 toi 0456')).toBe(code);
    expect(findWithdrawCode('shrut 12ab34cd')).toBe(code);
    expect(findWithdrawCode('chuyen tien an trua')).toBeNull();
  });
});

describe('Webhook SePay tự duyệt lệnh rút', () => {
  test('WDQ-02 Tiền ra đúng mã + đúng số tiền → lệnh rút SV thành công + SV nhận thông báo', async () => {
    const { sv, txId } = await studentWithdraw(30000);
    const res = await hook({
      id: 9001, gateway: 'MBBank', transferType: 'out', transferAmount: 30000,
      content: `${withdrawCodeOf(txId)} SlotHub rut tien`, referenceCode: 'FT26341ABC',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const saved = await Transaction.findById(txId);
    expect(saved.status).toBe('SUCCESS');
    expect(saved.transferRef).toBe('FT26341ABC');
    const noti = await Notification.findOne({ recipientId: sv._id, type: 'WITHDRAW_CONFIRMED' });
    expect(noti).not.toBeNull();
    // Tiền đã trừ khi tạo lệnh, duyệt không trừ thêm
    expect((await User.findById(sv._id)).walletBalance).toBe(20000);
  });

  test('WDQ-03 Lệnh rút doanh thu của chủ quầy → thành công + chủ quầy nhận PAYOUT_CONFIRMED', async () => {
    const { owner } = await makeVendor({}, { walletBalance: 80000, bankAccount: bank });
    const r = await call(tx.requestTransaction, { user: owner, body: { type: 'WITHDRAW', amount: 50000 } });
    const res = await hook({ id: 9002, transferType: 'out', transferAmount: 50000, content: withdrawCodeOf(r.body.transaction._id) });
    expect(res.statusCode).toBe(200);
    expect((await Transaction.findById(r.body.transaction._id)).status).toBe('SUCCESS');
    expect(await Notification.exists({ recipientId: owner._id, type: 'PAYOUT_CONFIRMED' })).toBeTruthy();
  });

  test('WDQ-04 Sai API key → 401, lệnh rút vẫn chờ duyệt', async () => {
    const { txId } = await studentWithdraw();
    const res = await hook(
      { transferType: 'out', transferAmount: 30000, content: withdrawCodeOf(txId) },
      { authorization: 'Apikey sai-key' }
    );
    expect(res.statusCode).toBe(401);
    expect((await Transaction.findById(txId)).status).toBe('PENDING');
  });

  test('WDQ-05 Tiền VÀO tài khoản (không phải chuyển đi) → bỏ qua', async () => {
    const { txId } = await studentWithdraw();
    const res = await hook({ transferType: 'in', transferAmount: 30000, content: withdrawCodeOf(txId) });
    expect(res.statusCode).toBe(200);
    expect((await Transaction.findById(txId)).status).toBe('PENDING');
  });

  test('WDQ-06 Chuyển lệch số tiền → không tự duyệt, admin nhận cảnh báo', async () => {
    const { txId } = await studentWithdraw(30000);
    const res = await hook({ transferType: 'out', transferAmount: 20000, content: withdrawCodeOf(txId) });
    expect(res.statusCode).toBe(200);
    expect((await Transaction.findById(txId)).status).toBe('PENDING');
    expect(await Notification.exists({ audience: 'admin', title: /lệch số tiền/ })).toBeTruthy();
  });

  test('WDQ-07 SePay gửi lại webhook 2 lần → chỉ duyệt 1 lần, 1 thông báo', async () => {
    const { sv, txId } = await studentWithdraw();
    const body = { id: 9003, transferType: 'out', transferAmount: 30000, content: withdrawCodeOf(txId) };
    await hook(body);
    const again = await hook(body);
    expect(again.statusCode).toBe(200);
    expect(await Notification.countDocuments({ recipientId: sv._id, type: 'WITHDRAW_CONFIRMED' })).toBe(1);
  });

  test('WDQ-08 Lệnh đã bị webhook duyệt → admin không thể từ chối (không hoàn tiền nhầm)', async () => {
    const admin = await makeUser('admin');
    const { sv, txId } = await studentWithdraw();
    await hook({ transferType: 'out', transferAmount: 30000, content: withdrawCodeOf(txId) });
    const res = await call(tx.updateTransactionStatus, { user: admin, params: { id: txId }, body: { status: 'FAILED' } });
    expect(res.statusCode).toBe(400);
    expect((await User.findById(sv._id)).walletBalance).toBe(20000);
  });

  test('WDQ-09 Chưa cấu hình SEPAY_WEBHOOK_KEY → 503', async () => {
    const old = process.env.SEPAY_WEBHOOK_KEY;
    delete process.env.SEPAY_WEBHOOK_KEY;
    try {
      const res = await hook({ transferType: 'out', transferAmount: 1, content: 'SHRUT00000000' });
      expect(res.statusCode).toBe(503);
    } finally {
      process.env.SEPAY_WEBHOOK_KEY = old;
    }
  });
});
