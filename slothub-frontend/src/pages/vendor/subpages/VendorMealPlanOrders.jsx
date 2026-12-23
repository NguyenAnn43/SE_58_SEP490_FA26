import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, CheckCircle2, ScanLine, Clock, Phone, CalendarDays, Send } from 'lucide-react';
import api from '../../../api/axios';

const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const addDays = (key, n) => new Date(new Date(`${key}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const dayLabel = (key, today) => {
  if (key === today) return 'Hôm nay';
  if (key === addDays(today, 1)) return 'Ngày mai';
  if (key === addDays(today, -1)) return 'Hôm qua';
  return `${WEEKDAYS[new Date(`${key}T00:00:00Z`).getUTCDay()]} ${key.slice(8, 10)}/${key.slice(5, 7)}`;
};

export const STATE_INFO = {
  processing: { label: 'Đang làm', cls: 'bg-blue-500/15 text-blue-400' },
  ready: { label: 'Sẵn sàng · chờ nhận', cls: 'bg-amber-500/15 text-amber-500' },
  completed: { label: 'Đã nhận món', cls: 'bg-emerald-500/15 text-emerald-500' },
  scheduled: { label: 'Chưa tới ngày', cls: 'bg-gray-500/15 portal-muted' },
  cancelled: { label: 'Đã huỷ', cls: 'bg-red-500/15 text-red-400' },
};
const FILTERS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'processing', label: 'Đang làm' },
  { key: 'ready', label: 'Chờ nhận' },
  { key: 'completed', label: 'Đã nhận' },
  { key: 'scheduled', label: 'Chưa tới ngày' },
  { key: 'cancelled', label: 'Đã huỷ' },
];

/**
 * Chủ quầy xử lý đơn gói ăn tuần / tháng theo ngày.
 * Mỗi ngày ăn hệ thống tự tạo đơn (đã thanh toán, "Đang làm"); quầy làm xong bấm "Sẵn sàng giao"
 * → sinh viên nhận mã QR/OTP; sinh viên đến quầy → quét mã + xác nhận giao như đơn thường.
 */
const VendorMealPlanOrders = ({ onGoPickup }) => {
  const [data, setData] = useState(null);
  const [date, setDate] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const loadedDate = useRef(null);
  const load = useCallback(async (d) => {
    try {
      const res = await api.get(`/meal-plans/vendor/orders${d ? `?date=${d}` : ''}`);
      setData(res.data);
      loadedDate.current = res.data.date;
      if (!d) setDate(res.data.date);
    } catch (err) {
      alert(err.response?.data?.message || 'Không tải được đơn gói ăn');
    } finally {
      setLoading(false);
    }
  }, []);

  // Lần đầu (date rỗng) server trả ngày hôm nay; đổi ngày thì tải lại (bỏ qua ngày vừa tải xong)
  useEffect(() => {
    if (date && date === loadedDate.current) return;
    load(date);
  }, [date, load]);

  // Hôm nay: tự làm mới mỗi 30 giây (đơn được nhận / quét ở quầy khác)
  useEffect(() => {
    if (!data || date !== data.today) return undefined;
    const t = setInterval(() => load(date), 30000);
    return () => clearInterval(t);
  }, [data, date, load]);

  const today = data?.today;
  const days = useMemo(() => (today ? Array.from({ length: 8 }, (_, i) => addDays(today, i - 1)) : []), [today]);
  const rows = useMemo(() => (data?.orders || []).filter((o) => filter === 'all' || o.state === filter), [data, filter]);
  const processingIds = (data?.orders || []).filter((o) => o.state === 'processing').map((o) => String(o._id));
  const isToday = date === today;

  const markReady = async (ids, label) => {
    if (!ids.length) return;
    if (!window.confirm(`Xác nhận đã làm xong ${label}?\nSinh viên sẽ nhận mã nhận món (QR + OTP) qua email và trong mục Đơn hàng.`)) return;
    setBusy(ids.length > 1 ? 'all' : ids[0]);
    try {
      const res = await api.post('/meal-plans/vendor/ready', { orderIds: ids });
      alert(res.data.message);
      await load(date);
    } catch (err) {
      alert(err.response?.data?.message || 'Không cập nhật được đơn');
    } finally {
      setBusy('');
    }
  };

  if (loading) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-[#F27124]" size={32} /></div>;

  const counts = data?.counts || {};
  return (
    <div className="space-y-4">
      {/* Chọn ngày */}
      <div className="flex flex-wrap gap-2">
        {days.map((d) => (
          <button key={d} type="button" onClick={() => { setFilter('all'); setDate(d); }}
            className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${d === date ? 'bg-[#F27124] text-white border-[#F27124]' : 'border-[var(--portal-border)] portal-text-secondary hover:border-[#F27124]'}`}>
            {dayLabel(d, today)}
          </button>
        ))}
        <button type="button" onClick={() => load(date)} title="Tải lại" className="ml-auto px-3 py-1.5 rounded-lg border border-[var(--portal-border)] portal-muted flex items-center gap-1 text-sm font-bold">
          <RefreshCw size={14} /> Tải lại
        </button>
      </div>

      {/* Bộ lọc trạng thái */}
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const n = f.key === 'all' ? data?.total || 0 : counts[f.key] || 0;
          return (
            <button key={f.key} type="button" onClick={() => setFilter(f.key)}
              className={`px-3 py-1 rounded-full text-xs font-black ${filter === f.key ? 'bg-[#F27124]/15 text-[#F27124] ring-1 ring-[#F27124]' : 'bg-gray-500/10 portal-muted'}`}>
              {f.label} ({n})
            </button>
          );
        })}
      </div>

      {isToday && processingIds.length > 0 && (
        <button type="button" disabled={busy === 'all'} onClick={() => markReady(processingIds, `tất cả ${processingIds.length} suất đang làm`)}
          className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white font-black px-4 py-2.5 rounded-xl flex items-center justify-center gap-2 disabled:opacity-50">
          {busy === 'all' ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          Sẵn sàng giao tất cả ({processingIds.length}) &amp; gửi mã
        </button>
      )}

      {rows.length === 0 ? (
        <p className="portal-muted text-sm py-6 text-center">
          {data?.total ? 'Không có đơn ở trạng thái này.' : `Không có suất gói ăn nào ${isToday ? 'hôm nay' : `ngày ${dayLabel(date, today)}`}.`}
        </p>
      ) : (
        <div className="grid md:grid-cols-2 gap-3">
          {rows.map((o) => {
            const st = STATE_INFO[o.state] || STATE_INFO.processing;
            return (
              <div key={o._id} data-testid="meal-order" className="portal-card border border-[var(--portal-border)] rounded-2xl p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-black leading-tight truncate">{o.student?.name || 'Sinh viên'}</p>
                    {o.student?.phone && <p className="text-xs portal-muted flex items-center gap-1"><Phone size={11} /> {o.student.phone}</p>}
                  </div>
                  <span className={`shrink-0 text-[11px] font-black px-2 py-1 rounded-md ${st.cls}`}>{st.label}</span>
                </div>
                <p className="text-sm portal-text-secondary">
                  <b>1 × {o.menuItemName}</b> · {o.planName}
                  {o.mealNo > 0 && <span className="portal-muted"> (bữa {o.mealNo}/{o.mealsCount})</span>}
                </p>
                <p className="text-xs portal-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="flex items-center gap-1"><Clock size={11} /> Nhận {o.pickupSlot}</span>
                  {o.code && <span>Đơn {o.code}</span>}
                  <span>Đã trả trước {vnd(o.totalPrice)}</span>
                </p>
                {o.state === 'cancelled' && o.cancelReason && <p className="text-xs text-red-400">{o.cancelReason}</p>}

                {o.state === 'processing' && (
                  isToday ? (
                    <button type="button" disabled={busy === String(o._id)} onClick={() => markReady([String(o._id)], `suất của ${o.student?.name || 'sinh viên'}`)}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-black py-2 rounded-xl flex items-center justify-center gap-2 disabled:opacity-50">
                      {busy === String(o._id) ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Sẵn sàng giao
                    </button>
                  ) : (
                    <p className="text-xs portal-muted">Đơn của ngày đã qua — hệ thống tự xử lý khi hết ngày.</p>
                  )
                )}
                {o.state === 'ready' && (
                  <button type="button" onClick={() => onGoPickup?.()}
                    className="w-full bg-[#F27124] hover:bg-[#D95F1B] text-white text-sm font-black py-2 rounded-xl flex items-center justify-center gap-2">
                    <ScanLine size={14} /> Sinh viên đến lấy → Quét mã nhận món
                  </button>
                )}
                {o.state === 'scheduled' && (
                  <p className="text-xs portal-muted flex items-center gap-1"><CalendarDays size={12} /> Hệ thống tự tạo đơn vào ngày ăn — chưa cần chuẩn bị.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default VendorMealPlanOrders;
