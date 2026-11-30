import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../../api/axios';
import { appAlert, appConfirm } from '../../../utils/appAlert';
import {
  Tags, Loader2, Trash2, Check, Plus, Upload, Brain, Database, ImagePlus, RefreshCw, Pencil, X, AlertTriangle, Sparkles,
} from 'lucide-react';
import {
  EMBEDDING_MODEL, embedImage, loadImageFromFile, loadImageFromUrl, makeThumbnail, loadEmbeddingModel,
} from '../../../utils/imageEmbedding';

/**
 * Admin — Nhận dạng ảnh món: GÁN NHÃN dữ liệu và HUẤN LUYỆN mô hình (học có giám sát).
 * Vector đặc trưng (MobileNet V2) được tính ngay trên trình duyệt của admin rồi gửi lên server cùng nhãn.
 */

const TABS = [
  { id: 'menu', label: 'Ảnh món thực đơn', icon: <ImagePlus size={16} /> },
  { id: 'queue', label: 'Chờ gán nhãn', icon: <Tags size={16} /> },
  { id: 'upload', label: 'Tải ảnh huấn luyện', icon: <Upload size={16} /> },
  { id: 'dataset', label: 'Dữ liệu đã gán nhãn', icon: <Database size={16} /> },
  { id: 'train', label: 'Huấn luyện', icon: <Brain size={16} /> },
];
const SOURCE_LABEL = { menu: 'Ảnh món', upload: 'Ảnh tải lên', search: 'Ảnh khách tìm' };

const normalize = (s = '') => String(s).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const errMsg = (err, fallback) => err.response?.data?.message || err.message || fallback;

/** Ô nhập nhãn có gợi ý; trả về { labelId } nếu khớp nhãn có sẵn, ngược lại { labelName } (tạo mới) */
const labelPayload = (text, labels) => {
  const found = labels.find((l) => normalize(l.name) === normalize(text));
  return found ? { labelId: found._id } : { labelName: text.trim() };
};

const LabelInput = ({ value, onChange, placeholder = 'Nhãn, VD: Phở bò', className = '' }) => (
  <input
    list="image-label-options"
    value={value}
    onChange={(e) => onChange(e.target.value)}
    placeholder={placeholder}
    className={`portal-input-bg border portal-border rounded-xl px-3 py-2 text-sm min-w-0 ${className}`}
  />
);

const AdminImageLabeling = () => {
  const [tab, setTab] = useState('menu');
  const [labels, setLabels] = useState([]);
  const [unlabeledCount, setUnlabeledCount] = useState(0);
  const [modelStatus, setModelStatus] = useState('');

  const fetchLabels = useCallback(async () => {
    try {
      const res = await api.get('/image-search/labels');
      setLabels(res.data.labels || []);
      setUnlabeledCount(res.data.unlabeledCount || 0);
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi tải nhãn'), { type: 'error' });
    }
  }, []);

  useEffect(() => { fetchLabels(); }, [fetchLabels]);

  /** Tải MobileNet trước khi trích đặc trưng (lần đầu vài giây) */
  const ensureModel = useCallback(async () => {
    setModelStatus('Đang tải mô hình MobileNet...');
    try {
      await loadEmbeddingModel();
    } finally {
      setModelStatus('');
    }
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-black" style={{ color: 'var(--portal-text)' }}>Nhận dạng ảnh món ăn</h2>
        <p className="text-sm portal-muted mt-1">
          Gán nhãn ảnh → huấn luyện mô hình (học có giám sát) → khách tìm món bằng ảnh ở ô tìm kiếm.
          Đặc trưng ảnh: MobileNet V2 ({EMBEDDING_MODEL}); bộ phân loại: hồi quy softmax huấn luyện trên server.
        </p>
      </div>

      <LabelManager labels={labels} onChanged={fetchLabels} />

      <datalist id="image-label-options">
        {labels.map((l) => <option key={l._id} value={l.name} />)}
      </datalist>

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold transition ${tab === t.id ? 'bg-[#F27124] text-white' : 'portal-card border'}`}
          >
            {t.icon} {t.label}
            {t.id === 'queue' && unlabeledCount > 0 && (
              <span className="ml-1 bg-red-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">{unlabeledCount}</span>
            )}
          </button>
        ))}
      </div>

      {modelStatus && (
        <p className="text-sm font-bold text-[#F27124] flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> {modelStatus}</p>
      )}

      {tab === 'menu' && <MenuImagesTab labels={labels} ensureModel={ensureModel} onChanged={fetchLabels} />}
      {tab === 'queue' && <SamplesTab key="queue" mode="unlabeled" labels={labels} onChanged={fetchLabels} />}
      {tab === 'upload' && <UploadTab labels={labels} ensureModel={ensureModel} onChanged={fetchLabels} />}
      {tab === 'dataset' && <SamplesTab key="dataset" mode="labeled" labels={labels} onChanged={fetchLabels} />}
      {tab === 'train' && <TrainTab labels={labels} />}
    </div>
  );
};

// ===================== QUẢN LÝ NHÃN =====================

const LabelManager = ({ labels, onChanged }) => {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(null);
  const [editName, setEditName] = useState('');

  const create = async () => {
    if (!name.trim()) return;
    try {
      await api.post('/image-search/labels', { name });
      setName('');
      onChanged();
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi tạo nhãn'), { type: 'error' });
    }
  };

  const rename = async (id) => {
    try {
      const res = await api.patch(`/image-search/labels/${id}`, { name: editName });
      appAlert(res.data.message, { type: 'success' });
      setEditing(null);
      onChanged();
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi đổi tên'), { type: 'error' });
    }
  };

  const remove = async (label) => {
    if (!(await appConfirm(`Xoá nhãn "${label.name}"? ${label.sampleCount} ảnh sẽ chuyển về "chưa gán nhãn".`, { type: 'warning', confirmText: 'Xoá' }))) return;
    try {
      const res = await api.delete(`/image-search/labels/${label._id}`);
      appAlert(res.data.message, { type: 'success' });
      onChanged();
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi xoá nhãn'), { type: 'error' });
    }
  };

  return (
    <div className="portal-card rounded-2xl border p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h3 className="font-black flex items-center gap-2" style={{ color: 'var(--portal-text)' }}><Tags size={18} /> Nhãn (lớp món ăn) · {labels.length}</h3>
        <div className="flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
            placeholder="Tên nhãn mới, VD: Trà sữa"
            className="portal-input-bg border portal-border rounded-xl px-3 py-2 text-sm"
          />
          <button type="button" onClick={create} className="flex items-center gap-1 px-4 py-2 rounded-xl bg-[#F27124] text-white text-sm font-bold"><Plus size={16} /> Thêm</button>
        </div>
      </div>
      {labels.length === 0 ? (
        <p className="text-sm portal-muted">Chưa có nhãn. Tạo nhãn ở đây hoặc gõ tên nhãn mới khi gán nhãn ảnh.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {labels.map((l) => (
            <div key={l._id} className="flex items-center gap-1.5 border portal-border rounded-xl px-3 py-1.5 text-sm">
              {editing === l._id ? (
                <>
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} className="portal-input-bg border portal-border rounded-lg px-2 py-0.5 text-sm w-32" />
                  <button type="button" onClick={() => rename(l._id)} className="text-green-600" aria-label="Lưu"><Check size={14} /></button>
                  <button type="button" onClick={() => setEditing(null)} className="portal-muted" aria-label="Huỷ"><X size={14} /></button>
                </>
              ) : (
                <>
                  <span className="font-bold" style={{ color: 'var(--portal-text)' }}>{l.name}</span>
                  <span className={`text-xs font-bold px-1.5 rounded ${l.sampleCount < 2 ? 'bg-amber-500/10 text-amber-600' : 'bg-green-500/10 text-green-600'}`}>{l.sampleCount} ảnh</span>
                  <span className="text-xs portal-muted">{l.menuItemCount} món</span>
                  <button type="button" onClick={() => { setEditing(l._id); setEditName(l.name); }} className="portal-muted hover:text-[#F27124]" aria-label="Đổi tên"><Pencil size={13} /></button>
                  <button type="button" onClick={() => remove(l)} className="portal-muted hover:text-red-500" aria-label="Xoá"><Trash2 size={13} /></button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ===================== ẢNH MÓN TRONG THỰC ĐƠN =====================

const MenuImagesTab = ({ labels, ensureModel, onChanged }) => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState({});
  const [bulk, setBulk] = useState(null);
  const [filter, setFilter] = useState('pending');

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/image-search/menu-candidates');
      setItems(res.data.items || []);
      setDrafts((prev) => {
        const next = { ...prev };
        (res.data.items || []).forEach((it) => { if (next[it._id] === undefined) next[it._id] = it.label?.name || it.suggestedLabel?.name || ''; });
        return next;
      });
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi tải ảnh món'), { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchItems(); }, [fetchItems]);

  const addItem = async (item) => {
    const text = (drafts[item._id] || '').trim();
    if (!text) throw new Error('Chưa nhập nhãn');
    const img = await loadImageFromUrl(item.imageUrl, { useProxy: true });
    const embeddings = await embedImage(img);
    await api.post('/image-search/samples', {
      source: 'menu', menuItemId: item._id, imageUrl: item.imageUrl, embeddings, embeddingModel: EMBEDDING_MODEL, ...labelPayload(text, labels),
    });
  };

  const run = async (item, fn) => {
    setBusy((b) => ({ ...b, [item._id]: true }));
    try {
      await fn();
      await Promise.all([fetchItems(), onChanged()]);
    } catch (err) {
      appAlert(`${item.name}: ${errMsg(err, 'Lỗi')}`, { type: 'error' });
    } finally {
      setBusy((b) => ({ ...b, [item._id]: false }));
    }
  };

  const addOne = async (item) => { await ensureModel(); run(item, () => addItem(item)); };

  const relabel = (item) => run(item, () => api.patch(`/image-search/samples/${item.sampleId}`, labelPayload(drafts[item._id] || '', labels)));
  const removeSample = (item) => run(item, () => api.delete(`/image-search/samples/${item.sampleId}`));

  const addAll = async () => {
    const todo = items.filter((it) => !it.sampleId && (drafts[it._id] || '').trim());
    if (!todo.length) { appAlert('Nhập nhãn cho các ảnh muốn thêm trước nhé', { type: 'info' }); return; }
    await ensureModel();
    const failed = [];
    for (let i = 0; i < todo.length; i++) {
      setBulk({ done: i, total: todo.length, name: todo[i].name });
      try { await addItem(todo[i]); } catch (err) { failed.push(`${todo[i].name}: ${errMsg(err, 'lỗi')}`); }
    }
    setBulk(null);
    await Promise.all([fetchItems(), onChanged()]);
    appAlert(failed.length ? `Thêm xong, ${failed.length} ảnh lỗi:\n${failed.slice(0, 5).join('\n')}` : `Đã thêm ${todo.length} ảnh vào dữ liệu`, { type: failed.length ? 'warning' : 'success' });
  };

  const shown = items.filter((it) => (filter === 'pending' ? !it.sampleId : filter === 'done' ? it.sampleId : true));
  const pendingCount = items.filter((it) => !it.sampleId).length;

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-[#F27124]" size={32} /></div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2 text-sm">
          {[['pending', `Chưa đưa vào dữ liệu (${pendingCount})`], ['done', `Đã có (${items.length - pendingCount})`], ['all', 'Tất cả']].map(([id, label]) => (
            <button key={id} type="button" onClick={() => setFilter(id)} className={`px-3 py-1.5 rounded-lg font-bold ${filter === id ? 'bg-[#F27124]/10 text-[#F27124]' : 'portal-muted'}`}>{label}</button>
          ))}
        </div>
        <button type="button" disabled={!!bulk} onClick={addAll} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#F27124] text-white text-sm font-bold disabled:opacity-60">
          {bulk ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
          {bulk ? `Đang thêm ${bulk.done + 1}/${bulk.total}: ${bulk.name}` : 'Thêm tất cả ảnh đã nhập nhãn'}
        </button>
      </div>
      <p className="text-xs portal-muted">Nhãn gợi ý = nhãn có sẵn trùng một phần tên món. Nên đặt nhãn theo LOẠI món (VD "Phở bò" cho cả "Phở Bò Tái" và "Phở Bò Đặc Biệt") để mô hình học được nhiều ảnh mỗi nhãn.</p>
      {shown.length === 0 ? <p className="text-center portal-muted py-10">Không có ảnh nào.</p> : (
        <div className="grid gap-3 md:grid-cols-2">
          {shown.map((item) => (
            <div key={item._id} className="portal-card border rounded-2xl p-3 flex gap-3 items-center">
              <img src={item.imageUrl} alt={item.name} className="w-16 h-16 rounded-xl object-cover shrink-0 bg-gray-100" />
              <div className="flex-1 min-w-0 space-y-1.5">
                <p className="font-bold text-sm truncate" style={{ color: 'var(--portal-text)' }}>{item.name}</p>
                <p className="text-xs portal-muted truncate">{item.vendorName} · {item.category}{item.label ? <> · <span className="text-green-600 font-bold">nhãn: {item.label.name}</span></> : null}</p>
                <div className="flex gap-2">
                  <LabelInput value={drafts[item._id] || ''} onChange={(v) => setDrafts((d) => ({ ...d, [item._id]: v }))} className="flex-1" />
                  {busy[item._id] ? <Loader2 size={18} className="animate-spin text-[#F27124] self-center" /> : item.sampleId ? (
                    <>
                      <button type="button" onClick={() => relabel(item)} className="px-3 rounded-xl border portal-border text-xs font-bold" title="Đổi nhãn"><Check size={14} /></button>
                      <button type="button" onClick={() => removeSample(item)} className="px-3 rounded-xl bg-red-500/10 text-red-600" title="Bỏ khỏi dữ liệu"><Trash2 size={14} /></button>
                    </>
                  ) : (
                    <button type="button" onClick={() => addOne(item)} className="px-3 rounded-xl bg-[#F27124] text-white text-xs font-bold whitespace-nowrap">Thêm</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ===================== DANH SÁCH ẢNH (CHỜ GÁN NHÃN / ĐÃ GÁN NHÃN) =====================

const SamplesTab = ({ mode, labels, onChanged }) => {
  const [samples, setSamples] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [labelFilter, setLabelFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState({});

  const fetchSamples = useCallback(async (p = 1) => {
    setLoading(true);
    try {
      const params = { status: mode, page: p, limit: 24 };
      if (labelFilter) params.label = labelFilter;
      const res = await api.get('/image-search/samples', { params });
      setSamples((prev) => (p === 1 ? res.data.samples : [...prev, ...res.data.samples]));
      setTotal(res.data.total);
      setPage(p);
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi tải ảnh'), { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [mode, labelFilter]);

  useEffect(() => { fetchSamples(1); }, [fetchSamples]);

  const act = async (sample, fn) => {
    setBusy((b) => ({ ...b, [sample._id]: true }));
    try {
      await fn();
      setSamples((prev) => prev.filter((s) => s._id !== sample._id || mode === 'labeled'));
      if (mode === 'unlabeled') setTotal((t) => t - 1);
      onChanged();
      if (mode === 'labeled') fetchSamples(1);
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi'), { type: 'error' });
    } finally {
      setBusy((b) => ({ ...b, [sample._id]: false }));
    }
  };

  const assign = (sample, payload) => act(sample, () => api.patch(`/image-search/samples/${sample._id}`, payload));
  const remove = async (sample) => {
    if (!(await appConfirm('Xoá ảnh này khỏi dữ liệu?', { type: 'warning', confirmText: 'Xoá' }))) return;
    act(sample, () => api.delete(`/image-search/samples/${sample._id}`));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm portal-muted">
          {mode === 'unlabeled'
            ? 'Ảnh khách đã dùng để tìm kiếm (đã đồng ý lưu) và ảnh chưa có nhãn. Gán nhãn đúng rồi huấn luyện lại để mô hình học thêm.'
            : 'Toàn bộ ảnh đã gán nhãn — dùng để huấn luyện. Sửa nhãn sai hoặc xoá ảnh kém chất lượng tại đây.'}
          {' '}<strong>{total}</strong> ảnh.
        </p>
        <div className="flex gap-2">
          {mode === 'labeled' && (
            <select value={labelFilter} onChange={(e) => setLabelFilter(e.target.value)} className="portal-input-bg border portal-border rounded-xl px-3 py-2 text-sm">
              <option value="">Tất cả nhãn</option>
              {labels.map((l) => <option key={l._id} value={l._id}>{l.name} ({l.sampleCount})</option>)}
            </select>
          )}
          <button type="button" onClick={() => fetchSamples(1)} className="p-2 rounded-xl border portal-border" aria-label="Tải lại"><RefreshCw size={16} /></button>
        </div>
      </div>

      {loading && page === 1 ? <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-[#F27124]" size={32} /></div>
        : samples.length === 0 ? <p className="text-center portal-muted py-10">Không có ảnh nào.</p> : (
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {samples.map((s) => (
              <div key={s._id} className="portal-card border rounded-2xl p-3 space-y-2">
                <div className="flex gap-3">
                  <img src={s.imageUrl} alt="" className="w-24 h-24 rounded-xl object-cover bg-gray-100 shrink-0" />
                  <div className="min-w-0 text-xs space-y-1">
                    <span className="inline-block font-bold px-2 py-0.5 rounded-lg bg-[#F27124]/10 text-[#F27124]">{SOURCE_LABEL[s.source]}</span>
                    {s.menuItem && <p className="portal-muted truncate">Món: {s.menuItem.name}</p>}
                    {s.label && <p className="font-bold text-green-600">Nhãn: {s.label.name}</p>}
                    {s.prediction?.name && (
                      <p className="portal-muted flex items-center gap-1"><Sparkles size={11} /> Mô hình đoán: <strong>{s.prediction.name}</strong> ({pct(s.prediction.confidence)})</p>
                    )}
                    {s.aiGuess?.name && (
                      <p className="portal-muted flex items-center gap-1"><Sparkles size={11} className="text-blue-500" /> Gemini đoán: <strong>{s.aiGuess.name}</strong> ({pct(s.aiGuess.confidence)})</p>
                    )}
                    <p className="portal-muted">{new Date(s.createdAt).toLocaleString('vi-VN')}</p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <LabelInput value={drafts[s._id] ?? ''} onChange={(v) => setDrafts((d) => ({ ...d, [s._id]: v }))} placeholder={s.label ? 'Đổi sang nhãn...' : 'Gán nhãn...'} className="flex-1" />
                  {busy[s._id] ? <Loader2 size={18} className="animate-spin text-[#F27124] self-center" /> : (
                    <>
                      <button type="button" disabled={!(drafts[s._id] || '').trim()} onClick={() => assign(s, labelPayload(drafts[s._id], labels))} className="px-3 rounded-xl bg-[#F27124] text-white disabled:opacity-40" title="Lưu nhãn"><Check size={14} /></button>
                      <button type="button" onClick={() => remove(s)} className="px-3 rounded-xl bg-red-500/10 text-red-600" title="Xoá ảnh"><Trash2 size={14} /></button>
                    </>
                  )}
                </div>
                {mode === 'unlabeled' && s.aiGuess?.name && !busy[s._id] && normalize(s.aiGuess.name) !== normalize(s.prediction?.name || '') && (
                  <button type="button" onClick={() => assign(s, s.aiGuess.label ? { labelId: s.aiGuess.label } : labelPayload(s.aiGuess.name, labels))} className="w-full text-xs font-bold py-1.5 rounded-xl border border-blue-500/40 text-blue-600">
                    Gemini đoán đúng — gán "{s.aiGuess.name}"
                  </button>
                )}
                {mode === 'unlabeled' && s.prediction?.label && !busy[s._id] && (
                  <button type="button" onClick={() => assign(s, { labelId: s.prediction.label })} className="w-full text-xs font-bold py-1.5 rounded-xl border border-green-500/40 text-green-600">
                    Mô hình đoán đúng — gán "{s.prediction.name}"
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      {samples.length < total && (
        <div className="text-center">
          <button type="button" disabled={loading} onClick={() => fetchSamples(page + 1)} className="px-5 py-2 rounded-xl border portal-border text-sm font-bold">
            {loading ? 'Đang tải...' : 'Xem thêm'}
          </button>
        </div>
      )}
    </div>
  );
};

// ===================== TẢI ẢNH HUẤN LUYỆN =====================

const UploadTab = ({ labels, ensureModel, onChanged }) => {
  const [labelText, setLabelText] = useState('');
  const [files, setFiles] = useState([]);
  const [progress, setProgress] = useState(null);

  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const submit = async () => {
    if (!labelText.trim()) { appAlert('Chọn hoặc nhập nhãn cho các ảnh này', { type: 'info' }); return; }
    if (!files.length) return;
    await ensureModel();
    const label = labelPayload(labelText, labels);
    let resolvedLabel = label;
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      setProgress({ done: i, total: files.length });
      try {
        const img = await loadImageFromFile(files[i]);
        const embeddings = await embedImage(img);
        let imageUrl;
        try {
          const form = new FormData();
          form.append('image', files[i]);
          imageUrl = (await api.post('/upload', form)).data.imageUrl;
        } catch {
          imageUrl = makeThumbnail(img, 320); // Cloudinary lỗi → lưu ảnh thu nhỏ
        }
        URL.revokeObjectURL(img.src);
        const res = await api.post('/image-search/samples', { source: 'upload', imageUrl, embeddings, embeddingModel: EMBEDDING_MODEL, ...resolvedLabel });
        if (res.data.sample?.label?._id) resolvedLabel = { labelId: res.data.sample.label._id }; // nhãn mới chỉ tạo 1 lần
      } catch (err) {
        failed.push(`${files[i].name}: ${errMsg(err, 'lỗi')}`);
      }
    }
    setProgress(null);
    setFiles([]);
    onChanged();
    appAlert(failed.length ? `Có ${failed.length} ảnh lỗi:\n${failed.slice(0, 5).join('\n')}` : 'Đã thêm ảnh vào dữ liệu huấn luyện', { type: failed.length ? 'warning' : 'success' });
  };

  return (
    <div className="portal-card border rounded-2xl p-5 space-y-4">
      <p className="text-sm portal-muted">Tải nhiều ảnh thật của CÙNG một loại món (chụp ở căng tin, góc khác nhau) rồi gán chung một nhãn. Mỗi nhãn nên có ít nhất 5 ảnh.</p>
      <div className="flex flex-wrap gap-3 items-center">
        <LabelInput value={labelText} onChange={setLabelText} className="w-64" />
        <label className="flex items-center gap-2 px-4 py-2 rounded-xl border portal-border text-sm font-bold cursor-pointer">
          <ImagePlus size={16} /> Chọn ảnh
          <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { setFiles(Array.from(e.target.files || []).slice(0, 50)); e.target.value = ''; }} />
        </label>
        <button type="button" disabled={!files.length || !!progress} onClick={submit} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#F27124] text-white text-sm font-bold disabled:opacity-50">
          {progress ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
          {progress ? `Đang xử lý ${progress.done + 1}/${progress.total}` : `Thêm ${files.length || ''} ảnh`}
        </button>
      </div>
      {previews.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {previews.map((u, i) => (
            <div key={u} className="relative">
              <img src={u} alt="" className="w-20 h-20 rounded-xl object-cover" />
              {!progress && (
                <button type="button" onClick={() => setFiles((f) => f.filter((_, j) => j !== i))} className="absolute -top-1.5 -right-1.5 bg-red-500 text-white rounded-full p-0.5" aria-label="Bỏ ảnh"><X size={12} /></button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ===================== HUẤN LUYỆN =====================

const TrainTab = ({ labels }) => {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [training, setTraining] = useState(false);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    try {
      setStatus((await api.get('/image-search/model')).data);
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi tải trạng thái mô hình'), { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchStatus(); }, [fetchStatus]);

  const train = async () => {
    setTraining(true);
    try {
      const res = await api.post('/image-search/train');
      appAlert(res.data.message, { type: 'success' });
      fetchStatus();
    } catch (err) {
      appAlert(errMsg(err, 'Lỗi huấn luyện'), { type: 'error' });
    } finally {
      setTraining(false);
    }
  };

  if (loading || !status) return <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-[#F27124]" size={32} /></div>;

  const usable = labels.filter((l) => l.sampleCount > 0);
  const active = status.active;
  const m = active?.metrics || {};

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-4">
        {[
          ['Ảnh đã gán nhãn', status.dataset.labeled],
          ['Ảnh chờ gán nhãn', status.dataset.unlabeled],
          ['Nhãn có dữ liệu', usable.length],
          ['Độ chính xác (validation)', pct(m.valAccuracy)],
        ].map(([k, v]) => (
          <div key={k} className="portal-card border rounded-2xl p-4">
            <p className="text-xs portal-muted font-bold">{k}</p>
            <p className="text-2xl font-black" style={{ color: 'var(--portal-text)' }}>{v}</p>
          </div>
        ))}
      </div>

      <div className="portal-card border rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-black" style={{ color: 'var(--portal-text)' }}>Huấn luyện mô hình phân loại</h3>
            <p className="text-xs portal-muted">Tách ~20% ảnh mỗi nhãn làm tập kiểm tra (validation) để đo độ chính xác, sau đó học lại trên toàn bộ dữ liệu và áp dụng ngay cho tìm kiếm.</p>
          </div>
          <button type="button" disabled={training || status.training || usable.length < 2} onClick={train} className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#F27124] text-white font-bold disabled:opacity-50">
            {training || status.training ? <Loader2 size={18} className="animate-spin" /> : <Brain size={18} />}
            {training || status.training ? 'Đang huấn luyện...' : 'Huấn luyện'}
          </button>
        </div>
        {usable.length < 2 && <p className="text-sm text-amber-600 flex items-center gap-2"><AlertTriangle size={16} /> Cần ít nhất 2 nhãn có ảnh để huấn luyện.</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="portal-table-head"><tr><th className="text-left p-2">Nhãn</th><th className="text-right p-2">Số ảnh</th><th className="text-left p-2">Ghi chú</th></tr></thead>
            <tbody>
              {labels.map((l) => (
                <tr key={l._id} className="border-t portal-border">
                  <td className="p-2 font-bold" style={{ color: 'var(--portal-text)' }}>{l.name}</td>
                  <td className="p-2 text-right">{l.sampleCount}</td>
                  <td className="p-2 text-xs">
                    {l.sampleCount === 0 ? <span className="portal-muted">Không có ảnh — bỏ qua khi huấn luyện</span>
                      : l.sampleCount < 2 ? <span className="text-amber-600">Chỉ 1 ảnh — không đánh giá được, nên thêm ảnh</span>
                        : l.sampleCount < 5 ? <span className="text-amber-600">Nên có ≥ 5 ảnh để nhận dạng ổn định</span>
                          : <span className="text-green-600">Đủ dữ liệu</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {active && (
        <div className="portal-card border rounded-2xl p-5 space-y-3">
          <h3 className="font-black" style={{ color: 'var(--portal-text)' }}>Mô hình đang dùng · huấn luyện lúc {new Date(active.createdAt).toLocaleString('vi-VN')}</h3>
          <div className="grid gap-2 sm:grid-cols-3 text-sm">
            <p>Độ chính xác validation (top-1): <strong>{pct(m.valAccuracy)}</strong></p>
            <p>Đúng trong 3 dự đoán đầu (top-3): <strong>{pct(m.valTop3Accuracy)}</strong></p>
            <p>Độ chính xác tập train: <strong>{pct(m.trainAccuracy)}</strong></p>
            <p>Ảnh train / validation: <strong>{m.trainSamples} / {m.valSamples}</strong></p>
            <p>Số lớp: <strong>{active.classes.length}</strong> · vector huấn luyện: <strong>{m.vectors}</strong></p>
            <p>Số epoch: <strong>{m.epochs}</strong> · thời gian: <strong>{((active.durationMs || 0) / 1000).toFixed(1)}s</strong></p>
          </div>
          {m.valSamples === 0 && <p className="text-xs text-amber-600">Mỗi nhãn mới có 1 ảnh nên chưa có tập validation — độ chính xác thật chưa đo được.</p>}
          {m.perClass?.some((c) => c.val > 0) && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="portal-table-head"><tr><th className="text-left p-2">Nhãn</th><th className="text-right p-2">Ảnh</th><th className="text-right p-2">Validation đúng</th></tr></thead>
                <tbody>
                  {m.perClass.map((c) => (
                    <tr key={c.name} className="border-t portal-border">
                      <td className="p-2">{c.name}</td>
                      <td className="p-2 text-right">{c.samples}</td>
                      <td className={`p-2 text-right font-bold ${c.val && c.correct < c.val ? 'text-red-500' : 'text-green-600'}`}>{c.val ? `${c.correct}/${c.val}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {status.history.length > 1 && (
        <div className="portal-card border rounded-2xl p-5">
          <h3 className="font-black mb-2" style={{ color: 'var(--portal-text)' }}>Lịch sử huấn luyện</h3>
          <table className="w-full text-sm">
            <thead className="portal-table-head"><tr><th className="text-left p-2">Thời gian</th><th className="text-right p-2">Lớp</th><th className="text-right p-2">Ảnh</th><th className="text-right p-2">Validation</th></tr></thead>
            <tbody>
              {status.history.map((h) => (
                <tr key={h._id} className="border-t portal-border">
                  <td className="p-2">{new Date(h.createdAt).toLocaleString('vi-VN')} {h.isActive && <span className="text-xs text-green-600 font-bold">(đang dùng)</span>}</td>
                  <td className="p-2 text-right">{h.classes.length}</td>
                  <td className="p-2 text-right">{h.metrics?.totalSamples}</td>
                  <td className="p-2 text-right">{pct(h.metrics?.valAccuracy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default AdminImageLabeling;
