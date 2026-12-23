import React, { useState, useEffect, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import { QRCodeSVG } from 'qrcode.react'; 
import { 
  ArrowLeft, Clock, CheckCircle2, XCircle, 
  ChefHat, QrCode, Store, Receipt, X, Loader2, Star, MessageSquare, Send, AlertTriangle, Timer, Ban, Gift
} from 'lucide-react';
import { useLocale } from '../context/LocaleContext';
import LanguageToggle from '../components/LanguageToggle';
import { appAlert } from '../utils/appAlert';
import { connectUserSocket } from '../utils/socket';
import {
  isPickupCodeExpired,
  isPickupOverdue,
  getPickupCodeRemainingMs,
  formatRemainingTime,
  formatPickupCodeExpiry
} from '../utils/pickupCode';

const Orders = () => {
  const navigate = useNavigate();
  const { user, fetchBalance } = useContext(AuthContext);
  const { t } = useLocale();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // State quản lý Popup
  const [selectedOrderQR, setSelectedOrderQR] = useState(null);
  const [selectedOrderReview, setSelectedOrderReview] = useState(null);

  // ===== Đánh giá MÓN trong đơn đã nhận (nơi duy nhất sinh viên gửi được đánh giá) =====
  // reviewItems: món trong đơn + đã đánh giá chưa (GET /menuitems/reviews/order/:orderId)
  const [reviewItems, setReviewItems] = useState([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  // Bản nháp theo từng món: { [menuItemId]: { rating, comment } }
  const [reviewDrafts, setReviewDrafts] = useState({});
  // Món đang gửi đánh giá (khoá nút của đúng món đó)
  const [submittingDishId, setSubmittingDishId] = useState(null);
  const [reportOrder, setReportOrder] = useState(null);
  const [reportType, setReportType] = useState('BAD_QUALITY');
  const [reportDesc, setReportDesc] = useState('');
  const [reportSending, setReportSending] = useState(false);
  const [qrTick, setQrTick] = useState(0);
  const [cancelOrder, setCancelOrder] = useState(null);
  const [cancelPreview, setCancelPreview] = useState(null);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!selectedOrderQR) return undefined;
    const timer = setInterval(() => setQrTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [selectedOrderQR]);

  useEffect(() => {
    if (!user) {
      navigate('/login');
      return;
    }
    const fetchOrders = async () => {
      try {
        const res = await api.get('/orders/my-orders');
        setOrders(res.data);
      } catch (error) {
        console.error("Lỗi lấy đơn hàng:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchOrders();
  }, [user, navigate]);

  const refreshOrders = async () => {
    const res = await api.get('/orders/my-orders');
    setOrders(res.data);
  };

  // Realtime: quầy chuyển đơn "Sẵn sàng" / quét QR-OTP xác nhận đã nhận món
  useEffect(() => {
    const userId = user?._id || user?.id;
    if (!userId) return undefined;
    const s = connectUserSocket(userId);

    const onStudentNotification = (noti) => {
      if (!noti?.orderId) return;
      api.get('/orders/my-orders').then((res) => setOrders(res.data)).catch(() => {});

      // Popup thông báo do StudentOrderNotifier (toàn app) hiển thị — ở đây chỉ cập nhật danh sách
      // và đóng popup mã nhận món của đơn vừa được nhận / bị từ chối
      if (['ORDER_COMPLETED', 'ORDER_REJECTED', 'REFUND_FAILED'].includes(noti.type)) {
        setSelectedOrderQR((prev) => (prev && String(prev._id) === String(noti.orderId) ? null : prev));
      }
    };

    s.on('student_notification', onStudentNotification);
    return () => {
      s.off('student_notification', onStudentNotification);
    };
  }, [user, fetchBalance]);

  const openCancelModal = async (order) => {
    setCancelOrder(order);
    setCancelPreview(null);
    setCancelLoading(true);
    try {
      const res = await api.get(`/orders/${order._id}/cancel-preview`);
      setCancelPreview(res.data);
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không thể xem chính sách hủy', { type: 'error' });
      setCancelOrder(null);
    } finally {
      setCancelLoading(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelOrder) return;
    setCancelling(true);
    try {
      const res = await api.post(`/orders/${cancelOrder._id}/cancel`);
      appAlert(res.data.message || t('orders.cancelSuccess'), { type: 'success' });
      setCancelOrder(null);
      setCancelPreview(null);
      await refreshOrders();
      fetchBalance?.();
    } catch (err) {
      appAlert(err.response?.data?.message || 'Hủy đơn thất bại', { type: 'error' });
    } finally {
      setCancelling(false);
    }
  };

  // Hàm chuyển đổi Trạng thái đơn hàng
  const renderStatus = (order) => {
    // Pending tách 2 nghĩa: đã trả tiền → chờ quầy duyệt; chưa trả (payOS) → chờ thanh toán
    const status = order.status === 'Pending'
      ? (order.paymentStatus === 'Paid' ? 'PendingApproval' : 'PendingPayment')
      : order.status;
    const label = t(`orders.status.${status}`) || t('orders.status.unknown');
    const styles = {
      PendingApproval: 'text-orange-500 bg-orange-50 border-orange-100',
      PendingPayment: 'text-gray-500 bg-gray-100 border-gray-200',
      Processing: 'text-blue-500 bg-blue-50 border-blue-100',
      Ready: 'text-green-500 bg-green-50 border-green-200 animate-pulse',
      Completed: 'text-gray-500 bg-gray-100 border-gray-200',
      Cancelled: 'text-red-500 bg-red-50 border-red-100',
      Rejected: 'text-red-600 bg-red-50 border-red-200',
    };
    const icons = { PendingApproval: Clock, PendingPayment: Clock, Processing: ChefHat, Ready: CheckCircle2, Completed: CheckCircle2, Cancelled: XCircle, Rejected: Ban };
    const Icon = icons[status] || Clock;
    const cls = styles[status] || 'text-gray-500 bg-gray-100 border-gray-200';
    return (
      <span className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${cls}`}>
        <Icon size={14} /> {label}
      </span>
    );
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    if (!reportDesc.trim()) return alert('Vui lòng mô tả vấn đề');
    setReportSending(true);
    try {
      const res = await api.post('/reports', {
        orderId: reportOrder._id,
        issueType: reportType,
        description: reportDesc.trim()
      });
      alert(res.data.message || 'Đã gửi khiếu nại');
      const convId = res.data.conversationId;
      setReportOrder(null);
      setReportDesc('');
      navigate(convId ? `/messages?c=${convId}` : '/messages');
    } catch (err) {
      alert(err.response?.data?.message || 'Gửi khiếu nại thất bại');
    } finally {
      setReportSending(false);
    }
  };

  /** Mở popup đánh giá của một đơn: tải danh sách món + trạng thái đã đánh giá */
  const openReview = async (order) => {
    setSelectedOrderReview(order);
    setReviewItems([]);
    setReviewDrafts({});
    setReviewLoading(true);
    try {
      const res = await api.get(`/menuitems/reviews/order/${order._id}`);
      setReviewItems(res.data?.items || []);
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không tải được món cần đánh giá', { type: 'error' });
      setSelectedOrderReview(null);
    } finally {
      setReviewLoading(false);
    }
  };

  /** Bản nháp của 1 món (mặc định 5 sao, chưa có nhận xét) */
  const draftOf = (menuItemId) => reviewDrafts[menuItemId] || { rating: 5, comment: '' };

  /** Cập nhật bản nháp của 1 món (sao hoặc nhận xét) */
  const updateDraft = (menuItemId, patch) =>
    setReviewDrafts((prev) => ({ ...prev, [menuItemId]: { ...draftOf(menuItemId), ...patch } }));

  /** Gửi đánh giá 1 món — kèm orderId để server kiểm tra đơn đã nhận và có món này */
  const submitDishReview = async (menuItemId) => {
    const draft = draftOf(menuItemId);
    if (!draft.comment.trim()) {
      appAlert('Hãy để lại vài dòng nhận xét về món nhé!', { type: 'warning' });
      return;
    }
    setSubmittingDishId(menuItemId);
    try {
      const res = await api.post(`/menuitems/${menuItemId}/reviews`, {
        orderId: selectedOrderReview._id,
        rating: draft.rating,
        comment: draft.comment.trim(),
      });
      // Đánh dấu món đã đánh giá ngay trong popup (không cần tải lại)
      setReviewItems((prev) => prev.map((it) => (
        String(it.menuItem._id) === String(menuItemId)
          ? { ...it, reviewed: true, myReview: { rating: draft.rating, comment: draft.comment.trim() } }
          : it
      )));
      appAlert(res.data?.message || 'Cảm ơn bạn đã đánh giá món ăn!', { type: 'success' });
    } catch (err) {
      appAlert(err.response?.data?.message || 'Lỗi gửi đánh giá!', { type: 'error' });
    } finally {
      setSubmittingDishId(null);
    }
  };

  if (loading) return (
    <div className="flex h-screen items-center justify-center bg-[#F9FAFB]">
      <Loader2 size={40} className="text-[#F27124] animate-spin" />
    </div>
  );

  return (
    <div className="bg-[#F9FAFB] min-h-screen pb-20 font-sans text-gray-800">
      {/* HEADER */}
      <header className="bg-white px-8 py-4 shadow-sm sticky top-0 z-40 flex items-center gap-4 border-b border-gray-100">
        <button onClick={() => navigate('/')} className="p-2 bg-gray-50 hover:bg-orange-50 hover:text-[#F27124] rounded-full transition-colors">
          <ArrowLeft size={24} />
        </button>
        <h1 className="text-xl font-black text-gray-800 flex-1">{t('orders.title')}</h1>
        <LanguageToggle />
      </header>

      <div className="max-w-3xl mx-auto mt-8 px-4">
        {orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 bg-white rounded-[2.5rem] border border-gray-100 shadow-sm">
            <Receipt size={64} className="text-gray-300 mb-4" />
            <h2 className="text-xl font-bold text-gray-800 mb-2">Bạn chưa có đơn hàng nào</h2>
            <p className="text-gray-500 mb-6">Hãy lượn một vòng Canteen để xem có món gì ngon không nhé!</p>
            <button onClick={() => navigate('/')} className="bg-[#F27124] text-white px-8 py-3 rounded-full font-bold hover:bg-[#D95F1B] transition-colors shadow-lg shadow-orange-200">
              Đi đặt món ngay
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {orders.map(order => {
              // Điều kiện hiện nút mã QR: Đơn chưa hoàn thành và chưa hủy
              const pickupExpired = isPickupCodeExpired(order);
              // Mã nhận món chỉ hiện khi quầy đã bấm "Sẵn sàng giao" (món đã làm xong)
              const isReady = order.status === 'Ready';
              const canShowQR = order.paymentStatus === 'Paid' && isReady && !pickupExpired;
              const awaitingApproval = order.status === 'Pending' && order.paymentStatus === 'Paid';
              const preparing = order.status === 'Processing' && order.paymentStatus === 'Paid';
              // Điều kiện hiện nút Đánh giá: Đã hoàn thành (Ăn xong)
              const canReview = order.status === 'Completed';
              const canReport = order.status !== 'Cancelled' && order.status !== 'Pending';
              const canCancel =
                order.status !== 'Completed' &&
                order.status !== 'Cancelled' &&
                ['Pending', 'Processing', 'Ready'].includes(order.status);

              return (
                <div key={order._id} className="bg-white rounded-[2rem] shadow-sm border border-gray-100 p-6 hover:shadow-md transition-shadow relative overflow-hidden">
                  
                  <div className={`absolute left-0 top-0 bottom-0 w-2 rounded-l-[2rem] ${order.status === 'Completed' ? 'bg-gray-300' : ['Cancelled', 'Rejected'].includes(order.status) ? 'bg-red-400' : 'bg-[#F27124]'}`}></div>

                  <div className="flex justify-between items-start mb-4 border-b border-dashed border-gray-200 pb-4 pl-4">
                    <div>
                      <p className="text-xs text-gray-400 font-bold mb-1 tracking-wider uppercase">Mã đơn: #{order._id.slice(-6)}</p>
                      <h3 className="font-black text-gray-800 text-lg flex items-center gap-2">
                        <Store size={18} className="text-[#F27124]" /> 
                        {order.vendor?.name || 'CanTeen'}
                      </h3>
                      <p className="text-xs text-gray-400 mt-1">{new Date(order.createdAt).toLocaleString('vi-VN')}</p>
                      {order.pickupSlot && (
                        <p className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                          <Clock size={12} /> {t('orders.pickupSlot')}: {order.pickupSlot}
                        </p>
                      )}
                    </div>
                    <div>{renderStatus(order)}</div>
                  </div>

                  {/* QUÁ GIỜ NHẬN: vẫn nhận được tới hết ngày */}
                  {isPickupOverdue(order) && (
                    <div className={`ml-4 mb-4 rounded-xl border p-3 text-xs font-bold flex items-start gap-2 ${order.status === 'Ready' ? 'bg-red-50 border-red-200 text-red-600' : 'bg-amber-50 border-amber-200 text-amber-700'}`}>
                      <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                      {order.status === 'Ready'
                        ? <span>Quá giờ nhận ({order.pickupSlot}). Hãy đến quầy trước 23:59 hôm nay — sau đó đơn tự huỷ và <u>không được hoàn tiền</u> vì món đã làm xong.</span>
                        : order.status === 'Pending'
                          ? <span>Quầy chưa xác nhận đơn dù đã qua khung giờ {order.pickupSlot}. Nếu hết ngày quầy vẫn chưa duyệt, đơn tự huỷ và bạn được hoàn 100% vào ví.</span>
                          : <span>Quầy đang trễ khung giờ {order.pickupSlot}. Nếu hết ngày quầy vẫn chưa làm xong, bạn được hoàn 100% vào ví kèm 1 voucher xin lỗi.</span>}
                    </div>
                  )}
                  {/* ĐƠN HỆ THỐNG TỰ HUỶ KHI HẾT NGÀY */}
                  {order.status === 'Cancelled' && order.cancelledBy === 'system' && order.cancelReason && (
                    <div className="ml-4 mb-4 rounded-xl border border-gray-200 bg-gray-50 p-3 text-xs space-y-1">
                      <p className="text-gray-600"><strong className="text-gray-800">Lý do huỷ:</strong> {order.cancelReason}</p>
                      {order.compensationVoucherCode && (
                        <p className="font-bold text-emerald-600 flex items-center gap-1.5">
                          <Gift size={14} /> Voucher xin lỗi: <span className="font-mono tracking-wider bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">{order.compensationVoucherCode}</span> — nhập khi đặt món lần sau tại {order.vendor?.name || 'quầy này'}.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="pl-4 mb-4">
                    <ul className="space-y-2">
                      {order.items.map((item, idx) => (
                        <li key={idx} className="flex justify-between items-center text-sm">
                          <div className="flex items-center gap-3">
                            <img
                              src={item.menuItem?.imageUrl || 'https://placehold.co/50x50?text=Mon'}
                              alt={item.menuItem?.name || 'Món ăn'}
                              className="w-10 h-10 rounded-lg object-cover border border-gray-100 shrink-0"
                              onError={(e) => { e.target.onerror = null; e.target.src = 'https://placehold.co/50x50?text=Mon'; }}
                            />
                            <span className="font-black text-[#F27124]">x{item.quantity}</span>
                            <span className="font-medium text-gray-700">{item.menuItem?.name || 'Món ăn'}</span>
                          </div>
                          <span className="text-gray-500 font-bold">{(item.price * item.quantity).toLocaleString()}đ</span>
                        </li>
                      ))}
                    </ul>
                    {order.note && (
                      <p className="text-xs text-gray-500 bg-gray-50 p-2.5 rounded-xl mt-3 border border-gray-100">
                        <strong className="text-gray-700">Ghi chú:</strong> {order.note}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between pl-4 pt-4 border-t border-gray-100">
                    <div className="flex flex-col">
                      <span className="text-xs text-gray-500 font-bold">Tổng thanh toán:</span>
                      <span className={`text-xl font-black ${['Cancelled', 'Rejected'].includes(order.status) ? 'text-gray-400 line-through' : 'text-[#F27124]'}`}>
                        {order.totalPrice.toLocaleString()}đ
                      </span>
                      {order.status === 'Cancelled' && order.refundAmount > 0 && (
                        <span className="text-xs font-bold text-green-600 mt-1">
                          {order.refundPercent >= 100
                            ? t('orders.refunded', { amount: Number(order.refundAmount).toLocaleString('vi-VN') })
                            : t('orders.partialRefunded', { amount: Number(order.refundAmount).toLocaleString('vi-VN') })}
                        </span>
                      )}
                      {order.status === 'Cancelled' && order.paymentStatus === 'Paid' && !order.refundAmount && (
                        <span className="text-xs font-bold text-red-500 mt-1">{t('orders.cancelNoRefund')}</span>
                      )}
                      {order.status === 'Rejected' && (
                        <span className="text-xs mt-1 max-w-xs">
                          <span className="font-bold text-red-600">Lý do từ chối: </span>
                          <span className="text-gray-600">{order.rejectReason}</span>
                          <span className={`block font-bold mt-0.5 ${order.refundStatus === 'SUCCESS' ? 'text-green-600' : order.refundStatus === 'FAILED' ? 'text-red-500' : 'text-amber-600'}`}>
                            {order.refundStatus === 'SUCCESS'
                              ? `Đã hoàn ${Number(order.refundAmount || order.totalPrice).toLocaleString('vi-VN')}đ vào ví SlotHub`
                              : order.refundStatus === 'FAILED'
                                ? 'Hoàn tiền gặp lỗi — quản trị viên đang xử lý lại'
                                : order.refundStatus === 'NOT_REQUIRED'
                                  ? 'Không phát sinh hoàn tiền (chưa thanh toán)'
                                  : 'Đang hoàn tiền vào ví SlotHub...'}
                          </span>
                        </span>
                      )}
                    </div>

                    {/* HIỂN THỊ NÚT TƯƠNG ỨNG VỚI TRẠNG THÁI */}
                    {canShowQR && (
                      <button 
                        onClick={() => setSelectedOrderQR(order)}
                        className="bg-orange-50 text-[#F27124] border border-orange-200 px-5 py-2.5 rounded-xl font-bold flex items-center gap-2 hover:bg-[#F27124] hover:text-white transition-colors"
                      >
                        <QrCode size={18} /> Mã nhận món
                      </button>
                    )}
                    {order.paymentStatus === 'Paid' && isReady && pickupExpired && (
                      <span className="text-xs font-bold text-red-500 bg-red-50 border border-red-100 px-3 py-2 rounded-xl">
                        Mã nhận món đã hết hạn
                      </span>
                    )}
                    {awaitingApproval && (
                      <span className="text-xs font-bold text-orange-600 bg-orange-50 border border-orange-100 px-3 py-2 rounded-xl">
                        Chờ quầy xác nhận đơn
                      </span>
                    )}
                    {preparing && (
                      <span className="text-xs font-bold text-blue-600 bg-blue-50 border border-blue-100 px-3 py-2 rounded-xl">
                        Quầy đang làm món — mã nhận món hiện khi đơn sẵn sàng
                      </span>
                    )}
                    
                    <div className="flex flex-wrap gap-2 justify-end">
                      {canCancel && (
                        <button
                          type="button"
                          onClick={() => openCancelModal(order)}
                          className="bg-red-50 text-red-600 border border-red-200 px-4 py-2.5 rounded-xl font-bold flex items-center gap-2 hover:bg-red-100 text-sm"
                        >
                          <Ban size={16} /> {t('orders.cancelOrder')}
                        </button>
                      )}
                      {canReport && (
                        <button
                          type="button"
                          onClick={() => { setReportOrder(order); setReportType('BAD_QUALITY'); }}
                          className="bg-amber-50 text-amber-700 border border-amber-200 px-4 py-2.5 rounded-xl font-bold flex items-center gap-2 hover:bg-amber-100 text-sm"
                        >
                          <AlertTriangle size={16} /> Report / Chat quầy
                        </button>
                      )}
                      {canReview && (
                        <button 
                          type="button"
                          onClick={() => openReview(order)}
                          className="bg-white text-blue-500 border border-blue-200 px-4 py-2.5 rounded-xl font-bold flex items-center gap-2 hover:bg-blue-50 transition-colors shadow-sm text-sm"
                        >
                          <MessageSquare size={16} /> Đánh giá món
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ================= MODAL 1: HIỂN THỊ MÃ QR LẤY MÓN ================= */}
      {selectedOrderQR && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-sm rounded-[3rem] shadow-2xl relative overflow-hidden flex flex-col items-center p-8 animate-in zoom-in-95 duration-200">
            
            <button onClick={() => setSelectedOrderQR(null)} className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-800 bg-gray-50 hover:bg-gray-100 rounded-full transition-colors">
              <X size={24} />
            </button>

            <div className="w-16 h-16 bg-orange-50 text-[#F27124] rounded-full flex items-center justify-center mb-4">
              <QrCode size={32} />
            </div>
            
            <h3 className="text-2xl font-black text-gray-800 mb-1">Mã nhận món</h3>
            {isPickupCodeExpired(selectedOrderQR) ? (
              <p className="text-red-500 text-sm mb-6 text-center font-bold px-2">
                Mã đã hết hạn (đã qua hết ngày nhận món). Vui lòng liên hệ quầy.
              </p>
            ) : (
              <>
            <p className="text-gray-500 text-sm mb-3 text-center font-medium px-2">
              Đưa mã này cho chủ quầy quét trong khung giờ <strong className="text-[#F27124]">{selectedOrderQR.pickupSlot}</strong>.
              Mã có hiệu lực đến <strong className="text-[#F27124]">{formatPickupCodeExpiry(selectedOrderQR)}</strong>.
            </p>
            <p className="flex items-center gap-2 text-sm font-black text-[#F27124] bg-orange-50 border border-orange-100 px-4 py-2 rounded-full mb-6 flex-wrap justify-center">
              <Timer size={16} />
              Còn {formatRemainingTime(getPickupCodeRemainingMs(selectedOrderQR))}
              <span className="sr-only">{qrTick}</span>
            </p>

            <div className="bg-white p-4 rounded-3xl shadow-inner border-2 border-dashed border-orange-200 mb-6">
              <QRCodeSVG 
                value={selectedOrderQR._id}
                size={200}
                bgColor={"#ffffff"}
                fgColor={"#1f2937"} 
                level={"Q"}
                includeMargin={false}
              />
            </div>

            <div className="w-full bg-gray-50 rounded-2xl p-4 text-center border border-gray-100">
              <p className="text-xs text-gray-400 font-bold uppercase tracking-widest mb-1">Mã OTP</p>
              <p className="font-mono text-xl font-black text-[#F27124] tracking-widest">{selectedOrderQR.otpCode || selectedOrderQR._id.slice(-6).toUpperCase()}</p>
            </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ================= MODAL 2: ĐÁNH GIÁ MÓN TRONG ĐƠN ================= */}
      {/* Chỉ đánh giá được ở đây (đơn đã nhận món) — trang chủ / chi tiết món chỉ hiển thị đánh giá */}
      {selectedOrderReview && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-lg max-h-[90vh] rounded-[2.5rem] shadow-2xl relative overflow-hidden flex flex-col p-8 animate-in slide-in-from-bottom-10 duration-200">

            <button onClick={() => setSelectedOrderReview(null)} className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-800 bg-gray-50 rounded-full transition-colors">
              <X size={24} />
            </button>

            <h3 className="text-2xl font-black text-gray-800 mb-2">Đánh giá món ăn</h3>
            <p className="text-gray-500 text-sm mb-5 font-medium">
              Các món bạn đã nhận từ <strong className="text-gray-800">{selectedOrderReview.vendor?.name}</strong>. Mỗi món đánh giá một lần.
            </p>

            <div className="flex-1 overflow-y-auto space-y-4 pr-1 -mr-1">
              {reviewLoading && (
                <div className="flex justify-center py-10">
                  <Loader2 className="animate-spin text-blue-500" size={28} />
                </div>
              )}

              {!reviewLoading && reviewItems.length === 0 && (
                <p className="text-center text-sm text-gray-400 py-8">Đơn này không còn món nào để đánh giá.</p>
              )}

              {!reviewLoading && reviewItems.map(({ menuItem, quantity, reviewed, myReview }) => {
                const id = String(menuItem._id);
                const draft = draftOf(id);
                return (
                  <div key={id} className="rounded-2xl border border-gray-100 p-4 bg-gray-50/60">
                    <div className="flex items-center gap-3 mb-3">
                      <img
                        src={menuItem.imageUrl || 'https://placehold.co/80x80?text=Food'}
                        alt=""
                        className="w-12 h-12 rounded-xl object-cover bg-gray-100 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="font-black text-gray-800 truncate">{menuItem.name}</p>
                        <p className="text-xs text-gray-400 font-medium">x{quantity}</p>
                      </div>
                    </div>

                    {reviewed ? (
                      // Đã đánh giá → chỉ hiển thị lại đánh giá của mình
                      <div className="text-sm">
                        <div className="flex items-center gap-1 mb-1">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <Star key={n} size={14} className={n <= (myReview?.rating || 0) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-200 fill-gray-100'} />
                          ))}
                          <span className="text-xs font-bold text-green-600 ml-2">Đã đánh giá</span>
                        </div>
                        {myReview?.comment && <p className="text-gray-600 text-xs italic">“{myReview.comment}”</p>}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center gap-1.5">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <Star
                              key={n}
                              size={26}
                              onClick={() => updateDraft(id, { rating: n })}
                              className={`cursor-pointer transition-all hover:scale-110 ${n <= draft.rating ? 'fill-yellow-400 text-yellow-400 drop-shadow-sm' : 'text-gray-200 fill-gray-100'}`}
                            />
                          ))}
                          <span className="text-xs font-bold text-gray-500 ml-1">{draft.rating}/5</span>
                        </div>
                        <textarea
                          value={draft.comment}
                          onChange={(e) => updateDraft(id, { comment: e.target.value })}
                          placeholder="Món có ngon không, phần ăn thế nào..."
                          rows="2"
                          className="w-full bg-white border border-gray-200 rounded-xl p-3 text-sm focus:border-blue-400 focus:ring-2 focus:ring-blue-50 outline-none transition-all resize-none"
                        ></textarea>
                        <button
                          type="button"
                          onClick={() => submitDishReview(id)}
                          disabled={submittingDishId === id}
                          className="w-full bg-blue-500 text-white py-2.5 rounded-xl font-black text-sm flex items-center justify-center gap-2 hover:bg-blue-600 transition-all disabled:opacity-50"
                        >
                          {submittingDishId === id ? <Loader2 className="animate-spin" size={16} /> : <Send size={16} />}
                          Gửi đánh giá món
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {reportOrder && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-[2rem] shadow-2xl p-8 relative">
            <button type="button" onClick={() => setReportOrder(null)} className="absolute top-4 right-4 p-2 text-gray-400 hover:bg-gray-100 rounded-full">
              <X size={22} />
            </button>
            <h3 className="text-xl font-black text-gray-800 mb-1">Khiếu nại & chat quầy</h3>
            <p className="text-sm text-gray-500 mb-4">
              Đơn #{reportOrder._id.slice(-6)} · {reportOrder.vendor?.name}
            </p>
            <form onSubmit={handleSubmitReport} className="space-y-4">
              <div>
                <label className="text-xs font-bold text-gray-600 uppercase">Loại vấn đề</label>
                <select
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value)}
                  className="w-full mt-1 border border-gray-200 rounded-xl px-4 py-3 text-sm font-medium"
                >
                  <option value="MISSING_ITEM">Thiếu món</option>
                  <option value="BAD_QUALITY">Chất lượng kém</option>
                  <option value="WRONG_ITEM">Sai món</option>
                  <option value="ATTITUDE">Thái độ phục vụ</option>
                  <option value="OTHER">Khác</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-gray-600 uppercase">Mô tả chi tiết</label>
                <textarea
                  value={reportDesc}
                  onChange={(e) => setReportDesc(e.target.value)}
                  rows={4}
                  required
                  placeholder="Mô tả vấn đề để quầy và admin hỗ trợ..."
                  className="w-full mt-1 border border-gray-200 rounded-xl px-4 py-3 text-sm resize-none"
                />
              </div>
              <button
                type="submit"
                disabled={reportSending}
                className="w-full bg-[#F27124] text-white py-3 rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {reportSending ? <Loader2 className="animate-spin" size={20} /> : <AlertTriangle size={18} />}
                Gửi & mở chat với quầy
              </button>
            </form>
          </div>
        </div>
      )}

      {cancelOrder && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-[2rem] shadow-2xl p-8 relative">
            <button type="button" onClick={() => { setCancelOrder(null); setCancelPreview(null); }} className="absolute top-4 right-4 p-2 text-gray-400 hover:bg-gray-100 rounded-full">
              <X size={22} />
            </button>
            <h3 className="text-xl font-black text-gray-800 mb-1">{t('orders.cancelTitle')}</h3>
            <p className="text-sm text-gray-500 mb-4">
              #{cancelOrder._id.slice(-6)} · {cancelOrder.vendor?.name}
            </p>
            {cancelLoading ? (
              <div className="flex justify-center py-10"><Loader2 className="animate-spin text-[#F27124]" size={32} /></div>
            ) : cancelPreview ? (
              <div className="space-y-4">
                <div className="rounded-xl bg-amber-50 border border-amber-100 p-4 text-sm text-amber-900">
                  <p className="font-bold mb-2">{t('orders.cancelPolicy')}</p>
                  <p>{cancelPreview.message}</p>
                  {cancelPreview.minutesUntilPickup != null && cancelPreview.minutesUntilPickup >= 0 && (
                    <p className="text-xs mt-2 text-amber-700">
                      {t('orders.minutesUntilPickup', { minutes: cancelPreview.minutesUntilPickup })}
                    </p>
                  )}
                  {cancelPreview.policy?.tiers?.map((tier) => (
                    <p key={tier.minMinutesBefore} className="text-xs mt-1">• {tier.label}</p>
                  ))}
                  {cancelPreview.policy?.noRefundLabel && (
                    <p className="text-xs mt-1 text-red-700 font-bold">• {cancelPreview.policy.noRefundLabel}</p>
                  )}
                </div>
                {cancelPreview.unpaid ? (
                  <p className="text-sm text-green-700 font-bold">{t('orders.cancelUnpaid')}</p>
                ) : (
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div className="bg-green-50 rounded-xl p-3 border border-green-100">
                      <p className="text-xs text-green-700 font-bold">Hoàn tiền</p>
                      <p className="font-black text-green-800">
                        {(cancelPreview.refundAmount || 0).toLocaleString('vi-VN')}đ ({cancelPreview.refundPercent || 0}%)
                      </p>
                    </div>
                    <div className="bg-red-50 rounded-xl p-3 border border-red-100">
                      <p className="text-xs text-red-700 font-bold">Không hoàn</p>
                      <p className="font-black text-red-800">
                        {(cancelPreview.forfeitAmount || 0).toLocaleString('vi-VN')}đ
                      </p>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  disabled={cancelling || cancelPreview.canCancel === false}
                  onClick={handleConfirmCancel}
                  className="w-full bg-red-600 text-white py-3 rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {cancelling ? <Loader2 className="animate-spin" size={20} /> : <Ban size={18} />}
                  {t('orders.cancelConfirm')}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}

    </div>
  );
};

export default Orders;
