import api, { getShared } from './axios';
import { beginRequestActivity } from '../utils/requestActivity';

export const EMPTY_CART = { items: [], totalPrice: 0, vendorOpen: true, vendorStatusMessage: '' };
const RECENT_CART_MS = 15000;
const listeners = new Set();
const cartFrom = (response) => response.data?.cart || response.data;
const currentToken = () => localStorage.getItem('token');
let session;

const getSession = () => {
  const token = currentToken();
  if (!session || session.token !== token) {
    session = { token, snapshot: { cart: EMPTY_CART, pending: [], needsRefresh: false }, tail: Promise.resolve(), revision: 0, confirmedAt: null };
  }
  return session;
};

const publish = (scope, snapshot) => {
  scope.snapshot = snapshot;
  if (scope === session && scope.token === currentToken()) listeners.forEach((notify) => notify());
};

export const subscribeCart = (notify) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

export const getCartSnapshot = () => getSession().snapshot;

export const projectCart = (cart, pending) => {
  if (!pending.length) return cart;
  const items = new Map(cart.items.map((item) => [String(item.menuItem?._id || item.menuItem || item._id), item]));
  for (const { menuItemId, menuItem, quantity } of pending) {
    const existing = items.get(menuItemId);
    const nextQuantity = quantity === null ? 0 : (existing?.quantity || 0) + quantity;
    if (nextQuantity <= 0) items.delete(menuItemId);
    else if (existing || menuItem) items.set(menuItemId, {
      ...existing, menuItem: existing?.menuItem || menuItem, quantity: nextQuantity,
    });
  }
  const projected = [...items.values()];
  return { ...cart, items: projected, totalPrice: projected.reduce((sum, item) => sum + (Number(item.menuItem?.price) || 0) * item.quantity, 0) };
};

export const loadCart = async ({ fresh = false, reuseRecent = false } = {}) => {
  const scope = getSession();
  while (scope.snapshot.pending.length) {
    if (!reuseRecent) fresh = true;
    await scope.tail;
  }
  if (scope.token !== currentToken()) throw new Error('Phiên giỏ hàng đã thay đổi.');
  if (reuseRecent && !fresh && !scope.snapshot.needsRefresh && scope.confirmedAt !== null && Date.now() - scope.confirmedAt < RECENT_CART_MS) {
    return { data: scope.snapshot.cart };
  }
  const revision = scope.revision;
  const response = await (fresh || scope.snapshot.needsRefresh ? api.get('/cart', { timeout: 15000 }) : getShared('/cart', { timeout: 15000 }));
  if (scope.token !== currentToken()) throw new Error('Phiên giỏ hàng đã thay đổi.');
  if (scope.revision !== revision) return loadCart({ fresh: true });
  const cart = cartFrom(response);
  if (cart?.items) {
    scope.confirmedAt = Date.now();
    publish(scope, { cart, pending: [], needsRefresh: false });
  }
  return response;
};

export const updateCartItem = (itemOrId, quantity) => {
  const scope = getSession();
  const menuItem = typeof itemOrId === 'object' ? itemOrId : null;
  const menuItemId = String(menuItem?._id || itemOrId);
  const operation = { menuItemId, menuItem, quantity };
  const finish = beginRequestActivity('Đang đồng bộ giỏ hàng…');
  scope.revision += 1;
  publish(scope, { ...scope.snapshot, pending: [...scope.snapshot.pending, operation] });

  const change = scope.tail.then(async () => {
    let confirmed;
    let uncertain = false;
    try {
      if (scope.token !== currentToken()) throw new Error('Phiên giỏ hàng đã thay đổi.');
      const config = { timeout: 15000, activity: false };
      const response = await (quantity === null
        ? api.delete(`/cart/remove/${encodeURIComponent(menuItemId)}`, config)
        : api.post('/cart/add', { menuItemId, quantity }, config));
      confirmed = cartFrom(response);
      scope.confirmedAt = Date.now();
      return confirmed;
    } catch (error) {
      uncertain = !error.response || error.response.status >= 500;
      throw error;
    } finally {
      publish(scope, {
        cart: confirmed || scope.snapshot.cart,
        pending: scope.snapshot.pending.filter((entry) => entry !== operation),
        needsRefresh: !confirmed && (uncertain || scope.snapshot.needsRefresh),
      });
      finish();
    }
  });
  // Giữ thứ tự cập nhật cùng giỏ, kể cả khi một thao tác thất bại.
  scope.tail = change.catch(() => {});
  return change;
};

export const cartErrorMessage = (error) => error.response?.data?.message
  ? [error.response.data.message, error.response.data.detail].filter(Boolean).join(' ')
  : 'Chưa xác nhận được thay đổi. Bạn hãy kiểm tra giỏ hàng trước khi thử lại.';
