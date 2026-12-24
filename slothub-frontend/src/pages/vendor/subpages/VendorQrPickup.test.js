import { render, screen, fireEvent } from '@testing-library/react';
import VendorQrPickup from './VendorQrPickup';
import api from '../../../api/axios';

jest.mock('html5-qrcode', () => ({ Html5Qrcode: jest.fn() }));
jest.mock('../../../context/PortalThemeContext', () => ({ usePortalTheme: () => ({ theme: 'light' }) }));
jest.mock('../../../api/axios', () => ({ get: jest.fn(), post: jest.fn() }));

const id = '1234567890abcdef12345678';
const order = {
  _id: id, status: 'Ready', totalPrice: 40000, pickupSlot: '11:00 - 11:30',
  user: { name: 'Nguyễn Văn A', phone: '0900000000' },
  items: [{ quantity: 1, price: 40000, menuItem: { name: 'Cơm Tấm' } }],
};

beforeEach(() => api.post.mockReset());

test('quét mã → popup xác nhận → bấm xác nhận mới giao món', async () => {
  const refresh = jest.fn();
  api.post
    .mockResolvedValueOnce({ data: { needConfirm: true, order } })
    .mockResolvedValueOnce({ data: { message: 'Đã giao món thành công', alreadyCompleted: false, order: { ...order, status: 'Completed' } } });
  render(<VendorQrPickup onOrdersRefresh={refresh} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '1234' } });
  fireEvent.click(screen.getByText('Kiểm tra'));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('Nguyễn Văn A');
  expect(dialog).toHaveTextContent('Cơm Tấm');
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao món' }));
  expect(await screen.findByText('Đã giao món thành công')).toBeInTheDocument();
  expect(api.post).toHaveBeenLastCalledWith('/orders/vendor/verify-pickup', { otpCode: '1234', confirm: true });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('xác nhận giao → báo đã giao ngay, email chỉ ghi chú là đang gửi', async () => {
  api.post
    .mockResolvedValueOnce({ data: { needConfirm: true, order } })
    .mockResolvedValueOnce({ data: { message: 'Đã giao món thành công.', alreadyCompleted: false, emailQueued: true, emailTo: 'ng***@gmail.com', order: { ...order, status: 'Completed' } } });
  render(<VendorQrPickup onOrdersRefresh={jest.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '1234' } });
  fireEvent.click(screen.getByText('Kiểm tra'));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao món' }));
  expect(await screen.findByText('Đã giao món thành công.')).toBeInTheDocument();
  expect(screen.getByText('Email xác nhận đang được gửi tới ng***@gmail.com.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('bấm Huỷ trong popup → không giao món', async () => {
  const refresh = jest.fn();
  api.post.mockResolvedValueOnce({ data: { needConfirm: true, order } });
  render(<VendorQrPickup onOrdersRefresh={refresh} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: id } });
  fireEvent.click(screen.getByText('Kiểm tra'));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByText('Huỷ'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
});

test('xác nhận lỗi (đơn vừa bị huỷ) → báo lỗi, không làm mới như đã giao', async () => {
  const refresh = jest.fn();
  api.post
    .mockResolvedValueOnce({ data: { needConfirm: true, order } })
    .mockRejectedValueOnce({ response: { data: { message: 'Đơn đã bị hủy.' } } });
  render(<VendorQrPickup onOrdersRefresh={refresh} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '1234' } });
  fireEvent.click(screen.getByText('Kiểm tra'));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao món' }));
  expect(await screen.findByText('Đơn đã bị hủy.')).toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
});
