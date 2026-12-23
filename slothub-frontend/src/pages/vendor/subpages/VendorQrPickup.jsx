import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import api from '../../../api/axios';
import {
  QrCode, Camera, CameraOff, Loader2, CheckCircle2, XCircle,
  User, Package, Hash, Phone, Clock, HandPlatter
} from 'lucide-react';
import { usePortalTheme } from '../../../context/PortalThemeContext';

const QR_REGION_ID = 'vendor-qr-scanner-region';

const statusLabel = {
  Pending: 'Chờ xác nhận',
  Processing: 'Đang làm',
  Ready: 'Sẵn sàng',
  Completed: 'Đã nhận món',
  Cancelled: 'Đã hủy',
};

const VendorQrPickup = ({ onOrdersRefresh }) => {
  const { theme } = usePortalTheme();
  const isDark = theme === 'dark';
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [lastResult, setLastResult] = useState(null);
  const [lastError, setLastError] = useState('');
  const scannerRef = useRef(null);
  const processingRef = useRef(false);

  // Popup xác nhận giao món: { payload, order } sau khi quét / nhập mã hợp lệ
  const [confirming, setConfirming] = useState(null);
  const [handingOver, setHandingOver] = useState(false);

  const verifyPickup = useCallback(async (payload) => {
    if (processingRef.current || confirming) return;
    setCameraOn(false);
    processingRef.current = true;
    setVerifying(true);
    setLastError('');
    setLastResult(null);

    try {
      const res = await api.post('/orders/vendor/verify-pickup', payload);
      if (res.data.needConfirm) {
        setConfirming({ payload, order: res.data.order });
        return;
      }
      setLastResult(res.data);
      onOrdersRefresh?.();
    } catch (err) {
      setLastError(err.response?.data?.message || 'Không xác nhận được đơn hàng.');
    } finally {
      setVerifying(false);
      setTimeout(() => {
        processingRef.current = false;
      }, 2000);
    }
  }, [onOrdersRefresh, confirming]);

  const confirmHandover = async () => {
    if (!confirming || handingOver) return;
    setHandingOver(true);
    try {
      const res = await api.post('/orders/vendor/verify-pickup', { ...confirming.payload, confirm: true });
      setLastResult(res.data);
      setOtpInput('');
      onOrdersRefresh?.();
    } catch (err) {
      setLastError(err.response?.data?.message || 'Chưa giao được món. Vui lòng quét lại.');
    } finally {
      setHandingOver(false);
      setConfirming(null);
    }
  };

  const handleScan = useCallback((decodedText) => {
    if (!decodedText || processingRef.current) return;
    verifyPickup({ qrData: decodedText });
  }, [verifyPickup]);

  const stopCamera = useCallback(async () => {
    const scanner = scannerRef.current;
    if (scanner?.isScanning) {
      try {
        await scanner.stop();
        await scanner.clear();
      } catch {
        /* ignore */
      }
    }
    scannerRef.current = null;
    setCameraOn(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError('');
    setCameraOn(true);
  }, []);

  useEffect(() => {
    if (!cameraOn) return undefined;

    let cancelled = false;
    const html5QrCode = new Html5Qrcode(QR_REGION_ID);
    scannerRef.current = html5QrCode;

    const run = async () => {
      try {
        await html5QrCode.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 260, height: 260 }, aspectRatio: 1 },
          (text) => {
            if (!cancelled) handleScan(text);
          },
          () => {}
        );
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err?.message?.includes('NotAllowed')
              ? 'Cần cấp quyền camera để quét QR.'
              : 'Không mở được camera. Thử nhập mã OTP bên dưới.'
          );
          setCameraOn(false);
        }
      }
    };

    run();

    return () => {
      cancelled = true;
      if (html5QrCode.isScanning) {
        html5QrCode.stop().then(() => html5QrCode.clear()).catch(() => {});
      }
    };
  }, [cameraOn, handleScan]);

  const handleOtpSubmit = (e) => {
    e.preventDefault();
    const code = otpInput.trim();
    if (!code) return;
    if (/^[a-fA-F0-9]{24}$/.test(code)) {
      verifyPickup({ orderId: code });
    } else {
      verifyPickup({ otpCode: code });
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500 max-w-2xl">
      <div className={`rounded-3xl p-6 md:p-8 border transition-all duration-300 ${
        isDark
          ? 'bg-gradient-to-br from-[#1E293B] to-[#0f172a] border-[var(--portal-border)] text-white'
          : 'bg-white border-[var(--portal-border)] text-[var(--portal-text)] shadow-sm'
      }`}>
        <h2 className="text-2xl font-black flex items-center gap-3">
          <QrCode className="text-[#F27124]" size={28} />
          Quét mã nhận món
        </h2>
        <p className={`text-sm mt-2 transition-colors duration-300 ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
          Khách hàng mở <strong className={isDark ? 'text-white' : 'text-gray-800'}>Mã nhận món</strong> — mã có hiệu lực đến <strong className={isDark ? 'text-orange-300' : 'text-[#F27124] font-bold'}>hết ngày nhận món (23:59)</strong> của đơn.
        </p>
      </div>

      <div className="portal-card border rounded-3xl border border-[var(--portal-border)] overflow-hidden">
        <div className="p-4 border-b border-[var(--portal-border)] flex justify-between items-center gap-3">
          <span className="text-sm font-bold portal-text-secondary">Camera quét QR</span>
          {cameraOn ? (
            <button
              type="button"
              onClick={stopCamera}
              className="flex items-center gap-2 text-xs font-bold text-red-400 bg-red-500/10 px-3 py-2 rounded-xl hover:bg-red-500/20"
            >
              <CameraOff size={16} /> Tắt camera
            </button>
          ) : (
            <button
              type="button"
              onClick={startCamera}
              disabled={!!confirming || verifying}
              className="flex items-center gap-2 text-xs font-bold bg-[#F27124] px-4 py-2 rounded-xl hover:bg-[#D95F1B] disabled:opacity-50"
            >
              <Camera size={16} /> Bật camera
            </button>
          )}
        </div>

        <div className="p-4 flex flex-col items-center">
          <div
            id={QR_REGION_ID}
            className={`w-full max-w-sm overflow-hidden rounded-2xl ${cameraOn ? 'min-h-[280px]' : 'min-h-[120px] flex items-center justify-center bg-[var(--portal-table-head)]'}`}
          >
            {!cameraOn && (
              <p className="portal-muted text-sm text-center px-4">
                Nhấn <strong className="portal-muted">Bật camera</strong> để quét mã QR của khách hàng
              </p>
            )}
          </div>
          {cameraError && (
            <p className="text-red-400 text-xs mt-3 text-center">{cameraError}</p>
          )}
          {verifying && (
            <p className="text-[#F27124] text-sm font-bold mt-4 flex items-center gap-2">
              <Loader2 className="animate-spin" size={18} /> Đang kiểm tra mã…
            </p>
          )}
        </div>
      </div>

      <form onSubmit={handleOtpSubmit} className="portal-card border rounded-3xl border border-[var(--portal-border)] p-6">
        <h3 className="font-black flex items-center gap-2 mb-2">
          <Hash size={18} className="text-[#F27124]" /> Nhập thủ công
        </h3>
        <p className="text-xs portal-muted mb-4">Mã OTP 4 số hoặc mã đơn (24 ký tự) nếu không quét được</p>
        <div className="flex gap-2">
          <input
            type="text"
            value={otpInput}
            onChange={(e) => setOtpInput(e.target.value)}
            placeholder="VD: 4829 hoặc mã đơn"
            className="flex-1 bg-[var(--portal-input-bg)] border border-[var(--portal-border)] rounded-xl px-4 py-3 font-mono text-[var(--portal-text)] text-sm outline-none focus:border-[#F27124]"
            disabled={!!confirming || verifying}
          />
          <button
            type="submit"
            disabled={!!confirming || verifying || !otpInput.trim()}
            className="bg-[#F27124] font-bold px-5 rounded-xl hover:bg-[#D95F1B] disabled:opacity-50 shrink-0"
          >
            Kiểm tra
          </button>
        </div>
      </form>

      {confirming && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => !handingOver && setConfirming(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pickup-confirm-title"
            className="bg-[var(--portal-card)] text-[var(--portal-text)] w-full max-w-md rounded-2xl p-6 border border-[var(--portal-border)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="pickup-confirm-title" className="font-black text-lg flex items-center gap-2">
              <HandPlatter size={22} className="text-[#F27124]" /> Xác nhận giao món
            </h3>
            <p className="text-sm portal-muted mt-1">
              Đơn #{confirming.order._id.slice(-6).toUpperCase()} · {statusLabel[confirming.order.status] || confirming.order.status}
            </p>

            <div className="mt-4 rounded-xl border border-[var(--portal-border)] p-4 space-y-2">
              <p className="font-bold flex items-center gap-2">
                <User size={16} className="text-[#F27124]" /> {confirming.order.user?.name || 'Khách hàng'}
              </p>
              {confirming.order.user?.phone && (
                <p className="text-sm portal-text-secondary flex items-center gap-2">
                  <Phone size={14} className="portal-muted" /> {confirming.order.user.phone}
                </p>
              )}
              {confirming.order.pickupSlot && (
                <p className="text-sm portal-text-secondary flex items-center gap-2">
                  <Clock size={14} className="portal-muted" /> Giờ nhận {confirming.order.pickupSlot}
                </p>
              )}
              <ul className="pt-2 space-y-1 border-t border-[var(--portal-border)]">
                {confirming.order.items?.map((item, i) => (
                  <li key={i} className="text-sm flex justify-between gap-2">
                    <span className="flex items-center gap-1 truncate">
                      <Package size={14} className="text-[#F27124] shrink-0" />
                      {item.quantity}x {item.menuItem?.name || 'Món'}
                    </span>
                    <span className="portal-muted shrink-0">{(item.price * item.quantity).toLocaleString()}đ</span>
                  </li>
                ))}
              </ul>
              {confirming.order.note && <p className="text-xs portal-muted">Ghi chú: {confirming.order.note}</p>}
              <p className="text-[#F27124] font-black">Tổng: {confirming.order.totalPrice?.toLocaleString()}đ</p>
            </div>

            <p className="text-xs portal-muted mt-3">
              Đối chiếu tên sinh viên và món trước khi giao. Sau khi xác nhận, SlotHub gửi email báo sinh viên đã nhận món thành công.
            </p>
            <div className="flex gap-2 mt-5">
              <button
                type="button"
                onClick={() => setConfirming(null)}
                disabled={handingOver}
                className="flex-1 py-3 rounded-xl font-bold border border-[var(--portal-border)] hover:bg-[var(--portal-table-head)] disabled:opacity-50"
              >
                Huỷ
              </button>
              <button
                type="button"
                onClick={confirmHandover}
                disabled={handingOver}
                className="flex-[2] py-3 rounded-xl font-black text-white bg-green-600 hover:bg-green-700 disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {handingOver ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle2 size={18} />}
                {handingOver ? 'Đang giao & gửi email…' : 'Xác nhận giao món'}
              </button>
            </div>
          </div>
        </div>
      )}

      {lastError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-2xl p-5 flex gap-3 items-start">
          <XCircle className="text-red-400 shrink-0" size={24} />
          <div>
            <p className="font-black text-red-400">Không hợp lệ</p>
            <p className="text-sm text-red-300/90 mt-1">{lastError}</p>
          </div>
        </div>
      )}

      {lastResult?.order && (
        <div className={`rounded-2xl p-5 border flex gap-3 items-start ${
          lastResult.alreadyCompleted
            ? 'bg-amber-500/10 border-amber-500/30'
            : 'bg-green-500/10 border-green-500/30'
        }`}>
          <CheckCircle2 className={lastResult.alreadyCompleted ? 'text-amber-400' : 'text-green-400'} size={24} />
          <div className="flex-1 min-w-0">
            <p className={`font-black ${lastResult.alreadyCompleted ? 'text-amber-400' : 'text-green-400'}`}>
              {lastResult.message}
            </p>
            {lastResult.emailSent === false && (
              <p role="alert" className="mt-2 text-xs font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                Email xác nhận chưa gửi được tới sinh viên — hệ thống đã ghi lại lỗi để quản trị viên kiểm tra. Món vẫn được tính là đã giao.
              </p>
            )}
            <p className="font-bold mt-2 flex items-center gap-2">
              <User size={16} className="portal-muted" />
              {lastResult.order.user?.name || 'Khách hàng'}
            </p>
            <p className="text-xs portal-muted mt-1">
              Đơn #{lastResult.order._id.slice(-6)} · {statusLabel[lastResult.order.status] || lastResult.order.status}
              {lastResult.order.otpCode && ` · OTP ${lastResult.order.otpCode}`}
            </p>
            <ul className="mt-3 space-y-1">
              {lastResult.order.items?.map((item, i) => (
                <li key={i} className="text-sm portal-text-secondary flex justify-between gap-2">
                  <span className="flex items-center gap-1 truncate">
                    <Package size={14} className="text-[#F27124] shrink-0" />
                    {item.quantity}x {item.menuItem?.name || 'Món'}
                  </span>
                  <span className="portal-muted shrink-0">
                    {(item.price * item.quantity).toLocaleString()}đ
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[#F27124] font-black mt-2">
              Tổng: {lastResult.order.totalPrice?.toLocaleString()}đ
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default VendorQrPickup;
