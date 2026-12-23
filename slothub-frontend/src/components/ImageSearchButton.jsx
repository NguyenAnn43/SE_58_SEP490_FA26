import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, X, Loader2, ImagePlus, Search, Sparkles, Store, Star, SwitchCamera, Aperture } from 'lucide-react';
import api from '../api/axios';
import FoodDetailModal from './FoodDetailModal';

const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;

const loadImageFromFile = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không đọc được ảnh')); };
  img.src = url;
});

/** Ảnh thu nhỏ JPEG (data URL) đủ nhỏ để gửi kèm JSON (< ~90KB) */
const makeThumbnail = (img, maxSide = 384, maxChars = 90000) => {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  let quality = 0.8;
  let data = canvas.toDataURL('image/jpeg', quality);
  while (data.length > maxChars && quality > 0.3) {
    quality -= 0.15;
    data = canvas.toDataURL('image/jpeg', quality);
  }
  return data;
};

/** Trình duyệt mở được camera trực tiếp (cần HTTPS hoặc localhost) */
const canUseLiveCamera = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** Lời nhắn dễ hiểu cho lỗi mở camera */
const cameraErrorText = (err) => {
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') return 'Bạn chưa cho phép dùng camera. Bấm biểu tượng 🔒 / camera trên thanh địa chỉ để cho phép, rồi thử lại — hoặc chọn ảnh có sẵn.';
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'Không tìm thấy camera trên thiết bị này — bạn chọn ảnh có sẵn nhé.';
  if (err?.name === 'NotReadableError') return 'Camera đang được ứng dụng khác dùng. Tắt ứng dụng đó rồi thử lại.';
  return 'Không mở được camera — bạn chọn ảnh có sẵn nhé.';
};

/**
 * Nút 📷 trong ô tìm kiếm: khách chụp / chọn ảnh món ăn → POST /api/image-search/identify-ai
 * → Gemini nhận dạng món + các món giống nhất trong thực đơn.
 */
const ImageSearchButton = ({ onSearchText, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState('pick'); // pick | camera | loading | result | error
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [detailId, setDetailId] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const cameraRef = useRef(null);
  const runIdRef = useRef(0);
  // Camera trực tiếp (getUserMedia): xem trước → bấm Chụp → lấy khung hình gửi đi nhận dạng
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [stream, setStream] = useState(null);
  const [facing, setFacing] = useState('environment');
  const [cameraCount, setCameraCount] = useState(0);
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStream(null);
    setCameraReady(false);
  };

  const startCamera = async (mode = facing) => {
    setCameraError('');
    // Trình duyệt không hỗ trợ camera trực tiếp → dùng ô chọn file có capture (điện thoại mở app camera)
    if (!canUseLiveCamera()) { cameraRef.current?.click(); return; }
    stopCamera();
    setFacing(mode);
    setStage('camera');
    const runId = ++runIdRef.current;
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      if (runId !== runIdRef.current) { s.getTracks().forEach((t) => t.stop()); return; }
      streamRef.current = s;
      setStream(s);
      const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []) || [];
      setCameraCount(devices.filter((d) => d.kind === 'videoinput').length);
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setCameraError(cameraErrorText(err));
    }
  };

  // Gắn luồng camera vào <video> khi đã hiện khung xem trước
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    v.srcObject = stream;
    const p = v.play?.();
    if (p?.catch) p.catch(() => {});
  }, [stream, stage]);

  // Tắt camera khi rời component
  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  const capturePhoto = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      stopCamera();
      if (!blob) { setStage('error'); setError('Không chụp được ảnh, bạn thử lại nhé!'); return; }
      analyze(new File([blob], 'chup-mon-an.jpg', { type: 'image/jpeg' }));
    }, 'image/jpeg', 0.9);
  };

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const reset = () => {
    runIdRef.current += 1;
    stopCamera();
    setCameraError('');
    setStage('pick');
    setResult(null);
    setError('');
    setPreview('');
  };

  const close = () => {
    reset();
    setOpen(false);
  };

  const analyze = async (file) => {
    if (!file) return;
    if (!file.type?.startsWith('image/')) {
      setStage('error');
      setError('Bạn chọn file ảnh (JPG, PNG...) nhé!');
      return;
    }
    const runId = ++runIdRef.current;
    setPreview(URL.createObjectURL(file));
    setStage('loading');
    setError('');
    try {
      setStatus('Đang chuẩn bị ảnh...');
      const img = await loadImageFromFile(file);
      const image = makeThumbnail(img);
      URL.revokeObjectURL(img.src);
      if (runId !== runIdRef.current) return;
      setStatus('SlotAI đang nhận dạng món trong ảnh...');
      const res = await api.post('/image-search/identify-ai', { image });
      if (runId !== runIdRef.current) return;
      setResult(res.data);
      setStage('result');
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setStage('error');
      setError(err.response?.data?.message || 'Không phân tích được ảnh này, bạn thử ảnh khác nhé!');
    }
  };

  const onFiles = (files) => {
    if (!files?.[0]) return;
    stopCamera();
    analyze(files[0]);
  };

  const ai = result?.ai;
  const aiOk = !!(ai?.isFood && ai?.dishName);
  const items = result?.items || [];

  const modal = open && (
    <div
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
      // Chỉ đóng khi bấm đúng nền tối — click của <input type=file> (do nút "Chọn ảnh" kích hoạt) nổi bọt lên đây
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        className="bg-white w-full sm:max-w-2xl max-h-[92vh] rounded-t-[2rem] sm:rounded-[2rem] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Tìm món bằng hình ảnh"
      >
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <div className="flex items-center gap-2">
            <div className="bg-orange-50 text-[#F27124] p-2 rounded-xl"><Camera size={20} /></div>
            <div>
              <h3 className="font-black text-lg text-gray-900 leading-tight">Tìm món bằng hình ảnh</h3>
              <p className="text-xs text-gray-500 font-medium">Chụp hoặc chọn ảnh món ăn, SlotAI tìm món giống trong thực đơn</p>
            </div>
          </div>
          <button type="button" onClick={close} className="p-2 rounded-full hover:bg-gray-100 text-gray-500" aria-label="Đóng"><X size={20} /></button>
        </div>

        <div className="p-6 overflow-y-auto">
          {stage === 'pick' && (
            <>
              <div
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); onFiles(e.dataTransfer.files); }}
                className={`border-2 border-dashed rounded-3xl p-8 text-center transition-colors ${dragOver ? 'border-[#F27124] bg-orange-50' : 'border-gray-200 bg-gray-50'}`}
              >
                <ImagePlus size={40} className="mx-auto text-[#F27124] mb-3" />
                <p className="font-bold text-gray-700">Kéo thả ảnh vào đây</p>
                <p className="text-sm text-gray-500 mb-5">hoặc</p>
                <div className="flex flex-wrap justify-center gap-3">
                  <button type="button" onClick={() => startCamera()} className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-gradient-to-r from-[#F27124] to-[#ff985e] text-white font-black text-sm shadow-md">
                    <Camera size={16} /> Chụp ảnh
                  </button>
                  <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-2 px-5 py-2.5 rounded-full border-2 border-[#F27124] text-[#F27124] font-black text-sm">
                    <ImagePlus size={16} /> Chọn ảnh
                  </button>
                </div>
              </div>
              <p className="mt-4 text-[11px] text-gray-400">Ảnh thu nhỏ được gửi tới Gemini (Google) để nhận dạng món, SlotHub không lưu ảnh của bạn.</p>
            </>
          )}

          {stage === 'camera' && (
            <div className="flex flex-col items-center">
              <div className="relative w-full max-w-md aspect-[4/3] rounded-3xl overflow-hidden bg-gray-900 shadow-inner">
                {!cameraError && (
                  <video
                    ref={videoRef}
                    data-testid="camera-preview"
                    autoPlay
                    playsInline
                    muted
                    onLoadedData={() => setCameraReady(true)}
                    className={`w-full h-full object-cover ${facing === 'user' ? '-scale-x-100' : ''}`}
                  />
                )}
                {!cameraError && !cameraReady && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-white/80 text-sm font-bold gap-2">
                    <Loader2 size={28} className="animate-spin" /> Đang mở camera...
                  </div>
                )}
                {cameraError && (
                  <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 gap-3">
                    <Camera size={32} className="text-white/60" />
                    <p className="text-sm text-white font-bold">{cameraError}</p>
                  </div>
                )}
                {!cameraError && cameraReady && (
                  <div className="pointer-events-none absolute inset-6 border-2 border-white/60 rounded-2xl" aria-hidden="true" />
                )}
              </div>
              <p className="text-xs text-gray-500 mt-3 text-center">Để món ăn nằm trong khung, đủ sáng rồi bấm <b>Chụp</b>.</p>
              <div className="flex items-center justify-center gap-3 mt-4">
                <button type="button" onClick={reset} className="px-4 py-2.5 rounded-full border border-gray-200 text-gray-600 font-bold text-sm">Huỷ</button>
                {!cameraError ? (
                  <button
                    type="button"
                    onClick={capturePhoto}
                    disabled={!cameraReady}
                    aria-label="Chụp"
                    className="flex items-center gap-2 px-6 py-3 rounded-full bg-gradient-to-r from-[#F27124] to-[#ff985e] text-white font-black text-sm shadow-lg disabled:opacity-50"
                  >
                    <Aperture size={18} /> Chụp
                  </button>
                ) : (
                  <button type="button" onClick={() => startCamera()} className="px-5 py-2.5 rounded-full bg-gray-900 text-white font-bold text-sm">Thử lại</button>
                )}
                {!cameraError && cameraCount > 1 && (
                  <button
                    type="button"
                    onClick={() => startCamera(facing === 'environment' ? 'user' : 'environment')}
                    aria-label="Đổi camera"
                    title="Đổi camera trước / sau"
                    className="p-2.5 rounded-full border border-gray-200 text-gray-600"
                  >
                    <SwitchCamera size={18} />
                  </button>
                )}
                <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 px-4 py-2.5 rounded-full border-2 border-[#F27124] text-[#F27124] font-black text-sm">
                  <ImagePlus size={16} /> Chọn ảnh
                </button>
              </div>
            </div>
          )}

          {stage === 'loading' && (
            <div className="flex flex-col items-center py-6">
              {preview && <img src={preview} alt="Ảnh đã chọn" className="w-40 h-40 object-cover rounded-3xl shadow-md mb-5" />}
              <Loader2 size={32} className="animate-spin text-[#F27124] mb-3" />
              <p className="text-sm font-bold text-gray-600">{status}</p>
            </div>
          )}

          {stage === 'error' && (
            <div className="text-center py-6">
              {preview && <img src={preview} alt="Ảnh đã chọn" className="w-32 h-32 object-cover rounded-3xl shadow-md mx-auto mb-4" />}
              <p className="text-red-500 font-bold mb-4">{error}</p>
              <button type="button" onClick={reset} className="px-5 py-2.5 rounded-full bg-gray-900 text-white font-bold text-sm">Thử ảnh khác</button>
            </div>
          )}

          {stage === 'result' && result && (
            <div>
              <div className="flex gap-4 items-start mb-5">
                {preview && <img src={preview} alt="Ảnh đã chọn" className="w-24 h-24 object-cover rounded-2xl shadow-md shrink-0" />}
                <div className="min-w-0 flex-1">
                  {aiOk ? (
                    <>
                      <p className="text-xs font-black uppercase tracking-wider text-gray-400 mb-1 flex items-center gap-1"><Sparkles size={12} /> SlotAI nhận dạng</p>
                      <span className="inline-block text-sm font-black px-3 py-1 rounded-full bg-[#F27124] text-white">
                        {ai.dishName} · {Math.round((ai.confidence || 0) * 100)}%
                      </span>
                      {ai.description && <p className="text-xs text-gray-500 mt-2">{ai.description}</p>}
                    </>
                  ) : (
                    <p className="text-sm text-gray-600">Ảnh này có vẻ không phải món ăn / đồ uống. Bạn thử chụp rõ món hơn nhé!</p>
                  )}
                  <div className="flex flex-wrap gap-2 mt-3">
                    {aiOk && onSearchText && (
                      <button type="button" onClick={() => { onSearchText(ai.dishName); close(); }} className="flex items-center gap-1 text-xs font-black px-3 py-1.5 rounded-full bg-gray-900 text-white">
                        <Search size={12} /> Tìm "{ai.dishName}" trong thực đơn
                      </button>
                    )}
                    <button type="button" onClick={reset} className="text-xs font-bold px-3 py-1.5 rounded-full border border-gray-200 text-gray-600">Chọn ảnh khác</button>
                  </div>
                </div>
              </div>

              {items.length === 0 ? (
                <p className="text-center text-gray-500 py-6">Chưa tìm thấy món nào phù hợp trong thực đơn 😥</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {items.map((item) => (
                    <button
                      key={item._id}
                      type="button"
                      onClick={() => setDetailId(String(item._id))}
                      className="flex gap-3 text-left bg-white border border-gray-100 hover:border-orange-200 hover:shadow-md rounded-2xl p-2.5 transition-all"
                    >
                      {item.imageUrl
                        ? <img src={item.imageUrl} alt={item.name} className="w-16 h-16 rounded-xl object-cover bg-gray-100 shrink-0" />
                        : <div className="w-16 h-16 rounded-xl bg-orange-50 shrink-0" />}
                      <div className="min-w-0 flex-1">
                        <p className="font-black text-sm text-gray-900 truncate">{item.name}</p>
                        <p className="text-[11px] text-gray-500 truncate flex items-center gap-1"><Store size={10} /> {item.vendor?.name}{item.vendorIsOpen === false ? ' · đang đóng' : ''}</p>
                        <p className="text-[11px] font-bold flex items-center gap-2">
                          <span className="text-[#F27124]">{vnd(item.price)}</span>
                          {item.rating != null && <span className="flex items-center gap-0.5 text-amber-600"><Star size={10} className="fill-amber-400 text-amber-400" />{item.rating}</span>}
                        </p>
                        <p className="text-[10.5px] text-orange-700 truncate">{item.matchReason}</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Tìm món bằng hình ảnh"
        aria-label="Tìm món bằng hình ảnh"
        className={`text-gray-400 hover:text-[#F27124] transition-colors p-1 rounded-full ${className}`}
      >
        <Camera size={20} />
      </button>
      {modal && !detailId && createPortal(modal, document.body)}
      {detailId && createPortal(<FoodDetailModal itemId={detailId} onClose={() => setDetailId(null)} />, document.body)}
    </>
  );
};

export default ImageSearchButton;
