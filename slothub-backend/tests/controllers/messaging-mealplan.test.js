// Tin nhắn, khiếu nại, gói ăn tuần/tháng
// (controllers/messageController, reportController, mealPlanController, utils/mealPlanService)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const User = require('../../models/User');
const Order = require('../../models/Order');
const Report = require('../../models/Report');
const Message = require('../../models/Message');
const msg = require('../../controllers/messageController');
const reportCtl = require('../../controllers/reportController');
const planCtl = require('../../controllers/mealPlanController');
const orderCtl = require('../../controllers/orderController');
const svc = require('../../utils/mealPlanService');
const R = require('../../utils/mealPlanRules');
const MealPlanSubscription = require('../../models/MealPlanSubscription');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, makeSlot, call } = require('../helpers/factory');

useTestDb();

const completedOrder = (sv, vendor) => Order.create({
  user: sv._id, vendor: vendor._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30',
  status: 'Completed', paymentStatus: 'Paid', paymentMethod: 'wallet',
});

// Sinh viên phải từng đặt đơn ở quầy mới mở chat được → tạo đơn trước rồi mở chat
const startChat = async (sv, vendor) => {
  await completedOrder(sv, vendor);
  return call(msg.startConversation, { user: sv, body: { type: 'STUDENT_VENDOR', vendorId: String(vendor._id) } });
};

describe('Tin nhắn sinh viên ↔ quầy, quầy ↔ admin', () => {
  test('MSG-01 Sinh viên mở chat với quầy và gửi tin → quầy đọc được', async () => {
    const sv = await makeUser('student');
    const { owner, vendor } = await makeVendor();
    const start = await startChat(sv, vendor);
    const id = String(start.body.conversation._id);
    expect((await call(msg.sendMessage, { user: sv, params: { id }, body: { body: 'Quầy còn cơm không?' } })).statusCode).toBe(201);
    const read = await call(msg.getMessages, { user: owner, params: { id } });
    expect(read.body.messages.map((m) => m.body)).toContain('Quầy còn cơm không?');
  });
  test('MSG-02 Sinh viên khác / quầy khác không đọc được cuộc trò chuyện', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const start = await startChat(sv, vendor);
    const id = String(start.body.conversation._id);
    expect((await call(msg.getMessages, { user: await makeUser('student'), params: { id } })).statusCode).toBe(403);
    const { owner: otherOwner } = await makeVendor();
    expect((await call(msg.getMessages, { user: otherOwner, params: { id } })).statusCode).toBe(403);
  });
  test('MSG-03 Mở lại chat với cùng quầy → dùng lại hội thoại cũ', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const a = await startChat(sv, vendor);
    const b = await startChat(sv, vendor);
    expect(String(a.body.conversation._id)).toBe(String(b.body.conversation._id));
  });
  test('MSG-04 Chủ quầy nhắn Ban quản lý → admin thấy và trả lời được', async () => {
    const admin = await makeUser('admin');
    const { owner } = await makeVendor();
    const start = await call(msg.startConversation, { user: owner, body: { type: 'VENDOR_ADMIN' } });
    const id = String(start.body.conversation._id);
    await call(msg.sendMessage, { user: owner, params: { id }, body: { body: 'Cần hỗ trợ' } });
    const list = await call(msg.getMyConversations, { user: admin });
    expect(list.body.conversations.some((c) => String(c._id) === id)).toBe(true);
    expect((await call(msg.sendMessage, { user: admin, params: { id }, body: { body: 'Đã nhận' } })).statusCode).toBe(201);
  });
  test('Vendor and admin see the latest 200 messages in chronological order', async () => {
    const admin = await makeUser('admin');
    const { owner, vendor } = await makeVendor();
    const start = await call(msg.startConversation, {
      user: admin, body: { type: 'VENDOR_ADMIN', vendorId: String(vendor._id) },
    });
    const id = String(start.body.conversation._id);
    await Message.insertMany(Array.from({ length: 202 }, (_, i) => ({
      conversation: id, sender: owner._id, body: String(i), createdAt: new Date(1000 + i),
    })));
    for (const user of [owner, admin]) {
      const result = await call(msg.getMessages, { user, params: { id } });
      expect(result.body.messages.map(m => m.body)).toEqual(Array.from({ length: 200 }, (_, i) => String(i + 2)));
    }
  });

  test('MSG-05 Tin nhắn rỗng → không gửi', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const start = await startChat(sv, vendor);
    const res = await call(msg.sendMessage, { user: sv, params: { id: String(start.body.conversation._id) }, body: { body: '   ' } });
    expect(res.statusCode).toBe(400);
  });
  test('MSG-06 Đọc tin → số tin chưa đọc về 0', async () => {
    const sv = await makeUser('student');
    const { owner, vendor } = await makeVendor();
    const start = await startChat(sv, vendor);
    const id = String(start.body.conversation._id);
    await call(msg.sendMessage, { user: sv, params: { id }, body: { body: 'Alo' } });
    expect((await call(msg.getMyConversations, { user: owner })).body.totalUnread).toBe(1);
    await call(msg.markConversationRead, { user: owner, params: { id } });
    expect((await call(msg.getMyConversations, { user: owner })).body.totalUnread).toBe(0);
  });
  test('MSG-07 Chưa từng đặt đơn ở quầy → không mở chat được', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const res = await call(msg.startConversation, { user: sv, body: { type: 'STUDENT_VENDOR', vendorId: String(vendor._id) } });
    expect(res.statusCode).toBe(403);
  });
  test('MSG-08 Danh sách quầy để chat chỉ gồm quầy sinh viên đã đặt đơn (kể cả đơn đã huỷ)', async () => {
    const sv = await makeUser('student');
    const { vendor: ordered } = await makeVendor();
    const { vendor: cancelled } = await makeVendor();
    const { vendor: never } = await makeVendor();
    await completedOrder(sv, ordered);
    await Order.create({
      user: sv._id, vendor: cancelled._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30',
      status: 'Cancelled', paymentStatus: 'Refunded', paymentMethod: 'wallet',
    });
    const res = await call(msg.getVendorsForChat, { user: sv });
    const ids = res.body.map((v) => String(v._id));
    expect(ids).toEqual(expect.arrayContaining([String(ordered._id), String(cancelled._id)]));
    expect(ids).not.toContain(String(never._id));
  });
  test('MSG-09 Admin vẫn thấy mọi quầy để nhắn hỗ trợ', async () => {
    const admin = await makeUser('admin');
    const { vendor } = await makeVendor();
    const res = await call(msg.getVendorsForChat, { user: admin });
    expect(res.body.map((v) => String(v._id))).toContain(String(vendor._id));
  });
  test('MSG-10 Hội thoại tạo từ khiếu nại vẫn mở lại được', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const order = await completedOrder(sv, vendor);
    await call(reportCtl.createReport, { user: sv, body: { orderId: String(order._id), issueType: 'OTHER', description: 'Hỏi thêm' } });
    await Order.deleteMany({ user: sv._id });
    const res = await call(msg.startConversation, { user: sv, body: { type: 'STUDENT_VENDOR', vendorId: String(vendor._id) } });
    expect(res.statusCode).toBe(200);
  });
});

describe('Khiếu nại đơn hàng (report)', () => {
  test('RPT-01 Sinh viên khiếu nại đơn của mình → tạo report + tin nhắn khiếu nại gửi quầy', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const order = await completedOrder(sv, vendor);
    const res = await call(reportCtl.createReport, { user: sv, body: { orderId: String(order._id), issueType: 'MISSING_ITEM', description: 'Thiếu canh' } });
    expect(res.statusCode).toBe(201);
    expect(await Report.countDocuments({ order: order._id })).toBe(1);
    expect(await Message.countDocuments({ messageType: 'REPORT' })).toBe(1);
  });
  test('RPT-02 Không khiếu nại được đơn của người khác', async () => {
    const owner = await makeUser('student');
    const stranger = await makeUser('student');
    const { vendor } = await makeVendor();
    const order = await completedOrder(owner, vendor);
    const res = await call(reportCtl.createReport, { user: stranger, body: { orderId: String(order._id), issueType: 'OTHER', description: 'x' } });
    expect(res.statusCode).toBe(403);
  });
  test('RPT-03 Chỉ admin được xử lý (phán quyết) khiếu nại', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const order = await completedOrder(sv, vendor);
    const r = await call(reportCtl.createReport, { user: sv, body: { orderId: String(order._id), issueType: 'BAD_QUALITY', description: 'Nguội' } });
    const id = String((r.body.report || r.body.data || r.body)._id || (await Report.findOne({}))._id);
    expect((await call(reportCtl.resolveReport, { user: sv, params: { id }, body: { status: 'RESOLVED' } })).statusCode).toBe(403);
    const ok = await call(reportCtl.resolveReport, { user: await makeUser('admin'), params: { id }, body: { status: 'RESOLVED', adminNote: 'Đã hoàn tiền' } });
    expect(ok.statusCode).toBe(200);
    expect((await Report.findById(id)).status).toBe('RESOLVED');
  });
});

describe('Gói ăn tuần / tháng', () => {
  // Mua "hôm qua lúc 10:00" để ngày bắt đầu = hôm nay hợp lệ, không phụ thuộc giờ chạy test
  const setupPlan = async ({ balance = 500000 } = {}) => {
    const sv = await makeUser('student', { walletBalance: balance });
    const { owner, vendor } = await makeVendor();
    const dish = await makeItem(vendor, { price: 40000 });
    const slot = await makeSlot({ startTime: '23:55', endTime: '23:59' });
    const created = await call(planCtl.vendorCreatePlan, { user: owner, body: { type: 'week', menuItemId: String(dish._id) } });
    const today = R.vnDateKey(new Date());
    const yesterday10 = new Date(Date.parse(`${R.addDays(today, -1)}T10:00:00+07:00`));
    return { sv, owner, vendor, dish, slot, plan: created.body.plan, createdRes: created, today, yesterday10 };
  };
  const buy = (ctx, extra = {}) => svc.subscribe({
    userId: ctx.sv._id, planId: ctx.plan._id, pickupSlotId: ctx.slot._id, startDate: ctx.today,
    dates: [ctx.today, R.addDays(ctx.today, 1)], agreeTerms: true, now: ctx.yesterday10, ...extra,
  });

  test('PLAN-05 Chủ quầy tạo gói tuần cho món của mình', async () => {
    const ctx = await setupPlan();
    expect(ctx.createdRes.statusCode).toBe(201);
    expect(ctx.plan.type).toBe('week');
  });
  test('PLAN-06 Sinh viên mua gói → ví trừ đúng 5 bữa giá đã giảm 10% (180.000đ)', async () => {
    const ctx = await setupPlan();
    await buy(ctx);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(500000 - 180000);
  });
  test('PLAN-07 Chưa đồng ý quy định → không mua được', async () => {
    const ctx = await setupPlan();
    await expect(buy(ctx, { agreeTerms: false })).rejects.toMatchObject({ status: 400 });
  });
  test('PLAN-08 Ví không đủ tiền → không mua được, ví giữ nguyên', async () => {
    const ctx = await setupPlan({ balance: 50000 });
    await expect(buy(ctx)).rejects.toBeInstanceOf(svc.MealPlanError);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(50000);
  });
  test('PLAN-09 Huỷ gói sớm → hoàn tiền các bữa chưa dùng về ví', async () => {
    const ctx = await setupPlan();
    const { subscription } = await buy(ctx);
    const before = (await User.findById(ctx.sv._id)).walletBalance;
    const r = await svc.cancelSubscription({ userId: ctx.sv._id, subId: subscription._id, now: ctx.yesterday10 });
    expect(r.refund).toBeGreaterThan(0);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(before + r.refund);
  });
  test('PLAN-10 Sinh viên khác không huỷ được gói của người khác', async () => {
    const ctx = await setupPlan();
    const { subscription } = await buy(ctx);
    const other = await makeUser('student');
    await expect(svc.cancelSubscription({ userId: other._id, subId: subscription._id, now: ctx.yesterday10 }))
      .rejects.toBeInstanceOf(svc.MealPlanError);
  });
  test('PLAN-11 Mua gói không chọn khung giờ → giờ nhận = giờ mở cửa của quầy', async () => {
    const ctx = await setupPlan();
    const { subscription } = await buy(ctx, { pickupSlotId: undefined });
    expect(subscription.pickupSlot).toBeNull();
    expect(subscription.slotStart).toBe(ctx.vendor.openTime);
    expect(subscription.slotEnd).toBe(ctx.vendor.closeTime);
    expect((await User.findById(ctx.sv._id)).walletBalance).toBe(500000 - 180000);
  });
  test('PLAN-12 Gói không có khung giờ vẫn tự tạo đơn nhận món đúng giờ quầy', async () => {
    const ctx = await setupPlan();
    await buy(ctx, { pickupSlotId: undefined });
    const noon = new Date(Date.parse(`${ctx.today}T12:00:00+07:00`));
    await svc.generateDueMeals({ now: noon });
    const order = await Order.findOne({ user: ctx.sv._id });
    expect(order).not.toBeNull();
    expect(order.pickupSlot).toBe(`${ctx.vendor.openTime} - ${ctx.vendor.closeTime}`);
    expect(order.pickupSlotId).toBeNull();
  });
test('PLAN-13 Gói tuần giảm 10%, gói tháng giảm 14% so với giá lẻ', () => {
    expect(R.PLAN_TYPES.week.discountPercent).toBe(10);
    expect(R.PLAN_TYPES.month.discountPercent).toBe(14);
    expect(R.quotePlan('month', 30000)).toMatchObject({ unitPrice: 25800, total: 516000, saving: 84000 });
  });

  test('PLAN-14 Quầy xem đơn gói theo ngày: hôm nay có đơn Đang làm, ngày mai là bữa chờ tạo đơn', async () => {
    const ctx = await setupPlan();
    await buy(ctx);
    await svc.generateDueMeals({ now: new Date(Date.parse(`${ctx.today}T12:00:00+07:00`)) });
    const todayRes = await call(planCtl.vendorMealOrders, { user: ctx.owner, query: { date: ctx.today } });
    expect(todayRes.statusCode).toBe(200);
    expect(todayRes.body.counts.processing).toBe(1);
    const row = todayRes.body.orders[0];
    expect(row).toMatchObject({ state: 'processing', mealNo: 1, mealsCount: 5, totalPrice: 36000 });
    expect(row.student.name).toBe(ctx.sv.name);
    expect(row.otpCode).toBeUndefined();
    const tomorrow = await call(planCtl.vendorMealOrders, { user: ctx.owner, query: { date: R.addDays(ctx.today, 1) } });
    expect(tomorrow.body.counts.scheduled).toBe(1);
    expect(tomorrow.body.orders[0]).toMatchObject({ state: 'scheduled', mealNo: 2 });
    // Quầy khác không thấy đơn gói của quầy này
    const { owner: otherOwner } = await makeVendor();
    expect((await call(planCtl.vendorMealOrders, { user: otherOwner, query: { date: ctx.today } })).body.total).toBe(0);
    expect((await call(planCtl.vendorMealOrders, { user: ctx.sv, query: {} })).statusCode).toBe(403);
  });

  test('PLAN-15 Quầy bấm Sẵn sàng giao → sinh viên nhận mã; nhận món như đơn thường (quét → xác nhận)', async () => {
    const ctx = await setupPlan();
    await buy(ctx);
    await svc.generateDueMeals({ now: new Date(Date.parse(`${ctx.today}T12:00:00+07:00`)) });
    const order = await Order.findOne({ user: ctx.sv._id });
    // Đang làm → chưa quét được
    const early = await call(orderCtl.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id) } });
    expect(early.statusCode).toBe(400);
    const ready = await call(planCtl.vendorMarkReady, { user: ctx.owner, body: { orderIds: [String(order._id)] } });
    expect(ready.body.completed).toBe(1);
    expect((await Order.findById(order._id)).status).toBe('Ready');
    const list = await call(planCtl.vendorMealOrders, { user: ctx.owner, query: { date: ctx.today } });
    expect(list.body.counts.ready).toBe(1);
    const preview = await call(orderCtl.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id) } });
    expect(preview.body.needConfirm).toBe(true);
    const done = await call(orderCtl.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id), confirm: true } });
    expect(done.statusCode).toBe(200);
    expect((await Order.findById(order._id)).status).toBe('Completed');
    const after = await call(planCtl.vendorMealOrders, { user: ctx.owner, query: { date: ctx.today } });
    expect(after.body.counts.completed).toBe(1);
  });

  test('PLAN-16 Quầy xem danh sách sinh viên đăng ký gói + tiến độ bữa', async () => {
    const ctx = await setupPlan();
    await buy(ctx);
    await svc.generateDueMeals({ now: new Date(Date.parse(`${ctx.today}T12:00:00+07:00`)) });
    const res = await call(planCtl.vendorSubscriptions, { user: ctx.owner, query: { status: 'active' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ used: 1, scheduled: 1, unscheduled: 3, mealsCount: 5, totalPaid: 180000, status: 'ACTIVE' });
    expect(res.body[0].student.name).toBe(ctx.sv.name);
    expect(res.body[0].nextMealDate).toBe(R.addDays(ctx.today, 1));
    expect((await call(planCtl.vendorSubscriptions, { user: ctx.owner, query: { status: 'ended' } })).body).toHaveLength(0);
  });
test('PLAN-17 Quầy mở cả ngày (00:00–00:00) → gói nhận tới 23:59, ngày ăn vẫn tạo đơn', async () => {
    const sv = await makeUser('student', { walletBalance: 500000 });
    const { owner, vendor } = await makeVendor({ openTime: '00:00', closeTime: '00:00' });
    const dish = await makeItem(vendor, { price: 40000 });
    const created = await call(planCtl.vendorCreatePlan, { user: owner, body: { type: 'month', menuItemId: String(dish._id) } });
    await User.updateOne({ _id: sv._id }, { $set: { walletBalance: 1000000 } });
    const today = R.vnDateKey(new Date());
    const yesterday10 = new Date(Date.parse(`${R.addDays(today, -1)}T10:00:00+07:00`));
    const { subscription } = await svc.subscribe({
      userId: sv._id, planId: created.body.plan._id, startDate: today, dates: [today], agreeTerms: true, now: yesterday10,
    });
    expect([subscription.slotStart, subscription.slotEnd]).toEqual(['00:00', '23:59']);
    const r = await svc.generateDueMeals({ now: new Date(Date.parse(`${today}T12:00:00+07:00`)) });
    expect([r.ordered, r.moved]).toEqual([1, 0]);
    const order = await Order.findOne({ user: sv._id });
    expect(order.pickupSlot).toBe('00:00 - 23:59');
    expect(order.pickupSlotEndAt.toISOString()).toBe(new Date(`${today}T23:59:00+07:00`).toISOString());
  });

  test('PLAN-18 Gói mua trước bản vá (lưu 00:00–00:00) vẫn tạo đơn đúng ngày + được sửa về 23:59', async () => {
    const sv = await makeUser('student', { walletBalance: 500000 });
    const { owner, vendor } = await makeVendor({ openTime: '00:00', closeTime: '00:00' });
    const dish = await makeItem(vendor, { price: 40000 });
    const created = await call(planCtl.vendorCreatePlan, { user: owner, body: { type: 'week', menuItemId: String(dish._id) } });
    const today = R.vnDateKey(new Date());
    const yesterday10 = new Date(Date.parse(`${R.addDays(today, -1)}T10:00:00+07:00`));
    const { subscription } = await svc.subscribe({
      userId: sv._id, planId: created.body.plan._id, startDate: today, dates: [today, R.addDays(today, 1)], agreeTerms: true, now: yesterday10,
    });
    await MealPlanSubscription.updateOne({ _id: subscription._id }, { $set: { slotEnd: '00:00' } }); // dữ liệu cũ
    const r = await svc.generateDueMeals({ now: new Date(Date.parse(`${today}T09:00:00+07:00`)) });
    expect([r.ordered, r.moved]).toEqual([1, 0]);
    expect((await Order.findOne({ user: sv._id })).pickupSlot).toBe('00:00 - 23:59');
    expect(await svc.fixAllDayPickupEnd()).toBe(1);
    expect((await MealPlanSubscription.findById(subscription._id)).slotEnd).toBe('23:59');
    expect(await svc.fixAllDayPickupEnd()).toBe(0);
  });
test('PLAN-19 Lịch gói của sinh viên hiện trạng thái đơn bữa: Đang làm → Sẵn sàng → Đã nhận món', async () => {
    const ctx = await setupPlan();
    await buy(ctx);
    await svc.generateDueMeals({ now: new Date(Date.parse(`${ctx.today}T12:00:00+07:00`)) });
    const order = await Order.findOne({ user: ctx.sv._id });
    const statusOf = async () => {
      const res = await call(planCtl.mySubscriptions, { user: ctx.sv });
      return res.body[0].meals.find((m) => String(m.order) === String(order._id)).orderStatus;
    };
    expect(await statusOf()).toBe('Processing');
    await call(planCtl.vendorMarkReady, { user: ctx.owner, body: { orderIds: [String(order._id)] } });
    expect(await statusOf()).toBe('Ready');
    await call(orderCtl.verifyVendorPickup, { user: ctx.owner, body: { qrData: String(order._id), confirm: true } });
    expect(await statusOf()).toBe('Completed');
  });
});



