const express = require('express');
const router = express.Router();

// 🌟 Đã thêm verifyPaymentReturn vào import 🌟
const { createPaymentLink, createDepositLink, payosWebhook, verifyPaymentReturn } = require('../controllers/paymentController');
const { protect } = require('../middlewares/authMiddleware');
const { sepayWebhook } = require('../controllers/bankWebhookController');

// 1. Route tạo link thanh toán (Khách hàng gọi)
router.post('/create_payment_link', protect, createPaymentLink);

// Nạp ví SlotHub qua payOS — tiền tự vào ví khi payOS xác nhận (không cần admin duyệt)
router.post('/create_deposit_link', protect, createDepositLink);

// 2. Route hứng Webhook từ PayOS (PayOS tự động gọi qua cổng POST)
// Lưu ý: Tuyệt đối KHÔNG BỎ hàm protect vào đây nhé, vì server PayOS gọi chứ không phải User
router.post('/payos_webhook', payosWebhook); 

// Webhook SePay: ngân hàng báo admin đã chuyển tiền cho lệnh rút (nội dung CK SHRUTxxxxxxxx) → tự duyệt
// Không dùng protect — xác thực bằng header "Authorization: Apikey <SEPAY_WEBHOOK_KEY>"
router.post('/sepay_webhook', sepayWebhook);

// 3. 🌟 HÀM MỚI: Route hứng kết quả trả về từ Frontend để cập nhật Database (Hủy đơn/Thành công) 🌟
router.get('/vnpay_return', verifyPaymentReturn);

module.exports = router;