import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VendorMealPlanOrders from './VendorMealPlanOrders';
import api from '../../../api/axios';

jest.mock('../../../api/axios', () => ({ get: jest.fn(), post: jest.fn() }));

const today = '2026-12-23';
const base = { student: { name: 'Nguyễn Văn A', phone: '0900000000' }, menuItemName: 'Cơm Tấm', planName: 'Gói tháng Cơm Tấm', mealNo: 3, mealsCount: 20, pickupSlot: '07:00 - 21:00', totalPrice: 36000 };
const payload = (orders) => ({
  data: {
    date: today, today, total: orders.length, orders,
    counts: orders.reduce((c, o) => ({ ...c, [o.state]: (c[o.state] || 0) + 1 }), {}),
  },
});

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  window.confirm = jest.fn(() => true);
  window.alert = jest.fn();
});

test('hiện đơn gói hôm nay; bấm Sẵn sàng giao → gửi đúng mã đơn', async () => {
  api.get.mockResolvedValue(payload([{ ...base, _id: 'o1', code: '#AAA111', state: 'processing', status: 'Processing' }]));
  api.post.mockResolvedValue({ data: { message: 'Đã hoàn thành 1 suất', completed: 1 } });
  render(<VendorMealPlanOrders onGoPickup={jest.fn()} />);
  expect(await screen.findByText('Nguyễn Văn A')).toBeInTheDocument();
  expect(screen.getByText(/bữa 3\/20/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Sẵn sàng giao$/ }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/meal-plans/vendor/ready', { orderIds: ['o1'] }));
});

test('đơn Sẵn sàng → nút chuyển sang quét mã nhận món', async () => {
  const goPickup = jest.fn();
  api.get.mockResolvedValue(payload([{ ...base, _id: 'o2', code: '#BBB222', state: 'ready', status: 'Ready' }]));
  render(<VendorMealPlanOrders onGoPickup={goPickup} />);
  fireEvent.click(await screen.findByRole('button', { name: /Quét mã nhận món/ }));
  expect(goPickup).toHaveBeenCalled();
});
