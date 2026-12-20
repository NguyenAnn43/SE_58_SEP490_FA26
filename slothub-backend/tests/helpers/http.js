// Gọi route thật qua HTTP (Express + middleware protect/authorize) cho các case 401/403 ở tầng route.
const express = require('express');
const Order = require('../../models/Order');

/** Dựng app nhỏ chỉ mount 1 router rồi gửi 1 request thật tới cổng ngẫu nhiên */
const httpCall = async (mount, router, { method = 'GET', path = '', token, body } = {}) => {
  const app = express();
  app.use(express.json());
  app.set('socketio', null);
  app.use(mount, router);
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${mount}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { statusCode: res.status, body: data };
  } finally {
    server.close();
  }
};

/** Đơn 1 món tối thiểu hợp lệ theo schema Order */
const makeOrder = ({ user, vendor, item, ...extra }) => Order.create({
  user: user._id,
  vendor: vendor._id,
  items: [{ menuItem: item._id, quantity: 1, price: item.price }],
  totalPrice: item.price,
  pickupSlot: '11:00 - 11:30',
  ...extra,
});

const NO_TOKEN_MSG = 'Bạn chưa đăng nhập, không có quyền truy cập!';

module.exports = { httpCall, makeOrder, NO_TOKEN_MSG };
