import React, { useState, useEffect } from 'react';
import api from '../../../api/axios';
import { PlusCircle, Edit2, Trash2, Search, Loader2, Image as ImageIcon, Power, PowerOff, UtensilsCrossed, X, Star, MessageSquare, Flame, UploadCloud, Tag, Package, RotateCcw } from 'lucide-react';

/** Date/ISO → giá trị cho <input type="datetime-local"> theo giờ máy */
const toLocalInput = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** Giá trị datetime-local (giờ máy) → ISO gửi server; rỗng → null (không giới hạn) */
const localInputToIso = (value) => (value ? new Date(value).toISOString() : null);
const discountedPrice = (price, pct) => Math.round((Number(price) || 0) * (100 - (Number(pct) || 0)) / 100);
const formatDateTime = (value) => (value ? new Date(value).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '');
// Ngưỡng "sắp hết" — khớp LOW_STOCK_THRESHOLD ở backend (utils/menuStock.js)
const LOW_STOCK = 5;
// Định mức mặc định mỗi món mỗi ngày — khớp default dailyQuota trong models/MenuItem.js
const DEFAULT_QUOTA = 30;
/** Trạng thái số lượng của món: soldOut (về 0, tự ngừng nhận đơn) / low (≤ ngưỡng) / ok */
const stockState = (item) => {
  const left = Number(item.countInStock ?? 0);
  if (left <= 0) return 'soldOut';
  if (left <= LOW_STOCK) return 'low';
  return 'ok';
};

const VendorMenu = () => {
  const [menuItems, setMenuItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  // States cho Modal (Popup Thêm/Sửa)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formData, setFormData] = useState({
    name: '', price: '', description: '', imageUrl: '', category: 'Cơm', calories: '', isAvailable: true, dailyQuota: String(DEFAULT_QUOTA)
  });
  const [reviewsItem, setReviewsItem] = useState(null);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);

  // States cho tính năng AI quét calo
  const [isEstimatingCalories, setIsEstimatingCalories] = useState(false);
  const [calorieExplanation, setCalorieExplanation] = useState('');

  const categories = ['Cơm', 'Bún/Phở', 'Đồ ăn vặt', 'Đồ uống', 'Tráng miệng'];

  const resetImagePicker = () => {
    setImageFile(null);
    setImagePreview(null);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    resetImagePicker();
    setCalorieExplanation('');
    setIsEstimatingCalories(false);
  };

  // 1. Fetch dữ liệu thực đơn
  const fetchMenu = async () => {
    try {
      const res = await api.get('/vendor/menu');
      setMenuItems(res.data);
    } catch (error) {
      console.error("Lỗi lấy thực đơn:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchMenu(); }, []);

  // 2. Mở Modal Thêm mới hoặc Chỉnh sửa
  const openModal = (item = null) => {
    setCalorieExplanation('');
    setIsEstimatingCalories(false);
    if (item) {
      setEditingItem(item);
      setFormData({
        name: item.name, price: item.price, description: item.description || '',
        imageUrl: item.imageUrl, category: item.category, isAvailable: item.isAvailable,
        calories: item.calories != null ? String(item.calories) : '',
        protein: item.protein != null ? String(item.protein) : '',
        carbs: item.carbs != null ? String(item.carbs) : '',
        fat: item.fat != null ? String(item.fat) : '',
        discountPercent: item.discountPercent ? String(item.discountPercent) : '',
        discountStartAt: toLocalInput(item.discountStartAt),
        discountEndAt: toLocalInput(item.discountEndAt),
        dailyQuota: String(item.dailyQuota ?? DEFAULT_QUOTA),
        countInStock: String(item.countInStock ?? 0)
      });
    } else {
      setEditingItem(null);
      setFormData({ name: '', price: '', description: '', imageUrl: '', category: 'Cơm', calories: '', protein: '', carbs: '', fat: '', isAvailable: true, discountPercent: '', discountStartAt: '', discountEndAt: '', dailyQuota: String(DEFAULT_QUOTA), countInStock: '' });
    }
    setImageFile(null);
    setImagePreview(item?.imageUrl || null);
    setIsModalOpen(true);
  };

  const handleImageChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Vui lòng chọn file ảnh (JPG, PNG...)');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      alert('Ảnh tối đa 5MB. Vui lòng chọn ảnh nhỏ hơn.');
      return;
    }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const uploadDishImage = async () => {
    const formDataUpload = new FormData();
    formDataUpload.append('image', imageFile);
    const uploadRes = await api.post('/upload', formDataUpload, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return uploadRes.data.imageUrl;
  };

  // Tự động phân tích ảnh và tính toán calo bằng AI
  const handleEstimateCalories = async () => {
    const imageUrlFromForm = formData.imageUrl?.trim();
    if (!imageFile && !imageUrlFromForm) {
      return alert('Vui lòng chọn ảnh món ăn hoặc điền link ảnh trước khi quét calo!');
    }

    setIsEstimatingCalories(true);
    setCalorieExplanation('');
    try {
      let imageUrl = imageUrlFromForm;
      if (imageFile) {
        imageUrl = await uploadDishImage();
        // Cập nhật lại form data để không phải upload lại khi lưu món
        setFormData(prev => ({ ...prev, imageUrl }));
        setImageFile(null); // Đã lưu online, giải phóng file cục bộ
      }

      const res = await api.post('/menuitems/estimate-calories', {
        imageUrl,
        name: formData.name?.trim(),
        description: formData.description?.trim()
      });
      if (res.data?.success) {
        setFormData(prev => ({ ...prev, calories: String(res.data.calories) }));
        setCalorieExplanation(res.data.explanation);
      }
    } catch (error) {
      console.error("Lỗi quét calo bằng AI:", error);
      const serverMsg = error.response?.data?.message;
      const errorDetail = error.response?.data?.error;
      alert(serverMsg ? `${serverMsg}${errorDetail ? `\nChi tiết: ${errorDetail}` : ''}` : `Có lỗi xảy ra khi quét calo món ăn!\nChi tiết: ${error.message}`);
    } finally {
      setIsEstimatingCalories(false);
    }
  };

  // 3. Xử lý Lưu món (Thêm hoặc Sửa)
  const handleSubmit = async (e) => {
    e.preventDefault();
    const imageUrlFromForm = formData.imageUrl?.trim();
    if (!imageFile && !imageUrlFromForm) {
      return alert('Vui lòng chọn ảnh từ máy hoặc dán link ảnh món ăn!');
    }
    setIsSubmitting(true);
    try {
      let imageUrl = imageUrlFromForm;
      if (imageFile) {
        imageUrl = await uploadDishImage();
      }
      const payload = {
        ...formData,
        imageUrl,
        price: Number(formData.price),
        calories: formData.calories === '' ? '' : Number(formData.calories),
        // Giảm giá: 0 = tắt; thời gian gửi dạng ISO (giờ máy chủ quầy), bỏ trống = không giới hạn
        discountPercent: formData.discountPercent === '' || formData.discountPercent == null ? 0 : Number(formData.discountPercent),
        discountStartAt: localInputToIso(formData.discountStartAt),
        discountEndAt: localInputToIso(formData.discountEndAt),
        // Số lượng: định mức mỗi ngày; số còn lại hôm nay chỉ gửi khi sửa món (món mới = đủ định mức)
        dailyQuota: formData.dailyQuota === '' || formData.dailyQuota == null ? undefined : Number(formData.dailyQuota),
        countInStock: editingItem && formData.countInStock !== '' && formData.countInStock != null ? Number(formData.countInStock) : undefined,
      };
      if (editingItem) {
        await api.put(`/vendor/menu/${editingItem._id}`, payload);
        alert("Cập nhật món thành công!");
      } else {
        await api.post('/vendor/menu', payload);
        alert("Thêm món mới thành công!");
      }
      closeModal();
      fetchMenu(); // Tải lại danh sách
    } catch (error) {
      alert(error.response?.data?.message || 'Có lỗi xảy ra!');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 4. Bật/Tắt trạng thái "Còn hàng / Hết hàng" nhanh
  const toggleAvailability = async (id, currentStatus) => {
    try {
      await api.put(`/vendor/menu/${id}`, { isAvailable: !currentStatus });
      setMenuItems(menuItems.map(item => item._id === id ? { ...item, isAvailable: !currentStatus } : item));
    } catch (error) {
      alert("Lỗi cập nhật trạng thái!");
    }
  };

  // 4b. Nạp lại đủ định mức hôm nay (khi còn nấu được thêm)
  const refillStock = async (item) => {
    const quota = Number(item.dailyQuota ?? DEFAULT_QUOTA);
    try {
      const res = await api.put(`/vendor/menu/${item._id}`, { countInStock: quota });
      const saved = res.data?.item || {};
      setMenuItems(menuItems.map(m => m._id === item._id ? { ...m, countInStock: saved.countInStock ?? quota, stockDay: saved.stockDay } : m));
    } catch (error) {
      alert(error.response?.data?.message || 'Lỗi nạp lại số lượng!');
    }
  };

  // 5. Xóa món
  const handleDelete = async (id, name) => {
    if (!window.confirm(`Bạn có chắc muốn xóa món "${name}" khỏi thực đơn?`)) return;
    try {
      await api.delete(`/vendor/menu/${id}`);
      setMenuItems(menuItems.filter(item => item._id !== id));
    } catch (error) {
      alert("Lỗi xóa món!");
    }
  };

  const filteredMenu = menuItems.filter(item => item.name.toLowerCase().includes(searchTerm.toLowerCase()));

  if (loading) return <div className="flex justify-center items-center h-full"><Loader2 className="animate-spin text-[#F27124]" size={40} /></div>;

  return (
    <div className="animate-in fade-in duration-300">

      {/* HEADER */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-8">
        <div>
          <h2 className="text-2xl font-black flex items-center gap-2">
            <UtensilsCrossed className="text-[#F27124]" /> Quản lý Thực đơn
          </h2>
          <p className="text-sm portal-muted mt-1">
            Gian hàng của bạn đang có {menuItems.length} món ăn.
            {menuItems.filter(m => stockState(m) === 'soldOut').length > 0 && (
              <span className="text-red-400 font-bold"> · {menuItems.filter(m => stockState(m) === 'soldOut').length} món đã hết hôm nay</span>
            )}
            {menuItems.filter(m => stockState(m) === 'low').length > 0 && (
              <span className="text-amber-400 font-bold"> · {menuItems.filter(m => stockState(m) === 'low').length} món sắp hết</span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-4 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <input
              type="text" placeholder="Tìm kiếm món ăn..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)}
              className="w-full portal-card border-[var(--portal-border)] rounded-xl py-2.5 pl-10 pr-4 text-sm text-[var(--portal-text)] focus:border-[#F27124] outline-none"
            />
            <Search className="absolute left-3.5 top-2.5 portal-muted" size={16} />
          </div>
          <button
            onClick={() => openModal()}
            className="bg-[#F27124] hover:bg-[#D95F1B] text-white px-5 py-2.5 rounded-xl font-bold flex items-center gap-2 transition-all shadow-lg active:scale-95 shrink-0"
          >
            <PlusCircle size={18} /> <span className="hidden sm:inline">Thêm món mới</span>
          </button>
        </div>
      </div>

      {/* DANH SÁCH MÓN ĂN (GRID CARDS) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
        {filteredMenu.map(item => (
          <div key={item._id} className="portal-card border rounded-[1.5rem] border border-[var(--portal-border)] overflow-hidden group hover:border-[var(--portal-border)] transition-all flex flex-col">

            {/* Ảnh món ăn */}
            <div className="h-48 bg-[var(--portal-surface)] relative overflow-hidden">
              {item.imageUrl ? (
                <img src={item.imageUrl} alt={item.name} className={`w-full h-full object-cover transition-transform duration-500 group-hover:scale-110 ${(!item.isAvailable || stockState(item) === 'soldOut') && 'grayscale opacity-50'}`} />
              ) : (
                <div className="flex h-full items-center justify-center text-gray-600"><ImageIcon size={40} /></div>
              )}
              {/* Nút Bật/Tắt nhanh */}
              <button
                onClick={() => toggleAvailability(item._id, item.isAvailable)}
                className={`absolute top-3 right-3 px-3 py-1.5 rounded-lg text-xs font-black flex items-center gap-1.5 backdrop-blur-md border shadow-lg transition-all hover:scale-105 ${item.isAvailable ? 'bg-green-500/20 text-green-400 border-green-500/30 hover:bg-green-500/40' : 'bg-red-500/20 text-red-400 border-red-500/30 hover:bg-red-500/40'
                  }`}
              >
                {item.isAvailable ? <><Power size={14} /> Đang bán</> : <><PowerOff size={14} /> Tạm ngừng bán</>}
              </button>
              {item.isAvailable && stockState(item) === 'soldOut' && (
                <span className="absolute top-3 left-3 px-3 py-1.5 rounded-lg text-xs font-black bg-red-600 text-white shadow-lg">
                  Hết món hôm nay
                </span>
              )}
            </div>

            {/* Thông tin món */}
            <div className="p-5 flex-1 flex flex-col justify-between">
              <div>
                <div className="flex justify-between items-start mb-2">
                  <h3 className="font-bold text-lg line-clamp-1" title={item.name}>{item.name}</h3>
                </div>
                {item.discountPercent > 0 ? (
                  <div className="mb-2">
                    <p className="flex items-center gap-2">
                      <span className={`text-xl font-black ${item.discountActive ? 'text-red-500' : 'text-[#F27124]'}`}>
                        {(item.discountActive ? item.effectivePrice : item.price).toLocaleString()}đ
                      </span>
                      {item.discountActive && <span className="text-xs portal-muted line-through">{item.price.toLocaleString()}đ</span>}
                      <span className={`text-[11px] font-black px-1.5 py-0.5 rounded ${item.discountActive ? 'bg-red-500 text-white' : 'bg-gray-500/20 portal-muted'}`}>-{item.discountPercent}%</span>
                    </p>
                    <p className="text-[11px] portal-muted font-medium">
                      {item.discountActive
                        ? (item.discountEndAt ? `Đang giảm đến ${formatDateTime(item.discountEndAt)}` : 'Đang giảm giá (không hạn)')
                        : (item.discountStartAt && new Date(item.discountStartAt) > new Date()
                          ? `Giảm từ ${formatDateTime(item.discountStartAt)}`
                          : 'Đợt giảm giá đã kết thúc')}
                    </p>
                  </div>
                ) : (
                  <p className="text-xl font-black text-[#F27124] mb-2">{item.price.toLocaleString()}đ</p>
                )}
                <div className="flex items-center gap-2 mb-2">
                  <span className="inline-flex items-center gap-1 text-amber-400 text-xs font-bold">
                    <Star size={14} className="fill-amber-400" />
                    {item.rating ? item.rating.toFixed(1) : '—'}
                  </span>
                  <span className="portal-muted text-xs font-medium">({item.numReviews || 0} đánh giá)</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mb-3">
                  <span className="inline-block bg-[var(--portal-surface)] portal-text-secondary text-xs font-medium px-2.5 py-1 rounded-md border border-[var(--portal-border)]">
                    {item.category}
                  </span>
                  {item.calories != null && item.calories > 0 ? (
                    <span className="inline-flex items-center gap-1 bg-emerald-500/10 text-emerald-400 text-xs font-bold px-2.5 py-1 rounded-md border border-emerald-500/20">
                      <Flame size={12} /> {item.calories} kcal
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 portal-muted text-xs font-medium px-2 py-1">
                      <Flame size={12} /> Chưa ghi calo
                    </span>
                  )}
                </div>
                {(() => {
                  const state = stockState(item);
                  const left = Number(item.countInStock ?? 0);
                  const quota = Number(item.dailyQuota ?? DEFAULT_QUOTA);
                  const pct = quota > 0 ? Math.min(100, Math.round((left / quota) * 100)) : 0;
                  const color = state === 'soldOut' ? 'text-red-400' : state === 'low' ? 'text-amber-400' : 'text-emerald-400';
                  const bar = state === 'soldOut' ? 'bg-red-500' : state === 'low' ? 'bg-amber-400' : 'bg-emerald-500';
                  return (
                    <div className="mb-3 rounded-xl border border-[var(--portal-border)] bg-[var(--portal-surface)] p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-bold portal-text-secondary whitespace-nowrap"><Package size={13} /> Hôm nay</span>
                        <span className={`font-black whitespace-nowrap ${color}`}>
                          {state === 'soldOut' ? 'Hết món' : `Còn ${left}`}<span className="portal-muted font-medium"> / {quota} phần</span>
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 rounded-full bg-[var(--portal-border)] overflow-hidden">
                        <div className={`h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
                      </div>
                      {state !== 'ok' && quota > left && (
                        <button
                          type="button"
                          onClick={() => refillStock(item)}
                          className="mt-2 w-full py-1.5 rounded-lg text-[11px] font-black text-[#F27124] bg-orange-500/10 border border-orange-500/20 hover:bg-orange-500/20 flex items-center justify-center gap-1"
                        >
                          <RotateCcw size={12} /> Nạp lại đủ {quota} phần
                        </button>
                      )}
                    </div>
                  );
                })()}
                {item.reviews?.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setReviewsItem(item)}
                    className="w-full mb-3 py-2 rounded-xl text-xs font-bold text-[#F27124] bg-orange-500/10 border border-orange-500/20 hover:bg-orange-500/20 flex items-center justify-center gap-1.5"
                  >
                    <MessageSquare size={14} /> Xem đánh giá SV
                  </button>
                )}
              </div>

              <div className="flex gap-2 mt-auto pt-4 border-t border-[var(--portal-border)]">
                <button onClick={() => openModal(item)} className="flex-1 bg-[var(--portal-surface)] hover:bg-blue-500/20 portal-text-secondary hover:text-blue-400 py-2 rounded-xl font-bold flex items-center justify-center gap-2 transition-colors border border-[var(--portal-border)] hover:border-blue-500/30">
                  <Edit2 size={16} /> Sửa
                </button>
                <button onClick={() => handleDelete(item._id, item.name)} className="flex-1 bg-[var(--portal-surface)] hover:bg-red-500/20 portal-text-secondary hover:text-red-400 py-2 rounded-xl font-bold flex items-center justify-center gap-2 transition-colors border border-[var(--portal-border)] hover:border-red-500/30">
                  <Trash2 size={16} /> Xóa
                </button>
              </div>
            </div>

          </div>
        ))}
        {filteredMenu.length === 0 && (
          <div className="col-span-full py-20 text-center portal-muted portal-card border rounded-3xl border border-dashed border-[var(--portal-border)]">
            <UtensilsCrossed size={48} className="mx-auto mb-4 opacity-20" />
            <p className="text-lg font-medium">Chưa có món ăn nào trong thực đơn.</p>
          </div>
        )}
      </div>

      {/* ================= MODAL THÊM / SỬA MÓN (ĐÃ FIX SCROLL) ================= */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">

          {/* Cập nhật container: Thêm max-h-[90vh] và flex-col */}
          <div className="portal-card border rounded-[2rem] border border-[var(--portal-border)] w-full max-w-xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">

            {/* HEADER: Thêm shrink-0 để ghim cứng ở trên */}
            <div className="p-6 border-b border-[var(--portal-border)] flex justify-between items-center bg-[var(--portal-table-head)] shrink-0">
              <h3 className="text-xl font-black">{editingItem ? 'Chỉnh sửa Món ăn' : 'Thêm Món mới'}</h3>
              <button type="button" onClick={closeModal} className="portal-muted hover:text-[var(--portal-text)] p-1 bg-[var(--portal-surface)] rounded-full hover:bg-[var(--portal-surface-hover)] transition-colors"><X size={20} /></button>
            </div>

            {/* FORM: Ôm trọn phần ruột và footer, chiếm không gian còn lại */}
            <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">

              {/* BODY FORM: Thêm overflow-y-auto để cuộn mượt mà */}
              <div className="p-6 space-y-5 overflow-y-auto custom-scrollbar flex-1">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="space-y-1.5 md:col-span-2">
                    <label className="text-sm font-bold portal-text-secondary ml-1">Tên món ăn <span className="text-red-500">*</span></label>
                    <input type="text" required value={formData.name} onChange={e => setFormData({ ...formData, name: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors" placeholder="VD: Cơm Tấm Sườn Bì" />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-bold portal-text-secondary ml-1">Giá bán (VNĐ) <span className="text-red-500">*</span></label>
                    <input type="number" required min="0" value={formData.price} onChange={e => setFormData({ ...formData, price: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors" placeholder="VD: 35000" />
                  </div>

                  <div className="space-y-2 md:col-span-2 rounded-xl border border-dashed border-red-500/40 p-4">
                    <label className="text-sm font-bold portal-text-secondary flex items-center gap-1.5">
                      <Tag size={14} className="text-red-400" /> Giảm giá món (tuỳ chọn)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <span className="text-xs portal-muted font-medium">Giảm (%) — 0 hoặc trống = không giảm</span>
                        <input type="number" min="0" max="90" step="1" value={formData.discountPercent ?? ''} onChange={e => setFormData({ ...formData, discountPercent: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-2.5 text-[var(--portal-text)] focus:border-red-400 outline-none" placeholder="VD: 20" />
                      </div>
                      <div className="space-y-1">
                        <span className="text-xs portal-muted font-medium">Bắt đầu (trống = ngay)</span>
                        <input type="datetime-local" value={formData.discountStartAt ?? ''} onChange={e => setFormData({ ...formData, discountStartAt: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-3 py-2.5 text-[var(--portal-text)] focus:border-red-400 outline-none" />
                      </div>
                      <div className="space-y-1">
                        <span className="text-xs portal-muted font-medium">Kết thúc (trống = không hạn)</span>
                        <input type="datetime-local" value={formData.discountEndAt ?? ''} onChange={e => setFormData({ ...formData, discountEndAt: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-3 py-2.5 text-[var(--portal-text)] focus:border-red-400 outline-none" />
                      </div>
                    </div>
                    {Number(formData.discountPercent) > 0 && Number(formData.price) > 0 && (
                      <p className="text-xs font-bold text-red-400">
                        Giá sau giảm: {discountedPrice(formData.price, formData.discountPercent).toLocaleString()}đ
                        <span className="portal-muted font-medium"> (giá gốc {Number(formData.price).toLocaleString()}đ) — món sẽ hiện ở mục "Đang giảm giá" trên trang chủ.</span>
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-bold portal-text-secondary ml-1">Danh mục</label>
                    <select value={formData.category} onChange={e => setFormData({ ...formData, category: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors cursor-pointer">
                      {categories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>

                  <div className="space-y-2 md:col-span-2 rounded-xl border border-dashed border-emerald-500/40 p-4">
                    <label className="text-sm font-bold portal-text-secondary flex items-center gap-1.5">
                      <Package size={14} className="text-emerald-400" /> Số lượng bán mỗi ngày
                    </label>
                    <div className={`grid grid-cols-1 ${editingItem ? 'sm:grid-cols-2' : ''} gap-3`}>
                      <div className="space-y-1">
                        <span className="text-xs portal-muted font-medium">Định mức mỗi ngày (phần)</span>
                        <input type="number" required min="0" max="10000" step="1" value={formData.dailyQuota ?? ''} onChange={e => setFormData({ ...formData, dailyQuota: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-2.5 text-[var(--portal-text)] focus:border-emerald-400 outline-none" placeholder="VD: 30" />
                      </div>
                      {editingItem && (
                        <div className="space-y-1">
                          <span className="text-xs portal-muted font-medium">Còn lại hôm nay (phần)</span>
                          <input type="number" required min="0" max="10000" step="1" value={formData.countInStock ?? ''} onChange={e => setFormData({ ...formData, countInStock: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-2.5 text-[var(--portal-text)] focus:border-emerald-400 outline-none" placeholder="VD: 20" />
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] portal-muted leading-relaxed">
                      Mỗi đơn trừ số phần còn lại. Về 0 thì món tự hiện "Hết món" và ngừng nhận đơn; đầu mỗi ngày (0:00) hệ thống tự nạp lại đủ định mức.
                      Bạn được báo khi món còn ≤ {LOW_STOCK} phần và khi hết.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-bold portal-text-secondary ml-1 flex items-center gap-1.5">
                      <Flame size={14} className="text-emerald-400" /> Calo (kcal)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="0"
                        max="5000"
                        step="1"
                        value={formData.calories}
                        onChange={(e) => setFormData({ ...formData, calories: e.target.value })}
                        className="flex-1 bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors"
                        placeholder="VD: 450"
                      />
                      <button
                        type="button"
                        onClick={handleEstimateCalories}
                        disabled={isEstimatingCalories || (!imagePreview && !formData.imageUrl?.trim())}
                        className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed text-white font-bold text-xs px-4 rounded-xl flex items-center gap-1 transition-all shrink-0 shadow-md active:scale-95"
                        title="Tự động phân tích ảnh và điền số calo ước lượng"
                      >
                        {isEstimatingCalories ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          'AI Quét Calo'
                        )}
                      </button>
                    </div>
                    {calorieExplanation && (
                      <p className="text-[11px] text-emerald-600 bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-xl mt-1.5 font-medium leading-relaxed">
                        💡 <strong>Phân tích từ ảnh:</strong> {calorieExplanation}
                      </p>
                    )}
                    <p className="text-[11px] portal-muted ml-1">Giúp khách hàng & SlotAI gợi ý món healthy. Ước lượng 1 phần ăn.</p>
                  </div>

                  {/* Dinh dưỡng thêm (tuỳ chọn) — SlotAI dùng khi khách hỏi "nhiều protein", "ít béo"... */}
                  <div className="space-y-1.5 md:col-span-2">
                    <label className="text-sm font-bold portal-text-secondary ml-1">
                      Dinh dưỡng / phần <span className="portal-muted font-medium">(tuỳ chọn, gram)</span>
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {[['protein', 'Protein'], ['carbs', 'Carb'], ['fat', 'Chất béo']].map(([key, label]) => (
                        <input
                          key={key}
                          type="number"
                          min="0"
                          max="500"
                          step="0.1"
                          value={formData[key] ?? ''}
                          onChange={(e) => setFormData({ ...formData, [key]: e.target.value })}
                          className="bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-3 py-2.5 text-sm text-[var(--portal-text)] focus:border-[#F27124] outline-none"
                          placeholder={`${label} (g)`}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5 md:col-span-2">
                    <label className="text-sm font-bold portal-text-secondary ml-1">
                      Ảnh món ăn <span className="text-red-500">*</span>
                    </label>
                    <div className="flex flex-col sm:flex-row gap-4 items-stretch sm:items-center">
                      <div className="flex-1 border-2 border-dashed border-[var(--portal-border)] rounded-xl p-5 text-center hover:border-[#F27124]/50 hover:bg-orange-500/5 transition-colors relative cursor-pointer min-h-[120px] flex flex-col justify-center">
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/jpg"
                          onChange={handleImageChange}
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <UploadCloud className="mx-auto portal-muted mb-2" size={28} />
                        <p className="text-sm font-bold portal-text-secondary">Chọn ảnh từ máy tính / điện thoại</p>
                        <p className="text-[11px] portal-muted mt-1">JPG, PNG — tối đa 5MB</p>
                      </div>
                      {(imagePreview || formData.imageUrl) && (
                        <div className="w-full sm:w-28 h-28 rounded-xl overflow-hidden border border-[var(--portal-border)] shrink-0 bg-[var(--portal-surface)]">
                          <img
                            src={imagePreview || formData.imageUrl}
                            alt="Xem trước"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] portal-muted ml-1 mt-3">Hoặc dán link ảnh có sẵn (nếu không upload file):</p>
                    <input
                      type="url"
                      value={formData.imageUrl}
                      onChange={(e) => {
                        const url = e.target.value;
                        setFormData({ ...formData, imageUrl: url });
                        if (!imageFile && url.trim()) setImagePreview(url.trim());
                        if (!url.trim() && !imageFile) setImagePreview(null);
                      }}
                      className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors text-sm"
                      placeholder="https://... (tùy chọn nếu đã chọn file)"
                    />
                  </div>

                  <div className="space-y-1.5 md:col-span-2">
                    <label className="text-sm font-bold portal-text-secondary ml-1">Mô tả món ăn</label>
                    <textarea rows="2" value={formData.description} onChange={e => setFormData({ ...formData, description: e.target.value })} className="w-full bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 text-[var(--portal-text)] focus:border-[#F27124] outline-none transition-colors resize-none" placeholder="Mô tả ngắn gọn nguyên liệu..."></textarea>
                  </div>
                </div>
              </div>

              {/* FOOTER NÚT BẤM: Thêm shrink-0 để ghim chặt dưới đáy popup */}
              <div className="p-6 py-4 flex justify-end gap-3 border-t border-[var(--portal-border)] shrink-0 bg-[var(--portal-card)]">
                <button type="button" onClick={closeModal} className="px-6 py-3 rounded-xl font-bold portal-muted bg-[var(--portal-surface)] hover:bg-[var(--portal-surface-hover)] transition-colors">Hủy</button>
                <button type="submit" disabled={isSubmitting} className="px-8 py-3 rounded-xl font-black bg-[#F27124] hover:bg-[#D95F1B] transition-colors shadow-lg shadow-orange-500/20 disabled:opacity-50 flex items-center gap-2">
                  {isSubmitting && <Loader2 size={18} className="animate-spin" />}
                  {isSubmitting ? 'Đang tải ảnh & lưu...' : editingItem ? 'Lưu thay đổi' : 'Thêm món'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL XEM ĐÁNH GIÁ (Cũng đã chỉnh lại max-h cho an toàn) */}
      {reviewsItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="portal-card border rounded-[2rem] border border-[var(--portal-border)] w-full max-w-md max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="p-5 border-b border-[var(--portal-border)] flex justify-between items-start gap-3 shrink-0">
              <div>
                <h3 className="text-lg font-black line-clamp-1">{reviewsItem.name}</h3>
                <p className="text-sm text-amber-400 font-bold mt-1 flex items-center gap-1">
                  <Star size={14} className="fill-amber-400" />
                  {reviewsItem.rating?.toFixed(1) || '0'} · {reviewsItem.numReviews || 0} đánh giá
                </p>
              </div>
              <button type="button" onClick={() => setReviewsItem(null)} className="portal-muted hover:text-[var(--portal-text)] p-1 bg-[var(--portal-surface)] rounded-full">
                <X size={20} />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 custom-scrollbar flex-1">
              {[...(reviewsItem.reviews || [])].reverse().map((r, idx) => (
                <div key={r._id || idx} className="bg-[var(--portal-input-bg)] rounded-xl p-4 border border-[var(--portal-border)]">
                  <div className="flex items-center gap-1 mb-2">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star key={n} size={12} className={n <= r.rating ? 'fill-amber-400 text-amber-400' : 'text-gray-600'} />
                    ))}
                    <span className="text-sm font-bold ml-2">{r.name || 'Khách hàng'}</span>
                  </div>
                  <p className="text-sm portal-text-secondary leading-relaxed">{r.comment}</p>
                  {r.createdAt && (
                    <p className="text-[10px] portal-muted mt-2">{new Date(r.createdAt).toLocaleString('vi-VN')}</p>
                  )}
                </div>
              ))}
              {(!reviewsItem.reviews || reviewsItem.reviews.length === 0) && (
                <p className="text-center portal-muted py-8">Chưa có đánh giá nào.</p>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default VendorMenu;