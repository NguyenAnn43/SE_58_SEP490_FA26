// Biểu đồ dòng tiền Admin theo ngày / tháng / năm
// (utils/cashFlowPeriods, controllers/adminController.getCashFlowChart)
const Transaction = require('../../models/Transaction');
const admin = require('../../controllers/adminController');
const { parsePeriodQuery, buildBuckets } = require('../../utils/cashFlowPeriods');
const { useTestDb } = require('../helpers/db');
const { makeUser, call } = require('../helpers/factory');

useTestDb();

describe('Chia kỳ biểu đồ dòng tiền (cashFlowPeriods)', () => {
  test('CF-01 Tham số cũ ?days=14 vẫn hiểu là 14 ngày', () => {
    expect(parsePeriodQuery({ days: '14' })).toEqual({ period: 'day', range: 14 });
  });
  test('CF-02 Kỳ / số kỳ không hợp lệ → về mặc định, không cho quét quá rộng', () => {
    expect(parsePeriodQuery({ period: 'week' })).toEqual({ period: 'day', range: 7 });
    expect(parsePeriodQuery({ period: 'month', range: '999' })).toEqual({ period: 'month', range: 6 });
    expect(parsePeriodQuery({ period: 'year', range: '5' })).toEqual({ period: 'year', range: 5 });
  });
  test('CF-03 Theo ngày: đủ số cột, cột cuối là hôm nay theo giờ VN', () => {
    // 23:30 ngày 03/12 giờ VN = 16:30 UTC → vẫn là ngày 03/12
    const now = new Date('2026-12-03T16:30:00Z');
    const { start, buckets } = buildBuckets('day', 7, now);
    expect(buckets).toHaveLength(7);
    expect(buckets[6].key).toBe('2026-12-03');
    expect(buckets[0].key).toBe('2026-11-27');
    expect(start.toISOString()).toBe('2026-11-26T17:00:00.000Z'); // 00:00 ngày 27/11 giờ VN
  });
  test('CF-04 Theo tháng: lùi qua năm cũ đúng thứ tự', () => {
    const { start, buckets } = buildBuckets('month', 3, new Date('2027-01-15T05:00:00Z'));
    expect(buckets.map((b) => b.key)).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(buckets[0].label).toBe('Th11/2026');
    expect(start.toISOString()).toBe('2026-10-31T17:00:00.000Z'); // 00:00 ngày 01/11 giờ VN
  });
  test('CF-05 Theo năm: các năm gần nhất', () => {
    const { buckets } = buildBuckets('year', 3, new Date('2026-06-01T00:00:00Z'));
    expect(buckets.map((b) => b.key)).toEqual(['2024', '2025', '2026']);
  });
});

describe('GET /admin/cash-flow', () => {
  const seedTx = (amount, type, createdAt) => Transaction.collection.insertOne({
    userId: null, amount, type, status: 'SUCCESS', createdAt, updatedAt: createdAt,
  });

  test('CF-06 Xem theo tháng: cộng đúng giao dịch vào tháng của nó', async () => {
    const adminUser = await makeUser('admin');
    const now = new Date();
    const thisMonth = new Date(now.getTime() - 60 * 1000);
    const twoMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 15, 12);
    await seedTx(100000, 'DEPOSIT', thisMonth);
    await seedTx(50000, 'DEPOSIT', thisMonth);
    await seedTx(30000, 'PAYMENT', twoMonthsAgo);
    await seedTx(999999, 'DEPOSIT', new Date(now.getFullYear() - 3, 0, 1)); // ngoài khoảng 6 tháng

    const res = await call(admin.getCashFlowChart, { user: adminUser, query: { period: 'month', range: '6' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.period).toBe('month');
    expect(res.body.chartData).toHaveLength(6);
    expect(res.body.chartData[5].deposits).toBe(150000);
    expect(res.body.chartData[3].payments).toBe(30000);
    expect(res.body.summary.deposits).toBe(150000);
  });

  test('CF-07 Mặc định (không tham số) vẫn là 7 ngày như bản cũ', async () => {
    const res = await call(admin.getCashFlowChart, { user: await makeUser('admin'), query: {} });
    expect(res.body.period).toBe('day');
    expect(res.body.days).toBe(7);
    expect(res.body.chartData).toHaveLength(7);
  });

  test('CF-08 Không phải admin → bị chặn', async () => {
    const res = await call(admin.getCashFlowChart, { user: await makeUser('student'), query: {} });
    expect(res.statusCode).toBe(403);
  });
});
