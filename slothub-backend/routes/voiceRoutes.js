const express = require('express');
const multer = require('multer');
const { transcribeAudio, speakReply } = require('../controllers/voiceController');

const router = express.Router();

// File ghi âm giữ trong RAM (tối đa 5MB ≈ vài phút WAV 16kHz) — không lưu xuống đĩa / Cloudinary
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const uploadAudio = (req, res, next) => upload.single('audio')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Đoạn ghi âm quá dài (tối đa 5MB)'
        : 'Không đọc được file ghi âm';
    return res.status(400).json({ message });
});

// Giống /api/chat: không bắt buộc đăng nhập
router.post('/transcribe', uploadAudio, transcribeAudio);
router.post('/speak', speakReply);

module.exports = router;
