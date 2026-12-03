// Tạo nhanh dữ liệu mẫu + request/response giả để gọi thẳng controller.
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const Vendor = require('../../models/Vendor');
const MenuItem = require('../../models/MenuItem');
const TimeSlot = require('../../models/TimeSlot');
const Cart = require('../../models/Cart');

let seq = 0;
const next = () => ++seq;

const makeUser = async (role = 'student', extra = {}) => {
  const n = next();
  return User.create({
    name: `${role} ${n}`,
    email: `${role}${n}@test.slothub`,
    role,
    walletBalance: 0,
    ...(role !== 'student' && { password: 'Secret@123' }),
    ...extra,
  });
};

/** Chủ quầy + quầy mở cả ngày (00:00–23:59) */
const makeVendor = async (extra = {}, ownerExtra = {}) => {
  const owner = await makeUser('vendor_owner', ownerExtra);
  const vendor = await Vendor.create({
    name: `Quầy ${next()}`,
    owner: owner._id,
    openTime: '00:00',
    closeTime: '23:59',
    isActive: true,
    ...extra,
  });
  return { owner, vendor };
};

const makeItem = (vendor, extra = {}) => MenuItem.create({
  vendor: vendor._id,
  name: `Món ${next()}`,
  price: 30000,
  countInStock: 20,
  isAvailable: true,
  category: 'Cơm',
  ...extra,
});

const makeSlot = (extra = {}) => TimeSlot.create({
  startTime: '11:00', endTime: '11:30', maxCapacity: 50, isActive: true, ...extra,
});

/** Đặt nội dung giỏ hàng (mỗi người 1 giỏ — ghi đè giỏ cũ nếu có) */
const fillCart = (user, items) => Cart.findOneAndUpdate(
  { user: user._id },
  { $set: { items: items.map(([item, quantity = 1]) => ({ menuItem: item._id, quantity })) } },
  { upsert: true, returnDocument: 'after' },
);

const tokenFor = (user) => jwt.sign(
  { id: user._id, role: user.role, tokenVersion: user.tokenVersion || 0 },
  process.env.JWT_SECRET,
  { expiresIn: '7d' },
);

/** req giả: user ở dạng giống middleware protect gắn vào (có cả id và _id) */
const mockReq = ({ user, body = {}, params = {}, query = {}, headers = {} } = {}) => ({
  user: user ? Object.assign(user, { id: String(user._id) }) : undefined,
  body,
  params,
  query,
  headers,
  app: { get: () => null }, // không có socket.io trong test
});

const mockRes = () => {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.send = (data) => { res.body = data; return res; };
  return res;
};

/** Gọi controller như Express: trả về res đã được ghi */
const call = async (handler, reqOptions) => {
  const res = mockRes();
  await handler(mockReq(reqOptions), res);
  return res;
};

module.exports = { makeUser, makeVendor, makeItem, makeSlot, fillCart, tokenFor, mockReq, mockRes, call };
