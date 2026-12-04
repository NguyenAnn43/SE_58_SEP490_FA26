const express = require('express');
const router = express.Router();
const { protect } = require('../middlewares/authMiddleware');
const {
    getMyConversations,
    getVendorsForChat,
    startConversation,
    getMessages,
    sendMessage,
    markConversationRead,
    requestAdminSupport,
    acceptAdminSupport,
    closeAdminSupport
} = require('../controllers/messageController');

router.use(protect);

router.get('/conversations', getMyConversations);
router.get('/vendors-for-chat', getVendorsForChat);
router.post('/conversations', startConversation);
router.get('/conversations/:id/messages', getMessages);
router.post('/conversations/:id/messages', sendMessage);
router.put('/conversations/:id/read', markConversationRead);

// Chủ quầy nhờ admin hỗ trợ cuộc trò chuyện với khách (cấp quyền xem lịch sử chat)
router.post('/conversations/:id/admin-support', requestAdminSupport);
// Admin tham gia hỗ trợ (được nhắn trong cuộc trò chuyện)
router.put('/conversations/:id/admin-support/accept', acceptAdminSupport);
// Chủ quầy hoặc admin kết thúc hỗ trợ (thu hồi quyền xem của admin)
router.put('/conversations/:id/admin-support/close', closeAdminSupport);

module.exports = router;
