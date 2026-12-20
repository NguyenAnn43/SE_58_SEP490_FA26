import { act, render, screen } from '@testing-library/react';
import api, { getShared } from '../api/axios';
import { connectUserSocket } from '../utils/socket';
import { AuthContext } from './AuthContext';
import { StudentNotificationsProvider, useStudentNotifications } from './StudentNotificationsContext';

jest.mock('axios', () => ({
  create: () => ({ get: jest.fn(), interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } } }),
}));
jest.mock('../utils/socket', () => ({ connectUserSocket: jest.fn() }));

const user = { _id: 'student-1', role: 'student' };
const Count = ({ name, inbox = false }) => {
  const { data } = useStudentNotifications(true, inbox);
  return <output aria-label={name}>{data?.unreadCount}</output>;
};

const Feed = ({ children }) => (
  <AuthContext.Provider value={{ user }}>
    <StudentNotificationsProvider>{children}</StudentNotificationsProvider>
  </AuthContext.Provider>
);

beforeEach(() => {
  api.get.mockReset();
  localStorage.clear();
});

afterEach(() => jest.useRealTimers());

test('shares pending GETs only within the same session and fetches again after completion', async () => {
  api.get.mockResolvedValue({ data: {} });
  localStorage.setItem('token', 'first');
  const first = getShared('/cart');
  expect(getShared('/cart')).toBe(first);
  localStorage.setItem('token', 'second');
  const second = getShared('/cart');
  expect(second).not.toBe(first);
  await Promise.all([first, second]);
  await getShared('/cart');
  expect(api.get).toHaveBeenCalledTimes(3);
});

test('shares the notification feed and refreshes once for a burst of socket events', async () => {
  jest.useFakeTimers();
  const socket = { on: jest.fn(), off: jest.fn() };
  connectUserSocket.mockReturnValue(socket);
  api.get.mockResolvedValueOnce({ data: { unreadCount: 1 } })
    .mockResolvedValueOnce({ data: { unreadCount: 3 } });

  const { rerender } = render(<Feed><Count name="bell" /><Count name="inbox" /></Feed>);
  await act(async () => {});
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('bell')).toHaveTextContent('1');
  expect(screen.getByLabelText('inbox')).toHaveTextContent('1');

  const onNotification = socket.on.mock.calls.find(([event]) => event === 'student_notification')[1];
  await act(async () => {
    onNotification();
    onNotification();
    jest.advanceTimersByTime(1000);
  });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(api.get).toHaveBeenLastCalledWith('/notifications/me?summary=1', { timeout: 12000 });
  expect(screen.getByLabelText('bell')).toHaveTextContent('3');
  expect(screen.getByLabelText('inbox')).toHaveTextContent('3');

  rerender(<Feed />);
  await act(async () => {
    onNotification();
    jest.advanceTimersByTime(60000);
  });
  expect(api.get).toHaveBeenCalledTimes(2);
});

test('mở hộp thư sẽ lấy danh sách sau khi chuông đã lấy số chưa đọc', async () => {
  jest.useFakeTimers();
  const socket = { on: jest.fn(), off: jest.fn() };
  connectUserSocket.mockReturnValue(socket);
  api.get.mockResolvedValue({ data: { unreadCount: 1 } });

  const { rerender } = render(<Feed><Count name="bell" /></Feed>);
  await act(async () => {});
  const notify = socket.on.mock.calls.find(([event]) => event === 'student_notification')[1];
  await act(async () => {
    notify();
    jest.advanceTimersByTime(1000);
  });
  rerender(<Feed><Count name="bell" /><Count name="inbox" inbox /></Feed>);
  await act(async () => { jest.advanceTimersByTime(150); });

  expect(api.get.mock.calls.map(([url]) => url)).toEqual([
    '/notifications/me', '/notifications/me?summary=1', '/notifications/me',
  ]);
});
