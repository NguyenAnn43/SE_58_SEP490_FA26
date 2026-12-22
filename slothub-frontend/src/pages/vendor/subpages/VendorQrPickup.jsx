import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import api from '../../../api/axios';
import {
  QrCode, Camera, CameraOff, Loader2, CheckCircle2, XCircle,
  User, Package, Hash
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

  const [pending, setPending] = useState(null);
  const [connectionLost, setConnectionLost] = useState(false);
  const refreshRef = useRef(onOrdersRefresh);
  refreshRef.current = onOrdersRefresh;

  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer;
    const check = async () => {
      try {
        const { data } = await api.get(
          `/orders/vendor/${pending.orderId}/pickup/${pending.requestId}`, { timeout: 6000 }
        );
        if (!active) return;
        setConnectionLost(false);
        if (data.state === 'confirmed' && data.order) {
          setPending(null);
          setLastResult(data);
          setOtpInput('');
          refreshRef.current?.();
          return;
        }
        if (data.state !== 'pending') {
          setPending(null);
          setLastError(data.state === 'denied'
            ? 'Sinh viên đã từ chối. Không giao món.'
            : 'Yêu cầu đã hết hạn. Chưa giao món. Vui lòng quét lại.');
          return;
        }
      } catch (error) {
        if (!active) return;
        if ([401, 403, 404].includes(error.response?.status) || Date.now() > Date.parse(pending.expiresAt) + 15000) {
          setPending(null);
          setLastError('Không kiểm tra được xác nhận. Chưa giao món. Vui lòng kiểm tra lại đơn.');
          return;
        }
        setConnectionLost(true);
      }
      timer = setTimeout(check, 2500);
    };
    check();
    return () => { active = false; clearTimeout(timer); };
  }, [pending]);

  const verifyPickup = useCallback(async (payload) => {
    if (processingRef.current || pending) return;
    setCameraOn(false);
    processingRef.current = true;
    setVerifying(true);
    setLastError('');
    setLastResult(null);

    try {
      const res = await api.post('/orders/vendor/verify-pickup', payload);
      if (res.data.pending) {
        setConnectionLost(false);
        setPending(res.data);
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
  }, [onOrdersRefresh, pending]);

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
          Khách hàng mở <strong className={isDark ? 'text-white' : 'text-gray-800'}>Mã nhận món</strong> — mã có hiệu lực đến <strong className={isDark ? 'text-orange-300' : 'text-[#F27124] font-bold'}>30 phút sau khung giờ nhận</strong> của đơn.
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
              disabled={!!pending || verifying}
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
              <Loader2 className="animate-spin" size={18} /> Đang gửi yêu cầu qua email…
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
            disabled={!!pending || verifying}
          />
          <button
            type="submit"
            disabled={!!pending || verifying || !otpInput.trim()}
            className="bg-[#F27124] font-bold px-5 rounded-xl hover:bg-[#D95F1B] disabled:opacity-50 shrink-0"
          >
            Gửi yêu cầu
          </button>
        </div>
      </form>

      {pending && (
        <div role="status" className="rounded-2xl p-5 border border-amber-400/50 bg-amber-400/10 space-y-2">
          <p className="font-black flex gap-2 items-center"><Loader2 className="animate-spin" size={18} />
            Đơn #{pending.orderId.slice(-6).toUpperCase()} · Đang chờ xác nhận qua email
          </p>
          <p>Chưa giao món. Nhờ sinh viên mở thư mới nhất từ SlotHub và bấm xác nhận trước {new Date(pending.expiresAt).toLocaleTimeString('vi-VN')}.</p>
          {connectionLost && <p>Đang kết nối lại với máy chủ…</p>}
          <button type="button" className="text-sm font-bold underline" onClick={() => { setPending(null); setOtpInput(''); }}>
            Quét đơn khác (liên kết cũ vẫn còn hiệu lực)
          </button>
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
