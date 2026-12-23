import React, { useState, useEffect, useContext, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { getShared } from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import FavoriteButton from './FavoriteButton';
import PriceTag, { hasDiscount, formatDiscountEnd } from './PriceTag';
import { LOW_STOCK_LEFT } from './FoodCard';
import {
  X, Store, Flame, Plus, Minus, ShoppingCart, Star,
  Loader2, Clock, ShieldCheck, MessageSquare, Package
} from 'lucide-react';

const FoodDetailModal = ({ itemId, initialItem, onClose, onAddedToCart, onItemUpdated }) => {
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const [item, setItem] = useState(initialItem || null);
  const [loading, setLoading] = useState(!initialItem);
  const [quantity, setQuantity] = useState(1);
  const [isAdding, setIsAdding] = useState(false);

  const userId = user?._id || user?.id;

  const [reviewsFailed, setReviewsFailed] = useState(false);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  useEffect(() => {
    if (!itemId) return;
    let active = true;
    const preview = initialItem?._id === itemId ? initialItem : null;
    setQuantity(1);
    setReviewsFailed(false);
    setItem(preview);
    setLoading(!preview);
    if (preview && Array.isArray(preview.reviews)) return;
    getShared(`/menuitems/${itemId}`)
      .then(({ data }) => {
        // Keep vendor availability for the selected slot, not the current time.
        if (active) setItem(preview ? { ...preview, reviews: data.reviews } : data);
      })
      .catch(() => { if (active && preview) setReviewsFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [itemId, initialItem]);

  const hasReviewed = useMemo(() => {
    if (!userId || !item?.reviews) return false;
    return item.reviews.some((r) => {
      const rid = r.user?._id || r.user;
      return rid && String(rid) === String(userId);
    });
  }, [item?.reviews, userId]);

  const handleAdd = async () => {
    if (!user) {
      alert('Vui lòng đăng nhập để đặt món!');
      navigate('/login');
      return;
    }
    setIsAdding(true);
    try {
      const res = await api.post('/cart/add', { menuItemId: itemId, quantity });
      onAddedToCart?.(res.data?.cart || res.data);
      onClose();
    } catch (err) {
      alert(err.response?.data?.message || 'Lỗi thêm giỏ hàng');
    } finally {
      setIsAdding(false);
    }
  };

  // Đánh giá món KHÔNG gửi từ đây nữa: sinh viên đánh giá trong Lịch sử đơn hàng (đơn đã nhận món).
  // Modal này chỉ hiển thị điểm sao + các đánh giá đã có.

  if (!itemId) return null;

  const isVendorClosed = item?.vendorIsOpen === false;
  const isOutOfStock = !item || item.isAvailable === false || item.countInStock <= 0 || isVendorClosed;
  // Số phần còn lại hôm nay — giới hạn luôn số lượng được chọn
  const stockLeft = item && typeof item.countInStock === 'number' && !isOutOfStock ? item.countInStock : null;
  const reviews = [...(item?.reviews || [])].reverse().slice(0, 8);

  const reviewerName = (r) => r.name || r.user?.name || 'Khách hàng';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-gray-100 overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 z-20 w-9 h-9 rounded-full bg-white shadow-md border border-gray-100 flex items-center justify-center text-gray-600 hover:text-red-500"
        >
          <X size={20} />
        </button>

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="animate-spin text-[#F27124]" size={36} />
          </div>
        ) : !item ? (
          <div className="p-8 text-center">
            <p className="font-bold text-gray-700">Không tìm thấy món</p>
            <button type="button" onClick={onClose} className="mt-4 text-[#F27124] font-bold text-sm">
              Đóng
            </button>
          </div>
        ) : (
          <>
            <div className="relative h-40 sm:h-44 shrink-0 bg-gray-100">
              <img
                src={item.imageUrl || 'https://via.placeholder.com/400?text=Food'}
                alt={item.name}
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
              {isOutOfStock && (
                <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                  <span className="bg-white text-gray-900 px-4 py-1.5 rounded-full text-xs font-black uppercase">
                    {isVendorClosed ? 'Không nhận khung giờ' : 'Tạm hết'}
                  </span>
                </div>
              )}
              <FavoriteButton
                menuItemId={item._id}
                size={18}
                className="absolute bottom-3 right-3 z-10 w-9 h-9 rounded-full bg-white/90 shadow-md hover:bg-white"
              />
              <div className="absolute bottom-3 left-4 right-12">
                <h2 className="text-xl font-black text-white leading-tight line-clamp-2">{item.name}</h2>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  <span className="text-[11px] font-bold text-white/90 flex items-center gap-1 bg-white/20 backdrop-blur px-2 py-0.5 rounded-md">
                    <Store size={11} /> {item.vendor?.name}
                  </span>
                  {(item.rating > 0 || item.numReviews > 0) && (
                    <span className="text-[11px] font-bold text-amber-300 flex items-center gap-0.5">
                      <Star size={11} className="fill-amber-300" />
                      {item.rating?.toFixed(1) || '0'} ({item.numReviews || 0})
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-end gap-2">
                  <PriceTag item={item} size="lg" />
                  {hasDiscount(item) && (
                    <span className="mb-1 flex flex-col items-start gap-0.5">
                      <span className="bg-red-600 text-white text-xs font-black px-2 py-0.5 rounded-lg">-{item.discountPercent}%</span>
                      {item.discountEndAt && (
                        <span className="text-[10px] font-bold text-red-500">Giảm đến {formatDiscountEnd(item.discountEndAt)}</span>
                      )}
                    </span>
                  )}
                </div>
                {item.calories && (
                  <span className="text-[10px] font-bold text-orange-700 bg-orange-50 px-2 py-1 rounded-lg flex items-center gap-1">
                    <Flame size={12} /> {item.calories} kcal
                  </span>
                )}
              </div>

              {isVendorClosed && item.vendor?.openTime && (
                <p className="text-xs text-red-600 font-bold flex items-center gap-1 bg-red-50 px-3 py-2 rounded-xl">
                  <Clock size={14} /> Giờ quầy: {item.vendor.openTime} – {item.vendor.closeTime}
                </p>
              )}

              {stockLeft !== null && (
                <p data-testid="stock-left" className={`text-xs font-bold flex items-center gap-1.5 px-3 py-2 rounded-xl ${stockLeft <= LOW_STOCK_LEFT ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}>
                  <Package size={14} />
                  {stockLeft <= LOW_STOCK_LEFT ? `Chỉ còn ${stockLeft} phần hôm nay — đặt sớm kẻo hết` : `Còn ${stockLeft} phần hôm nay`}
                </p>
              )}

              <p className="text-sm text-gray-600 leading-relaxed">
                {item.description || 'Món ngon tại CanTeen — đặt nhanh, nhận đúng giờ slot.'}
              </p>

              <p className="text-[11px] text-green-700 font-bold flex items-center gap-1.5">
                <ShieldCheck size={14} /> Đảm bảo vệ sinh ATTP
              </p>

              {/* Đánh giá chỉ gửi được từ Lịch sử đơn hàng → ở đây chỉ hướng dẫn + nút mở trang Đơn hàng */}
              {user?.role === 'student' && (
                <div className="border-t border-gray-100 pt-4">
                  <p className="text-xs font-black text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <MessageSquare size={14} className="text-[#F27124]" />
                    {hasReviewed ? 'Bạn đã đánh giá món này' : 'Đánh giá món ăn'}
                  </p>
                  {hasReviewed ? (
                    <p className="text-xs text-gray-500 font-medium">Cảm ơn bạn! Mỗi món chỉ đánh giá một lần.</p>
                  ) : (
                    <div className="bg-orange-50/50 rounded-2xl p-3 border border-orange-100 flex items-center justify-between gap-3">
                      <p className="text-[11px] text-gray-600 font-medium">
                        Bạn đánh giá món trong <b>Lịch sử đơn hàng</b>, sau khi đơn có món này đã nhận thành công.
                      </p>
                      <button
                        type="button"
                        onClick={() => { onClose(); navigate('/orders'); }}
                        className="shrink-0 text-xs font-black px-3 py-2 rounded-xl bg-gray-900 text-white hover:bg-black"
                      >
                        Đơn của tôi
                      </button>
                    </div>
                  )}
                </div>
              )}

              {reviewsFailed && <p className="text-sm text-gray-500">Chưa tải được đánh giá.</p>}
              {reviews.length > 0 && (
                <div className="border-t border-gray-100 pt-3">
                  <p className="text-xs font-black text-gray-500 uppercase tracking-wider mb-2">
                    Đánh giá từ khách hàng ({item.numReviews || reviews.length})
                  </p>
                  <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                    {reviews.map((r, idx) => (
                      <div key={r._id || idx} className="bg-gray-50 rounded-xl p-2.5 text-xs">
                        <div className="flex items-center gap-1 mb-0.5">
                          {[...Array(5)].map((_, i) => (
                            <Star key={i} size={10} className={i < r.rating ? 'fill-amber-400 text-amber-400' : 'text-gray-200'} />
                          ))}
                          <span className="font-bold text-gray-700 ml-1">{reviewerName(r)}</span>
                        </div>
                        <p className="text-gray-600">{r.comment}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="shrink-0 p-4 pt-2 border-t border-gray-100 bg-gray-50/80 flex gap-3 items-center">
              <div className="flex items-center bg-white rounded-xl border border-gray-200 p-1 h-11">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={isOutOfStock || quantity <= 1}
                  className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-orange-50 disabled:opacity-40"
                >
                  <Minus size={16} />
                </button>
                <span className="w-8 text-center font-black text-sm">{quantity}</span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => (stockLeft !== null ? Math.min(stockLeft, q + 1) : q + 1))}
                  disabled={isOutOfStock || (stockLeft !== null && quantity >= stockLeft)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-orange-50 disabled:opacity-40"
                >
                  <Plus size={16} />
                </button>
              </div>
              <button
                type="button"
                onClick={handleAdd}
                disabled={isOutOfStock || isAdding}
                className={`flex-1 h-11 rounded-xl font-black text-sm flex items-center justify-center gap-2 transition-all ${
                  isOutOfStock
                    ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                    : 'bg-gradient-to-r from-[#F27124] to-[#ff985e] text-white shadow-lg shadow-orange-500/25 hover:shadow-xl active:scale-[0.98]'
                }`}
              >
                {isAdding ? <Loader2 className="animate-spin" size={18} /> : <ShoppingCart size={18} />}
                {isVendorClosed ? 'Không đặt được' : isOutOfStock ? 'Hết món' : `Thêm • ${(item.price * quantity).toLocaleString()}đ`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default FoodDetailModal;
