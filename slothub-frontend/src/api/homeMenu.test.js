import api, { getShared } from './axios';
import { loadHomeMenu } from './homeMenu';

jest.mock('axios', () => ({
  create: () => ({ get: jest.fn(), interceptors: { request: { use: jest.fn() } } }),
}));

beforeEach(() => {
  localStorage.clear();
  api.get.mockReset();
});

test('duplicate reads share a request only until it finishes and only within a session', async () => {
  api.get.mockResolvedValue({ data: [] });
  const first = getShared('/cart');
  expect(getShared('/cart')).toBe(first);
  localStorage.setItem('token', 'another');
  const second = getShared('/cart');
  expect(second).not.toBe(first);
  await Promise.all([first, second]);
  await getShared('/cart');
  expect(api.get).toHaveBeenCalledTimes(3);
});

test('failed reads can be retried', async () => {
  api.get.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ data: [] });
  await expect(getShared('/cart')).rejects.toThrow('timeout');
  await expect(getShared('/cart')).resolves.toEqual({ data: [] });
});

test('slot validation and menu run concurrently, reuse the slot list but refresh stock', async () => {
  const slots = [{ _id: 'lunch', startTime: '10:00', endTime: '11:00' }];
  api.get.mockImplementation(async url => ({ data: url === '/timeslots' ? slots : [{ countInStock: 2 }] }));
  const initial = loadHomeMenu('lunch');
  expect(api.get.mock.calls.map(([url]) => url)).toEqual(['/menuitems?view=home&slotId=lunch', '/timeslots']);
  expect((await initial).items[0].countInStock).toBe(2);
  api.get.mockResolvedValue({ data: [{ countInStock: 0 }] });
  expect((await loadHomeMenu('lunch')).items[0].countInStock).toBe(0);
  expect(api.get).toHaveBeenCalledTimes(3);
  expect((await loadHomeMenu('removed')).slotId).not.toBe('removed');
});
