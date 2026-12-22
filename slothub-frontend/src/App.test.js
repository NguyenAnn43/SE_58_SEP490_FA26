import { render, screen } from '@testing-library/react';
import App from './App';
import api from './api/axios';

// CRA Jest cannot resolve the v7 package exports. Use the real router implementation.
jest.mock('react-router-dom', () => {
  global.TextEncoder = require('util').TextEncoder;
  return jest.requireActual('react-router');
}, { virtual: true });
jest.mock('axios', () => ({
  create: () => ({ get: jest.fn(), interceptors: { request: { use: jest.fn() } } }),
}));
jest.mock('./utils/socket', () => ({
  connectUserSocket: () => ({ on: jest.fn(), off: jest.fn(), io: { on: jest.fn(), off: jest.fn() } }),
}));

test('shows the student menu even while the cart and vendor requests are pending', async () => {
  localStorage.setItem('user', JSON.stringify({ _id: 'student', role: 'student', name: 'Lan' }));
  localStorage.setItem('token', 'test');
  api.get.mockImplementation(url => {
    if (url === '/timeslots') return Promise.resolve({ data: [] });
    if (url.startsWith('/menuitems?')) return Promise.resolve({ data: [{
      _id: 'dish', name: 'Rice', price: 30000, vendor: { _id: 'stall', name: 'Test Kitchen' },
      isAvailable: true, countInStock: 1, vendorIsOpen: true,
    }] });
    return new Promise(() => {});
  });
  render(<App />);
  expect((await screen.findAllByText('Test Kitchen')).length).toBeGreaterThan(0);
  expect(api.get).toHaveBeenCalledWith('/cart', expect.any(Object));
  expect(api.get).toHaveBeenCalledWith('/vendor', expect.any(Object));
  expect(api.get.mock.calls.filter(([url]) => url === '/auth/profile')).toHaveLength(1);
});
