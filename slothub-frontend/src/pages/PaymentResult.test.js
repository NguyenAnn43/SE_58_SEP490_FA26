import { fireEvent, render, screen } from '@testing-library/react';
import api, { getShared } from '../api/axios';
import { AuthContext } from '../context/AuthContext';
import PaymentResult from './PaymentResult';

let mockSearch;
jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ search: mockSearch }),
}), { virtual: true });
jest.mock('../api/axios', () => ({ __esModule: true, default: { delete: jest.fn() }, getShared: jest.fn() }));
jest.mock('../context/LocaleContext', () => ({ useLocale: () => ({ t: (key) => key }) }));
jest.mock('../components/LanguageToggle', () => () => null);

beforeEach(() => { mockSearch = '?orderCode=100'; });

test('giữ các món khác trong giỏ khi xác nhận thanh toán đơn thành công', async () => {
  getShared.mockResolvedValue({ data: { message: 'Đã trả tiền' } });
  const view = <AuthContext.Provider value={{}}><PaymentResult /></AuthContext.Provider>;
  const { rerender } = render(view);
  await screen.findByText('paymentResult.successTitle');
  rerender(<AuthContext.Provider value={{}}><PaymentResult /></AuthContext.Provider>);

  expect(getShared).toHaveBeenCalledTimes(1);
  expect(api.delete).not.toHaveBeenCalled();
});

test('thử xác nhận lại giao dịch và dùng số dư trả về khi nạp ví', async () => {
  mockSearch = '?orderCode=100&topup=1';
  getShared.mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ data: { type: 'deposit', newBalance: 90000 } });
  const auth = { setBalance: jest.fn(), fetchBalance: jest.fn() };
  render(<AuthContext.Provider value={auth}><PaymentResult /></AuthContext.Provider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Kiểm tra lại' }));
  await screen.findByText('paymentResult.depositSuccessTitle');

  expect(auth.setBalance).toHaveBeenCalledWith(90000);
  expect(auth.fetchBalance).not.toHaveBeenCalled();
  expect(getShared).toHaveBeenCalledTimes(2);
});
