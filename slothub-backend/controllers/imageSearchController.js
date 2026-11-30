const path = require('path');
const { Worker } = require('worker_threads');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const MenuItem = require('../models/MenuItem');
require('../models/Vendor'); // populate('vendor') — không phụ thuộc thứ tự nạp model ở nơi khác
const ImageLabel = require('../models/ImageLabel');
const ImageSample = require('../models/ImageSample');
const ImageClassifierModel = require('../models/ImageClassifierModel');
const { withPricing } = require('../utils/pricing');
const { getVendorStatus } = require('../utils/vendorHours');
const { l2normalize, cosine, predictViews, toRuntimeModel } = require('../utils/imageClassifier');
const { generateWithFallback } = require('../utils/geminiClient');

/**
 * TÌM MÓN BẰNG HÌNH ẢNH
 * 1) Trình duyệt chạy MobileNet V2 → vector đặc trưng 1280 chiều cho ảnh (+ bản lật ngang, cắt giữa)
 * 2) Admin GÁN NHÃN ảnh (ảnh món trong thực đơn, ảnh tải lên, ảnh khách đã dùng để tìm)
 * 3) Backend HUẤN LUYỆN bộ phân loại softmax trên ảnh đã gán nhãn (utils/imageClassifier)
 * 4) Khách tìm kiếm: mô hình dự đoán nhãn → các món thuộc nhãn, kết hợp ảnh món giống nhất (cosine)
 * 5) DỰ PHÒNG GEMINI: mô hình chưa có / chưa chắc chắn / độ chính xác validation thấp → frontend gửi ảnh
 *    thu nhỏ tới POST /identify-ai, Gemini nhận dạng món và chọn món khớp trong thực đơn.
 */

const EMBEDDING_MODEL = 'mobilenet_v2_1.0_224';
const EMBEDDING_DIM = 1280;
const MAX_VIEWS = 3;
const MAX_DATA_URL_CHARS = 80000;
const MAX_UNLABELED_SEARCH_SAMPLES = 1000;
const CACHE_TTL_MS = 60 * 1000;

// Ngưỡng bật dự phòng Gemini: mô hình tự huấn luyện thường "tự tin thái quá" khi ít dữ liệu,
// nên ngoài độ tin cậy còn xét độ chính xác validation của chính mô hình đó
const AI_FALLBACK_MIN_CONFIDENCE = 0.6;
const AI_FALLBACK_MIN_VAL_ACCURACY = 0.7;
const MAX_AI_IMAGE_CHARS = 95000;
const AI_RATE_LIMIT = { windowMs: 5 * 60 * 1000, max: 10 };
const aiFallbackEnabled = () => !!String(process.env.GEMINI_API_KEY || '').trim()
    && String(process.env.IMAGE_SEARCH_AI_FALLBACK || 'on').toLowerCase() !== 'off';

const normalizeName = (str = '') => String(str)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || '')) && String(id).length === 24;

/** Kiểm tra mảng vector do client gửi: 1–3 vector, mỗi vector đúng 1280 số hữu hạn */
const parseEmbeddings = (embeddings) => {
    if (!Array.isArray(embeddings) || !embeddings.length || embeddings.length > MAX_VIEWS) return null;
    const out = [];
    for (const v of embeddings) {
        if (!Array.isArray(v) || v.length !== EMBEDDING_DIM) return null;
        const nums = v.map(Number);
        if (nums.some((n) => !Number.isFinite(n))) return null;
        out.push(Array.from(l2normalize(nums), (n) => Math.round(n * 1e5) / 1e5));
    }
    return out;
};

const isValidImageUrl = (url) => {
    const s = String(url || '');
    if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) return s.length <= MAX_DATA_URL_CHARS;
    return /^https?:\/\/\S+$/i.test(s) && s.length <= 2000;
};

const getOptionalUser = async (req) => {
    const header = req.headers?.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    try {
        const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
        return await User.findById(decoded.id).select('_id role');
    } catch {
        return null;
    }
};

// ===================== BỘ NHỚ ĐỆM (mô hình + vector ảnh món) =====================

let modelCache = { at: 0, doc: null, runtime: null };
let menuVectorCache = { at: 0, rows: [] };

const invalidateCaches = () => {
    modelCache = { at: 0, doc: null, runtime: null };
    menuVectorCache = { at: 0, rows: [] };
};

const getActiveModel = async () => {
    if (Date.now() - modelCache.at < CACHE_TTL_MS) return modelCache;
    const doc = await ImageClassifierModel.findOne({ isActive: true, embeddingModel: EMBEDDING_MODEL }).lean();
    modelCache = { at: Date.now(), doc, runtime: doc ? toRuntimeModel(doc) : null };
    return modelCache;
};

const getMenuVectors = async () => {
    if (Date.now() - menuVectorCache.at < CACHE_TTL_MS) return menuVectorCache.rows;
    const rows = await ImageSample.find({ source: 'menu', menuItem: { $ne: null }, embeddingModel: EMBEDDING_MODEL })
        .select('menuItem embeddings')
        .lean();
    menuVectorCache = {
        at: Date.now(),
        rows: rows.map((r) => ({ menuItem: String(r.menuItem), vector: Float64Array.from(r.embeddings[0]) })),
    };
    return menuVectorCache.rows;
};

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

/** Món thuộc 1 nhãn: món được liên kết qua ảnh đã gán nhãn + món có tên chứa tên nhãn */
const itemIdsForLabels = async (labelIds) => {
    if (!labelIds.length) return new Map();
    const labels = await ImageLabel.find({ _id: { $in: labelIds } }).lean();
    const items = await MenuItem.find({ isAvailable: true }).select('name').lean();
    const result = new Map();
    labels.forEach((l) => {
        const ids = new Set((l.menuItems || []).map(String));
        if (l.normalizedName.length >= 3) {
            items.forEach((m) => { if (normalizeName(m.name).includes(l.normalizedName)) ids.add(String(m._id)); });
        }
        result.set(String(l._id), ids);
    });
    return result;
};

// ===================== KHÁCH: TÌM KIẾM BẰNG ẢNH =====================

// [POST] /api/image-search/search  { embeddings, embeddingModel, thumbnail?, saveForTraining? }
const searchByImage = async (req, res) => {
    try {
        if (req.body?.embeddingModel !== EMBEDDING_MODEL) {
            return res.status(400).json({ message: 'Phiên bản mô hình nhận dạng không khớp, bạn tải lại trang nhé!' });
        }
        const views = parseEmbeddings(req.body?.embeddings);
        if (!views) return res.status(400).json({ message: 'Dữ liệu ảnh không hợp lệ' });

        const { doc, runtime } = await getActiveModel();
        const scores = new Map(); // menuItemId -> { score, reason }
        const bump = (id, score, reason) => {
            const cur = scores.get(id);
            if (!cur || score > cur.score) scores.set(id, { score, reason });
        };

        // 1) Bộ phân loại đã huấn luyện → nhãn dự đoán
        let predictions = [];
        if (runtime) {
            const probs = predictViews(runtime, views);
            predictions = Array.from(probs)
                .map((p, k) => ({ labelId: String(doc.classes[k].label), name: doc.classes[k].name, confidence: Math.round(p * 1000) / 1000 }))
                .sort((a, b) => b.confidence - a.confidence)
                .slice(0, 3);
            const considered = predictions.filter((p, i) => i === 0 || p.confidence >= 0.15);
            const byLabel = await itemIdsForLabels(considered.map((p) => p.labelId));
            considered.forEach((p) => {
                (byLabel.get(p.labelId) || []).forEach((id) => bump(id, 1 + p.confidence, `Nhận dạng: ${p.name} (${Math.round(p.confidence * 100)}%)`));
            });
        }

        // 2) Ảnh món giống nhất (độ tương đồng cosine với ảnh món trong thực đơn)
        const menuVectors = await getMenuVectors();
        const query = Float64Array.from(views[0]);
        menuVectors
            .map((r) => ({ id: r.menuItem, sim: cosine(query, r.vector) }))
            .sort((a, b) => b.sim - a.sim)
            .slice(0, 6)
            .forEach(({ id, sim }) => bump(id, sim, `Ảnh tương tự (${Math.round(sim * 100)}%)`));

        const rankedIds = [...scores.entries()].sort((a, b) => b[1].score - a[1].score).map(([id]) => id);
        const menuItems = await MenuItem.find({ _id: { $in: rankedIds.slice(0, 30) }, isAvailable: true })
            .populate('vendor', 'name openTime closeTime isActive isPaused pauseReason pausedUntil')
            .lean();
        const byId = new Map(menuItems.map((m) => [String(m._id), m]));
        const items = rankedIds
            .filter((id) => byId.has(id) && byId.get(id).vendor?.isActive !== false)
            .slice(0, 8)
            .map((id) => ({ ...itemCard(byId.get(id)), matchReason: scores.get(id).reason }));

        // 3) Lưu ảnh (thu nhỏ) vào hàng chờ gán nhãn nếu khách đồng ý → dữ liệu cho lần huấn luyện sau
        let saved = false;
        let savedSampleId = null;
        if (req.body?.saveForTraining && isValidImageUrl(req.body?.thumbnail) && String(req.body.thumbnail).startsWith('data:image/')) {
            const pending = await ImageSample.countDocuments({ source: 'search', label: null });
            if (pending < MAX_UNLABELED_SEARCH_SAMPLES) {
                const user = await getOptionalUser(req);
                const top = predictions[0];
                const sample = await ImageSample.create({
                    imageUrl: req.body.thumbnail,
                    embeddings: views,
                    embeddingModel: EMBEDDING_MODEL,
                    source: 'search',
                    submittedBy: user?._id || null,
                    prediction: top ? { label: top.labelId, name: top.name, confidence: top.confidence } : undefined,
                });
                saved = true;
                savedSampleId = sample._id;
            }
        }

        const valAccuracy = doc?.metrics?.valAccuracy;
        const aiFallback = aiFallbackEnabled() && (
            !predictions.length
            || predictions[0].confidence < AI_FALLBACK_MIN_CONFIDENCE
            || valAccuracy == null
            || valAccuracy < AI_FALLBACK_MIN_VAL_ACCURACY
        );

        return res.status(200).json({
            predictions,
            items,
            method: runtime ? 'classifier+similarity' : 'similarity',
            lowConfidence: !predictions.length || predictions[0].confidence < 0.4,
            aiFallback,
            aiAvailable: aiFallbackEnabled(),
            savedSampleId,
            model: doc ? { trainedAt: doc.createdAt, classes: doc.classes.length, valAccuracy: doc.metrics?.valAccuracy ?? null } : null,
            saved,
        });
    } catch (error) {
        console.error('❌ [ImageSearch] Lỗi tìm kiếm bằng ảnh:', error.message);
        return res.status(500).json({ message: 'Lỗi tìm kiếm bằng hình ảnh', error: error.message });
    }
};

// ===================== DỰ PHÒNG GEMINI =====================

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

// [POST] /api/image-search/identify-ai  { image: dataURL, sampleId? }
const identifyWithAI = async (req, res) => {
    if (!aiFallbackEnabled()) return res.status(503).json({ message: 'Chế độ nhận dạng bằng Gemini đang tắt' });
    const image = String(req.body?.image || '');
    const match = image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match || image.length > MAX_AI_IMAGE_CHARS) return res.status(400).json({ message: 'Ảnh không hợp lệ hoặc quá lớn' });
    if (!allowAiCall(req.ip || 'unknown')) {
        return res.status(429).json({ message: 'Bạn hỏi Gemini hơi nhiều, đợi vài phút rồi thử lại nhé! ⏳' });
    }

    try {
        const [menuItems, labels] = await Promise.all([
            MenuItem.find({ isAvailable: true }).select('name category').limit(300).lean(),
            ImageLabel.find().select('name').lean(),
        ]);
        const menuLines = menuItems.map((m) => `${m._id} | ${m.name} | ${m.category || ''}`).join('\n');

        const prompt = `Bạn là hệ thống nhận dạng món ăn cho căng tin SlotHub (Việt Nam).
Nhìn ảnh và xác định món ăn / đồ uống trong ảnh, rồi chọn các món GIỐNG NHẤT trong thực đơn bên dưới.

THỰC ĐƠN (id | tên | danh mục):
${menuLines || '(trống)'}

NHÃN LOẠI MÓN ĐANG CÓ: ${labels.map((l) => l.name).join(', ') || '(chưa có)'}

Trả về DUY NHẤT JSON:
{
  "isFood": boolean,                  // ảnh có phải món ăn / đồ uống không
  "dishName": string,                 // tên món trong ảnh bằng tiếng Việt, VD "Phở bò"
  "confidence": number,               // 0..1 mức chắc chắn về dishName
  "description": string,              // mô tả ngắn (< 25 từ) các thành phần nhìn thấy
  "label": string|null,               // một nhãn trong NHÃN LOẠI MÓN nếu khớp, ngược lại null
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
        const label = labels.find((l) => normalizeName(l.name) === normalizeName(data.label || '')) || null;

        const found = await MenuItem.find({ _id: { $in: validIds }, isAvailable: true })
            .populate('vendor', 'name openTime closeTime isActive isPaused pauseReason pausedUntil')
            .lean();
        const byId = new Map(found.map((m) => [String(m._id), m]));
        const items = validIds
            .filter((id) => byId.has(id) && byId.get(id).vendor?.isActive !== false)
            .map((id) => ({ ...itemCard(byId.get(id)), matchReason: `Gemini: ${dishName || 'món tương tự'}` }));

        // Ghi dự đoán của Gemini vào ảnh khách vừa lưu → admin gán nhãn nhanh hơn
        if (isObjectId(req.body?.sampleId)) {
            await ImageSample.updateOne(
                { _id: req.body.sampleId, label: null, source: 'search' },
                { $set: { aiGuess: { name: dishName, label: label?._id || null, confidence, model: modelName } } },
            );
        }

        return res.status(200).json({
            ai: {
                isFood: data.isFood !== false,
                dishName,
                confidence,
                description: String(data.description || '').slice(0, 200),
                label: label ? { _id: label._id, name: label.name } : null,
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

// ===================== ADMIN: NHÃN =====================

const listLabels = async (req, res) => {
    try {
        const [labels, counts, unlabeled] = await Promise.all([
            ImageLabel.find().sort({ name: 1 }).lean(),
            ImageSample.aggregate([{ $match: { label: { $ne: null } } }, { $group: { _id: '$label', count: { $sum: 1 } } }]),
            ImageSample.countDocuments({ label: null }),
        ]);
        const countMap = new Map(counts.map((c) => [String(c._id), c.count]));
        res.status(200).json({
            labels: labels.map((l) => ({
                _id: l._id,
                name: l.name,
                description: l.description,
                menuItemCount: (l.menuItems || []).length,
                sampleCount: countMap.get(String(l._id)) || 0,
            })),
            unlabeledCount: unlabeled,
        });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tải danh sách nhãn', error: error.message });
    }
};

const findOrCreateLabel = async (name, userId) => {
    const clean = String(name || '').trim().slice(0, 80);
    const normalizedName = normalizeName(clean);
    if (!normalizedName) return null;
    const existing = await ImageLabel.findOne({ normalizedName });
    if (existing) return existing;
    try {
        return await ImageLabel.create({ name: clean, normalizedName, createdBy: userId || null });
    } catch (err) {
        if (err.code === 11000) return ImageLabel.findOne({ normalizedName });
        throw err;
    }
};

const createLabel = async (req, res) => {
    try {
        const name = String(req.body?.name || '').trim();
        if (!name) return res.status(400).json({ message: 'Tên nhãn không được trống' });
        if (await ImageLabel.exists({ normalizedName: normalizeName(name) })) {
            return res.status(409).json({ message: 'Nhãn này đã tồn tại' });
        }
        const label = await ImageLabel.create({
            name: name.slice(0, 80),
            normalizedName: normalizeName(name),
            description: String(req.body?.description || '').slice(0, 300),
            createdBy: req.user._id,
        });
        res.status(201).json({ label, message: 'Đã tạo nhãn' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tạo nhãn', error: error.message });
    }
};

const updateLabel = async (req, res) => {
    try {
        if (!isObjectId(req.params.id)) return res.status(400).json({ message: 'Mã nhãn không hợp lệ' });
        const label = await ImageLabel.findById(req.params.id);
        if (!label) return res.status(404).json({ message: 'Không tìm thấy nhãn' });
        if (req.body?.name !== undefined) {
            const name = String(req.body.name).trim();
            if (!name) return res.status(400).json({ message: 'Tên nhãn không được trống' });
            const normalizedName = normalizeName(name);
            if (normalizedName !== label.normalizedName && await ImageLabel.exists({ normalizedName })) {
                return res.status(409).json({ message: 'Đã có nhãn khác trùng tên' });
            }
            label.name = name.slice(0, 80);
            label.normalizedName = normalizedName;
        }
        if (req.body?.description !== undefined) label.description = String(req.body.description).slice(0, 300);
        await label.save();
        invalidateCaches();
        res.status(200).json({ label, message: 'Đã cập nhật nhãn (huấn luyện lại để mô hình dùng tên mới)' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi cập nhật nhãn', error: error.message });
    }
};

const deleteLabel = async (req, res) => {
    try {
        if (!isObjectId(req.params.id)) return res.status(400).json({ message: 'Mã nhãn không hợp lệ' });
        const label = await ImageLabel.findByIdAndDelete(req.params.id);
        if (!label) return res.status(404).json({ message: 'Không tìm thấy nhãn' });
        const { modifiedCount } = await ImageSample.updateMany(
            { label: label._id },
            { $set: { label: null, labeledBy: null, labeledAt: null } },
        );
        invalidateCaches();
        res.status(200).json({ message: `Đã xoá nhãn — ${modifiedCount} ảnh chuyển về "chưa gán nhãn"` });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi xoá nhãn', error: error.message });
    }
};

// ===================== ADMIN: ẢNH / GÁN NHÃN =====================

const listSamples = async (req, res) => {
    try {
        const filter = {};
        if (req.query.status === 'unlabeled') filter.label = null;
        if (req.query.status === 'labeled') filter.label = { $ne: null };
        if (isObjectId(req.query.label)) filter.label = req.query.label;
        if (['menu', 'upload', 'search'].includes(req.query.source)) filter.source = req.query.source;
        const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
        const page = Math.max(Number(req.query.page) || 1, 1);
        const [samples, total] = await Promise.all([
            ImageSample.find(filter)
                .select('-embeddings')
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .populate('label', 'name')
                .populate('menuItem', 'name')
                .lean(),
            ImageSample.countDocuments(filter),
        ]);
        res.status(200).json({ samples, total, page, pages: Math.ceil(total / limit) });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tải dữ liệu ảnh', error: error.message });
    }
};

/** Đọc nhãn từ body: labelId (nhãn có sẵn) hoặc labelName (tạo mới nếu chưa có); null = bỏ nhãn */
const resolveLabelFromBody = async (body, userId) => {
    if (body.labelId === null || body.labelName === null) return { label: null };
    if (isObjectId(body.labelId)) {
        const label = await ImageLabel.findById(body.labelId);
        return label ? { label } : { error: 'Không tìm thấy nhãn' };
    }
    if (typeof body.labelName === 'string' && body.labelName.trim()) {
        return { label: await findOrCreateLabel(body.labelName, userId) };
    }
    return { label: undefined };
};

const linkMenuItem = async (labelId, menuItemId, previousLabelId) => {
    if (!menuItemId) return;
    if (previousLabelId && String(previousLabelId) !== String(labelId || '')) {
        await ImageLabel.updateOne({ _id: previousLabelId }, { $pull: { menuItems: menuItemId } });
    }
    if (labelId) await ImageLabel.updateOne({ _id: labelId }, { $addToSet: { menuItems: menuItemId } });
};

// [POST] /api/image-search/samples  { imageUrl, embeddings, embeddingModel, labelId|labelName, menuItemId?, source }
const createSample = async (req, res) => {
    try {
        const body = req.body || {};
        if (body.embeddingModel !== EMBEDDING_MODEL) return res.status(400).json({ message: 'Phiên bản mô hình nhận dạng không khớp' });
        const embeddings = parseEmbeddings(body.embeddings);
        if (!embeddings) return res.status(400).json({ message: 'Vector đặc trưng không hợp lệ' });
        if (!isValidImageUrl(body.imageUrl)) return res.status(400).json({ message: 'Đường dẫn ảnh không hợp lệ' });
        const source = body.source === 'menu' ? 'menu' : 'upload';

        let menuItem = null;
        if (source === 'menu') {
            if (!isObjectId(body.menuItemId)) return res.status(400).json({ message: 'Thiếu món trong thực đơn' });
            menuItem = await MenuItem.findById(body.menuItemId).select('_id imageUrl');
            if (!menuItem) return res.status(404).json({ message: 'Không tìm thấy món' });
            if (await ImageSample.exists({ menuItem: menuItem._id, source: 'menu', imageUrl: body.imageUrl })) {
                return res.status(409).json({ message: 'Ảnh của món này đã có trong dữ liệu' });
            }
        }

        const { label, error } = await resolveLabelFromBody(body, req.user._id);
        if (error) return res.status(404).json({ message: error });

        const sample = await ImageSample.create({
            imageUrl: body.imageUrl,
            embeddings,
            embeddingModel: EMBEDDING_MODEL,
            label: label?._id || null,
            menuItem: menuItem?._id || null,
            source,
            submittedBy: req.user._id,
            labeledBy: label ? req.user._id : null,
            labeledAt: label ? new Date() : null,
        });
        if (label && menuItem) await linkMenuItem(label._id, menuItem._id);
        invalidateCaches();
        res.status(201).json({ sample: { ...sample.toObject(), embeddings: undefined, label: label ? { _id: label._id, name: label.name } : null } });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi lưu ảnh vào dữ liệu', error: error.message });
    }
};

// [PATCH] /api/image-search/samples/:id  { labelId | labelName | labelId: null }
const updateSample = async (req, res) => {
    try {
        if (!isObjectId(req.params.id)) return res.status(400).json({ message: 'Mã ảnh không hợp lệ' });
        const sample = await ImageSample.findById(req.params.id);
        if (!sample) return res.status(404).json({ message: 'Không tìm thấy ảnh' });
        const { label, error } = await resolveLabelFromBody(req.body || {}, req.user._id);
        if (error) return res.status(404).json({ message: error });
        if (label === undefined) return res.status(400).json({ message: 'Chưa chọn nhãn' });

        const previous = sample.label;
        sample.label = label?._id || null;
        sample.labeledBy = label ? req.user._id : null;
        sample.labeledAt = label ? new Date() : null;
        await sample.save();
        await linkMenuItem(label?._id, sample.menuItem, previous);
        invalidateCaches();
        res.status(200).json({ message: label ? `Đã gán nhãn "${label.name}"` : 'Đã bỏ nhãn', label: label ? { _id: label._id, name: label.name } : null });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi gán nhãn', error: error.message });
    }
};

const deleteSample = async (req, res) => {
    try {
        if (!isObjectId(req.params.id)) return res.status(400).json({ message: 'Mã ảnh không hợp lệ' });
        const sample = await ImageSample.findByIdAndDelete(req.params.id);
        if (!sample) return res.status(404).json({ message: 'Không tìm thấy ảnh' });
        if (sample.label && sample.menuItem) {
            const stillLinked = await ImageSample.exists({ label: sample.label, menuItem: sample.menuItem });
            if (!stillLinked) await ImageLabel.updateOne({ _id: sample.label }, { $pull: { menuItems: sample.menuItem } });
        }
        invalidateCaches();
        res.status(200).json({ message: 'Đã xoá ảnh khỏi dữ liệu' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi xoá ảnh', error: error.message });
    }
};

// [GET] /api/image-search/menu-candidates — ảnh món trong thực đơn + đã đưa vào dữ liệu chưa + nhãn gợi ý
const listMenuCandidates = async (req, res) => {
    try {
        const [items, samples, labels] = await Promise.all([
            MenuItem.find({ imageUrl: { $nin: [null, ''] } }).select('name imageUrl category vendor').populate('vendor', 'name').sort({ name: 1 }).lean(),
            ImageSample.find({ source: 'menu' }).select('menuItem imageUrl label').populate('label', 'name').lean(),
            ImageLabel.find().select('name normalizedName').lean(),
        ]);
        const sampled = new Map(samples.map((s) => [`${s.menuItem}|${s.imageUrl}`, s]));
        const candidates = items.map((m) => {
            const s = sampled.get(`${m._id}|${m.imageUrl}`);
            const n = normalizeName(m.name);
            // Gợi ý: nhãn có tên dài nhất nằm trong tên món ("Phở bò" cho "Phở Bò Tái Chín")
            const suggested = labels
                .filter((l) => l.normalizedName.length >= 3 && n.includes(l.normalizedName))
                .sort((a, b) => b.normalizedName.length - a.normalizedName.length)[0];
            return {
                _id: m._id,
                name: m.name,
                imageUrl: m.imageUrl,
                category: m.category,
                vendorName: m.vendor?.name || '',
                sampleId: s?._id || null,
                label: s?.label || null,
                suggestedLabel: suggested ? { _id: suggested._id, name: suggested.name } : null,
            };
        });
        res.status(200).json({ items: candidates });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tải ảnh món', error: error.message });
    }
};

// [GET] /api/image-search/proxy?url= — tải ảnh món khi máy chủ ảnh chặn CORS (chỉ ảnh có trong thực đơn)
const proxyMenuImage = async (req, res) => {
    try {
        const url = String(req.query.url || '');
        if (!/^https?:\/\//i.test(url) || !(await MenuItem.exists({ imageUrl: url }))) {
            return res.status(400).json({ message: 'Chỉ tải được ảnh của món trong thực đơn' });
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const upstream = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'SlotHub/1.0 (image labeling)' } })
            .finally(() => clearTimeout(timer));
        const type = upstream.headers.get('content-type') || '';
        if (!upstream.ok || !type.startsWith('image/')) {
            return res.status(502).json({ message: 'Không tải được ảnh gốc' });
        }
        const buffer = Buffer.from(await upstream.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) return res.status(413).json({ message: 'Ảnh quá lớn' });
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.send(buffer);
    } catch (error) {
        return res.status(502).json({ message: 'Không tải được ảnh gốc', error: error.message });
    }
};

// ===================== ADMIN: HUẤN LUYỆN =====================

let trainingInProgress = false;

const runTrainingWorker = (data) => new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '../utils/imageClassifierWorker.js'), { workerData: data });
    worker.once('message', (msg) => (msg.ok ? resolve(msg.result) : reject(new Error(msg.error))));
    worker.once('error', reject);
    worker.once('exit', (code) => { if (code !== 0) reject(new Error(`Worker dừng với mã ${code}`)); });
});

// [POST] /api/image-search/train
const trainModel = async (req, res) => {
    if (trainingInProgress) return res.status(409).json({ message: 'Mô hình đang được huấn luyện, đợi chút nhé' });
    trainingInProgress = true;
    const started = Date.now();
    try {
        const samples = await ImageSample.find({ label: { $ne: null }, embeddingModel: EMBEDDING_MODEL })
            .select('label embeddings')
            .lean();
        const labels = await ImageLabel.find({ _id: { $in: [...new Set(samples.map((s) => String(s.label)))] } }).select('name').lean();
        const labelById = new Map(labels.map((l) => [String(l._id), l]));
        const usable = samples.filter((s) => labelById.has(String(s.label)));

        const classes = [...new Set(usable.map((s) => String(s.label)))]
            .map((id) => ({ id, name: labelById.get(id).name }))
            .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
        if (classes.length < 2) {
            return res.status(400).json({ message: 'Cần ít nhất 2 nhãn có ảnh đã gán nhãn để huấn luyện' });
        }
        const classIndex = new Map(classes.map((c, i) => [c.id, i]));

        const result = await runTrainingWorker({
            classes,
            dim: EMBEDDING_DIM,
            samples: usable.map((s) => ({ classIndex: classIndex.get(String(s.label)), views: s.embeddings })),
        });

        const weights = [];
        for (let k = 0; k < result.K; k++) weights.push(result.W.slice(k * result.D, (k + 1) * result.D));

        await ImageClassifierModel.updateMany({ isActive: true }, { $set: { isActive: false } });
        const model = await ImageClassifierModel.create({
            embeddingModel: EMBEDDING_MODEL,
            dim: result.D,
            classes: classes.map((c) => ({ label: c.id, name: c.name })),
            weights,
            bias: result.b,
            mean: result.mean,
            std: result.std,
            metrics: result.metrics,
            durationMs: Date.now() - started,
            isActive: true,
            trainedBy: req.user._id,
        });

        // Giữ 10 phiên bản gần nhất
        const old = await ImageClassifierModel.find().sort({ createdAt: -1 }).skip(10).select('_id').lean();
        if (old.length) await ImageClassifierModel.deleteMany({ _id: { $in: old.map((o) => o._id) } });

        invalidateCaches();
        res.status(201).json({
            message: 'Huấn luyện xong, mô hình mới đã được áp dụng cho tìm kiếm',
            model: { _id: model._id, createdAt: model.createdAt, classes: model.classes, metrics: model.metrics, durationMs: model.durationMs },
        });
    } catch (error) {
        console.error('❌ [ImageSearch] Lỗi huấn luyện:', error.message);
        res.status(500).json({ message: 'Lỗi huấn luyện mô hình', error: error.message });
    } finally {
        trainingInProgress = false;
    }
};

// [GET] /api/image-search/model — mô hình đang dùng + lịch sử + thống kê dữ liệu
const getModelStatus = async (req, res) => {
    try {
        const [history, labeled, unlabeled, bySource] = await Promise.all([
            ImageClassifierModel.find().sort({ createdAt: -1 }).limit(10).select('-weights -bias -mean -std').lean(),
            ImageSample.countDocuments({ label: { $ne: null } }),
            ImageSample.countDocuments({ label: null }),
            ImageSample.aggregate([{ $group: { _id: '$source', count: { $sum: 1 } } }]),
        ]);
        res.status(200).json({
            active: history.find((m) => m.isActive) || null,
            history,
            dataset: {
                labeled,
                unlabeled,
                bySource: Object.fromEntries(bySource.map((s) => [s._id, s.count])),
                embeddingModel: EMBEDDING_MODEL,
                dim: EMBEDDING_DIM,
            },
            training: trainingInProgress,
        });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tải trạng thái mô hình', error: error.message });
    }
};

module.exports = {
    EMBEDDING_MODEL,
    EMBEDDING_DIM,
    searchByImage,
    identifyWithAI,
    listLabels, createLabel, updateLabel, deleteLabel,
    listSamples, createSample, updateSample, deleteSample,
    listMenuCandidates, proxyMenuImage,
    trainModel, getModelStatus,
    normalizeName,
};
