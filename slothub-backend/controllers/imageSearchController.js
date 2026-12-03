const mongoose = require('mongoose');
const MenuItem = require('../models/MenuItem');
require('../models/Vendor'); // populate('vendor') — không phụ thuộc thứ tự nạp model ở nơi khác
const { withPricing } = require('../utils/pricing');
const { getVendorStatus } = require('../utils/vendorHours');
const { generateWithFallback } = require('../utils/geminiClient');

/**
 * TÌM MÓN BẰNG HÌNH ẢNH (phía sinh viên)
 * Trình duyệt gửi ảnh thu nhỏ → Gemini Vision nhận dạng món trong ảnh và chọn các món giống nhất
 * trong thực đơn (server kiểm tra lại mọi id món, bỏ id bịa).
 * Giới hạn 10 lần / 5 phút / IP; tắt bằng IMAGE_SEARCH_AI_FALLBACK=off.
 */

const MAX_AI_IMAGE_CHARS = 95000;
const AI_RATE_LIMIT = { windowMs: 5 * 60 * 1000, max: 10 };
const aiFallbackEnabled = () => !!String(process.env.GEMINI_API_KEY || '').trim()
    && String(process.env.IMAGE_SEARCH_AI_FALLBACK || 'on').toLowerCase() !== 'off';

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || '')) && String(id).length === 24;

const itemCard = (m) => {
    const p = withPricing(m);
    const status = getVendorStatus(m.vendor);
    return {
        _id: p._id,
        name: p.name,
        price: p.price,
        originalPrice: p.originalPrice ?? p.price,
        discountPercent: p.discountPercent || 0,
        imageUrl: p.imageUrl || '',
        category: p.category || '',
        calories: p.calories ?? null,
        rating: p.numReviews > 0 ? Math.round((p.rating || 0) * 10) / 10 : null,
        numReviews: p.numReviews || 0,
        vendor: { _id: m.vendor?._id, name: m.vendor?.name || '' },
        vendorIsOpen: status.isOpen,
    };
};

const aiHits = new Map(); // ip -> [thời điểm gọi]
const allowAiCall = (key) => {
    const now = Date.now();
    const recent = (aiHits.get(key) || []).filter((t) => now - t < AI_RATE_LIMIT.windowMs);
    if (recent.length >= AI_RATE_LIMIT.max) {
        aiHits.set(key, recent);
        return false;
    }
    recent.push(now);
    aiHits.set(key, recent);
    if (aiHits.size > 5000) aiHits.clear(); // chặn phình bộ nhớ
    return true;
};

const parseJsonReply = (text) => {
    const clean = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
    return JSON.parse(clean);
};

// [POST] /api/image-search/identify-ai  { image: dataURL }
const identifyWithAI = async (req, res) => {
    if (!aiFallbackEnabled()) return res.status(503).json({ message: 'Chế độ nhận dạng bằng Gemini đang tắt' });
    const image = String(req.body?.image || '');
    const match = image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match || image.length > MAX_AI_IMAGE_CHARS) return res.status(400).json({ message: 'Ảnh không hợp lệ hoặc quá lớn' });
    if (!allowAiCall(req.ip || 'unknown')) {
        return res.status(429).json({ message: 'Bạn hỏi Gemini hơi nhiều, đợi vài phút rồi thử lại nhé! ⏳' });
    }

    try {
        const menuItems = await MenuItem.find({ isAvailable: true }).select('name category').limit(300).lean();
        const menuLines = menuItems.map((m) => `${m._id} | ${m.name} | ${m.category || ''}`).join('\n');

        const prompt = `Bạn là hệ thống nhận dạng món ăn cho căng tin SlotHub (Việt Nam).
Nhìn ảnh và xác định món ăn / đồ uống trong ảnh, rồi chọn các món GIỐNG NHẤT trong thực đơn bên dưới.

THỰC ĐƠN (id | tên | danh mục):
${menuLines || '(trống)'}

Trả về DUY NHẤT JSON:
{
  "isFood": boolean,                  // ảnh có phải món ăn / đồ uống không
  "dishName": string,                 // tên món trong ảnh bằng tiếng Việt, VD "Phở bò"
  "confidence": number,               // 0..1 mức chắc chắn về dishName
  "description": string,              // mô tả ngắn (< 25 từ) các thành phần nhìn thấy
  "menuItemIds": [string]             // tối đa 5 id trong THỰC ĐƠN, giống nhất trước; [] nếu không có món nào giống
}
Quy tắc: chỉ dùng id có trong THỰC ĐƠN, không bịa; món cùng loại (VD phở bò tái và phở bò đặc biệt) đều có thể chọn.`;

        const { result, modelName } = await generateWithFallback(
            [{ text: prompt }, { inlineData: { mimeType: match[1], data: match[2] } }],
            { responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 2048 },
        );
        const data = parseJsonReply(result.response.text());

        const confidence = Math.min(1, Math.max(0, Number(data.confidence) || 0));
        const dishName = String(data.dishName || '').trim().slice(0, 80);
        const validIds = [...new Set((Array.isArray(data.menuItemIds) ? data.menuItemIds : []).map(String))]
            .filter((id) => isObjectId(id))
            .slice(0, 5);

        const found = await MenuItem.find({ _id: { $in: validIds }, isAvailable: true })
            .populate('vendor', 'name openTime closeTime isActive isPaused pauseReason pausedUntil')
            .lean();
        const byId = new Map(found.map((m) => [String(m._id), m]));
        const items = validIds
            .filter((id) => byId.has(id) && byId.get(id).vendor?.isActive !== false)
            .map((id) => ({ ...itemCard(byId.get(id)), matchReason: `Gemini: ${dishName || 'món tương tự'}` }));

        return res.status(200).json({
            ai: {
                isFood: data.isFood !== false,
                dishName,
                confidence,
                description: String(data.description || '').slice(0, 200),
                model: modelName,
            },
            items,
        });
    } catch (error) {
        console.error('❌ [ImageSearch] Lỗi nhận dạng bằng Gemini:', error.message);
        const status = error?.status || Number(String(error?.message || '').match(/\[(\d{3})/)?.[1]) || 500;
        if (status === 429) return res.status(429).json({ message: 'Gemini đang hết lượt, bạn thử lại sau ít phút nhé!' });
        if (status === 503 || status === 504) return res.status(503).json({ message: 'Gemini đang quá tải, bạn thử lại sau nhé!' });
        return res.status(500).json({ message: 'Gemini không nhận dạng được ảnh này' });
    }
};

module.exports = { identifyWithAI };
