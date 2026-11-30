/**
 * Trích vector đặc trưng ảnh món ăn bằng MobileNet V2 (TensorFlow.js) NGAY TRÊN TRÌNH DUYỆT.
 * Thư viện (~ vài MB) chỉ được tải khi dùng lần đầu (dynamic import) → không làm nặng trang chủ.
 * Mỗi ảnh cho 3 vector: ảnh gốc, lật ngang, cắt giữa 80% (tăng cường dữ liệu cho huấn luyện,
 * và lấy trung bình dự đoán khi tìm kiếm).
 */
import api from '../api/axios';

export const EMBEDDING_MODEL = 'mobilenet_v2_1.0_224';
const MAX_SIDE = 448;

let modelPromise = null;

export const loadEmbeddingModel = () => {
  if (!modelPromise) {
    modelPromise = (async () => {
      const tf = await import('@tensorflow/tfjs');
      const mobilenet = await import('@tensorflow-models/mobilenet');
      await tf.ready();
      const model = await mobilenet.load({ version: 2, alpha: 1.0 });
      return { tf, model };
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
};

const toCanvas = (img, maxSide = MAX_SIDE) => {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
};

const normalizeVector = (arr) => {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
  const n = Math.sqrt(s) || 1;
  return Array.from(arr, (v) => Math.round((v / n) * 1e4) / 1e4);
};

/** @returns {Promise<number[][]>} 3 vector 1280 chiều (gốc, lật ngang, cắt giữa) */
export const embedImage = async (img) => {
  const { tf, model } = await loadEmbeddingModel();
  const canvas = toCanvas(img);
  const tensors = tf.tidy(() => {
    const pixels = tf.browser.fromPixels(canvas);
    const [h, w] = pixels.shape;
    const ch = Math.round(h * 0.8);
    const cw = Math.round(w * 0.8);
    const crop = tf.slice(pixels, [Math.floor((h - ch) / 2), Math.floor((w - cw) / 2), 0], [ch, cw, 3]);
    return [pixels, tf.reverse(pixels, 1), crop].map((view) => model.infer(view, true));
  });
  const vectors = await Promise.all(tensors.map((t) => t.data()));
  tensors.forEach((t) => t.dispose());
  return vectors.map(normalizeVector);
};

export const loadImageFromFile = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không đọc được ảnh')); };
  img.src = url;
});

const loadImage = (src, crossOrigin) => new Promise((resolve, reject) => {
  const img = new Image();
  if (crossOrigin) img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Không tải được ảnh'));
  img.src = src;
});

/** Ảnh món từ URL ngoài; máy chủ ảnh chặn CORS thì tải qua proxy của backend (chỉ admin) */
export const loadImageFromUrl = async (url, { useProxy = false } = {}) => {
  try {
    return await loadImage(url, true);
  } catch (err) {
    if (!useProxy) throw err;
    const res = await api.get('/image-search/proxy', { params: { url }, responseType: 'blob' });
    return loadImage(URL.createObjectURL(res.data), false);
  }
};

/** Ảnh thu nhỏ JPEG (data URL) đủ nhỏ để gửi kèm JSON (< ~45KB) */
export const makeThumbnail = (img, maxSide = 224, maxChars = 45000) => {
  const canvas = toCanvas(img, maxSide);
  let quality = 0.8;
  let data = canvas.toDataURL('image/jpeg', quality);
  while (data.length > maxChars && quality > 0.3) {
    quality -= 0.15;
    data = canvas.toDataURL('image/jpeg', quality);
  }
  return data;
};
