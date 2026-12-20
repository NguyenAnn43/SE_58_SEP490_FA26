import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import api, { getShared } from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import { appAlert } from '../utils/appAlert';
import { PICKUP_DATE_STORAGE_KEY } from '../utils/vendorHours';
import Checkout from './Checkout';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }), { virtual: true });
jest.mock('../api/axios', () => ({ __esModule: true, default: { post: jest.fn() }, getShared: jest.fn() }));
jest.mock('../context/LocaleContext', () => ({ useLocale: () => ({ t: (key) => key }) }));
jest.mock('../utils/orderPages', () => ({ loadOrdersPage: () => Promise.resolve() }));
jest.mock('../utils/appAlert', () => ({ appAlert: jest.fn().mockResolvedValue(undefined) }));

let now = Date.now();
beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  now += 60000;
  jest.spyOn(Date, 'now').mockReturnValue(now);
});

afterEach(() => jest.restoreAllMocks());

test('updating the profile for the same student does not reload checkout data', async () => {
  getShared.mockImplementation((url) => Promise.resolve({ data: url === '/cart' ? { items: [] } : [] }));
  const fetchBalance = jest.fn();
  const checkoutFor = (walletBalance) => (
    <AuthContext.Provider value={{ user: { _id: 'student-1', walletBalance }, balance: walletBalance, fetchBalance }}>
      <Checkout />
    </AuthContext.Provider>
  );

  const { rerender } = render(checkoutFor(10000));
  await screen.findByText('Giỏ hàng trống');
  rerender(checkoutFor(20000));

  expect(getShared.mock.calls.map(([url]) => url)).toEqual([
    '/cart', '/timeslots', '/forum/my-vouchers', '/orders/cancellation-policy',
  ]);
  expect(fetchBalance).toHaveBeenCalledTimes(1);
});

test.each([60000, undefined])('handles wallet checkout without waiting for voucher and policy data (balance %s)', async (walletBalance) => {
  localStorage.setItem(PICKUP_DATE_STORAGE_KEY, 'tomorrow');
  const item = { _id: 'meal-1', name: 'Cơm gà', price: 40000, vendor: { _id: 'vendor-1', name: 'Quầy cơm' } };
  const responseData = {
    '/cart': { items: [{ menuItem: item, quantity: 1 }] },
    '/timeslots': [{ _id: 'slot-1', startTime: '11:00', endTime: '11:30' }],
  };
  getShared.mockImplementation((url) => url in responseData
    ? Promise.resolve({ data: responseData[url] })
    : new Promise(() => {}));
  api.post.mockResolvedValue({ data: { orders: [{ _id: 'order-1' }], walletBalance } });
  appAlert.mockImplementationOnce(() => new Promise(() => {}));
  const setBalance = jest.fn();
  const fetchBalance = jest.fn();
  render(
    <AuthContext.Provider value={{ user: { _id: 'student-1' }, balance: 100000, setBalance, fetchBalance }}>
      <Checkout />
    </AuthContext.Provider>
  );

  const checkoutButton = await screen.findByRole('button', { name: /^THANH TOÁN$/i });
  await waitFor(() => expect(checkoutButton).toBeEnabled());
  fireEvent.click(checkoutButton);
  await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/orders'));
  expect(api.post).toHaveBeenCalledWith('/orders', expect.objectContaining({ paymentMethod: 'wallet', responseView: 'checkout' }));
  expect(appAlert).toHaveBeenCalledWith(expect.stringContaining('khi quầy xác nhận đơn'), expect.any(Object));
  if (walletBalance === undefined) {
    expect(fetchBalance).toHaveBeenCalledTimes(2);
    expect(setBalance).not.toHaveBeenCalled();
  } else {
    expect(setBalance).toHaveBeenCalledWith(walletBalance);
    expect(fetchBalance).toHaveBeenCalledTimes(1);
  }
});
