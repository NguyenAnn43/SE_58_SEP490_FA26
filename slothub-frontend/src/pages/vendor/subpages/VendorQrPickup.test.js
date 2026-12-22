import { render, screen, fireEvent } from '@testing-library/react';
import VendorQrPickup from './VendorQrPickup';
import api from '../../../api/axios';

jest.mock('html5-qrcode', () => ({ Html5Qrcode: jest.fn() }));
jest.mock('../../../context/PortalThemeContext', () => ({ usePortalTheme: () => ({ theme: 'light' }) }));
jest.mock('../../../api/axios', () => ({ get: jest.fn(), post: jest.fn() }));

test.each(['confirmed', 'denied', 'expired'])('wait for email before handoff: %s', async state => {
  const refresh = jest.fn();
  const id = '1234567890abcdef12345678';
  api.post.mockResolvedValue({ data: { pending: true, requestId: 'req', orderId: id, expiresAt: new Date(Date.now() + 120000) } });
  let reply;
  api.get.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
  render(<VendorQrPickup onOrdersRefresh={refresh} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '1234' } });
  fireEvent.click(screen.getByText('Gửi yêu cầu'));
  expect(await screen.findByRole('status')).toHaveTextContent('Chưa giao món');
  expect(refresh).not.toHaveBeenCalled();
  expect(api.get).toHaveBeenCalledWith('/orders/vendor/' + id + '/pickup/req', expect.any(Object));
  reply({ data: { state, message: 'Confirmed', order: { _id: id, status: 'Completed', items: [] } } });
  if (state === 'confirmed') {
    expect(await screen.findByText('Confirmed')).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  } else {
    expect(await screen.findByText(state === 'denied' ? /đã từ chối/ : /đã hết hạn/)).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  }
});
