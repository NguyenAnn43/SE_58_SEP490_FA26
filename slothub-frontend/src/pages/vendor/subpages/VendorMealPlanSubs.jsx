import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Phone, ChevronDown, ChevronUp } from 'lucide-react';
import api from '../../../api/axios';

const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const fmt = (key) => (key ? `${key.slice(8, 10)}/${key.slice(5, 7)}` : '—');
const SUB_STATUS = {
  ACTIVE: { label: 'Đang dùng', cls: 'bg-emerald-500/15 text-emerald-500' },
  COMPLETED: { label: 'Đã dùng hết', cls: 'bg-gray-500/15 portal-muted' },
  EXPIRED: { label: 'Hết hạn', cls: 'bg-amber-500/15 text-amber-500' },
  CANCELLED: { label: 'Đã huỷ', cls: 'bg-red-500/15 text-red-400' },
};
const MEAL_STATUS = {
  ORDERED: { label: 'Đã tạo đơn', cls: 'bg-emerald-500/15 text-emerald-500' },
  SCHEDULED: { label: 'Đã xếp ngày', cls: 'bg-blue-500/15 text-blue-400' },
  UNSCHEDULED: { label: 'Chưa chọn ngày', cls: 'bg-gray-500/15 portal-muted' },
  REFUNDED: { label: 'Đã hoàn', cls: 'bg-red-500/10 text-red-400' },
  FORFEITED: { label: 'Đã đóng', cls: 'bg-red-500/10 text-red-400' },
};

/** Danh sách sinh viên đã mua gói ăn của quầy + tiến độ dùng bữa */
const VendorMealPlanSubs = () => {
  const [status, setStatus] = useState('active');
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get(`/meal-plans/vendor/subscriptions?status=${status}`);
      setList(res.data || []);
    } catch (err) {
      alert(err.response?.data?.message || 'Không tải được danh sách đăng ký');
    } finally {
      setLoading(false);
    }
  }, [status]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[['active', 'Đang dùng'], ['ended', 'Đã kết thúc'], ['all', 'Tất cả']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setStatus(k)}
            className={`px-3 py-1 rounded-full text-xs font-black ${status === k ? 'bg-[#F27124]/15 text-[#F27124] ring-1 ring-[#F27124]' : 'bg-gray-500/10 portal-muted'}`}>
            {l}
          </button>
        ))}
      </div>
      {loading ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin text-[#F27124]" size={28} /></div>
      ) : list.length === 0 ? (
        <p className="portal-muted text-sm py-6 text-center">Chưa có sinh viên nào {status === 'active' ? 'đang dùng' : ''} gói ăn của quầy.</p>
      ) : (
        <div className="space-y-3">
          {list.map((s) => {
            const st = SUB_STATUS[s.status] || SUB_STATUS.ACTIVE;
            const pct = s.mealsCount ? Math.round((s.used / s.mealsCount) * 100) : 0;
            const expanded = open === String(s._id);
            return (
              <div key={s._id} data-testid="meal-sub" className="portal-card border border-[var(--portal-border)] rounded-2xl p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-black leading-tight">{s.student?.name || 'Sinh viên'}</p>
                    <p className="text-xs portal-muted flex flex-wrap items-center gap-x-3">
                      {s.student?.phone && <span className="flex items-center gap-1"><Phone size={11} /> {s.student.phone}</span>}
                      <span>{s.student?.email}</span>
                    </p>
                  </div>
                  <span className={`shrink-0 text-[11px] font-black px-2 py-1 rounded-md ${st.cls}`}>{st.label}</span>
                </div>
                <p className="text-sm portal-text-secondary">
                  <b>{s.planName}</b> · {s.menuItemName} · {vnd(s.totalPaid)} ({s.mealsCount} × {vnd(s.unitPrice)}, giảm {s.discountPercent}%)
                </p>
                <div className="h-1.5 rounded-full bg-gray-500/20 overflow-hidden">
                  <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                </div>
                <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-500">Đã dùng {s.used}/{s.mealsCount}</span>
                  {s.scheduled > 0 && <span className="px-2 py-0.5 rounded-md bg-blue-500/15 text-blue-400">Đã xếp ngày {s.scheduled}</span>}
                  {s.unscheduled > 0 && <span className="px-2 py-0.5 rounded-md bg-gray-500/15 portal-muted">Chưa chọn ngày {s.unscheduled}</span>}
                  {s.closed > 0 && <span className="px-2 py-0.5 rounded-md bg-red-500/10 text-red-400">Đã hoàn/đóng {s.closed}</span>}
                  <span className="px-2 py-0.5 rounded-md bg-gray-500/10 portal-muted">Dời {s.postponesUsed}/{s.freePostpones} lần miễn phí</span>
                </div>
                <p className="text-xs portal-muted">
                  Nhận {s.pickupSlot} · Hạn dùng {fmt(s.validFrom)} → {fmt(s.validUntil)} (dời tới {fmt(s.finalDate)})
                  {s.nextMealDate && <> · <b className="text-[#F27124]">Bữa kế tiếp {fmt(s.nextMealDate)}</b></>}
                </p>
                <button type="button" onClick={() => setOpen(expanded ? '' : String(s._id))} className="text-xs font-bold text-[#F27124] flex items-center gap-1">
                  {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {expanded ? 'Ẩn lịch ăn' : 'Xem lịch ăn'}
                </button>
                {expanded && (
                  <div className="flex flex-wrap gap-1.5">
                    {s.schedule.map((m, i) => {
                      const ms = MEAL_STATUS[m.status] || MEAL_STATUS.SCHEDULED;
                      return <span key={i} className={`text-[11px] font-bold px-2 py-1 rounded-md ${ms.cls}`}>Bữa {i + 1}: {m.date ? fmt(m.date) : '—'} · {ms.label}</span>;
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default VendorMealPlanSubs;
