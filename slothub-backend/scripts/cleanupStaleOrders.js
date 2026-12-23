// scripts/cleanupStaleOrders.js — Dọn các đơn treo đã qua ngày nhận món (mọi ngày cũ, không giới hạn 3 ngày như job)
// Áp dụng đúng quy tắc của utils/orderDayEnd:
//   - "Sẵn sàng" không đến lấy → huỷ, không hoàn tiền (món tính đã bán)
//   - "Đang làm" quầy chưa làm xong / "Chờ duyệt" đã thanh toán → huỷ, hoàn 100% vào ví (trừ ví quầy + phí sàn)
// Mặc định KHÔNG tặng voucher, KHÔNG gửi thông báo (dữ liệu cũ) và chỉ CHẠY THỬ.
// Chạy:  node scripts/cleanupStaleOrders.js                 (chạy thử, chỉ liệt kê)
//        node scripts/cleanupStaleOrders.js --apply         (ghi thật vào DB trong MONGODB_URI)
//        thêm --voucher / --notify để tặng voucher bồi thường / gửi thông báo như job
// An toàn khi chạy lại: mỗi đơn chỉ được chiếm xử lý 1 lần, có kiểm tra đã hoàn tiền trước đó.
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const Order = require('../models/Order');
require('../models/Vendor');
const { runDayEnd, pastDayFilter } = require('../utils/orderDayEnd');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const ALL_DAYS = 36500;

const run = async () => {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log(`🗄️  DB: ${mongoose.connection.name} · ${APPLY ? 'GHI THẬT' : 'CHẠY THỬ (thêm --apply để ghi)'}`);
    const past = pastDayFilter(new Date(), ALL_DAYS);
    const groups = [
        ['Sẵn sàng → huỷ, không hoàn', { status: 'Ready', ...past }],
        ['Đang làm → hoàn 100%', { status: 'Processing', paymentStatus: 'Paid', ...past }],
        ['Chờ duyệt (đã trả) → hoàn 100%', { status: 'Pending', approvalStatus: 'PENDING', paymentStatus: 'Paid', ...past }],
    ];
    for (const [label, filter] of groups) {
        const [s] = await Order.aggregate([{ $match: filter }, { $group: { _id: null, n: { $sum: 1 }, total: { $sum: '$totalPrice' } } }]);
        console.log(`  ${label}: ${s?.n || 0} đơn · ${(s?.total || 0).toLocaleString('vi-VN')}đ`);
    }
    if (APPLY) {
        const r = await runDayEnd({ lookbackDays: ALL_DAYS, voucher: args.includes('--voucher'), notify: args.includes('--notify') });
        console.log(`✅ Đã huỷ ${r.expired} đơn không đến nhận · hoàn tiền ${r.refunded} đơn quầy chưa làm · ${r.unapproved} đơn quầy chưa duyệt`);
    }
    await mongoose.disconnect();
};

run().catch(async (err) => {
    console.error('❌', err);
    await mongoose.disconnect();
    process.exit(1);
});
