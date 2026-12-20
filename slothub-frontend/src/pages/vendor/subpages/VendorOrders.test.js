import { fireEvent, render, screen } from '@testing-library/react';
import api from '../../../api/axios';
import VendorOrders from './VendorOrders';

jest.mock('../../../api/axios', () => ({ get: jest.fn(), put: jest.fn() }));
jest.mock('../../../utils/appAlert', () => ({ appAlert: jest.fn() }));

test('duyệt đơn tại chỗ bằng kết quả server và giữ chi tiết khách, món', async () => {
  const order = {
    _id: 'order-1',
    status: 'Pending',
    paymentStatus: 'Paid',
    createdAt: '2026-12-18T02:00:00.000Z',
    updatedAt: '2026-12-18T02:00:00.000Z',
    user: { name: 'Khách A', studentId: 'SV01' },
    items: [{ quantity: 1, price: 25000, menuItem: { name: 'Cơm gà' } }],
    totalPrice: 25000,
  };
  api.get.mockResolvedValue({ data: [order] });
  api.put.mockResolvedValue({
    data: { order: { _id: 'order-1', status: 'Processing', updatedAt: '2026-12-18T02:01:00.000Z' } },
  });

  render(<VendorOrders />);
  fireEvent.click(await screen.findByRole('button', { name: 'Duyệt đơn' }));
  fireEvent.click(await screen.findByRole('button', { name: /Đang làm.*1/ }));

  expect(await screen.findByRole('button', { name: 'Sẵn sàng giao' })).toBeEnabled();
  expect(screen.getByText('MSSV: SV01')).toBeInTheDocument();
  expect(screen.getByText(/Cơm gà/)).toBeInTheDocument();
  expect(api.put).toHaveBeenCalledWith('/orders/order-1/approve', { responseView: 'status' });
  expect(api.get).toHaveBeenCalledTimes(1);
});
