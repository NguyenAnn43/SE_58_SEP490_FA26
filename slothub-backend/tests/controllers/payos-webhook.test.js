// Webhook payOS (controllers/paymentController.payosWebhook)
// Chữ ký được tạo bằng chính SDK payOS với PAYOS_CHECKSUM_KEY của môi trường test.
const { PayOS } = require('@payos/node');
const User = require('../../models/User');
const Transaction = require('../../models/Transaction');
const { payosWebhook } = require('../../controllers/paymentController');
const { useTestDb } = require('../helpers/db');
const { makeUser, call } = require('../helpers/factory');

useTestDb();

const signer = new PayOS({
  clientId: process.env.PAYOS_CLIENT_ID,
  apiKey: process.env.PAYOS_API_KEY,
  checksumKey: process.env.PAYOS_CHECKSUM_KEY,
});

const payload = (overrides = {}) => ({
  orderCode: 123,
  amount: 3000,
  description: 'VQRIO123',
  accountNumber: '12345678',
  reference: 'TF230204212323',
  transactionDateTime: '2023-02-04 18:25:00',
  currency: 'VND',
  paymentLinkId: '124c33293c43417ab7879e14c8d9eb18',
  code: '00',
  desc: 'Thành công',
  counterAccountBankId: '',
  counterAccountBankName: '',
  counterAccountName: '',
  counterAccountNumber: '',
  virtualAccountName: '',
  virtualAccountNumber: '',
  ...overrides,
});

const signedBody = async (data) => ({
  code: '00',
  desc: 'success',
  success: true,
  data,
  signature: await signer.crypto.createSignatureFromObj(data, process.env.PAYOS_CHECKSUM_KEY),
});

describe('Webhook payOS', () => {
  test('PAYW-01 Webhook thử của payOS (orderCode không có trong hệ thống) → 200 để payOS chấp nhận URL', async () => {
    const res = await call(payosWebhook, { body: await signedBody(payload()) });
    expect(res.statusCode).toBe(200);
    expect(res.body.ignored).toBe('NOT_FOUND');
  });

  test('PAYW-02 Chữ ký sai → 400, không xử lý gì', async () => {
    const body = await signedBody(payload());
    body.signature = 'sai-chu-ky';
    const res = await call(payosWebhook, { body });
    expect(res.statusCode).toBe(400);
  });

  test('PAYW-03 Nạp ví thành công → cộng đúng số tiền một lần, webhook gửi lại không cộng thêm', async () => {
    const sv = await makeUser('student', { walletBalance: 5000 });
    await Transaction.create({
      userId: sv._id, type: 'DEPOSIT', amount: 20000, status: 'PENDING', paymentMethod: 'PAYOS', orderCode: 987654,
    });
    const body = await signedBody(payload({ orderCode: 987654, amount: 20000 }));

    const first = await call(payosWebhook, { body });
    expect(first.statusCode).toBe(200);
    expect(first.body.topup).toBe('credited');
    expect((await User.findById(sv._id)).walletBalance).toBe(25000);

    const again = await call(payosWebhook, { body });
    expect(again.statusCode).toBe(200);
    expect(again.body.topup).toBe('ALREADY_CREDITED');
    expect((await User.findById(sv._id)).walletBalance).toBe(25000);
  });

  test('PAYW-04 Giao dịch không thành công (code khác "00") → 200 bỏ qua, ví không đổi', async () => {
    const sv = await makeUser('student', { walletBalance: 0 });
    await Transaction.create({
      userId: sv._id, type: 'DEPOSIT', amount: 20000, status: 'PENDING', paymentMethod: 'PAYOS', orderCode: 555,
    });
    const res = await call(payosWebhook, { body: await signedBody(payload({ orderCode: 555, amount: 20000, code: '01' })) });
    expect(res.statusCode).toBe(200);
    expect(res.body.ignored).toBe('NOT_PAID');
    expect((await User.findById(sv._id)).walletBalance).toBe(0);
  });
});
