/**
 * Tiện ích âm thanh cho chatbot giọng nói.
 * Trình duyệt ghi âm ra webm/ogg/mp4 tuỳ loại; Gemini không nhận webm → đổi sang WAV 16kHz mono trước khi gửi.
 */

const TARGET_RATE = 16000;

const decode = (ctx, arrayBuffer) => new Promise((resolve, reject) => {
  // Safari cũ chỉ hỗ trợ dạng callback
  const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
  if (p && typeof p.then === 'function') p.then(resolve, reject);
});

const encodeWav = (samples, sampleRate) => {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => { for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);        // kích thước khối fmt
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);        // 16 bit
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
};

/** Blob ghi âm bất kỳ → WAV 16kHz mono (nhỏ gọn, ~32KB/giây) */
export const blobToWav16k = async (blob) => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  let decoded;
  try {
    decoded = await decode(ctx, await blob.arrayBuffer());
  } finally {
    if (ctx.close) ctx.close().catch(() => {});
  }
  const length = Math.max(1, Math.ceil(decoded.duration * TARGET_RATE));
  const offline = new OfflineAudioContext(1, length, TARGET_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination); // tự trộn stereo → mono
  source.start();
  const rendered = await offline.startRendering();
  return encodeWav(rendered.getChannelData(0), TARGET_RATE);
};

/** Bỏ markdown / emoji trước khi đọc (server cũng làm sạch lại) */
export const cleanForSpeech = (text = '') => String(text)
  .replace(/\*\*/g, '')
  .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu, '')
  .replace(/^[\s•\-–]+/gm, '')
  .replace(/[ \t]+/g, ' ')
  .trim();
