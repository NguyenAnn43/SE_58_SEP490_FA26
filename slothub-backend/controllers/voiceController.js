const { Communicate } = require('edge-tts-universal');
const MenuItem = require('../models/MenuItem');
const { generateWithFallback } = require('../utils/geminiClient');

/**
 * Chatbot giọng nói (SlotAI Voice) — chỉ lo phần ÂM THANH, không đụng logic chat:
 * - POST /api/voice/transcribe : file ghi âm (WAV) → Gemini chép lại thành chữ → frontend gửi như tin nhắn gõ tay
 * - POST /api/voice/speak      : đọc câu trả lời của SlotAI bằng giọng Edge TTS
 * Trình duyệt có Web Speech API (Chrome, Edge, Safari) tự nhận dạng giọng nói, không cần gọi /transcribe.
 */

const VOICES = { vi: 'vi-VN-HoaiMyNeural', en: 'en-US-AriaNeural' };
const MAX_SPEAK_CHARS = 1500;
const ALLOWED_AUDIO = ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/aac', 'audio/flac', 'audio/aiff'];
const NO_SPEECH = 'KHONG_NGHE_RO';
const TTS_TIMEOUT_MS = 8000; // Edge TTS đôi khi treo / bị chặn (403) → trả lỗi nhanh để trình duyệt tự đọc

/** Bỏ markdown, emoji, link… và đổi ký hiệu sang chữ để giọng đọc tự nhiên */
const cleanForSpeech = (text = '', lang = 'vi') => {
    let out = String(text)
        .replace(/\*\*/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*_#`>|]/g, ' ')
        .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu, '')
        .replace(/^[\s•\-–]+/gm, '');
    if (lang === 'vi') {
        out = out
            .replace(/(\d)\s?đ(?![\p{L}])/gu, '$1 đồng')
            .replace(/(\d)\s?k(?![\p{L}])/giu, '$1 nghìn')
            .replace(/\bkcal\b/gi, 'ca lo')
            .replace(/(\d)\s?\/\s?(\d)/g, '$1 trên $2')
            .replace(/≤/g, ' không quá ')
            .replace(/≥/g, ' từ ');
    }
    return out.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
};

const friendlyAiError = (error) => {
    const status = error?.status || Number(String(error?.message || '').match(/\[(\d{3})/)?.[1]) || null;
    if (status === 429) return { status: 429, message: 'SlotAI đang bận nghe nhiều người, bạn đợi khoảng 20 giây rồi nói lại nhé! ⏳' };
    if (status === 503 || status === 504) return { status: 503, message: 'Dịch vụ nhận dạng giọng nói đang quá tải, bạn thử lại sau ít giây nhé! 🚦' };
    return { status: 500, message: 'Không nhận dạng được giọng nói, bạn thử lại hoặc gõ tin nhắn nhé!' };
};

// [POST] /api/voice/transcribe  (multipart, field "audio")
const transcribeAudio = async (req, res) => {
    const file = req.file;
    if (!file?.buffer?.length) {
        return res.status(400).json({ message: 'Không nhận được file ghi âm' });
    }
    const mimeType = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_AUDIO.includes(mimeType)) {
        return res.status(415).json({ message: 'Định dạng ghi âm không được hỗ trợ' });
    }
    const lang = req.body?.lang === 'en' ? 'en' : 'vi';

    try {
        // Tên món thật giúp Gemini nghe đúng tên riêng ("Trà Đào Cam Sả", "Cơm tấm sườn bì"...)
        const names = await MenuItem.distinct('name', { isAvailable: true });
        const vocab = names.slice(0, 300).join(', ');

        const prompt = `Chép lại CHÍNH XÁC lời nói trong đoạn ghi âm (${lang === 'en' ? 'tiếng Anh' : 'tiếng Việt'}) — đây là câu khách nói với chatbot đặt món căng tin.
Tên món có trong thực đơn (dùng đúng chính tả này nếu khách nhắc tới): ${vocab || '(chưa có)'}
Quy tắc: chỉ trả về đúng câu khách nói, có dấu đầy đủ, không thêm giải thích, không dịch, không trả lời câu hỏi.
Nếu không nghe được lời nói nào, trả về đúng chuỗi ${NO_SPEECH}.`;

        const { result } = await generateWithFallback(
            [{ text: prompt }, { inlineData: { mimeType, data: file.buffer.toString('base64') } }],
            { temperature: 0, maxOutputTokens: 2048 },
        );
        let text = String(result.response.text() || '').trim()
            .replace(/^["'“”]+|["'“”]+$/g, '')
            .trim();
        if (!text || text.includes(NO_SPEECH)) text = '';
        return res.status(200).json({ text: text.slice(0, 500) });
    } catch (error) {
        console.error('❌ [Voice] Lỗi nhận dạng giọng nói:', error.message);
        const { status, message } = friendlyAiError(error);
        return res.status(status).json({ message });
    }
};

// [POST] /api/voice/speak  { text, lang } → audio/mpeg
const speakReply = async (req, res) => {
    const lang = req.body?.lang === 'en' ? 'en' : 'vi';
    const text = cleanForSpeech(req.body?.text || '', lang).slice(0, MAX_SPEAK_CHARS);
    if (!text) {
        return res.status(400).json({ message: 'Thiếu nội dung cần đọc' });
    }
    try {
        const communicate = new Communicate(text, { voice: VOICES[lang] });
        const buffers = [];
        const collect = (async () => {
            for await (const chunk of communicate.stream()) {
                if (chunk.type === 'audio' && chunk.data) buffers.push(Buffer.from(chunk.data));
            }
        })();
        let timer;
        const timedOut = await Promise.race([
            collect.then(() => false),
            new Promise((resolve) => { timer = setTimeout(() => resolve(true), TTS_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(timer));
        if (timedOut) {
            collect.catch(() => {});
            return res.status(504).json({ message: 'Dịch vụ đọc phản hồi quá chậm' });
        }
        if (!buffers.length) {
            return res.status(503).json({ message: 'Không nhận được audio từ dịch vụ đọc' });
        }
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(Buffer.concat(buffers));
    } catch (error) {
        console.error('❌ [Voice] Lỗi đọc câu trả lời:', error.message);
        return res.status(500).json({ message: 'Lỗi dịch vụ đọc câu trả lời' });
    }
};

module.exports = { transcribeAudio, speakReply, cleanForSpeech };
