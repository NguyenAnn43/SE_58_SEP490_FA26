const express = require('express');
const { protect, authorize } = require('../middlewares/authMiddleware');
const c = require('../controllers/imageSearchController');

const router = express.Router();

// Khách: tìm món bằng ảnh (không bắt buộc đăng nhập)
router.post('/search', c.searchByImage);
// Dự phòng: Gemini nhận dạng ảnh khi mô hình tự huấn luyện chưa chắc chắn (giới hạn 10 lần / 5 phút / IP)
router.post('/identify-ai', c.identifyWithAI);

// Admin: gán nhãn dữ liệu + huấn luyện
const admin = [protect, authorize('admin')];
router.get('/labels', admin, c.listLabels);
router.post('/labels', admin, c.createLabel);
router.patch('/labels/:id', admin, c.updateLabel);
router.delete('/labels/:id', admin, c.deleteLabel);

router.get('/samples', admin, c.listSamples);
router.post('/samples', admin, c.createSample);
router.patch('/samples/:id', admin, c.updateSample);
router.delete('/samples/:id', admin, c.deleteSample);

router.get('/menu-candidates', admin, c.listMenuCandidates);
router.get('/proxy', admin, c.proxyMenuImage);

router.get('/model', admin, c.getModelStatus);
router.post('/train', admin, c.trainModel);

module.exports = router;
