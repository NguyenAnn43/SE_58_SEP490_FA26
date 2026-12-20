import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import api, { getShared } from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import Orders from './Orders';

jest.mock('react-router-dom', () => {
  const navigate = jest.fn();
  return { useNavigate: () => navigate };
}, { virtual: true });
jest.mock('../api/axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() }, getShared: jest.fn() }));
jest.mock('../context/LocaleContext', () => ({ useLocale: () => ({ t: (key) => key }) }));
jest.mock('../components/LanguageToggle', () => () => null);
jest.mock('../utils/appAlert', () => ({ appAlert: jest.fn() }));
jest.mock('../utils/socket', () => ({ connectUserSocket: () => ({ on: jest.fn(), off: jest.fn() }) }));

test('reuses the cancellation preview and updates the order and wallet without fetching the list again', async () => {
  const order = { _id: 'order-123456', status: 'Pending', paymentStatus: 'Paid', totalPrice: 40000, items: [], vendor: { name: 'Quầy cơm' } };
  getShared.mockResolvedValue({ data: [order] });
  api.get.mockResolvedValue({ data: { canCancel: true, refundAmount: 40000, refundPercent: 100 } });
  api.post.mockResolvedValue({ data: {
    order: { _id: order._id, status: 'Cancelled', paymentStatus: 'Refunded', refundStatus: 'SUCCESS' },
    refundAmount: 40000, walletBalance: 60000,
  } });
  const setBalance = jest.fn();
  const fetchBalance = jest.fn();
  render(<AuthContext.Provider value={{ user: { _id: 'student' }, setBalance, fetchBalance }}><Orders /></AuthContext.Provider>);

  const cancel = await screen.findByRole('button', { name: 'orders.cancelOrder' });
  fireEvent.focus(cancel);
  fireEvent.click(cancel);
  fireEvent.click(await screen.findByRole('button', { name: 'orders.cancelConfirm' }));

  expect(await screen.findByText('orders.status.Cancelled')).toBeInTheDocument();
  await waitFor(() => expect(setBalance).toHaveBeenCalledWith(60000));
  expect(screen.getByText('Quầy cơm')).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(getShared).toHaveBeenCalledTimes(1);
  expect(fetchBalance).not.toHaveBeenCalled();
  expect(api.post).toHaveBeenCalledWith(`/orders/${order._id}/cancel`, { expectedRefundAmount: 40000, responseView: 'status' });
});
