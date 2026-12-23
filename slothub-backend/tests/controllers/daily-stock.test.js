// Định mức món mỗi ngày: nạp lại đầu ngày, đặt món trừ số lượng, hết thì tự ngừng nhận đơn, báo chủ quầy
// (utils/menuStock, utils/orderStock, controllers/vendorController)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const MenuItem = require('../../models/MenuItem');
const Notification = require('../../models/Notification');
const orders = require('../../controllers/orderController');
const vendorCtl = require('../../controllers/vendorController');
const { restockDaily, LOW_STOCK_THRESHOLD } = require('../../utils/menuStock');
const { vnDateKey } = require('../../utils/mealPlanRules');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, fillCart, call } = require('../helpers/factory');
const { applyDailyQuota } = require('../../scripts/setDailyQuota');

useTestDb();

const setup = async (item = {}) => {
  await makeUser('admin');
  const sv = await makeUser('student', { walletBalance: 1000000 });
  const { owner, vendor } = await makeVendor();
  const dish = await makeItem(vendor, { price: 10000, ...item });
  const slot = await makeSlot();
  return { sv, owner, vendor, dish, slot };
};
const buy = async ({ sv, dish, slot }, quantity) => {
  await fillCart(sv, [[dish, quantity]]);
  return call(orders.createOrder, {
    user: sv,
    body: { paymentMethod: 'wallet', pickupSlot: String(slot._id), pickupDate: 'tomorrow', selectedMenuItemIds: [String(dish._id)] },
  });
};
const stockOf = async (dish) => (await MenuItem.findById(dish._id)).countInStock;

describe('Định mức món mỗi ngày', () => {
  test('STOCK-01 Đầu ngày nạp lại đúng định mức, chạy lại trong ngày không nạp thêm', async () => {
    const { dish } = await setup({ dailyQuota: 30, countInStock: 2, stockDay: '2026-01-01' });
    const day1 = new Date('2026-12-23T01:00:00Z');
    expect(await restockDaily(day1)).toBe(1);
    expect(await stockOf(dish)).toBe(30);
    expect((await MenuItem.findById(dish._id)).stockDay).toBe(vnDateKey(day1));
    await MenuItem.updateOne({ _id: dish._id }, { countInStock: 4 });
    expect(await restockDaily(new Date('2026-12-23T15:00:00Z'))).toBe(0); // 22:00 VN cùng ngày
    expect(await stockOf(dish)).toBe(4);
    await restockDaily(new Date('2026-12-23T17:30:00Z')); // 00:30 VN ngày 24
    expect(await stockOf(dish)).toBe(30);
  });

  test('STOCK-02 Đặt món trừ số lượng; bán hết thì món tự ngừng nhận đơn và báo chủ quầy', async () => {
    const ctx = await setup({ dailyQuota: 3, countInStock: 3 });
    expect((await buy(ctx, 3)).statusCode).toBe(201);
    expect(await stockOf(ctx.dish)).toBe(0);
    const blocked = await buy(ctx, 1);
    expect(blocked.statusCode).toBe(400);
    const notis = await Notification.find({ recipientId: ctx.owner._id, type: 'SOLD_OUT' });
    expect(notis).toHaveLength(1);
    expect(notis[0].message).toContain(ctx.dish.name);
  });

  test('STOCK-03 Tụt xuống ngưỡng sắp hết → báo 1 lần, không báo lại khi bán tiếp vẫn trên 0', async () => {
    const ctx = await setup({ dailyQuota: 20, countInStock: LOW_STOCK_THRESHOLD + 2 });
    await buy(ctx, 3); // 7 → 4: vượt ngưỡng 5
    await buy(ctx, 1); // 4 → 3: vẫn dưới ngưỡng, không báo lại
    const low = await Notification.find({ recipientId: ctx.owner._id, type: 'LOW_STOCK' });
    expect(low).toHaveLength(1);
    expect(low[0].message).toContain('4 phần');
    expect(await Notification.countDocuments({ type: 'SOLD_OUT' })).toBe(0);
  });

  test('STOCK-04 Chủ quầy chỉnh định mức + số còn lại; chặn số âm / số lẻ', async () => {
    const { owner, dish } = await setup({ dailyQuota: 10, countInStock: 0, stockDay: '2026-01-01' });
    const ok = await call(vendorCtl.updateMenuItem, { user: owner, params: { id: String(dish._id) }, body: { dailyQuota: 40, countInStock: 15 } });
    expect(ok.statusCode).toBe(200);
    const saved = await MenuItem.findById(dish._id);
    expect(saved.dailyQuota).toBe(40);
    expect(saved.countInStock).toBe(15);
    expect(saved.stockDay).toBe(vnDateKey()); // chỉnh tay hôm nay → job không nạp đè
    for (const body of [{ countInStock: -1 }, { dailyQuota: 2.5 }, { dailyQuota: 'abc' }, { countInStock: 10001 }]) {
      const bad = await call(vendorCtl.updateMenuItem, { user: owner, params: { id: String(dish._id) }, body });
      expect(bad.statusCode).toBe(400);
    }
  });

  test('STOCK-06 Huỷ đơn trả lại phần trong ngày; đơn hôm trước huỷ sau khi nạp lại thì không cộng dồn', async () => {
    const { finishStock } = require('../../utils/orderStock');
    const Order = require('../../models/Order');
    const ctx = await setup({ dailyQuota: 10, countInStock: 10, stockDay: vnDateKey() });
    expect((await buy(ctx, 2)).statusCode).toBe(201);
    const order = await Order.findOne({ user: ctx.sv._id });
    await finishStock(order);
    expect(await stockOf(ctx.dish)).toBe(10);
    expect((await MenuItem.findById(ctx.dish._id).select('+stockHolds')).stockHolds).toHaveLength(0);

    expect((await buy(ctx, 3)).statusCode).toBe(201);
    const old = await Order.findOne({ user: ctx.sv._id }).sort({ createdAt: -1 });
    await MenuItem.updateOne({ _id: ctx.dish._id }, { countInStock: 10, stockDay: '2099-01-01' }); // giả lập đã sang ngày mới, nạp lại
    await finishStock(old);
    const after = await MenuItem.findById(ctx.dish._id).select('+stockHolds');
    expect(after.countInStock).toBe(10);
    expect(after.stockHolds).toHaveLength(0);
  });

  test('STOCK-05 Món mới có đủ định mức ngay trong ngày', async () => {
    const { owner } = await setup();
    const r = await call(vendorCtl.addMenuItem, { user: owner, body: { name: 'Cơm gà', price: 30000, dailyQuota: 25 } });
    expect(r.statusCode).toBe(201);
    expect(r.body.item.countInStock).toBe(25);
    expect(r.body.item.dailyQuota).toBe(25);
    expect(r.body.item.stockDay).toBe(vnDateKey());
  });
test('STOCK-07 Món mới không nhập định mức → mặc định 30 phần/ngày', async () => {
    const { owner } = await setup();
    const r = await call(vendorCtl.addMenuItem, { user: owner, body: { name: 'Bún chả', price: 35000 } });
    expect(r.statusCode).toBe(201);
    expect(r.body.item.dailyQuota).toBe(30);
    expect(r.body.item.countInStock).toBe(30);
    const later = await call(vendorCtl.updateMenuItem, { user: owner, params: { id: String(r.body.item._id) }, body: { dailyQuota: 45 } });
    expect(later.statusCode).toBe(200);
    expect((await MenuItem.findById(r.body.item._id)).dailyQuota).toBe(45);
  });

  test('STOCK-08 Script đổi định mức cũ 100 → 30: giữ số đã bán hôm nay, không đè món quầy tự đặt', async () => {
    const { vendor } = await setup({ dailyQuota: 100, countInStock: 88, stockDay: vnDateKey() });
    const sold90 = await makeItem(vendor, { name: 'Bán gần hết', dailyQuota: 100, countInStock: 10, stockDay: vnDateKey() });
    const old = await makeItem(vendor, { name: 'Chưa nạp hôm nay', dailyQuota: 100, countInStock: 3, stockDay: '2026-01-01' });
    const custom = await makeItem(vendor, { name: 'Quầy tự đặt', dailyQuota: 60, countInStock: 60, stockDay: vnDateKey() });

    const preview = await applyDailyQuota({ from: 100, to: 30 });
    expect(preview).toHaveLength(3);
    expect((await MenuItem.findById(old._id)).dailyQuota).toBe(100); // xem trước không ghi

    await applyDailyQuota({ from: 100, to: 30, apply: true });
    const q = async (it) => { const d = await MenuItem.findById(it._id); return [d.countInStock, d.dailyQuota]; };
    const [dish] = await MenuItem.find({ dailyQuota: 30, countInStock: 18 }); // đã bán 12 → còn 30 − 12
    expect(dish).toBeTruthy();
    expect(await q(sold90)).toEqual([0, 30]);   // đã bán 90 > 30 → hết món hôm nay
    expect(await q(old)).toEqual([30, 30]);     // chưa nạp hôm nay → đủ 30
    expect(await q(custom)).toEqual([60, 60]);  // quầy tự đặt → giữ nguyên
  });
});

