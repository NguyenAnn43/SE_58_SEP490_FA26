const express = require('express');
const router = express.Router();
const { protect } = require('../middlewares/authMiddleware');

// Import đầy đủ các hàm từ Controller
const {
    getAllMenuItems,
    getBestsellers,
    getVendorMenu,
    getMenuItemById,
    createMenuItem,
    toggleItemAvailability,
    createMenuItemReview,
    getOrderReviewStatus,
    estimateCalories
} = require('../controllers/menuItemController');

// ================= ROUTE CÔNG KHAI (Không cần đăng nhập) =================

// [GET] /api/menuitems -> Lấy tất cả món ăn (Dùng cho trang Home)
router.get('/', getAllMenuItems);

// [GET] /api/menuitems/bestsellers?limit=5 -> Món bán chạy hôm nay (đặt TRƯỚC route /:id)
router.get('/bestsellers', getBestsellers);

// [GET] /api/menuitems/vendor/:vendorId -> Xem menu của 1 quán cụ thể
router.get('/vendor/:vendorId', getVendorMenu);

// [GET] /api/menuitems/reviews/order/:orderId -> Món trong đơn đã nhận + đã đánh giá chưa
// (Lịch sử đơn hàng dùng để hiện form đánh giá; đặt TRƯỚC route /:id)
router.get('/reviews/order/:orderId', protect, getOrderReviewStatus);

// [GET] /api/menuitems/:id -> Lấy chi tiết 1 món ăn (Dùng cho trang FoodDetail)
router.get('/:id', getMenuItemById);


// ================= ROUTE BẢO MẬT (Yêu cầu đăng nhập) =================

// [POST] Tự động ước lượng calo qua AI (Chủ quán)
router.post('/estimate-calories', protect, estimateCalories);

// [POST] Tạo món mới (Chủ quán)
router.post('/', protect, createMenuItem);

// [PUT] Đổi trạng thái Hết món (Chủ quán)
router.put('/:itemId/toggle', protect, toggleItemAvailability);

// 🌟 TÍNH NĂNG VIP: [POST] /api/menuitems/:id/reviews -> Đăng bình luận cho món ăn
// (bắt buộc gửi kèm orderId: chỉ đánh giá từ Lịch sử đơn hàng)
router.post('/:id/reviews', protect, createMenuItemReview);


module.exports = router;