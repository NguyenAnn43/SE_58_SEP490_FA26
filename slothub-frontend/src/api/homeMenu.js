import { getShared } from './axios';
import { pickDefaultSlotId } from '../utils/vendorHours';

let slotsCache;
const getSlots = async () => {
  if (slotsCache && Date.now() < slotsCache.expires) return slotsCache.data;
  const { data } = await getShared('/timeslots');
  if (!Array.isArray(data)) throw new Error('Invalid timeslots');
  slotsCache = { data, expires: Date.now() + 30000 };
  return data;
};

export const getMenu = async (slotId) => {
  const url = '/menuitems?view=home' + (slotId ? `&slotId=${encodeURIComponent(slotId)}` : '');
  const { data } = await getShared(url);
  if (!Array.isArray(data)) throw new Error('Invalid menu');
  return data;
};

export const loadHomeMenu = async (savedId) => {
  // Start a known slot immediately. Only display it after checking it is still valid.
  const early = savedId && getMenu(savedId).then(items => ({ items }), error => ({ error }));
  const slots = await getSlots();
  const valid = savedId && slots.some(s => s._id === savedId);
  const slotId = valid ? savedId : pickDefaultSlotId(slots);
  const result = valid ? await early : { items: await getMenu(slotId) };
  if (result.error) throw result.error;
  const { items } = result;
  return { slots, slotId, items };
};
