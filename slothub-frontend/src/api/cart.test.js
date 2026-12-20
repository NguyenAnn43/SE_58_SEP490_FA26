import api, { getShared } from './axios';
import { getCartSnapshot, loadCart, projectCart, updateCartItem } from './cart';
import { getRequestActivity } from '../utils/requestActivity';

jest.mock('./axios', () => ({ __esModule: true, default: { post: jest.fn(), get: jest.fn() }, getShared: jest.fn() }));

test('shows quick taps immediately, writes in order, and reads confirmed prices after the queue drains', async () => {
  localStorage.setItem('token', 'cart-test');
  const item = { _id: 'dish-1', price: 30000 };
  const confirmed = (quantity, price) => ({ items: [{ menuItem: { ...item, price }, quantity }], totalPrice: quantity * price });
  let resolveFirst;
  let resolveSecond;
  api.post.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
  api.get.mockResolvedValue({ data: confirmed(2, 28000) });

  const first = updateCartItem(item, 1);
  const second = updateCartItem(item, 1);
  const checkoutRead = loadCart();
  const preview = getCartSnapshot();
  expect(projectCart(preview.cart, preview.pending).totalPrice).toBe(60000);
  expect(getRequestActivity()).toHaveLength(2);
  await Promise.resolve();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.get).not.toHaveBeenCalled();

  resolveFirst({ data: { cart: confirmed(1, 28000) } });
  await first;
  await Promise.resolve();
  expect(api.post).toHaveBeenCalledTimes(2);
  expect(api.get).not.toHaveBeenCalled();
  resolveSecond({ data: { cart: confirmed(2, 28000) } });
  await second;
  expect((await checkoutRead).data.totalPrice).toBe(56000);
  expect((await loadCart({ reuseRecent: true })).data.totalPrice).toBe(56000);
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(getShared).not.toHaveBeenCalled();
  expect(getCartSnapshot()).toEqual({ cart: confirmed(2, 28000), pending: [], needsRefresh: false });
  expect(getRequestActivity()).toEqual([]);
});

test('rechecks an unconfirmed cart write without sending the write again', async () => {
  jest.clearAllMocks();
  localStorage.setItem('token', 'cart-timeout-test');
  const item = { _id: 'dish-2', price: 30000 };
  api.post.mockRejectedValueOnce({ code: 'ECONNABORTED' });
  api.get.mockResolvedValueOnce({ data: { items: [{ menuItem: item, quantity: 1 }], totalPrice: 30000 } });

  await expect(updateCartItem(item, 1)).rejects.toMatchObject({ code: 'ECONNABORTED' });
  expect(getCartSnapshot().cart.items).toEqual([]);
  expect(getCartSnapshot().needsRefresh).toBe(true);

  await loadCart();
  expect(getCartSnapshot().needsRefresh).toBe(false);
  expect(getCartSnapshot().cart.items[0].quantity).toBe(1);
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(getShared).not.toHaveBeenCalled();
});
