import { getShared } from './axios';

let cachedSlots;
const SLOT_CACHE_MS = 30000;

export const loadTimeSlots = async () => {
  if (cachedSlots && Date.now() - cachedSlots.at < SLOT_CACHE_MS) return cachedSlots.data;
  const { data } = await getShared('/timeslots', { timeout: 12000 });
  const slots = Array.isArray(data) ? data : [];
  cachedSlots = { at: Date.now(), data: slots };
  return slots;
};
