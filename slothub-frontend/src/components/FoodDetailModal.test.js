import { act, fireEvent, render, screen } from '@testing-library/react';
import api, { getShared } from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import FoodDetailModal from './FoodDetailModal';
import { getCartSnapshot, projectCart } from '../api/cart';
import { appAlert } from '../utils/appAlert';

jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }), { virtual: true });
jest.mock('../api/axios', () => ({ __esModule: true, default: { post: jest.fn() }, getShared: jest.fn() }));
jest.mock('./FavoriteButton', () => () => null);
jest.mock('../utils/appAlert', () => ({ appAlert: jest.fn() }));

test('loads reviews when opening a compact menu item and preserves the selected slot status', async () => {
  const preview = { _id: 'dish-1', name: 'Cơm gà', price: 30000, countInStock: 5, numReviews: 1, vendorIsOpen: false };
  getShared.mockResolvedValue({ data: {
    ...preview,
    vendorIsOpen: true,
    rating: 5,
    reviews: [{ rating: 5, name: 'Sinh viên', comment: 'Món ngon' }],
  } });
  render(
    <AuthContext.Provider value={{ user: null }}>
      <FoodDetailModal itemId={preview._id} initialItem={preview} onClose={() => {}} />
    </AuthContext.Provider>
  );

  expect(screen.getByText('Cơm gà')).toBeInTheDocument();
  expect(await screen.findByText('Món ngon')).toBeInTheDocument();
  expect(getShared).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Không đặt được' })).toBeDisabled();
});

test('closes the modal and previews the cart immediately, then rolls back an unconfirmed write', async () => {
  const item = { _id: 'dish-1', name: 'Cơm gà', price: 30000, countInStock: 5 };
  let fail;
  api.post.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const onClose = jest.fn();
  render(
    <AuthContext.Provider value={{ user: { _id: 'student-1' } }}>
      <FoodDetailModal itemId={item._id} initialItem={item} onClose={onClose} />
    </AuthContext.Provider>
  );

  const button = screen.getByRole('button', { name: /Thêm/ });
  fireEvent.click(button);
  expect(onClose).toHaveBeenCalledTimes(1);
  const { cart, pending } = getCartSnapshot();
  expect(projectCart(cart, pending).totalPrice).toBe(30000);
  await act(async () => {});
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/cart/add', { menuItemId: item._id, quantity: 1 }, { timeout: 15000, activity: false });
  await act(async () => fail({ code: 'ECONNABORTED' }));
  expect(getCartSnapshot().pending).toEqual([]);
  expect(getCartSnapshot().cart.items).toEqual([]);
  expect(getCartSnapshot().needsRefresh).toBe(true);
  expect(appAlert).toHaveBeenCalledWith(expect.stringContaining('kiểm tra giỏ hàng'), { type: 'error' });
});
