const { Types } = require('mongoose');
const { createOrder, createOrderFromDraft, cancelMyOrder } = require('../../controllers/orderController');
const Cart = require('../../models/Cart');
const MenuItem = require('../../models/MenuItem');
const Notification = require('../../models/Notification');
const Order = require('../../models/Order');
const OrderStatusLog = require('../../models/OrderStatusLog');
const StudentWalletLog = require('../../models/StudentWalletLog');
const SystemConfig = require('../../models/SystemConfig');
const TimeSlot = require('../../models/TimeSlot');
const Transaction = require('../../models/Transaction');
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const VendorVoucher = require('../../models/VendorVoucher');
const { call } = require('../helpers/factory');

const id = () => new Types.ObjectId();

afterEach(() => jest.restoreAllMocks());

test.each([
  [undefined, false], ['checkout', false], ['checkout', true],
])('tạo đơn hai quầy với dạng trả về %s, trực tiếp từ nháp %s', async (responseView, fromDraft) => {
  const student = { _id: id(), role: 'student', name: 'Sinh viên', walletBalance: 100000, save: jest.fn() };
  const adminId = id();
  const stall = () => ({ _id: id(), owner: id(), name: 'Quầy', openTime: '00:00', closeTime: '23:59' });
  const first = { _id: id(), name: 'Cơm', vendor: stall(), price: 25000, countInStock: 4 };
  const second = { _id: id(), name: 'Phở', vendor: stall(), price: 30000, countInStock: 4 };
  const remaining = { menuItem: { _id: id(), vendor: first.vendor }, quantity: 1 };
  const cart = { items: [{ menuItem: first, quantity: 2 }, { menuItem: second, quantity: 1 }, remaining], save: jest.fn() };
  const slot = { _id: id(), startTime: '11:00', endTime: '11:30', maxCapacity: 20 };
  const voucher = { _id: id(), code: 'SLOT5000', vendor: first.vendor._id, minOrder: 20000, discountAmount: 5000 };

  jest.spyOn(TimeSlot, 'findById').mockResolvedValue(slot);
  const loadCart = jest.fn().mockResolvedValue(cart);
  jest.spyOn(Cart, 'findOne').mockReturnValue({ populate: loadCart });
  const loadDraftItems = fromDraft ? jest.spyOn(MenuItem, 'find').mockReturnValue({
    populate: () => ({ lean: async () => [first, second] }),
  }) : null;
  jest.spyOn(Order, 'countDocuments').mockResolvedValue(0);
  jest.spyOn(VendorVoucher, 'findOne').mockResolvedValue(voucher);
  jest.spyOn(VendorVoucher, 'findByIdAndUpdate').mockResolvedValue(null);
  jest.spyOn(User, 'findById').mockResolvedValue(student);
  jest.spyOn(User, 'findOne').mockReturnValue({ select: jest.fn().mockResolvedValue({ _id: adminId }) });
  jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValue(null);
  jest.spyOn(Order.prototype, 'save').mockResolvedValue(null);
  jest.spyOn(Vendor.collection, 'find').mockReturnValue({
    toArray: async () => [first.vendor, second.vendor].map(({ _id, name }) => ({ _id, name }))
  });
  jest.spyOn(MenuItem.collection, 'find').mockReturnValue({
    toArray: async () => [first, second].map(({ _id, name, price }) => ({ _id, name, price }))
  });
  jest.spyOn(Order, 'find').mockImplementation(() => { throw new Error('Đọc lại đơn vừa tạo'); });
  jest.spyOn(Order, 'findById').mockImplementation(() => { throw new Error('Đọc lại đơn vừa tạo'); });
  jest.spyOn(Vendor, 'findById').mockImplementation(() => { throw new Error('Đọc lại quầy trong giỏ'); });
  jest.spyOn(OrderStatusLog, 'create').mockResolvedValue(null);
  jest.spyOn(StudentWalletLog, 'create').mockResolvedValue(null);
  jest.spyOn(Notification, 'create').mockResolvedValue(null);
  jest.spyOn(Transaction, 'insertMany').mockResolvedValue([]);

  const res = await call(fromDraft ? createOrderFromDraft : createOrder, {
    user: student,
    body: {
      paymentMethod: 'wallet', pickupDate: 'tomorrow', pickupSlot: String(slot._id),
      selectedMenuItemIds: [String(first._id), String(second._id)], voucherCode: voucher.code, responseView,
      ...(fromDraft && { items: [{ _id: String(first._id), quantity: 2, price: 1 }, { _id: String(second._id), quantity: 1 }] }),
    }
  });

  expect(res.statusCode).toBe(201);
  expect(res.body.walletBalance).toBe(25000);
  expect(res.body.orders.map((order) => order.totalPrice)).toEqual([45000, 30000]);
  if (responseView === 'checkout') {
    expect(res.body.order).toEqual(expect.objectContaining({ _id: expect.any(Types.ObjectId), paymentStatus: 'Paid' }));
    expect(Vendor.collection.find).not.toHaveBeenCalled();
    expect(MenuItem.collection.find).not.toHaveBeenCalled();
  } else {
    expect(res.body.orders[0].items[0].menuItem.name).toBe(first.name);
    expect(res.body.orders[0].vendor.name).toBe(first.vendor.name);
  }
  if (fromDraft) {
    expect(Cart.findOne).not.toHaveBeenCalled();
    expect(cart.save).not.toHaveBeenCalled();
    expect(loadDraftItems).toHaveBeenCalledTimes(1);
    expect(loadDraftItems.mock.calls[0][0]._id.$in).toEqual([String(first._id), String(second._id)]);
  } else {
    expect(cart.items).toEqual([remaining]);
  }
  expect(User.findOne).toHaveBeenCalledTimes(1);
  expect(VendorVoucher.findOne).toHaveBeenCalledTimes(1);
  expect(User.findByIdAndUpdate.mock.calls).toEqual([
    [first.vendor.owner, { $inc: { walletBalance: 42750 } }],
    [adminId, { $inc: { walletBalance: 2250 } }],
    [second.vendor.owner, { $inc: { walletBalance: 28500 } }],
    [adminId, { $inc: { walletBalance: 1500 } }]
  ]);
  expect(Transaction.insertMany).toHaveBeenCalledTimes(2);
  expect(Transaction.insertMany.mock.calls.flatMap(([entries]) => entries.map(({ type, amount }) => [type, amount]))).toEqual([
    ['PAYMENT', 45000], ['PLATFORM_FEE', 2250], ['PAYMENT', 30000], ['PLATFORM_FEE', 1500]
  ]);
  expect(Notification.create).toHaveBeenCalledTimes(2);
  expect(Vendor.findById).not.toHaveBeenCalled();
  expect(Order.findById).not.toHaveBeenCalled();
  expect(Order.find).not.toHaveBeenCalled();
});

test('đơn nháp từ chối số lượng âm và ID trùng trước khi đọc dữ liệu món', async () => {
  const menuItemId = String(id());
  const student = { _id: id(), role: 'student' };
  const load = jest.spyOn(MenuItem, 'find');

  for (const items of [
    [{ _id: menuItemId, quantity: -1 }],
    [{ _id: menuItemId, quantity: 1 }, { _id: menuItemId, quantity: 2 }],
  ]) {
    const res = await call(createOrderFromDraft, {
      user: student, body: { paymentMethod: 'wallet', pickupSlot: String(id()), items },
    });
    expect(res.statusCode).toBe(400);
  }
  expect(load).not.toHaveBeenCalled();
});

test('hai yêu cầu xác nhận cùng mã chỉ truy vấn một lần khi yêu cầu đầu đang chạy', async () => {
  const student = { _id: id(), role: 'student' };
  const order = { _id: id(), totalPrice: 30000, status: 'Pending', paymentStatus: 'Unpaid', paymentMethod: 'payos' };
  let finishLookup;
  const lean = () => new Promise((resolve) => { finishLookup = resolve; });
  const find = jest.spyOn(Order, 'find').mockReturnValue({ select: () => ({ lean }) });
  const request = { user: student, body: { idempotencyKey: 'chat-order' } };

  const first = call(createOrderFromDraft, request);
  const second = await call(createOrderFromDraft, request);
  expect(second.statusCode).toBe(409);
  finishLookup([order]);

  expect((await first).body).toMatchObject({ duplicate: true, order: { _id: order._id, status: 'Pending' } });
  expect(find).toHaveBeenCalledTimes(1);
});

test('lưu giỏ nhiều món chỉ truy vấn giá một lần và bỏ qua món đã bị xóa', async () => {
  const first = id();
  const second = id();
  const removed = id();
  const cart = new Cart({ user: id(), items: [
    { menuItem: first, quantity: 2 }, { menuItem: second, quantity: 1 }, { menuItem: removed, quantity: 3 }
  ] });
  const lean = jest.fn().mockResolvedValue([{ _id: first, price: 12000 }, { _id: second, price: 5000 }]);
  jest.spyOn(MenuItem, 'find').mockReturnValue({ select: () => ({ lean }) });
  jest.spyOn(Cart.collection, 'insertOne').mockResolvedValue({ acknowledged: true, insertedId: cart._id });

  await cart.save();

  expect(MenuItem.find).toHaveBeenCalledTimes(1);
  expect(MenuItem.find).toHaveBeenCalledWith({ _id: { $in: [first, second, removed] } });
  expect(cart.totalPrice).toBe(29000);
});

test.each([40000, 20000])('chỉ hủy và hoàn tiền khi số tiền đã xác nhận khớp (%s)', async (expectedRefundAmount) => {
  const student = { _id: id(), role: 'student', walletBalance: 20000, save: jest.fn() };
  const adminId = id();
  const vendor = { _id: id(), owner: id() };
  const order = {
    _id: id(), user: student._id, vendor: vendor._id, status: 'Pending', paymentStatus: 'Paid', totalPrice: 40000,
    pickupSlotStartAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  };
  jest.spyOn(Order, 'findById').mockResolvedValue(order);
  jest.spyOn(SystemConfig, 'findOne').mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
  jest.spyOn(Order, 'findOneAndUpdate').mockResolvedValue({ ...order, status: 'Cancelled' });
  jest.spyOn(Order, 'updateOne').mockResolvedValue({ acknowledged: true });
  jest.spyOn(Order, 'populate').mockImplementation(() => { throw new Error('Đọc chi tiết sau khi hủy'); });
  jest.spyOn(Vendor, 'findById').mockReturnValue({ select: () => ({ exec: jest.fn().mockResolvedValue(vendor) }) });
  jest.spyOn(User, 'findById').mockResolvedValue(student);
  jest.spyOn(User, 'findOne').mockReturnValue({ select: jest.fn().mockResolvedValue({ _id: adminId }) });
  jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValue(null);
  jest.spyOn(OrderStatusLog, 'create').mockResolvedValue(null);
  jest.spyOn(StudentWalletLog, 'create').mockResolvedValue(null);
  jest.spyOn(Transaction, 'create').mockResolvedValue(null);

  const res = await call(cancelMyOrder, {
    user: student, params: { id: String(order._id) }, body: { expectedRefundAmount, responseView: 'status' },
  });

  if (expectedRefundAmount !== 40000) {
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('REFUND_QUOTE_CHANGED');
    expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
    expect(student.save).not.toHaveBeenCalled();
    return;
  }
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual(expect.objectContaining({
    order: expect.objectContaining({ _id: order._id, status: 'Cancelled', paymentStatus: 'Refunded' }),
    refundAmount: 40000, walletBalance: 60000,
  }));
  expect(Order.findById).toHaveBeenCalledTimes(1);
  expect(Order.populate).not.toHaveBeenCalled();
  expect(Vendor.findById).toHaveBeenCalledTimes(1);
  expect(User.findByIdAndUpdate.mock.calls).toEqual([
    [vendor.owner, { $inc: { walletBalance: -38000 } }],
    [adminId, { $inc: { walletBalance: -2000 } }],
  ]);
});
