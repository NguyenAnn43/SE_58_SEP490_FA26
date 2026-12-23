import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Utensils, CalendarDays, Loader2, Package, Store, X, Clock, CheckCircle2, RotateCcw, Ban, Wallet, Info } from 'lucide-react';
import api from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import { appAlert, appConfirm } from '../utils/appAlert';
import { connectUserSocket } from '../utils/socket';

const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Cộng ngày cho chuỗi 'YYYY-MM-DD' */
const addDays = (key, n) => new Date(new Date(`${key}T00:00:00Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);
const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const weekdayOf = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();
const fmtDate = (key) => (key ? `${WEEKDAYS[weekdayOf(key)]} ${key.slice(8, 10)}/${key.slice(5, 7)}` : '—');

const MEAL_STATUS = {
  SCHEDULED: { label: 'Đã xếp ngày', cls: 'bg-blue-50 text-blue-700 border-blue-100' },
  UNSCHEDULED: { label: 'Chưa chọn ngày', cls: 'bg-amber-50 text-amber-700 border-amber-100' },
  ORDERED: { label: 'Quầy đang làm', cls: 'bg-green-50 text-green-700 border-green-100' },
  READY: { label: 'Sẵn sàng · đến lấy', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  DONE: { label: 'Đã nhận món', cls: 'bg-emerald-600 text-white border-emerald-600' },
  MISSED: { label: 'Đơn đã huỷ', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  REFUNDED: { label: 'Đã hoàn 100%', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  FORFEITED: { label: 'Đã hoàn một phần', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
};
const SUB_STATUS = {
  ACTIVE: { label: 'Đang dùng', cls: 'bg-green-100 text-green-700' },
  COMPLETED: { label: 'Đã dùng hết', cls: 'bg-gray-100 text-gray-600' },
  EXPIRED: { label: 'Hết hạn', cls: 'bg-gray-100 text-gray-600' },
  CANCELLED: { label: 'Đã huỷ', cls: 'bg-red-50 text-red-600' },
};

/** Quy định gói — hiển thị trước khi mua (bắt buộc đồng ý) */
const RulesBox = ({ rules, plan }) => {
  const t = rules?.types?.[plan?.type] || {};
  return (
    <div className="bg-orange-50/60 border border-orange-100 rounded-2xl p-4 text-sm text-gray-700 space-y-1.5">
      <p className="font-black text-gray-900 flex items-center gap-1.5"><Info size={16} className="text-[#F27124]" /> Quy định gói ăn</p>
      <p>• {t.label}: {t.meals} bữa, giảm {t.discountPercent}%, dùng trong {t.validDays} ngày kể từ ngày bắt đầu.</p>
      <p>• Chọn / dời ngày ăn trước <b>{rules?.cutoffHour}:00 hôm trước</b>. Được dời tối đa đến hết hạn gói + {rules?.graceDays} ngày.</p>
      <p>• Dời miễn phí <b>{t.freePostpones} lần</b>. Từ lần sau, bữa bị dời <b>tính giá lẻ</b> (trả thêm phần chiết khấu của bữa đó).</p>
      <p>• Quầy nghỉ / không phục vụ: hệ thống tự dời miễn phí, không tính lượt dời.</p>
      <p>• Hết hạn còn bữa chưa dùng: hoàn <b>{Math.round((rules?.lateRefundRate || 0.5) * 100)}%</b> giá gói mỗi bữa (100% nếu do quầy).</p>
      <p>• Huỷ gói khi còn hơn {rules?.lateCancelDays} ngày: hoàn các bữa chưa dùng, trừ lại phần chiết khấu đã hưởng. Trong {rules?.lateCancelDays} ngày cuối: hoàn 50% như hết hạn.</p>
    </div>
  );
};

/** Hộp thoại mua gói */
const BuyModal = ({ plan, rules, balance, onClose, onDone }) => {
  const q = plan.quote;
  const earliest = rules.earliestDate;
  const [startDate, setStartDate] = useState(earliest);
  const [picked, setPicked] = useState([]);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [idemKey] = useState(() => `mp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const days = useMemo(() => (startDate ? Array.from({ length: q.validDays }, (_, i) => addDays(startDate, i)) : []), [startDate, q.validDays]);
  useEffect(() => { setPicked([]); }, [startDate]);

  const vOpen = plan.vendor?.openTime || '00:00';
  const vClose = plan.vendor?.closeTime || '23:59';

  const toggle = (d) => setPicked((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : prev.length >= q.meals ? prev : [...prev, d].sort()));
  const pickWeekdays = () => setPicked(days.filter((d) => ![0, 6].includes(weekdayOf(d))).slice(0, q.meals));

  const submit = async () => {
    if (!agree) return appAlert('Vui lòng đọc và đồng ý quy định gói ăn.', { type: 'warning' });
    setBusy(true);
    try {
      const res = await api.post(`/meal-plans/${plan._id}/subscribe`, {
        startDate, dates: picked, agreeTerms: true, idempotencyKey: idemKey,
      });
      await appAlert(res.data.message, { type: 'success', title: 'Mua gói thành công' });
      onDone();
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không mua được gói', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 space-y-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-black uppercase tracking-wider text-[#F27124]">{q.label}</p>
            <h2 className="text-xl font-black text-gray-900">{plan.name}</h2>
            <p className="text-sm text-gray-500 flex items-center gap-1"><Store size={14} /> {plan.vendor?.name} · {plan.menuItem?.name}</p>
          </div>
          <button type="button" aria-label="Đóng" onClick={onClose} className="p-2 rounded-full hover:bg-gray-100"><X size={20} /></button>
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-sm font-bold text-gray-700">Ngày bắt đầu</span>
            <input type="date" min={earliest} value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full border border-gray-200 rounded-xl px-3 py-2.5" />
            <span className="text-[11px] text-gray-400">Dùng đến {fmtDate(days[days.length - 1])}</span>
          </label>
          <div className="space-y-1">
            <span className="text-sm font-bold text-gray-700">Giờ nhận món (mọi ngày)</span>
            <p className="w-full border border-gray-100 bg-gray-50 rounded-xl px-3 py-2.5 font-bold text-gray-800 flex items-center gap-1.5">
              <Clock size={15} className="text-[#F27124]" /> {vOpen} – {vClose}
            </p>
            <span className="text-[11px] text-gray-400">Đến quầy lấy món bất kỳ lúc nào trong giờ mở cửa.</span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-bold text-gray-700">Chọn ngày ăn <span className="text-[#F27124]">{picked.length}/{q.meals}</span></p>
            <div className="flex gap-2">
              <button type="button" onClick={pickWeekdays} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-orange-50 text-[#D95F1B]">Chọn T2–T6</button>
              <button type="button" onClick={() => setPicked([])} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-gray-100 text-gray-600">Bỏ chọn</button>
            </div>
          </div>
          <div className="grid grid-cols-5 sm:grid-cols-7 gap-1.5">
            {days.map((d) => {
              const on = picked.includes(d);
              const full = !on && picked.length >= q.meals;
              return (
                <button key={d} type="button" disabled={full} onClick={() => toggle(d)}
                  className={`rounded-xl py-2 text-xs font-bold border transition ${on ? 'bg-[#F27124] text-white border-[#F27124]' : 'bg-white text-gray-700 border-gray-200 hover:border-[#F27124]'} ${full ? 'opacity-40' : ''} ${[0, 6].includes(weekdayOf(d)) && !on ? 'text-gray-400' : ''}`}>
                  {fmtDate(d)}
                </button>
              );
            })}
          </div>
          {picked.length < q.meals && (
            <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
              Còn {q.meals - picked.length} bữa chưa chọn ngày — bạn có thể chọn sau trong mục "Gói của tôi" (trước {rules.cutoffHour}:00 hôm trước ngày ăn).
            </p>
          )}
        </div>

        <RulesBox rules={rules} plan={plan} />

        <label className="flex items-start gap-2 text-sm font-medium text-gray-700 cursor-pointer">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1 accent-[#F27124]" />
          Tôi đã đọc và đồng ý quy định gói ăn (dời ngày, phí mất chiết khấu, hoàn tiền).
        </label>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-gray-100 pt-4">
          <div>
            <p className="text-xs text-gray-400 line-through">{vnd(q.retailTotal)}</p>
            <p className="text-2xl font-black text-[#F27124]">{vnd(q.total)} <span className="text-xs font-bold text-green-600">tiết kiệm {vnd(q.saving)}</span></p>
            <p className={`text-xs font-bold flex items-center gap-1 ${balance >= q.total ? 'text-gray-500' : 'text-red-500'}`}><Wallet size={12} /> Ví: {vnd(balance)}{balance < q.total ? ' — không đủ' : ''}</p>
          </div>
          <button type="button" disabled={busy || !agree || balance < q.total} onClick={submit}
            className="bg-[#F27124] hover:bg-[#D95F1B] disabled:opacity-40 text-white font-black px-6 py-3 rounded-xl flex items-center justify-center gap-2">
            {busy && <Loader2 size={18} className="animate-spin" />} THANH TOÁN BẰNG VÍ
          </button>
        </div>
      </div>
    </div>
  );
};

/** Hộp thoại dời / xếp ngày một bữa */
const DateModal = ({ sub, meal, mode, onClose, onDone }) => {
  const s = sub.summary;
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const willCharge = mode === 'postpone' && s.freePostponesLeft === 0 && !meal.discountLost;

  const submit = async (laterOnly = false) => {
    if (mode === 'schedule' && !date) return appAlert('Vui lòng chọn ngày.', { type: 'warning' });
    if (willCharge) {
      const okGo = await appConfirm(`Bạn đã dùng hết ${sub.freePostpones} lượt dời miễn phí. Lần dời này sẽ trừ ${vnd(s.postponePenaltyPerMeal)} (bữa này tính giá lẻ). Tiếp tục?`, { title: 'Dời có phí', confirmText: 'Dời và trả phí' });
      if (!okGo) return;
    }
    setBusy(true);
    try {
      const url = `/meal-plans/subscriptions/${sub._id}/meals/${meal._id}/${mode}`;
      const res = await api.post(url, mode === 'postpone' ? { newDate: laterOnly ? null : date || null } : { date });
      appAlert(res.data.message, { type: 'success' });
      onDone();
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không cập nhật được bữa', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-md rounded-3xl p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black">{mode === 'postpone' ? `Dời bữa ${fmtDate(meal.date)}` : 'Chọn ngày cho bữa'}</h3>
        <label className="block space-y-1">
          <span className="text-sm font-bold text-gray-700">Ngày mới</span>
          <input type="date" min={s.earliestDate} max={sub.finalDate} value={date} onChange={(e) => setDate(e.target.value)} className="w-full border border-gray-200 rounded-xl px-3 py-2.5" />
          <span className="text-[11px] text-gray-400">Từ {fmtDate(s.earliestDate)} đến {fmtDate(sub.finalDate)}, không trùng ngày đã có bữa.</span>
        </label>
        {mode === 'postpone' && (
          <p className={`text-xs rounded-lg px-3 py-2 ${willCharge ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}>
            {willCharge
              ? `Hết lượt dời miễn phí — lần này trừ ${vnd(s.postponePenaltyPerMeal)}.`
              : meal.discountLost ? 'Bữa này đã tính giá lẻ — dời tiếp không mất thêm phí.' : `Còn ${s.freePostponesLeft} lượt dời miễn phí.`}
          </p>
        )}
        <div className="flex flex-wrap gap-2 justify-end">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl font-bold text-gray-600 bg-gray-100">Đóng</button>
          {mode === 'postpone' && (
            <button type="button" disabled={busy} onClick={() => submit(true)} className="px-4 py-2 rounded-xl font-bold text-[#D95F1B] bg-orange-50">Để sau (chọn ngày sau)</button>
          )}
          <button type="button" disabled={busy || !date} onClick={() => submit(false)} className="px-4 py-2 rounded-xl font-black text-white bg-[#F27124] disabled:opacity-40 flex items-center gap-1.5">
            {busy && <Loader2 size={16} className="animate-spin" />} {mode === 'postpone' ? 'Dời sang ngày này' : 'Xếp ngày'}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Màu ô lịch theo trạng thái bữa */
/** Trạng thái hiển thị của bữa: bữa đã tạo đơn → theo trạng thái đơn (Đang làm / Sẵn sàng / Đã nhận / Đã huỷ) */
const ORDER_VIEW = { Ready: 'READY', Completed: 'DONE', Cancelled: 'MISSED', Rejected: 'MISSED' };
const mealView = (m) => (m.status === 'ORDERED' ? ORDER_VIEW[m.orderStatus] || 'ORDERED' : m.status);

const CAL_CELL = {
  SCHEDULED: 'bg-blue-50 border-blue-200 text-blue-800 hover:border-blue-400',
  ORDERED: 'bg-green-50 border-green-200 text-green-800 hover:border-green-400',
  READY: 'bg-amber-50 border-amber-300 text-amber-800 hover:border-amber-500',
  DONE: 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700',
  MISSED: 'bg-gray-100 border-gray-200 text-gray-500 hover:border-gray-400',
  REFUNDED: 'bg-gray-100 border-gray-200 text-gray-500 hover:border-gray-400',
  FORFEITED: 'bg-gray-100 border-gray-200 text-gray-500 hover:border-gray-400',
};
const CAL_LEGEND = [
  { key: 'SCHEDULED', dot: 'bg-blue-400' },
  { key: 'ORDERED', dot: 'bg-green-300' },
  { key: 'READY', dot: 'bg-amber-400' },
  { key: 'DONE', dot: 'bg-emerald-600' },
  { key: 'REFUNDED', dot: 'bg-gray-400' },
];
const CAL_WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
/** Ngày hôm nay theo giờ VN, dạng 'YYYY-MM-DD' */
const vnTodayKey = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Nút thao tác cho một bữa (dời / chọn ngày / xem mã) */
const MealActions = ({ sub, meal, active, onPostpone, onSchedule, navigate }) => (
  <>
    {active && meal.status === 'SCHEDULED' && (
      meal.canPostpone
        ? <button type="button" onClick={() => onPostpone(sub, meal)} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-orange-50 text-[#D95F1B] flex items-center gap-1"><RotateCcw size={12} /> Dời</button>
        : <span className="text-[10px] text-gray-400 flex items-center gap-1"><Clock size={12} /> Hết hạn dời</span>
    )}
    {active && meal.status === 'UNSCHEDULED' && (
      <button type="button" onClick={() => onSchedule(sub, meal)} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-[#F27124] text-white">Chọn ngày</button>
    )}
    {meal.status === 'ORDERED' && (() => {
      const v = mealView(meal);
      if (v === 'DONE') return <span className="text-xs font-bold text-emerald-700 flex items-center gap-1"><CheckCircle2 size={12} /> Đã nhận món thành công</span>;
      return (
        <button type="button" onClick={() => navigate('/orders')} className={`text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1 ${v === 'READY' ? 'bg-[#F27124] text-white' : 'bg-green-50 text-green-700'}`}>
          {v === 'READY' ? <><Package size={12} /> Mã nhận món</> : <><Clock size={12} /> Xem đơn</>}
        </button>
      );
    })()}
  </>
);

/** Nhãn phụ của một bữa (giá lẻ, tự dời, tiền hoàn) */
const MealTags = ({ meal }) => {
  const ms = MEAL_STATUS[mealView(meal)] || MEAL_STATUS.SCHEDULED;
  return (
    <div className="flex flex-wrap gap-1">
      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${ms.cls}`}>{ms.label}</span>
      {meal.discountLost && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border bg-red-50 text-red-600 border-red-100">Giá lẻ</span>}
      {meal.autoMovedCount > 0 && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border bg-gray-50 text-gray-500 border-gray-100">Quầy nghỉ · tự dời</span>}
      {meal.refundAmount > 0 && <span className="text-[10px] font-bold text-green-600">+{vnd(meal.refundAmount)}</span>}
    </div>
  );
};

/**
 * Lịch các bữa của một gói: lưới tuần T2 → CN từ ngày bắt đầu đến hạn dời cuối.
 * Bấm vào ô có bữa để xem chi tiết và thao tác; bữa chưa có ngày nằm thành hàng riêng bên dưới.
 */
const MealCalendar = ({ sub, active, onPostpone, onSchedule, navigate }) => {
  const [selectedId, setSelectedId] = useState(null);
  const today = vnTodayKey();

  const { weeks, byDate, undated } = useMemo(() => {
    const map = new Map();
    const noDate = [];
    for (const m of sub.meals) {
      if (m.date) map.set(m.date, m);
      else noDate.push(m);
    }
    // Lịch phủ thời hạn gói + hạn dời; mở rộng nếu có bữa nằm ngoài (dữ liệu cũ)
    const dated = [...map.keys()].sort();
    const first = [sub.validFrom, dated[0]].filter(Boolean).sort()[0];
    const last = [sub.finalDate, dated[dated.length - 1]].filter(Boolean).sort().pop();
    const start = addDays(first, -((weekdayOf(first) + 6) % 7)); // lùi về thứ Hai
    const end = addDays(last, 6 - ((weekdayOf(last) + 6) % 7));  // tới Chủ nhật
    const rows = [];
    for (let d = start; d <= end; d = addDays(d, 7)) {
      rows.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
    }
    return { weeks: rows, byDate: map, undated: noDate };
  }, [sub.meals, sub.validFrom, sub.finalDate]);

  const selected = sub.meals.find((m) => m._id === selectedId && m.date) || null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-bold text-gray-500">
        {CAL_LEGEND.map((l) => (
          <span key={l.key} className="flex items-center gap-1.5"><span className={`w-2.5 h-2.5 rounded-full ${l.dot}`} /> {MEAL_STATUS[l.key].label}</span>
        ))}
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-200" /> Hạn dời thêm</span>
      </div>

      <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
        {CAL_WEEKDAYS.map((w) => (
          <div key={w} className={`text-center text-[11px] font-black pb-1 ${w === 'T7' || w === 'CN' ? 'text-gray-400' : 'text-gray-600'}`}>{w}</div>
        ))}
        {weeks.flat().map((d) => {
          const meal = byDate.get(d);
          const inPlan = d >= sub.validFrom && d <= sub.validUntil;
          const inGrace = d > sub.validUntil && d <= sub.finalDate;
          const isToday = d === today;
          const isSel = meal && meal._id === selectedId;
          const showMonth = d.slice(8, 10) === '01' || d === weeks[0][0];
          const base = meal
            ? `${CAL_CELL[mealView(meal)] || CAL_CELL.SCHEDULED} cursor-pointer`
            : inPlan ? 'bg-white border-gray-100 text-gray-700'
              : inGrace ? 'bg-amber-50/60 border-amber-100 text-gray-500'
                : 'bg-transparent border-transparent text-gray-300';
          const content = (
            <>
              <span className={`text-xs sm:text-sm font-black leading-none ${isToday && !(meal && mealView(meal) === 'DONE') ? 'text-[#F27124]' : ''}`}>
                {Number(d.slice(8, 10))}{showMonth && <span className="text-[9px] font-bold opacity-70">/{d.slice(5, 7)}</span>}
              </span>
              {meal && (
                <span className="mt-auto flex items-center gap-0.5">
                  {(() => {
                    const v = mealView(meal);
                    if (v === 'DONE') return <CheckCircle2 size={12} aria-label="Đã nhận món" />;
                    if (v === 'READY') return <Package size={12} />;
                    if (v === 'ORDERED') return <Clock size={12} />;
                    if (v === 'SCHEDULED') return <CalendarDays size={12} />;
                    return <Ban size={12} />;
                  })()}
                  {meal.discountLost && <span className="w-1.5 h-1.5 rounded-full bg-red-500" title="Giá lẻ" />}
                </span>
              )}
            </>
          );
          const cls = `relative aspect-square sm:aspect-auto sm:h-16 rounded-xl border p-1.5 flex flex-col items-start text-left transition ${base} ${isToday ? 'ring-2 ring-[#F27124]/60' : ''} ${isSel ? 'ring-2 ring-gray-900' : ''}`;
          return meal ? (
            <button key={d} type="button" title={`${fmtDate(d)} · ${MEAL_STATUS[mealView(meal)]?.label || ''}`}
              onClick={() => setSelectedId(isSel ? null : meal._id)} className={cls}>
              {content}
            </button>
          ) : (
            <div key={d} className={cls}>{content}</div>
          );
        })}
      </div>

      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-gray-200 rounded-2xl px-3 py-2.5 bg-gray-50">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-black text-gray-800 flex items-center gap-1.5"><CalendarDays size={14} className="text-gray-400" /> {fmtDate(selected.date)} · nhận {sub.slotStart} – {sub.slotEnd}</p>
            <MealTags meal={selected} />
          </div>
          <div className="flex items-center gap-2">
            <MealActions sub={sub} meal={selected} active={active} onPostpone={onPostpone} onSchedule={onSchedule} navigate={navigate} />
          </div>
        </div>
      )}

      {undated.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-black text-gray-600">Bữa chưa có ngày ({undated.length})</p>
          <div className="flex flex-wrap gap-2">
            {undated.map((m, i) => (
              <div key={m._id} className="flex items-center gap-2 border border-dashed border-amber-300 bg-amber-50/50 rounded-xl px-2.5 py-1.5">
                <span className="text-xs font-bold text-gray-700">Bữa {i + 1}</span>
                <MealTags meal={m} />
                <MealActions sub={sub} meal={m} active={active} onPostpone={onPostpone} onSchedule={onSchedule} navigate={navigate} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** Thẻ một gói đã mua */
const SubscriptionCard = ({ sub, onPostpone, onSchedule, onCancel, navigate }) => {
  const s = sub.summary;
  const st = SUB_STATUS[sub.status] || SUB_STATUS.ACTIVE;
  const active = sub.status === 'ACTIVE';
  return (
    <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-black text-gray-900 text-lg">{sub.planName}</h3>
            <span className={`text-[11px] font-black px-2 py-0.5 rounded-full ${st.cls}`}>{st.label}</span>
          </div>
          <p className="text-sm text-gray-500">{sub.vendorName} · {sub.menuItemName} · nhận {sub.slotStart} – {sub.slotEnd}</p>
          <p className="text-xs text-gray-400 mt-0.5">Hạn {fmtDate(sub.validFrom)} → {fmtDate(sub.validUntil)} · dời tối đa đến {fmtDate(sub.finalDate)}</p>
        </div>
        <div className="text-right text-sm">
          <p className="font-black text-gray-900">{s.ordered}/{sub.mealsCount} bữa đã nhận đơn</p>
          <p className="text-xs text-gray-500">Dời miễn phí còn {s.freePostponesLeft}/{sub.freePostpones}</p>
          {sub.refundTotal > 0 && <p className="text-xs text-green-600 font-bold">Đã hoàn {vnd(sub.refundTotal)}</p>}
        </div>
      </div>

      <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
        <div className="h-full bg-[#F27124]" style={{ width: `${(s.ordered / sub.mealsCount) * 100}%` }} />
      </div>

      {active && s.unscheduled > 0 && (
        <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
          {s.unscheduled} bữa chưa chọn ngày — chọn trước {fmtDate(sub.finalDate)}, sau hạn mỗi bữa chỉ được hoàn 50%.
        </p>
      )}

      <MealCalendar sub={sub} active={active} onPostpone={onPostpone} onSchedule={onSchedule} navigate={navigate} />

      {active && (
        <div className="flex justify-end">
          <button type="button" onClick={() => onCancel(sub)} className="text-xs font-bold px-4 py-2 rounded-xl text-red-600 hover:bg-red-50 flex items-center gap-1"><Ban size={14} /> Huỷ gói</button>
        </div>
      )}
    </div>
  );
};

const PlanImage = ({ src }) => {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={src} alt="" loading="lazy" onError={() => setFailed(true)}
      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
  ) : (
    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-orange-50 to-orange-100 text-orange-400">
      <Utensils size={40} />
    </div>
  );
};

const hours = (vendor) => vendor.openTime && vendor.closeTime
  ? <span className="inline-flex items-center gap-1.5 text-sm text-gray-600"><Clock size={15} />{vendor.openTime} – {vendor.closeTime}</span>
  : null;

const VendorCard = ({ vendor, offers, onSelect }) => {
  const photos = [...new Set(offers.map(p => p.menuItem?.imageUrl).filter(Boolean))].slice(0, 3);
  const types = ['week', 'month'].filter(type => offers.some(p => p.type === type));
  return (
    <button type="button" onClick={onSelect} aria-label={`Xem gói ăn của ${vendor.name}`}
      className="group text-left rounded-3xl overflow-hidden bg-white border border-gray-100 shadow-sm hover:shadow-md hover:border-orange-200 transition focus-visible:ring-2 focus-visible:ring-orange-500">
      <div className="relative h-44 grid grid-cols-3 grid-rows-2 gap-1">
        <div className={`row-span-2 overflow-hidden ${photos.length > 1 ? 'col-span-2' : 'col-span-3'}`}>
          <PlanImage src={photos[0]} />
        </div>
        {photos.slice(1).map(src => (
          <div key={src} className={`overflow-hidden ${photos.length === 2 ? 'row-span-2' : ''}`}><PlanImage src={src} /></div>
        ))}
        <span className="absolute left-3 top-3 bg-white/95 text-gray-900 rounded-full px-3 py-1 text-xs font-bold shadow-sm">
          {offers.length} gói ăn
        </span>
      </div>
      <div className="p-5">
        <h3 className="font-black text-lg text-gray-900 break-words">{vendor.name}</h3>
        {hours(vendor)}
        <div className="flex flex-wrap items-center gap-2 mt-3">
          {types.map(type => <span key={type} className="bg-orange-50 text-orange-800 rounded-lg text-xs font-bold px-2.5 py-1">
            {type === 'week' ? 'Gói tuần' : 'Gói tháng'}
          </span>)}
        </div>
        <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between gap-2 text-sm text-gray-600">
          <span>Từ <strong className="text-lg text-orange-700">{vnd(Math.min(...offers.map(p => p.quote.unitPrice)))}</strong>/bữa</span>
          <span className="flex items-center text-orange-700 font-bold">Xem gói <ChevronRight size={18} /></span>
        </div>
      </div>
    </button>
  );
};

const VendorPlans = ({ vendor, offers, onBuy }) => {
  const [type, setType] = useState('all');
  const visible = offers.filter(p => type === 'all' || p.type === type);
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h2 className="text-2xl font-black text-gray-900 break-words">{vendor.name}</h2>
          {hours(vendor)}
        </div>
        <div className="flex gap-2 flex-wrap" role="group" aria-label="Loại gói ăn">
          {[['all', 'Tất cả'], ['week', 'Gói tuần'], ['month', 'Gói tháng']].map(([key, label]) => {
            const count = key === 'all' ? offers.length : offers.filter(p => p.type === key).length;
            return <button key={key} type="button" disabled={!count} aria-pressed={type === key} onClick={() => setType(key)}
              className={`rounded-full px-3 py-2 font-bold text-sm border disabled:opacity-40 ${type === key ? 'bg-gray-900 border-gray-900 text-white' : 'bg-white text-gray-700 border-gray-200'}`}>
              {label} ({count})
            </button>;
          })}
        </div>
      </div>
      <div className="grid sm:grid-cols-2 gap-5">
        {visible.map(p => (
          <article key={p._id} className="flex flex-col rounded-3xl overflow-hidden bg-white border border-gray-100 shadow-sm">
            <div className="relative h-48">
              <PlanImage src={p.menuItem?.imageUrl} />
              <span className="absolute top-4 left-4 rounded-full bg-white px-3 py-1 text-sm font-bold shadow-sm">
                {p.quote.label} · Giảm {p.quote.discountPercent}%
              </span>
            </div>
            <div className="p-5 flex flex-col flex-1">
              <h3 className="text-xl font-black text-gray-900 break-words">{p.name}</h3>
              <p className="mt-1 font-semibold text-gray-700">{p.menuItem?.name}
                {p.menuItem?.calories > 0 && ` · ${p.menuItem.calories} kcal/bữa`}
              </p>
              <p className="flex items-center gap-2 text-sm text-gray-600 mt-2">
                <CalendarDays size={16} /> {p.quote.meals} bữa trong {p.quote.validDays} ngày
              </p>
              {p.description && <p className="text-sm text-gray-600 mt-3 whitespace-pre-line break-words">{p.description}</p>}
              <div className="mt-auto pt-5">
                <div className="border-t border-gray-100 pt-4 flex items-baseline flex-wrap gap-2">
                  <strong className="text-2xl text-orange-700">{vnd(p.quote.total)}</strong>
                  <del className="text-sm text-gray-500">{vnd(p.quote.retailTotal)}</del>
                </div>
                <p className="text-sm text-gray-700">{vnd(p.quote.unitPrice)}/bữa · <span className="font-bold text-green-700">Tiết kiệm {vnd(p.quote.saving)}</span></p>
                <button type="button" onClick={() => onBuy(p)} className="mt-4 w-full rounded-xl py-3 text-white bg-[#D95F1B] hover:bg-orange-700 font-bold">
                  Chọn ngày và mua gói
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
};

/** Trang Gói ăn tuần / tháng (sinh viên) */
const MealPlans = () => {
  const navigate = useNavigate();
  const { user, balance, fetchBalance } = useContext(AuthContext);
  const [plans, setPlans] = useState([]);
  const [rules, setRules] = useState(null);
  const [subs, setSubs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [buying, setBuying] = useState(null);
  const [dateModal, setDateModal] = useState(null);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'mine' ? 'mine' : 'plans';
  const setTab = (next) => setParams(next === 'mine' ? { tab: 'mine' } : {});
  const vendors = useMemo(() => {
    const groups = new Map();
    for (const plan of plans) {
      const id = plan.vendor._id;
      if (!groups.has(id)) groups.set(id, { vendor: plan.vendor, offers: [] });
      groups.get(id).offers.push(plan);
    }
    return groups;
  }, [plans]);
  const selected = vendors.get(params.get('vendor'));
  const role = user?.role;
  const studentId = user?._id || user?.id;
  useEffect(() => {
    window.scrollTo(0, 0);
    setBuying(null);
    setDateModal(null);
  }, [params]);

  const load = useCallback(async () => {
    try {
      const [p, mine] = await Promise.all([
        api.get('/meal-plans'),
        api.get('/meal-plans/subscriptions/mine'),
      ]);
      setPlans(p.data.plans || []);
      setRules(p.data.rules);
      setSubs(mine.data || []);
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không tải được gói ăn', { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!role) navigate('/login');
    else if (role !== 'student') navigate('/');
  }, [role, navigate]);

  useEffect(() => {
    if (role === 'student') {
      load();
      fetchBalance?.();
    }
  }, [role, studentId, load, fetchBalance]);

  // Realtime: quầy bấm "Sẵn sàng giao" / quét mã xác nhận giao / hệ thống tạo đơn bữa → cập nhật lịch ngay, không cần tải lại trang
  useEffect(() => {
    if (role !== 'student' || !studentId) return undefined;
    const s = connectUserSocket(studentId);
    const onStudentNotification = (noti) => {
      if (noti?.orderId || noti?.type === 'MEAL_PLAN') load();
    };
    s.on('student_notification', onStudentNotification);
    return () => { s.off('student_notification', onStudentNotification); };
  }, [role, studentId, load]);

  const refresh = () => { load(); fetchBalance?.(); };

  const cancel = async (sub) => {
    try {
      const pv = (await api.get(`/meal-plans/subscriptions/${sub._id}/cancel-preview`)).data;
      const ok = await appConfirm(
        `${pv.message}\n\nCòn ${pv.remainingMeals} bữa chưa dùng → hoàn ${vnd(pv.refund)} vào ví SlotHub${pv.retained ? ` (quầy giữ lại ${vnd(pv.retained)})` : ''}. Huỷ gói?`,
        { title: 'Huỷ gói ăn', confirmText: 'Huỷ gói', type: 'warning' }
      );
      if (!ok) return;
      const res = await api.post(`/meal-plans/subscriptions/${sub._id}/cancel`);
      appAlert(res.data.message, { type: 'success' });
      refresh();
    } catch (err) {
      appAlert(err.response?.data?.message || 'Không huỷ được gói', { type: 'error' });
    }
  };

  const activeCount = subs.filter((s) => s.status === 'ACTIVE').length;

  return (
    <div className="min-h-screen bg-[#F9FAFB]">
      <div className="bg-white border-b border-gray-100 sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center gap-3">
          <button type="button" aria-label={selected ? 'Quay lại danh sách quầy' : 'Về trang chủ'} onClick={() => selected ? setTab('plans') : navigate('/')} className="p-2 rounded-full hover:bg-gray-100"><ArrowLeft size={20} /></button>
          <h1 className="text-xl font-black text-gray-900 flex items-center gap-2"><Package size={22} className="text-[#F27124]" /> Gói ăn tuần / tháng</h1>
          <div className="ml-auto flex gap-1 bg-gray-100 rounded-xl p-1">
            <button type="button" onClick={() => setTab('plans')} className={`px-3 py-1.5 rounded-lg text-sm font-bold ${tab === 'plans' ? 'bg-white shadow text-gray-900' : 'text-gray-500'}`}>Chọn quầy</button>
            <button type="button" onClick={() => setTab('mine')} className={`px-3 py-1.5 rounded-lg text-sm font-bold ${tab === 'mine' ? 'bg-white shadow text-gray-900' : 'text-gray-500'}`}>Gói của tôi{activeCount ? ` (${activeCount})` : ''}</button>
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        {loading ? (
          <div className="flex justify-center py-20"><Loader2 className="animate-spin text-[#F27124]" size={36} /></div>
        ) : tab === 'plans' ? (
          plans.length === 0 ? (
            <div className="bg-white rounded-3xl border border-gray-100 py-20 text-center">
              <Package size={48} className="mx-auto text-gray-200 mb-4" />
              <p className="text-lg font-black text-gray-800">Chưa có quầy nào mở bán gói</p>
              <p className="text-gray-500 mt-1">Quay lại sau nhé!</p>
            </div>
          ) : selected ? (
            <>
              <button type="button" onClick={() => setTab('plans')} className="inline-flex gap-1.5 items-center mb-4 text-sm font-bold text-orange-700 hover:underline">
                <ArrowLeft size={16} /> Tất cả quầy
              </button>
              <VendorPlans key={selected.vendor._id} {...selected} onBuy={setBuying} />
            </>
          ) : (
            <section>
              <h2 className="text-2xl font-black text-gray-900">Chọn quầy ăn</h2>
              <p className="mt-1 mb-5 text-sm text-gray-600">{vendors.size} quầy đang bán gói ăn · Chọn quầy để xem thực đơn và giá từng gói.</p>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {Array.from(vendors.values(), group => (
                  <VendorCard key={group.vendor._id} {...group} onSelect={() => setParams({ vendor: group.vendor._id })} />
                ))}
              </div>
            </section>
          )
        ) : subs.length === 0 ? (
          <div className="bg-white rounded-3xl border border-gray-100 py-20 text-center">
            <CalendarDays size={48} className="mx-auto text-gray-200 mb-4" />
            <p className="text-lg font-black text-gray-800">Bạn chưa mua gói nào</p>
            <button type="button" onClick={() => setTab('plans')} className="mt-6 bg-gray-900 text-white px-6 py-3 rounded-xl font-bold">Xem gói đang bán</button>
          </div>
        ) : (
          <div className="space-y-4">
            {subs.map((s) => (
              <SubscriptionCard key={s._id} sub={s} navigate={navigate}
                onPostpone={(sub, meal) => setDateModal({ sub, meal, mode: 'postpone' })}
                onSchedule={(sub, meal) => setDateModal({ sub, meal, mode: 'schedule' })}
                onCancel={cancel} />
            ))}
          </div>
        )}
      </div>

      {buying && rules && (
        <BuyModal plan={buying} rules={rules} balance={balance || 0}
          onClose={() => setBuying(null)} onDone={() => { setBuying(null); setTab('mine'); refresh(); }} />
      )}
      {dateModal && (
        <DateModal {...dateModal} onClose={() => setDateModal(null)} onDone={() => { setDateModal(null); refresh(); }} />
      )}
    </div>
  );
};

export default MealPlans;
