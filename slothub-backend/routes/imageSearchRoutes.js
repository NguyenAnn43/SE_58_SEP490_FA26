const express = require('express');
const { identifyWithAI } = require('../controllers/imageSearchController');

const router = express.Router();

// Sinh viên tìm món bằng ảnh: Gemini nhận dạng (giới hạn 10 lần / 5 phút / IP, không bắt buộc đăng nhập)
router.post('/identify-ai', identifyWithAI);

module.exports = router;
