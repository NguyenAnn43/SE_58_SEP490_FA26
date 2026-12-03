// Chatbot giọng nói: Gemini và Edge TTS được giả lập, không gọi dịch vụ thật.
jest.mock('../../utils/geminiClient', () => ({ generateWithFallback: jest.fn() }));
jest.mock('edge-tts-universal', () => ({ Communicate: jest.fn() }));

const { generateWithFallback } = require('../../utils/geminiClient');
const { Communicate } = require('edge-tts-universal');
const { useTestDb } = require('../helpers/db');
const { makeVendor, makeItem } = require('../helpers/factory');
const { transcribeAudio, speakReply, cleanForSpeech } = require('../../controllers/voiceController');

useTestDb();

const res = () => {
  const r = { statusCode: 200, headers: {}, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (d) => { r.body = d; return r; };
  r.send = (d) => { r.body = d; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
};
const wavFile = (mimetype = 'audio/wav') => ({ buffer: Buffer.from('RIFF-fake-audio'), mimetype });
const geminiSays = (text) => generateWithFallback.mockResolvedValue({ result: { response: { text: () => text } } });

beforeEach(() => jest.clearAllMocks());

describe('Nhận dạng giọng nói (POST /api/voice/transcribe)', () => {
  test('VOICE-01 Ghi âm hợp lệ → trả về câu chữ, prompt có tên món thật làm từ vựng', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Trà Đào Cam Sả' });
    geminiSays('"Đặt cho tôi 2 Trà Đào Cam Sả"');

    const r = res();
    await transcribeAudio({ file: wavFile(), body: {} }, r);

    expect(r.statusCode).toBe(200);
    expect(r.body.text).toBe('Đặt cho tôi 2 Trà Đào Cam Sả');
    const [parts] = generateWithFallback.mock.calls[0];
    expect(parts[0].text).toContain('Trà Đào Cam Sả');
    expect(parts[1].inlineData).toEqual({ mimeType: 'audio/wav', data: Buffer.from('RIFF-fake-audio').toString('base64') });
  });

  test('VOICE-02 Không nghe được lời nói → text rỗng', async () => {
    geminiSays('KHONG_NGHE_RO');
    const r = res();
    await transcribeAudio({ file: wavFile(), body: {} }, r);
    expect(r.statusCode).toBe(200);
    expect(r.body.text).toBe('');
  });

  test('VOICE-03 Thiếu file ghi âm → 400, không gọi AI', async () => {
    const r = res();
    await transcribeAudio({ body: {} }, r);
    expect(r.statusCode).toBe(400);
    expect(generateWithFallback).not.toHaveBeenCalled();
  });

  test('VOICE-04 Định dạng không hỗ trợ (webm) → 415', async () => {
    const r = res();
    await transcribeAudio({ file: wavFile('audio/webm;codecs=opus'), body: {} }, r);
    expect(r.statusCode).toBe(415);
    expect(generateWithFallback).not.toHaveBeenCalled();
  });

  test('VOICE-05 Gemini hết lượt (429) → 429 kèm thông báo thân thiện', async () => {
    generateWithFallback.mockRejectedValue(Object.assign(new Error('[429 Too Many Requests]'), { status: 429 }));
    const r = res();
    await transcribeAudio({ file: wavFile(), body: {} }, r);
    expect(r.statusCode).toBe(429);
    expect(r.body.message).toMatch(/20 giây/);
  });
});

describe('Đọc câu trả lời (POST /api/voice/speak)', () => {
  test('VOICE-06 Có nội dung → trả audio/mpeg, văn bản đã làm sạch', async () => {
    Communicate.mockImplementation(() => ({
      stream: async function* stream() { yield { type: 'audio', data: Buffer.from([1, 2]) }; yield { type: 'audio', data: Buffer.from([3]) }; },
    }));
    const r = res();
    await speakReply({ body: { text: '🍱 Món ít calo nhất là **Gỏi cuốn** (320 kcal) giá 25.000đ' } }, r);

    expect(r.statusCode).toBe(200);
    expect(r.headers['Content-Type']).toBe('audio/mpeg');
    expect(Buffer.compare(r.body, Buffer.from([1, 2, 3]))).toBe(0);
    expect(Communicate).toHaveBeenCalledWith('Món ít calo nhất là Gỏi cuốn (320 ca lo) giá 25.000 đồng', { voice: 'vi-VN-HoaiMyNeural' });
  });

  test('VOICE-07 Nội dung rỗng (chỉ emoji) → 400', async () => {
    const r = res();
    await speakReply({ body: { text: '🍱⭐' } }, r);
    expect(r.statusCode).toBe(400);
    expect(Communicate).not.toHaveBeenCalled();
  });

  test('VOICE-09 Edge TTS treo → 504 sau thời gian chờ (frontend tự đọc bằng trình duyệt)', async () => {
    jest.useFakeTimers();
    Communicate.mockImplementation(() => ({ stream: async function* stream() { await new Promise(() => {}); } }));
    const r = res();
    const p = speakReply({ body: { text: 'Xin chào' } }, r);
    await jest.advanceTimersByTimeAsync(8000);
    await p;
    jest.useRealTimers();
    expect(r.statusCode).toBe(504);
  });

  test('VOICE-08 Làm sạch văn bản: đánh giá, giá "k", dấu ≤', () => {
    expect(cleanForSpeech('• Đánh giá 4.5/5, giá ≤ 30k')).toBe('Đánh giá 4.5 trên 5, giá không quá 30 nghìn');
  });
});
