import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import api from '../api/axios';
import MealPlans from './MealPlans';

jest.mock('react-router-dom', () => {
  global.TextEncoder = require('util').TextEncoder;
  return jest.requireActual('react-router');
}, { virtual: true });
jest.mock('../api/axios', () => ({ get: jest.fn(), post: jest.fn() }));

const plan = (id, name, type, vendor) => ({
  _id: id, name, type, vendor: { _id: vendor, name: vendor, openTime: '08:00', closeTime: '17:00' },
  menuItem: { name: 'Cơm gà', calories: 500 },
  quote: { label: type, meals: 5, validDays: 7, unitPrice: 19000, total: 95000, retailTotal: 100000, saving: 5000, discountPercent: 5 },
});

function setup(plans) {
  window.scrollTo = jest.fn();
  api.get.mockImplementation(async path => ({ data: path === '/meal-plans'
    ? { plans, rules: { earliestDate: '2027-01-04', types: {} } } : [] }));
  render(<MemoryRouter initialEntries={['/meal-plans']}>
    <AuthContext.Provider value={{ user: { role: 'student', _id: 'student' }, balance: 200000 }}>
      <MealPlans />
    </AuthContext.Provider>
  </MemoryRouter>);
}

test('groups offers by vendor, filters by duration, opens checkout and returns to the vendor list', async () => {
  setup([plan('1', 'Cơm tuần', 'week', 'Bếp A'), plan('2', 'Cơm tháng', 'month', 'Bếp A'),
    plan('3', 'Gói khác', 'week', 'Bếp B')]);
  const cards = await screen.findAllByRole('button', { name: /Xem gói ăn của/ });
  expect(cards).toHaveLength(2);
  expect(screen.queryByText('Cơm tuần')).toBeNull();
  fireEvent.click(cards[0]);
  expect(screen.getByText('Cơm tuần')).toBeInTheDocument();
  expect(screen.getByText('Cơm tháng')).toBeInTheDocument();
  expect(screen.queryByText('Gói khác')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Gói tháng (1)' }));
  expect(screen.queryByText('Cơm tuần')).toBeNull();
  fireEvent.click(screen.getByText('Chọn ngày và mua gói'));
  expect(screen.getByRole('heading', { name: 'Cơm tháng', level: 2 })).toBeInTheDocument();
  expect(screen.getByText('Ngày bắt đầu')).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  fireEvent.click(screen.getByText('Tất cả quầy'));
  fireEvent.click(screen.getByRole('button', { name: 'Xem gói ăn của Bếp B' }));
  expect(screen.getByText('Gói khác')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Gói tháng (0)' })).toBeDisabled();
  fireEvent.click(screen.getByText('Gói của tôi'));
  expect(screen.getByText('Bạn chưa mua gói nào')).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(2);
});

test('shows an empty state when no vendors sell plans', async () => {
  setup([]);
  expect(await screen.findByText('Chưa có quầy nào mở bán gói')).toBeInTheDocument();
});
