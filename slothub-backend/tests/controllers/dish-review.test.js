// Đánh giá món chỉ gửi được từ Lịch sử đơn hàng (controllers/menuItemController)
//  - Bắt buộc có orderId của đơn ĐÃ NHẬN (Completed), thuộc chính sinh viên, có chứa món
//  - GET /menuitems/reviews/order/:orderId trả món trong đơn + đã đánh giá chưa
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const Order = require('../../models/Order');
const MenuItem = require('../../models/MenuItem');
const MenuItemReview = require('../../models/MenuItemReview');
const menu = require('../../controllers/menuItemController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, call } = require('../helpers/factory');

useTestDb();

/** Đơn của sinh viên gồm các món truyền vào (mặc định đã nhận món) */
const orderWith = (sv, vendor, dishes, extra = {}) => Order.create({
  user: sv._id,
  vendor: vendor._id,
  items: dishes.map((d) => ({ menuItem: d._id, quantity: 1, price: d.price })),
  totalPrice: dishes.reduce((s, d) => s + d.price, 0),
  pickupSlot: '11:00 - 11:30',
  status: 'Completed',
  paymentStatus: 'Paid',
  paymentMethod: 'wallet',
  ...extra,
});

/** Gửi đánh giá món */
const review = (user, dish, orderId, body = {}) => call(menu.createMenuItemReview, {
  user,
  params: { id: String(dish._id) },
  body: { rating: 5, comment: 'Ngon', orderId: orderId && String(orderId), ...body },
});

describe('Đánh giá món chỉ từ Lịch sử đơn hàng', () => {
  test('REV-01 Không kèm đơn (VD gửi từ trang chủ) → 400', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    await orderWith(sv, vendor, [dish]);
    const res = await review(sv, dish, null);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/Lịch sử đơn hàng/);
  });

  test('REV-02 Đơn đã nhận có món → đánh giá được, lưu kèm đơn', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const order = await orderWith(sv, vendor, [dish]);
    const res = await review(sv, dish, order._id, { rating: 4 });
    expect(res.statusCode).toBe(201);
    const saved = await MenuItem.findById(dish._id);
    expect(saved.numReviews).toBe(1);
    expect(saved.rating).toBe(4);
    const log = await MenuItemReview.findOne({ menuItem: dish._id });
    expect(String(log.order)).toBe(String(order._id));
  });

  test('REV-03 Đơn chưa nhận món → 403', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const order = await orderWith(sv, vendor, [dish], { status: 'Ready' });
    expect((await review(sv, dish, order._id)).statusCode).toBe(403);
  });

  test('REV-04 Đơn của người khác → 404', async () => {
    const sv = await makeUser('student');
    const other = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const order = await orderWith(other, vendor, [dish]);
    expect((await review(sv, dish, order._id)).statusCode).toBe(404);
  });

  test('REV-05 Món không có trong đơn → 403', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const inOrder = await makeItem(vendor);
    const notInOrder = await makeItem(vendor);
    const order = await orderWith(sv, vendor, [inOrder]);
    expect((await review(sv, notInOrder, order._id)).statusCode).toBe(403);
  });

  test('REV-06 Mỗi món chỉ đánh giá 1 lần', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const order = await orderWith(sv, vendor, [dish]);
    expect((await review(sv, dish, order._id)).statusCode).toBe(201);
    expect((await review(sv, dish, order._id)).statusCode).toBe(400);
  });

  test('REV-07 Trạng thái đánh giá của đơn: món nào đã / chưa đánh giá', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const a = await makeItem(vendor);
    const b = await makeItem(vendor);
    const order = await orderWith(sv, vendor, [a, b]);
    await review(sv, a, order._id, { rating: 3, comment: 'Tạm được' });
    const res = await call(menu.getOrderReviewStatus, { user: sv, params: { orderId: String(order._id) } });
    expect(res.statusCode).toBe(200);
    const byId = Object.fromEntries(res.body.items.map((i) => [String(i.menuItem._id), i]));
    expect(byId[String(a._id)].reviewed).toBe(true);
    expect(byId[String(a._id)].myReview.rating).toBe(3);
    expect(byId[String(b._id)].reviewed).toBe(false);
  });

  test('REV-08 Xem trạng thái đánh giá đơn chưa nhận / của người khác → bị chặn', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const pending = await orderWith(sv, vendor, [dish], { status: 'Processing' });
    const others = await orderWith(await makeUser('student'), vendor, [dish]);
    expect((await call(menu.getOrderReviewStatus, { user: sv, params: { orderId: String(pending._id) } })).statusCode).toBe(403);
    expect((await call(menu.getOrderReviewStatus, { user: sv, params: { orderId: String(others._id) } })).statusCode).toBe(404);
  });
});
