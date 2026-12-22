import React, { useState, useEffect, useContext, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom'; 
import api, { getShared } from '../api/axios';
import { loadHomeMenu, getMenu } from '../api/homeMenu';
import { appAlert } from '../utils/appAlert';
import { AuthContext } from '../context/AuthContext';
import { ShoppingCart, Search, Trash2, Utensils, LogOut, ChevronDown, Wallet, Store, X, Minus, Plus, Receipt, UserCircle, Star, MessageSquare, Trophy, Clock, Heart, Package, Bell } from 'lucide-react';
import BrandLogo from '../components/BrandLogo'; 
import WalletWidget from '../components/WalletWidget';
import Footer from '../components/Footer';
import FoodCard from '../components/FoodCard';
import PriceTag, { hasDiscount } from '../components/PriceTag';
import FoodDetailModal from '../components/FoodDetailModal';
import ImageSearchButton from '../components/ImageSearchButton';
import { CART_UPDATED_EVENT } from '../components/ChatWidget';
import PickupSlotFilter from '../components/PickupSlotFilter';
import VendorStallFilter from '../components/VendorStallFilter';
import NotificationBell from '../components/NotificationBell';
import { MENU_VIEW_SLOT_STORAGE_KEY } from '../utils/vendorHours';
import { useLocale } from '../context/LocaleContext';
import LanguageToggle from '../components/LanguageToggle';

const CATEGORY_ALL = 'Tất cả';

/** Tách chuỗi thành các từ: giữ dấu (để "gà" ≠ "gạo") + bản bỏ dấu */
const toWords = (str) => String(str || '')
  .normalize('NFC').toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  .map((w) => ({ exact: w, plain: normalizeStr(w) }));

/**
 * 1 từ khoá khớp 1 từ trong văn bản khi từ đó BẮT ĐẦU bằng từ khoá
 * (gõ dở "bur" vẫn ra "burger", nhưng "ga" không khớp giữa chữ "Granola"/"Mega").
 * Có gõ dấu → so đúng dấu ("gà" chỉ ra "gà"); không gõ dấu → bỏ qua dấu ("ga" ra "gà", "gạo").
 */
const wordMatches = (q, words) => {
  const accented = q.exact !== q.plain;
  return words.some((w) => (accented ? w.exact.startsWith(q.exact) : w.plain.startsWith(q.plain)));
};

/**
 * Lọc theo từ khoá, ưu tiên TÊN MÓN:
 *  1) mọi từ khoá khớp tên món, hoặc có ít nhất 1 từ khớp tên món và các từ còn lại khớp tên quầy / danh mục
 *     ("burger campus" → Burger của Gà Rán & Burger Campus);
 *  2) không có món nào như vậy → mới tìm theo tên quầy / danh mục ("bánh mì hội an" → cả quầy).
 */
const searchItems = (items, term) => {
  const queries = toWords(term);
  if (!queries.length) return items;
  const scored = items.map((item) => {
    const nameWords = toWords(item.name);
    const otherWords = toWords(`${item.vendor?.name || ''} ${item.category || ''}`);
    const inName = queries.map((q) => wordMatches(q, nameWords));
    const inOther = queries.map((q) => wordMatches(q, otherWords));
    const byName = inName.some(Boolean) && queries.every((_, i) => inName[i] || inOther[i]);
    const byOther = queries.every((_, i) => inName[i] || inOther[i]);
    return { item, byName, byOther };
  });
  const byName = scored.filter((x) => x.byName);
  return (byName.length ? byName : scored.filter((x) => x.byOther)).map((x) => x.item);
};

const normalizeStr = (str) => {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    // Bộ gõ tiếng Việt có thể chèn dấu cách đặc biệt (NBSP) / nhiều dấu cách
    .replace(/[\s\u00a0\u200b]+/g, ' ')
    .trim();
};

/** Món đặt được ngay trong khung giờ đang xem (quầy mở + còn hàng) */
/** Nhãn trạng thái quầy hiện cạnh giờ mở cửa (theo giờ hiện tại + khung giờ đang xem) */
const getVendorBadge = (item) => {
  if (!item) return null;
  if (item.vendorOpenNow === false) {
    if (item.vendorClosedByNow === 'vendor_pause') return { label: 'Tạm nghỉ', cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500', title: item.vendorStatusNowMessage };
    if (item.vendorClosedByNow === 'admin') return { label: 'Tạm ngưng', cls: 'bg-gray-100 text-gray-600 border-gray-200', dot: 'bg-gray-400', title: item.vendorStatusNowMessage };
    return { label: 'Đã đóng cửa', cls: 'bg-red-50 text-red-600 border-red-200', dot: 'bg-red-500', title: item.vendorStatusNowMessage };
  }
  if (item.vendorIsOpen === false) return { label: 'Mở cửa · không phục vụ khung đã chọn', cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500', title: item.vendorStatusMessage };
  return { label: 'Đang mở cửa', cls: 'bg-green-50 text-green-700 border-green-200', dot: 'bg-green-500 animate-pulse', title: 'Quầy đang nhận đơn' };
};

const isOrderable = (item) => item.isAvailable !== false && item.vendorIsOpen !== false && item.countInStock !== 0;

/** Dải món nổi bật cuộn ngang: "Bán chạy hôm nay", "Đang giảm giá" */
const HighlightStrip = ({ title, hint, items, onAdd, onViewDetail }) => (
  <section className="mb-8">
    <div className="flex items-baseline justify-between gap-3 mb-3 px-1">
      <h2 className="text-lg md:text-xl font-black text-gray-900">{title}</h2>
      {hint && <span className="text-[11px] font-bold text-gray-400 text-right">{hint}</span>}
    </div>
    <div className="flex gap-4 overflow-x-auto pb-3 -mx-1 px-1 snap-x custom-scrollbar">
      {items.map((item) => (
        <div key={item._id} className="w-60 shrink-0 snap-start">
          <FoodCard item={item} onAdd={onAdd} onViewDetail={onViewDetail} />
        </div>
      ))}
    </div>
  </section>
);

const Home = () => {
  const { balance, user, logout } = useContext(AuthContext);
  const { t, translateCategory } = useLocale();
  const navigate = useNavigate(); 
  
  const [menuItems, setMenuItems] = useState([]);
  const [cart, setCart] = useState({ items: [], totalPrice: 0, vendorOpen: true, vendorStatusMessage: '' });
  const [loading, setLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState(CATEGORY_ALL);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [isWalletOpen, setIsWalletOpen] = useState(false);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [detailItem, setDetailItem] = useState(null);
  const [timeSlots, setTimeSlots] = useState([]);
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [allVendors, setAllVendors] = useState([]);
  const [hideClosedForSlot, setHideClosedForSlot] = useState(true);
  /** Quầy đang mở rộng để xem món (mặc định thu gọn hết) */
  const [expandedVendorIds, setExpandedVendorIds] = useState(() => new Set());

  /** Quầy người dùng tự thu gọn khi đang tìm kiếm / lọc 1 quầy (lúc đó quầy được mở sẵn) */
  const [collapsedVendorIds, setCollapsedVendorIds] = useState(() => new Set());
  const isAutoExpand = Boolean(searchTerm.trim()) || Boolean(selectedVendorId);

  // Đổi quầy đang lọc / từ khoá → mở sẵn lại như mặc định
  useEffect(() => {
    setCollapsedVendorIds(new Set());
  }, [selectedVendorId, searchTerm]);

  const isVendorExpanded = (vendorId) => (isAutoExpand
    ? !collapsedVendorIds.has(vendorId)
    : expandedVendorIds.has(vendorId));

  const toggleVendorExpanded = (vendorId) => {
    (isAutoExpand ? setCollapsedVendorIds : setExpandedVendorIds)((prev) => {
      const next = new Set(prev);
      if (next.has(vendorId)) next.delete(vendorId);
      else next.add(vendorId);
      return next;
    });
  };

  useEffect(() => {
    if (user?.role === 'admin') navigate('/admin', { replace: true });
    else if (user?.role === 'vendor' || user?.role === 'vendor_owner') navigate('/vendor', { replace: true }); 
  }, [user, navigate]);

  const studentId = user?.role === 'student' ? user._id || user.id : null;
  const [retry, setRetry] = useState(0);
  const [menuError, setMenuError] = useState(false);
  const menuVersion = useRef(0);
  const cartVersion = useRef(0);
  const updateCart = (next) => {
    cartVersion.current += 1;
    setCart(next);
  };

  useEffect(() => {
    let active = true;
    getShared('/vendor').then(({ data }) => {
      if (active && Array.isArray(data)) setAllVendors(data);
    }).catch(() => {}); // The menu itself includes vendor names.
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const version = ++menuVersion.current;
    setLoading(true);
    setMenuError(false);
    loadHomeMenu(localStorage.getItem(MENU_VIEW_SLOT_STORAGE_KEY))
      .then(({ slots, slotId, items }) => {
        if (menuVersion.current !== version) return;
        setTimeSlots(slots);
        setSelectedSlotId(slotId);
        setMenuItems(items);
        if (slotId) localStorage.setItem(MENU_VIEW_SLOT_STORAGE_KEY, slotId);
        else localStorage.removeItem(MENU_VIEW_SLOT_STORAGE_KEY);
      })
      .catch(() => { if (menuVersion.current === version) setMenuError(true); })
      .finally(() => { if (menuVersion.current === version) setLoading(false); });
    return () => { menuVersion.current += 1; };
  }, [retry]);

  useEffect(() => {
    const version = ++cartVersion.current;
    setCart({ items: [], totalPrice: 0, vendorOpen: true, vendorStatusMessage: '' });
    if (!studentId) return;
    getShared('/cart').then(({ data }) => {
      if (version === cartVersion.current && (data?.items || data?.cart)) setCart(data.cart || data);
    }).catch(err => console.error('Lỗi giỏ hàng:', err));
    return () => { cartVersion.current += 1; };
  }, [studentId]);

  useEffect(() => {
    const onCartUpdated = (e) => {
      if (e.detail?.items) updateCart(e.detail);
    };
    window.addEventListener(CART_UPDATED_EVENT, onCartUpdated);
    return () => window.removeEventListener(CART_UPDATED_EVENT, onCartUpdated);
  }, []);

  const handleSlotChange = async (slotId) => {
    const version = ++menuVersion.current;
    try {
      const items = await getMenu(slotId);
      if (version !== menuVersion.current) return;
      setSelectedSlotId(slotId);
      localStorage.setItem(MENU_VIEW_SLOT_STORAGE_KEY, slotId);
      setMenuItems(items);
    } catch {
      if (version === menuVersion.current) appAlert('Không tải được thực đơn. Vui lòng chọn lại khung giờ.', { type: 'error' });
    }
  };

  const selectedSlot = timeSlots.find((s) => s._id === selectedSlotId);

  const stallList = useMemo(() => {
    const menuByVendor = {};
    menuItems.forEach((item) => {
      const id = String(item.vendor?._id || item.vendor || '');
      if (!id) return;
      if (!menuByVendor[id]) {
        menuByVendor[id] = { name: item.vendor?.name, isActive: item.vendor?.isActive, hasMenu: true, isOpenInSlot: item.vendorIsOpen !== false };
      } else if (item.vendorIsOpen === false) {
        menuByVendor[id].isOpenInSlot = false;
      }
    });

    const source = allVendors.length
      ? allVendors
      : Object.entries(menuByVendor).map(([id, meta]) => ({ _id: id, name: t('orders.vendor'), ...meta }));

    return source
      .map((v) => {
        const id = String(v._id);
        const meta = menuByVendor[id];
        return {
          _id: v._id,
          name: v.name || t('orders.vendor'),
          isActive: v.isActive !== false,
          hasMenu: meta?.hasMenu ?? false,
          isOpenInSlot: meta?.isOpenInSlot ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }, [allVendors, menuItems, t]);

  const categories = [CATEGORY_ALL, ...new Set(menuItems.map(i => i.category).filter(Boolean))];
  const displayCategory = (cat) => (cat === CATEGORY_ALL ? t('common.all') : translateCategory(cat));

  const handleAddToCart = async (menuItemId) => {
    if (!user) {
        alert(t('home.loginToOrder'));
        return navigate('/login'); 
    }
    try {
      const res = await api.post('/cart/add', { menuItemId, quantity: 1 });
      updateCart(res.data.cart || res.data);
    } catch (err) {
      alert(err.response?.data?.message || t('home.cartError'));
    }
  };

  const handleUpdateQuantity = async (menuItemId, currentQuantity, change) => {
    const newQuantity = currentQuantity + change;
    if (newQuantity === 0) {
      try {
        const res = await api.delete(`/cart/remove/${menuItemId}`);
        updateCart(res.data?.cart || res.data);
      } catch (err) {}
      return;
    }
    try {
      const res = await api.post('/cart/add', { menuItemId, quantity: change });
      updateCart(res.data?.cart || res.data);
    } catch (err) {
      alert([err.response?.data?.message || t('home.qtyError'), err.response?.data?.detail].filter(Boolean).join(' '));
    }
  };

  const handleRemoveItem = async (menuItemId) => {
    try {
      const res = await api.delete(`/cart/remove/${menuItemId}`);
      updateCart(res.data.cart || res.data);
    } catch (err) {}
  };

  const filteredItems = searchItems(menuItems.filter((item) => {
    const matchCategory = selectedCategory === CATEGORY_ALL || item.category === selectedCategory;
    const vendorId = String(item.vendor?._id || item.vendor || '');
    const matchVendor = !selectedVendorId || vendorId === selectedVendorId;
    const matchSlot = !selectedSlotId || !hideClosedForSlot || item.vendorIsOpen !== false;

    return matchCategory && matchVendor && matchSlot;
  }), searchTerm);

  // ========== BÁN CHẠY + GIẢM GIÁ (API đã gắn bestsellerRank và sắp món giảm giá lên đầu) ==========
  const showHighlights = !searchTerm.trim() && selectedCategory === CATEGORY_ALL && !selectedVendorId;
  const bestsellerItems = useMemo(
    () => menuItems
      .filter((i) => i.bestsellerRank && isOrderable(i))
      .sort((a, b) => a.bestsellerRank - b.bestsellerRank)
      .slice(0, 5),
    [menuItems]
  );
  const bestsellerPeriod = bestsellerItems[0]?.bestsellerPeriod || 'today';
  const dealItems = useMemo(
    () => menuItems
      .filter((i) => hasDiscount(i) && isOrderable(i))
      .sort((a, b) => b.discountPercent - a.discountPercent)
      .slice(0, 8),
    [menuItems]
  );

  // ========== THUẬT TOÁN NHÓM & SẮP XẾP THEO RATING/SỐ MÓN ==========
  const groupedItems = useMemo(() => {
    const groups = {};
    filteredItems.forEach(item => {
      const vendorId = item.vendor?._id || item.vendor || 'unknown';
      const vendorName = item.vendor?.name || 'Gian hàng khác';
      
      if (!groups[vendorId]) {
        groups[vendorId] = {
          id: vendorId,
          name: vendorName,
          items: [],
          totalReviews: 0, 
          sumRatings: 0,   
          itemCount: 0     
        };
      }
      
      groups[vendorId].items.push(item);
      groups[vendorId].itemCount += 1;
      
      const numReviews = item.numReviews || 0;
      const rating = item.rating || 0;
      groups[vendorId].totalReviews += numReviews;
      groups[vendorId].sumRatings += (rating * numReviews);
    });

    return Object.values(groups).map(group => {
      group.avgRating = group.totalReviews > 0 ? (group.sumRatings / group.totalReviews) : 0;
      return group;
    }).sort((a, b) => {
      if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
      if (b.totalReviews !== a.totalReviews) return b.totalReviews - a.totalReviews;
      return b.itemCount - a.itemCount;
    });
  }, [filteredItems]);
  // ==================================================================

  /** Các quầy KHÔNG phục vụ khung giờ đang chọn (hiện cạnh ô "Ẩn quầy đóng") */
  const closedVendorNamesInSlot = selectedSlotId
    ? [...new Set(menuItems.filter((i) => i.vendorIsOpen === false).map((i) => i.vendor?.name).filter(Boolean))]
    : null;

  const closedHiddenCount =
    selectedSlotId && hideClosedForSlot
      ? menuItems.filter(
          (i) =>
            (selectedCategory === CATEGORY_ALL || i.category === selectedCategory) &&
            i.vendorIsOpen === false
        ).length
      : 0;

  const handleProceedToCheckout = () => {
    if (!user) {
      alert(t('home.loginToOrder'));
      return navigate('/login');
    }
    if (!cart.items?.length) {
      alert(t('home.cartEmptyLong'));
      return;
    }
    navigate('/checkout');
  };

  if (user && user.role !== 'student') return (
    <div className="flex h-screen w-full items-center justify-center bg-[#1E293B]">
      <div className="flex flex-col items-center gap-4">
        <div className="w-12 h-12 border-4 border-[#F27124] border-t-transparent rounded-full animate-spin"></div>
        <p className="text-white font-bold text-lg animate-pulse">Đang vào hệ thống quản trị...</p>
      </div>
    </div>
  );

  if (menuError) return (
    <div role="alert" className="min-h-screen grid place-content-center text-center gap-4 px-5">
      <p>Chưa tải được thực đơn. Vui lòng kiểm tra kết nối.</p>
      <button type="button" className="rounded-xl bg-orange-600 text-white font-bold p-3" onClick={() => setRetry(n => n + 1)}>Thử lại</button>
    </div>
  );

  if (loading) return (
    <div role="status" className="min-h-screen bg-gray-50">
      <span className="sr-only">{t('home.preparingMenu')}</span>
      <div aria-hidden="true" className="max-w-7xl mx-auto p-5 space-y-6 motion-safe:animate-pulse">
        <div className="flex justify-between items-center gap-6">
          <div className="w-32 h-10 rounded-xl bg-orange-100" />
          <div className="h-11 flex-1 max-w-xl rounded-full bg-gray-200" />
          <div className="w-11 h-11 bg-gray-200 rounded-full" />
        </div>
        <div className="h-16 rounded-2xl bg-gray-200" />
        <div className="h-52 rounded-3xl bg-orange-100/60" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map(i => <div className="rounded-3xl h-60 bg-gray-200" key={i} />)}
        </div>
      </div>
    </div>
  );

  return (
    <div className="bg-gradient-to-b from-orange-50/40 via-[#F8FAFC] to-[#F8FAFC] min-h-screen font-sans text-gray-800 selection:bg-[#F27124] selection:text-white flex flex-col">
      <header className="bg-white/80 backdrop-blur-xl px-4 sm:px-8 py-3 sm:py-4 flex justify-between items-center shadow-sm sticky top-0 z-50 border-b border-orange-100/50 transition-all">
        <BrandLogo size="md" onClick={() => navigate('/')} className="cursor-pointer" />
        
        <div className="relative flex-1 max-w-xl mx-4 hidden md:block group">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Search className="h-5 w-5 text-gray-400 group-focus-within:text-[#F27124] transition-colors" />
          </div>
          <input 
            type="text" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} placeholder={t('nav.searchPlaceholder')} 
            className="w-full bg-gray-100/80 border-2 border-transparent rounded-full py-3.5 pl-12 pr-20 focus:bg-white focus:border-[#F27124] focus:ring-4 focus:ring-orange-500/10 outline-none transition-all duration-300 text-sm font-semibold shadow-inner"
          />
          <ImageSearchButton onSearchText={setSearchTerm} className="absolute right-11 top-1/2 -translate-y-1/2" />
          {searchTerm && <button onClick={() => setSearchTerm('')} className="absolute right-4 top-3.5 text-gray-400 hover:text-red-500 transition-colors bg-gray-200 rounded-full p-0.5"><X size={16} /></button>}
        </div>

        <div className="flex items-center space-x-2 sm:space-x-4">
          <LanguageToggle className="hidden sm:inline-flex" />
          
          {user && user.role === 'student' && (
            <>
              {/* Header Cart Wrapper (group for hover popover) */}
              <div className="relative group">
                <button
                  onClick={() => setIsCartOpen(true)}
                  className="relative p-2.5 bg-gray-50 hover:bg-orange-50 rounded-full border border-gray-200 cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all text-gray-600 hover:text-[#F27124] flex items-center justify-center"
                >
                  <ShoppingCart size={18} className="group-hover:scale-110 transition-transform" />
                  {cart.items?.length > 0 && (
                    <span className="absolute -top-1 -right-1 bg-[#F27124] text-white font-black text-[9px] w-5 h-5 rounded-full flex items-center justify-center border-2 border-white shadow-sm">
                      {cart.items.reduce((sum, item) => sum + item.quantity, 0)}
                    </span>
                  )}
                </button>

                {/* Desktop Hover Popover (Shopee Style) */}
                <div className="absolute right-0 mt-3 w-80 bg-white rounded-2xl shadow-2xl border border-gray-100 p-4 z-50 pointer-events-none opacity-0 invisible group-hover:pointer-events-auto group-hover:opacity-100 group-hover:visible transition-all duration-200 origin-top-right transform scale-95 group-hover:scale-100 hidden lg:block">
                  {/* Caret pointing up */}
                  <div className="absolute right-4 -top-2 w-4 h-4 bg-white border-t border-l border-gray-100 rotate-45"></div>

                  <div className="relative z-10">
                    <p className="text-xs font-bold text-gray-400 mb-3 uppercase tracking-wider">Món ăn mới thêm</p>

                    {!cart.items || cart.items.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-6">
                        <ShoppingCart size={32} className="text-gray-300 mb-2" />
                        <p className="text-xs text-gray-500 font-bold">Giỏ hàng trống</p>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-3 max-h-[220px] overflow-y-auto pr-1 custom-scrollbar">
                          {cart.items.slice(0, 3).map(i => (
                            <div key={i.menuItem?._id} className="flex gap-2.5 items-center bg-gray-50/50 p-2 rounded-xl border border-gray-100">
                              <img src={i.menuItem?.imageUrl || 'https://via.placeholder.com/50'} className="w-10 h-10 rounded-lg object-cover border border-gray-100 shrink-0" alt="thumb" />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-bold text-gray-800 truncate">{i.menuItem?.name}</p>
                                <p className="text-[10px] text-gray-400 font-bold mt-0.5">Số lượng: {i.quantity}</p>
                              </div>
                              <span className="text-xs font-black text-[#F27124] shrink-0">{(i.menuItem?.price * i.quantity).toLocaleString()}đ</span>
                            </div>
                          ))}
                          {cart.items.length > 3 && (
                            <p className="text-[10px] text-center text-gray-400 font-bold pt-1">và {cart.items.length - 3} món khác...</p>
                          )}
                        </div>

                        <div className="flex justify-between items-center mt-4 pt-3 border-t border-gray-100">
                          <span className="text-xs text-gray-500 font-bold">
                            {cart.items.reduce((sum, item) => sum + item.quantity, 0)} {t('home.items')}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsCartOpen(true);
                            }}
                            className="bg-gray-900 text-white font-black text-xs px-4 py-2 rounded-xl shadow-md hover:bg-black transition-colors"
                          >
                            Xem Giỏ Hàng
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* UC-08: chuông thông báo của sinh viên */}
              <NotificationBell />

              {/* Wallet Widget Trigger */}
              <div 
                onClick={() => setIsWalletOpen(true)} 
                className="flex items-center gap-1.5 sm:gap-2 bg-gradient-to-r from-orange-50 to-white px-3 sm:px-5 py-2.5 rounded-full border border-orange-200 shadow-sm cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all group"
              >
                <Wallet size={18} className="text-[#F27124] group-hover:animate-bounce" />
                <span className="font-black text-[#D95F1B] text-xs sm:text-sm">{balance?.toLocaleString() || 0}đ</span>
              </div>
            </>
          )}

          {!user ? (
            <button onClick={() => navigate('/login')} className="bg-gradient-to-r from-[#F27124] to-[#D95F1B] text-white px-6 sm:px-8 py-3 rounded-full font-black shadow-lg shadow-orange-500/30 hover:shadow-orange-500/50 transition-all hover:-translate-y-0.5 active:translate-y-0 text-sm sm:text-base">
              {t('nav.login')}
            </button>
          ) : (
            <div className="relative">
              <button onClick={() => setShowUserMenu(!showUserMenu)} className="flex items-center gap-1 sm:gap-3 bg-white border border-gray-200 p-1 pr-1 sm:pr-4 rounded-full font-bold text-gray-700 hover:bg-gray-50 hover:shadow-md transition-all">
                {user?.avatar ? (
                  <img src={user.avatar} alt="Avatar" className="w-10 h-10 rounded-full border-2 border-white object-cover shadow-sm" referrerPolicy="no-referrer" />
                ) : (
                  <div className="w-10 h-10 bg-gradient-to-br from-[#F27124] to-[#ff985e] text-white rounded-full flex items-center justify-center text-sm font-black shadow-inner border-2 border-white">
                      {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
                  </div>
                )}
                <span className="text-sm line-clamp-1 max-w-[100px] hidden sm:inline">{user?.name || t('common.student')}</span>
                <ChevronDown size={16} className={`text-gray-400 transition-transform duration-300 hidden sm:inline ${showUserMenu ? 'rotate-180' : ''}`} />
              </button>

              {showUserMenu && (
                <div className="absolute right-0 mt-4 w-72 bg-white rounded-[2rem] shadow-2xl shadow-gray-400/20 border border-gray-100 py-3 z-50 animate-in fade-in slide-in-from-top-4 duration-200">
                  <div className="px-5 py-4 border-b border-gray-50 mb-2 flex items-center gap-4">
                      {user?.avatar ? (
                        <img src={user.avatar} alt="Avatar" className="w-14 h-14 rounded-full border-2 border-orange-100 object-cover shadow-sm" referrerPolicy="no-referrer" />
                      ) : (
                        <div className="w-14 h-14 bg-orange-50 text-[#F27124] border border-orange-100 rounded-full flex items-center justify-center text-2xl font-black">
                          {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
                        </div>
                      )}
                      <div className="flex-1">
                        <p className="text-base font-extrabold text-gray-900 line-clamp-1">{user?.name}</p>
                        <p className="text-xs text-gray-500 truncate max-w-[150px]">{user?.email}</p>
                        <span className="inline-flex items-center mt-1 text-[10px] uppercase tracking-wider font-black bg-gradient-to-r from-orange-100 to-orange-50 text-[#F27124] px-2.5 py-0.5 rounded-full border border-orange-200/50">
                          <Star size={10} className="mr-1 fill-[#F27124]"/> {t('common.student')}
                        </span>
                      </div>
                  </div>
                  
                  <div className="px-2 space-y-1">
                    <button onClick={() => { navigate('/profile'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <UserCircle size={18} /> {t('nav.profile')}
                    </button>
                    {/* Mở cửa sổ Ví SlotHub ngay trên trang chủ (giống bấm ô số dư trên thanh đầu) */}
                    <button onClick={() => { setIsWalletOpen(true); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Wallet size={18} /> {t('nav.wallet')}
                    </button>
                    <button onClick={() => { navigate('/orders'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Receipt size={18} /> {t('nav.orders')}
                    </button>
                    <button onClick={() => { navigate('/favorites'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Heart size={18} /> {t('nav.favorites')}
                    </button>
                    <button onClick={() => { navigate('/meal-plans'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Package size={18} /> {t('nav.mealPlans')}
                    </button>
                    <button onClick={() => { navigate('/messages'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <MessageSquare size={18} /> {t('nav.messages')}
                    </button>
                    <button onClick={() => { navigate('/notifications'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Bell size={18} /> {t('nav.notifications')}
                    </button>
                    <button onClick={() => { navigate('/forum'); setShowUserMenu(false); }} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-gray-600 hover:bg-orange-50 hover:text-[#F27124] rounded-xl transition-colors">
                      <Trophy size={18} /> {t('nav.forum')}
                    </button>
                    <button onClick={logout} className="w-full flex items-center gap-3 px-5 py-3 text-sm font-bold text-red-500 hover:bg-red-50 rounded-xl transition-colors mt-2">
                      <LogOut size={18} /> {t('nav.logout')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="md:hidden px-4 pt-3 pb-1">
        <div className="relative group">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={t('nav.searchPlaceholderShort')}
            className="w-full bg-white border border-gray-200 rounded-2xl py-3 pl-12 pr-20 text-sm font-semibold shadow-sm focus:border-[#F27124] focus:ring-2 focus:ring-orange-500/20 outline-none"
          />
          <ImageSearchButton onSearchText={setSearchTerm} className="absolute right-10 top-1/2 -translate-y-1/2" />
          {searchTerm && (
            <button type="button" onClick={() => setSearchTerm('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400">
              <X size={18} />
            </button>
          )}
        </div>
        <div className="flex gap-2 overflow-x-auto py-3 scrollbar-hide -mx-1 px-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`shrink-0 px-4 py-2 rounded-full text-xs font-black capitalize transition-all ${
                selectedCategory === cat
                  ? 'bg-[#F27124] text-white shadow-md shadow-orange-500/30'
                  : 'bg-white text-gray-600 border border-gray-200'
              }`}
            >
              {displayCategory(cat)}
            </button>
          ))}
        </div>
        <div className="px-4 pb-2 sm:hidden">
          <LanguageToggle />
        </div>
      </div>

      <div className="max-w-[1536px] mx-auto flex flex-1 p-4 sm:p-6 lg:p-8 gap-6 lg:gap-8 relative w-full">
        
        {/* SIDEBAR TÌM KIẾM */}
        <aside className="w-64 shrink-0 sticky top-28 h-fit hidden lg:block">
          <h2 className="text-2xl font-black mb-6 text-gray-900 flex items-center gap-2">
            {t('home.categories')} <span className="bg-orange-100 text-[#F27124] p-1.5 rounded-xl"><Utensils size={20}/></span>
          </h2>
          <div className="space-y-3">
            {categories.map(cat => (
              <button key={cat} onClick={() => setSelectedCategory(cat)} className={`w-full flex items-center space-x-3 p-4 rounded-2xl font-bold transition-all duration-300 relative overflow-hidden group ${selectedCategory === cat ? 'text-white shadow-lg shadow-orange-500/30 transform scale-[1.02]' : 'bg-white text-gray-500 hover:text-[#F27124] hover:shadow-md border border-gray-100'}`}>
                {selectedCategory === cat && <div className="absolute inset-0 bg-gradient-to-r from-[#F27124] to-[#ff985e]"></div>}
                <span className={`relative z-10 w-8 h-8 flex items-center justify-center rounded-full ${selectedCategory === cat ? 'bg-white/20' : 'bg-gray-50 group-hover:bg-orange-50'}`}>
                  {cat === CATEGORY_ALL ? <Star size={14} className={selectedCategory === cat ? "fill-white" : ""} /> : <Store size={14} />}
                </span>
                <span className="relative z-10 capitalize">{displayCategory(cat)}</span>
              </button>
            ))}
          </div>
        </aside>

        <main className="flex-1 pb-28 lg:pb-10 min-w-0">
          {/* Mobile / tablet: filters trên đầu danh sách món */}
          <div className="lg:hidden mb-6 space-y-4">
            <VendorStallFilter
              vendors={stallList}
              selectedVendorId={selectedVendorId}
              onSelect={setSelectedVendorId}
            />
            {/* Trang chủ chỉ hiển thị đánh giá MÓN (sao trên thẻ món + chi tiết món); đánh giá quầy không hiện ở đây */}
            <PickupSlotFilter
              variant="menuView"
              timeSlots={timeSlots}
              selectedSlotId={selectedSlotId}
              onSelect={handleSlotChange}
              hideClosed={hideClosedForSlot}
              onToggleHideClosed={setHideClosedForSlot}
              closedVendorNames={closedVendorNamesInSlot}
            />
          </div>

          {selectedSlot && closedHiddenCount > 0 && (
            <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-4 py-2.5 mb-5">
              {t('home.closedHidden', { count: closedHiddenCount })}
              <span className="text-[#F27124]"> {selectedSlot.startTime} – {selectedSlot.endTime}</span>.
              {' '}{t('home.showAll')}.
            </p>
          )}

          {!searchTerm && selectedCategory === CATEGORY_ALL && (
             <div className="w-full h-[240px] md:h-[280px] rounded-[2.5rem] overflow-hidden mb-10 shadow-2xl shadow-gray-200/50 relative group">
                <img src="https://images.unsplash.com/photo-1504674900247-0877df9cc836?q=80&w=1280" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-[10s]" alt="Banner" />
                <div className="absolute inset-0 bg-gradient-to-r from-gray-900/90 via-gray-900/50 to-transparent flex flex-col justify-center px-10 md:px-16">
                    <span className="text-[10px] md:text-xs font-black text-orange-300 uppercase tracking-[0.2em] mb-2 block">SlotHub · CanTeen</span>
                    <h2 className="text-3xl md:text-4xl font-black text-white mb-3 leading-tight">{t('home.bannerTitle')} <span className="text-[#F27124]">{t('home.bannerTitleHighlight')}</span></h2>
                    <p className="text-gray-300 font-medium max-w-md text-sm md:text-base">{t('home.bannerDesc')}</p>
                    <div className="flex flex-wrap gap-2 mt-4">
                      <span className="text-[11px] font-bold bg-white/10 text-white/90 px-3 py-1.5 rounded-full">⚡ Ví SV</span>
                      <span className="text-[11px] font-bold bg-[#F27124]/30 text-orange-100 px-3 py-1.5 rounded-full">🍜 {menuItems.length}+ món</span>
                    </div>
                </div>
             </div>
          )}

          {/* ===== BÁN CHẠY HÔM NAY + ĐANG GIẢM GIÁ (chỉ ở màn hình chính, không khi đang tìm / lọc) ===== */}
          {showHighlights && bestsellerItems.length > 0 && (
            <HighlightStrip
              title={{ week: t('home.bestsellerWeekTitle'), month: t('home.bestsellerMonthTitle') }[bestsellerPeriod] || t('home.bestsellerTitle')}
              hint={{ week: t('home.bestsellerWeekHint'), month: t('home.bestsellerMonthHint') }[bestsellerPeriod] || ''}
              items={bestsellerItems}
              onAdd={handleAddToCart}
              onViewDetail={(it) => setDetailItem(it)}
            />
          )}
          {showHighlights && dealItems.length > 0 && (
            <HighlightStrip
              title={t('home.dealsTitle')}
              hint={t('home.dealsHint')}
              items={dealItems}
              onAdd={handleAddToCart}
              onViewDetail={(it) => setDetailItem(it)}
            />
          )}

          {searchTerm.trim() && (
            <div className="mb-8 flex flex-col sm:flex-row sm:items-center justify-between bg-white border border-gray-200 px-6 py-5 rounded-[2rem] shadow-sm animate-in fade-in duration-300">
                <p className="text-gray-700 font-medium text-lg">Kết quả cho: <span className="font-black text-[#F27124]">"{searchTerm}"</span></p>
                <span className="bg-orange-50 text-[#D95F1B] text-sm font-extrabold px-4 py-2 rounded-full mt-2 sm:mt-0 shadow-sm border border-orange-100 flex items-center gap-2">
                  <Search size={16}/> {t('home.resultsCount', { count: filteredItems.length })}
                </span>
            </div>
          )}

          <div className="flex items-center justify-between mb-5 px-1">
            <h2 className="text-lg md:text-xl font-black text-gray-900">
              {selectedCategory === CATEGORY_ALL ? t('home.menuTitle') : displayCategory(selectedCategory)}
            </h2>
            <span className="text-xs font-bold text-gray-500 bg-white px-3 py-1 rounded-full border border-gray-100">
  {filteredItems.length} {t('home.items')}
</span>
          </div>

          {/* ================= GIAO DIỆN NHÓM THEO QUÁN (VENDOR FRAMES) ================= */}
          {groupedItems.length > 0 ? (
            <div className="space-y-5">
              {groupedItems.map(group => {
                // Đang tìm kiếm / lọc 1 quầy thì mở sẵn để không giấu kết quả
                const isExpanded = isVendorExpanded(group.id);
                const firstItem = group.items[0];
                const vendorHours = firstItem?.vendor?.openTime && firstItem?.vendor?.closeTime
                  ? `${firstItem.vendor.openTime} – ${firstItem.vendor.closeTime}`
                  : '';
                const vendorBadge = getVendorBadge(firstItem);
                const soldOutCount = group.items.filter((i) => i.isAvailable === false || i.countInStock === 0).length;
                const allSoldOut = soldOutCount > 0 && soldOutCount === group.items.length;
                const previewItems = group.items.filter((i) => i.imageUrl).slice(0, 4);
                return (
                <div
                  key={group.id}
                  className={`bg-white rounded-[2rem] shadow-sm border transition-all duration-300 animate-in fade-in ${
                    isExpanded ? 'p-6 lg:p-8 border-orange-100' : 'p-4 lg:p-5 border-gray-100 hover:border-orange-200 hover:shadow-md'
                  }`}
                >

                  {/* HEADER QUÁN — bấm để mở/thu gọn danh sách món */}
                  <button
                    type="button"
                    onClick={() => toggleVendorExpanded(group.id)}
                    aria-expanded={isExpanded}
                    className={`w-full flex items-center justify-between gap-3 text-left ${isExpanded ? 'mb-6 pb-4 border-b border-gray-100' : ''}`}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="bg-gradient-to-br from-[#F27124] to-[#D95F1B] p-3 rounded-2xl text-white shadow-md shadow-orange-500/20">
                        <Store size={24} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-lg md:text-2xl font-black text-gray-900 truncate">{group.name}</h3>
                        
                        {/* Hiển thị Thông số của Quán */}
                        <div className="flex items-center flex-wrap gap-2 md:gap-3 mt-1.5">
                          <span className="text-sm font-bold text-gray-500 bg-gray-50 px-2.5 py-1 rounded-lg border border-gray-100">
                            {group.items.length} món ăn
                          </span>
                          
                          {group.totalReviews > 0 ? (
                            <span className="flex items-center gap-1.5 text-sm font-bold text-amber-600 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-100">
                              <Star size={14} className="fill-amber-500 text-amber-500" />
                              {group.avgRating.toFixed(1)} 
                              <span className="text-amber-500/70 font-medium text-xs">({group.totalReviews}+)</span>
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-gray-400">Chưa có đánh giá</span>
                          )}

                          {vendorHours && (
                            <span className="flex items-center gap-1 text-xs font-bold text-gray-500">
                              <Clock size={12} /> {vendorHours}
                            </span>
                          )}

                          {soldOutCount > 0 && (
                            <span className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${allSoldOut ? 'bg-gray-800 text-white border-gray-800' : 'bg-gray-50 text-gray-500 border-gray-200'}`}>
                              {allSoldOut ? 'Đã hết món' : `Tạm hết ${soldOutCount} món`}
                            </span>
                          )}

                          {vendorBadge && (
                            <span title={vendorBadge.title || ''} className={`flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-lg border ${vendorBadge.cls}`}>
                              <span className={`w-2 h-2 rounded-full ${vendorBadge.dot}`} />
                              {vendorBadge.label}
                            </span>
                          )}
                        </div>

                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {/* Ảnh xem trước vài món khi đang thu gọn */}
                      {!isExpanded && previewItems.length > 0 && (
                        <div className="hidden sm:flex -space-x-3">
                          {previewItems.map((p) => (
                            <img
                              key={p._id}
                              loading="lazy" decoding="async" src={p.imageUrl}
                              alt={p.name}
                              className="w-11 h-11 rounded-xl object-cover border-2 border-white shadow-sm bg-gray-100"
                              onError={(e) => { e.currentTarget.style.display = 'none'; }}
                            />
                          ))}
                        </div>
                      )}
                      <span className={`flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl transition-colors ${
                        isExpanded ? 'bg-gray-100 text-gray-600' : 'bg-orange-50 text-[#F27124]'
                      }`}>
                        <span className="hidden sm:inline">{isExpanded ? 'Thu gọn' : 'Xem món'}</span>
                        <ChevronDown size={16} className={`transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                      </span>
                    </div>
                  </button>

                  {/* LƯỚI MÓN ĂN CỦA QUÁN ĐÓ — chỉ hiện khi mở rộng */}
                  {isExpanded && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5 lg:gap-7 animate-in fade-in duration-300">
                    {group.items.map((item) => (
                      <FoodCard
                        key={item._id}
                        item={item}
                        onAdd={() => handleAddToCart(item._id)}
                        onViewDetail={() => setDetailItem(item)}
                      />
                    ))}
                  </div>
                  )}

                </div>
                );
              })}
            </div>
          ) : (
             <div className="bg-white py-24 rounded-[3rem] border border-gray-100 shadow-sm flex flex-col items-center justify-center text-center">
               <div className="w-24 h-24 bg-gray-50 rounded-full flex items-center justify-center mb-6"><Search size={40} className="text-gray-300" /></div>
               <p className="text-2xl font-black text-gray-800 mb-2">Chưa tìm thấy món ăn!</p>
               <p className="text-gray-500 max-w-md mx-auto">
                 {searchTerm
                   ? `Không có kết quả nào khớp với từ khóa "${searchTerm}"`
                   : closedHiddenCount > 0 && selectedSlot
                     ? `Không còn món nào từ quầy mở trong khung ${selectedSlot.startTime} – ${selectedSlot.endTime}. Thử đổi khung giờ hoặc bỏ lọc ẩn quầy đóng.`
                     : selectedVendorId
                       ? t('home.noItemsAtStall')
                       : `Danh mục "${selectedCategory}" hiện chưa có món.`}
               </p>
               {searchTerm && (<button onClick={() => setSearchTerm('')} className="mt-6 bg-gray-900 text-white px-6 py-2.5 rounded-full font-bold hover:bg-black transition-colors shadow-lg">Xóa bộ lọc tìm kiếm</button>)}
             </div>
          )}
        </main>

        {/* CỘT PHẢI: Chọn quầy + khung giờ xem menu */}
        <aside className="w-[340px] xl:w-[380px] shrink-0 sticky top-24 max-h-[calc(100vh-6rem)] overflow-y-auto custom-scrollbar hidden lg:block space-y-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1">{t('home.filtersTitle')}</p>

          <VendorStallFilter
            layout="vertical"
            vendors={stallList}
            selectedVendorId={selectedVendorId}
            onSelect={setSelectedVendorId}
          />

          {/* Không hiện đánh giá quầy ở thanh lọc — điểm sao của quầy tính từ đánh giá các món */}

          <PickupSlotFilter
            layout="vertical"
            variant="menuView"
            timeSlots={timeSlots}
            selectedSlotId={selectedSlotId}
            onSelect={handleSlotChange}
            hideClosed={hideClosedForSlot}
            onToggleHideClosed={setHideClosedForSlot}
            closedVendorNames={closedVendorNamesInSlot}
          />

          {selectedSlot && closedHiddenCount > 0 && (
            <p className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
              {t('home.closedHidden', { count: closedHiddenCount })}
            </p>
          )}
        </aside>
      </div>

      {/* Responsive Cart Drawer */}
      {isCartOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden">
          {/* Backdrop Overlay */}
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300 ease-out"
            onClick={() => setIsCartOpen(false)}
          ></div>

          {/* Drawer Panel */}
          <div className="absolute inset-y-0 right-0 max-w-full flex">
            <div className="w-screen sm:max-w-md bg-white shadow-2xl flex flex-col relative overflow-hidden animate-in slide-in-from-right duration-300">
              <div className="absolute -top-20 -right-20 w-40 h-40 bg-[#F27124]/10 rounded-full blur-3xl pointer-events-none"></div>

              {/* Drawer Header */}
              <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center relative z-10">
                <div className="flex items-center gap-2">
                  <div className="bg-gray-900 text-white p-2.5 rounded-xl"><ShoppingCart size={20} /></div>
                  <h3 className="font-black text-gray-900 text-xl">{t('home.cart')}</h3>
                </div>
                <div className="flex items-center gap-2">
                  <span className="bg-[#F27124] text-white font-black text-xs px-3 py-1.5 rounded-full shadow-md shadow-orange-500/30">
                    {cart.items?.length || 0} {t('home.items')}
                  </span>
                  <button 
                    onClick={() => setIsCartOpen(false)} 
                    className="p-2 text-gray-400 hover:text-gray-800 bg-gray-50 hover:bg-gray-100 rounded-full transition-all"
                  >
                    <X size={20} />
                  </button>
                </div>
              </div>

              {/* Drawer Body (Items list) */}
              <div className="flex-1 overflow-y-auto px-6 py-6 space-y-4 custom-scrollbar relative z-10">
                {!cart.items || cart.items.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-20">
                    <div className="w-24 h-24 bg-gray-50 rounded-full flex items-center justify-center mb-4">
                      <ShoppingCart size={36} className="text-gray-300" />
                    </div>
                    <p className="text-center text-gray-500 font-bold mb-1">{t('home.cartEmptyLong')}</p>
                    <button 
                      onClick={() => setIsCartOpen(false)} 
                      className="mt-4 text-[#F27124] font-black text-sm hover:underline"
                    >
                      {t('common.back')}
                    </button>
                  </div>
                ) : (
                  cart.items.map(i => (
                    <div key={i.menuItem?._id} className="flex gap-3 bg-white border border-gray-100 p-4 rounded-2xl shadow-sm hover:shadow-md transition-shadow group">
                      <div className="w-16 h-16 rounded-xl bg-gray-100 overflow-hidden shrink-0">
                        <img src={i.menuItem?.imageUrl || 'https://via.placeholder.com/100'} className="w-full h-full object-cover" alt="item"/>
                      </div>
                      <div className="flex flex-col flex-1 justify-between">
                        <div className="flex justify-between items-start gap-2">
                          <p className="font-bold text-gray-800 text-[13px] sm:text-sm leading-tight line-clamp-2">{i.menuItem?.name}</p>
                          <button onClick={() => handleRemoveItem(i.menuItem?._id)} className="text-gray-300 hover:text-red-500 transition-colors shrink-0 mt-0.5"><X size={16}/></button>
                        </div>
                        <div className="flex justify-between items-center mt-3">
                          <PriceTag item={i.menuItem} quantity={i.quantity} size="sm" className="items-end" />
                          <div className="flex items-center bg-gray-50 rounded-full border border-gray-200 p-0.5">
                            <button onClick={() => handleUpdateQuantity(i.menuItem?._id, i.quantity, -1)} className="w-6 h-6 flex items-center justify-center rounded-full text-gray-500 hover:bg-white hover:shadow-sm transition-all">
                              {i.quantity === 1 ? <Trash2 size={12} className="text-red-500" /> : <Minus size={12} />}
                            </button>
                            <span className="w-6 text-center font-black text-gray-800 text-xs">{i.quantity}</span>
                            <button onClick={() => handleUpdateQuantity(i.menuItem?._id, i.quantity, 1)} className="w-6 h-6 flex items-center justify-center rounded-full text-gray-500 hover:bg-white hover:shadow-sm transition-all"><Plus size={12} /></button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Drawer Footer */}
              <div className="border-t border-gray-100 p-6 bg-gray-50/50 relative z-10">
                <div className="flex justify-between items-end mb-6 px-1">
                  <span className="text-gray-500 font-bold text-sm">{t('home.total')}:</span>
                  <span className="text-3xl font-black text-gray-900 tracking-tight">{cart.totalPrice?.toLocaleString() || 0}<span className="text-lg text-gray-400 ml-1">đ</span></span>
                </div>
                {user && cart.vendorOpen === false && cart.items?.length > 0 && (
                  <p className="text-xs text-red-600 font-bold mb-4 px-1 text-center leading-relaxed">
                    {cart.vendorStatusMessage || 'Quán đã đóng cửa, không thể đặt đơn lúc này.'}
                  </p>
                )}
                <button 
                  onClick={() => {
                    setIsCartOpen(false);
                    handleProceedToCheckout();
                  }} 
                  disabled={user && (!cart.items || cart.items.length === 0)} 
                  className="w-full flex items-center justify-center gap-2 bg-gray-900 text-white py-4 rounded-2xl font-black text-lg shadow-xl shadow-gray-900/20 hover:bg-black hover:-translate-y-1 transition-all duration-300 disabled:opacity-50 disabled:shadow-none disabled:hover:translate-y-0 disabled:cursor-not-allowed group"
                >
                  {user ? t('home.proceedOrder') : t('home.loginToOrderBtn')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {detailItem && (
        <FoodDetailModal
          itemId={detailItem._id}
          initialItem={detailItem}
          onClose={() => setDetailItem(null)}
          onAddedToCart={(data) => updateCart(data?.cart || data)}
          onItemUpdated={(updated) => {
            setMenuItems((prev) =>
              prev.map((i) => (i._id === updated._id ? { ...i, rating: updated.rating, numReviews: updated.numReviews, reviews: updated.reviews } : i))
            );
            setDetailItem((d) => (d?._id === updated._id ? { ...d, ...updated } : d));
          }}
        />
      )}

      <WalletWidget isOpen={isWalletOpen} onClose={() => setIsWalletOpen(false)} />
      <Footer />

      <style dangerouslySetInnerHTML={{__html: `
        .custom-scrollbar::-webkit-scrollbar { width: 5px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #cbd5e1; }
      `}} />
    </div>
  );
};

export default Home;