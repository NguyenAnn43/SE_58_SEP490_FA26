import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, X, Loader2, ImagePlus, Search, Sparkles, Store, Star } from 'lucide-react';
import api from '../api/axios';
import FoodDetailModal from './FoodDetailModal';
import { EMBEDDING_MODEL, embedImage, loadImageFromFile, makeThumbnail } from '../utils/imageEmbedding';

const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const CONSENT_KEY = 'slothub:image-search-consent';

/**
 * Nút 📷 trong ô tìm kiếm: khách chụp / chọn ảnh món ăn → trình duyệt trích đặc trưng (MobileNet)
 * → POST /api/image-search/search → nhãn dự đoán + các món phù hợp.
 */
const ImageSearchButton = ({ onSearchText, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState('pick'); // pick | loading | result | error
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [detailId, setDetailId] = useState(null);
  const [consent, setConsent] = useState(() => localStorage.getItem(CONSENT_KEY) !== '0');
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const cameraRef = useRef(null);
  const runIdRef = useRef(0);
  const aiImageRef = useRef('');
  const [ai, setAi] = useState({ status: 'idle', data: null, items: [], error: '' });

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const reset = () => {
    runIdRef.current += 1;
    setStage('pick');
    setResult(null);
    setAi({ status: 'idle', data: null, items: [], error: '' });
    aiImageRef.current = '';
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
      setStatus('Đang tải mô hình nhận dạng (lần đầu có thể mất vài giây)...');
      const img = await loadImageFromFile(file);
      setStatus('Đang phân tích hình ảnh...');
      const embeddings = await embedImage(img);
      const thumbnail = consent ? makeThumbnail(img) : undefined;
      aiImageRef.current = makeThumbnail(img, 384, 90000); // dùng nếu cần hỏi Gemini
      URL.revokeObjectURL(img.src);
      if (runId !== runIdRef.current) return;
      setStatus('Đang tìm món phù hợp...');
      const res = await api.post('/image-search/search', {
        embeddings,
        embeddingModel: EMBEDDING_MODEL,
        saveForTraining: consent,
        thumbnail,
      });
      if (runId !== runIdRef.current) return;
      setResult(res.data);
      setStage('result');
      if (res.data.aiFallback) askGemini(runId, res.data.savedSampleId);
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setStage('error');
      setError(err.response?.data?.message || 'Không phân tích được ảnh này, bạn thử ảnh khác nhé!');
    }
  };

  /** Dự phòng: mô hình tự huấn luyện chưa chắc chắn → nhờ Gemini nhận dạng ảnh */
  const askGemini = async (runId = runIdRef.current, sampleId = result?.savedSampleId) => {
    if (!aiImageRef.current) return;
    setAi({ status: 'loading', data: null, items: [], error: '' });
    try {
      const res = await api.post('/image-search/identify-ai', { image: aiImageRef.current, sampleId: sampleId || undefined });
      if (runId !== runIdRef.current) return;
      setAi({ status: 'done', data: res.data.ai, items: res.data.items || [], error: '' });
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setAi({ status: 'error', data: null, items: [], error: err.response?.data?.message || 'Gemini không nhận dạng được ảnh này' });
    }
  };

  const onFiles = (files) => analyze(files?.[0]);

  const toggleConsent = (v) => {
    setConsent(v);
    localStorage.setItem(CONSENT_KEY, v ? '1' : '0');
  };

  const top = result?.predictions?.[0];
  const aiOk = ai.status === 'done' && ai.data?.isFood && ai.data?.dishName;
  // Khi mô hình chưa chắc chắn, ưu tiên món Gemini chọn; bỏ món trùng
  const combinedItems = (() => {
    const list = aiOk && result?.aiFallback ? [...ai.items, ...(result?.items || [])] : [...(result?.items || []), ...(aiOk ? ai.items : [])];
    const seen = new Set();
    return list.filter((it) => { const id = String(it._id); if (seen.has(id)) return false; seen.add(id); return true; }).slice(0, 10);
  })();
  const searchName = aiOk && (result?.aiFallback || !top) ? (ai.data.label?.name || ai.data.dishName) : top?.name;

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
                  <button type="button" onClick={() => cameraRef.current?.click()} className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-gradient-to-r from-[#F27124] to-[#ff985e] text-white font-black text-sm shadow-md">
                    <Camera size={16} /> Chụp ảnh
                  </button>
                  <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-2 px-5 py-2.5 rounded-full border-2 border-[#F27124] text-[#F27124] font-black text-sm">
                    <ImagePlus size={16} /> Chọn ảnh
                  </button>
                </div>
              </div>
              <label className="flex items-start gap-2 mt-4 text-xs text-gray-500 cursor-pointer">
                <input type="checkbox" checked={consent} onChange={(e) => toggleConsent(e.target.checked)} className="mt-0.5 accent-[#F27124]" />
                <span>Cho phép lưu ảnh thu nhỏ để quản trị viên gán nhãn, giúp SlotAI nhận dạng chính xác hơn.</span>
              </label>
              <p className="mt-2 text-[11px] text-gray-400">Khi mô hình của SlotHub chưa chắc chắn, ảnh thu nhỏ sẽ được gửi tới Gemini (Google) để nhận dạng.</p>
            </>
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
                  {top ? (
                    <>
                      <p className="text-xs font-black uppercase tracking-wider text-gray-400 mb-1 flex items-center gap-1"><Sparkles size={12} /> SlotAI nhận dạng</p>
                      <div className="flex flex-wrap gap-2">
                        {result.predictions.map((p, i) => (
                          <span key={p.labelId} className={`text-sm font-black px-3 py-1 rounded-full ${i === 0 ? 'bg-[#F27124] text-white' : 'bg-orange-50 text-[#D95F1B]'}`}>
                            {p.name} · {Math.round(p.confidence * 100)}%
                          </span>
                        ))}
                      </div>
                      {result.lowConfidence && <p className="text-xs text-amber-600 mt-2">Mình chưa chắc chắn lắm — kết quả có kèm các món có ảnh giống nhất.</p>}
                    </>
                  ) : (
                    <p className="text-sm text-gray-600">Mô hình nhận dạng chưa được huấn luyện — đây là các món có <strong>ảnh giống nhất</strong> trong thực đơn.</p>
                  )}
                  {ai.status === 'loading' && (
                    <p className="text-xs font-bold text-[#F27124] mt-2 flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" /> Gemini đang nhận dạng thêm...</p>
                  )}
                  {ai.status === 'done' && (
                    aiOk ? (
                      <div className="mt-2 text-xs bg-blue-50 border border-blue-100 rounded-xl px-3 py-2">
                        <p className="font-black text-blue-700 flex items-center gap-1"><Sparkles size={12} /> Gemini nhận dạng: {ai.data.dishName} · {Math.round(ai.data.confidence * 100)}%</p>
                        {ai.data.description && <p className="text-blue-600 mt-0.5">{ai.data.description}</p>}
                      </div>
                    ) : <p className="text-xs text-gray-500 mt-2">Gemini: ảnh này có vẻ không phải món ăn / đồ uống.</p>
                  )}
                  {ai.status === 'error' && <p className="text-xs text-red-500 mt-2">{ai.error}</p>}
                  <div className="flex flex-wrap gap-2 mt-3">
                    {searchName && onSearchText && (
                      <button type="button" onClick={() => { onSearchText(searchName); close(); }} className="flex items-center gap-1 text-xs font-black px-3 py-1.5 rounded-full bg-gray-900 text-white">
                        <Search size={12} /> Tìm "{searchName}" trong thực đơn
                      </button>
                    )}
                    {result.aiAvailable && (ai.status === 'idle' || ai.status === 'error') && (
                      <button type="button" onClick={() => askGemini()} className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-full border border-blue-200 text-blue-700">
                        <Sparkles size={12} /> Hỏi Gemini
                      </button>
                    )}
                    <button type="button" onClick={reset} className="text-xs font-bold px-3 py-1.5 rounded-full border border-gray-200 text-gray-600">Chọn ảnh khác</button>
                  </div>
                </div>
              </div>

              {combinedItems.length === 0 ? (
                <p className="text-center text-gray-500 py-6">Chưa tìm thấy món nào phù hợp trong thực đơn 😥</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {combinedItems.map((item) => (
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
