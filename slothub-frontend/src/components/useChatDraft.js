import { useEffect, useRef, useState } from 'react';
import api from '../api/axios';

export const draftInputOf = (draft) => ({
  items: (draft?.items || []).map((i) => ({ _id: String(i._id), quantity: i.quantity })),
  pickupSlot: draft?.pickupSlot ? String(draft.pickupSlot) : null,
  pickupDate: draft?.pickupDate || 'today',
  paymentMethod: draft?.paymentMethod || null,
  note: draft?.note || '',
});

const previewQuantity = (draft, items) => {
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const withCalories = items.filter((item) => item.lineCalories != null);
  return {
    ...draft,
    items,
    subtotal,
    total: subtotal,
    totalCalories: withCalories.length ? withCalories.reduce((sum, item) => sum + item.lineCalories, 0) : null,
    caloriesMissingFor: items.filter((item) => item.lineCalories == null).map((item) => item.name),
  };
};

const stopRequest = (pending) => {
  clearTimeout(pending.current?.timer);
  pending.current?.controller.abort();
  pending.current = null;
};

export default function useChatDraft() {
  const [draft, setDraft] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const current = useRef(null);
  const pending = useRef(null);

  useEffect(() => () => stopRequest(pending), []);

  const commit = (view) => {
    current.current = view;
    setDraft(view);
  };

  const replaceDraft = (view) => {
    stopRequest(pending);
    commit(view?.items?.length ? view : null);
    setSyncing(false);
    setSyncError('');
  };

  const syncDraft = (view, delay = 300) => {
    if (!view?.items?.length) {
      replaceDraft(null);
      return;
    }
    stopRequest(pending);
    commit({ ...view, ready: false, warnings: [], missing: [] });
    setSyncing(true);
    setSyncError('');

    const request = { controller: new AbortController() };
    pending.current = request;
    request.timer = setTimeout(async () => {
      try {
        const { data } = await api.post('/chat/draft', { draft: draftInputOf(current.current) }, {
          signal: request.controller.signal,
          timeout: 12000,
          activity: false,
        });
        if (pending.current === request) {
          if (!Array.isArray(data?.draft?.items)) throw new Error('Phản hồi đơn nháp không hợp lệ');
          pending.current = null;
          replaceDraft({ ...data.draft, note: current.current.note });
          if (!data.draft.items.length) setSyncError('Các món trong đơn nháp hiện không còn được bán.');
        }
      } catch (error) {
        if (pending.current === request) {
          pending.current = null;
          setSyncing(false);
          setSyncError(error.response?.data?.message || 'Chưa kiểm tra được đơn nháp. Bạn thử lại nhé.');
        }
      }
    }, delay);
  };

  const changeFields = (patch) => {
    const view = current.current;
    const input = draftInputOf(view);
    if (view && Object.entries(patch).some(([key, value]) => input[key] !== value)) {
      syncDraft({ ...view, ...patch });
    }
  };

  const changeQuantity = (item, delta) => {
    const view = current.current || draftInputOf(null);
    const id = String(item._id);
    const existing = view.items.find((entry) => String(entry._id) === id);
    const previous = existing?.quantity || 0;
    const quantity = Math.max(0, Math.min(50, previous + delta));
    if (quantity === previous) return;
    const source = existing || item;
    const next = {
      ...source,
      quantity,
      lineTotal: source.price * quantity,
      lineCalories: source.calories == null ? null : source.calories * quantity,
    };
    const items = existing
      ? view.items.map((entry) => (entry === existing ? next : entry)).filter((entry) => entry.quantity > 0)
      : [...view.items, next];
    syncDraft(previewQuantity(view, items));
  };

  const changeNote = (note) => {
    if (current.current) commit({ ...current.current, note });
  };

  return {
    draft,
    getDraft: () => current.current,
    syncing,
    syncError,
    replaceDraft,
    changeQuantity,
    changeFields,
    changeNote,
    retrySync: () => syncDraft(current.current, 0),
  };
}
