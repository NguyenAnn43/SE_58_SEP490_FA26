import { act, renderHook } from '@testing-library/react';
import api from '../api/axios';
import useChatDraft from './useChatDraft';

jest.mock('../api/axios', () => ({ post: jest.fn() }));

const meal = { _id: '1', name: 'Cơm', price: 25000, calories: 350 };
const serverView = (quantity) => ({
  draft: { items: [{ ...meal, quantity }], note: '', ready: true },
});

const advance = async (ms) => act(async () => { jest.advanceTimersByTime(ms); });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('hiện số lượng ngay và gộp ba lần bấm thành một lần kiểm tra', async () => {
  api.post.mockResolvedValue({ data: serverView(3) });
  const { result } = renderHook(useChatDraft);

  act(() => {
    result.current.changeQuantity(meal, 1);
    result.current.changeQuantity(meal, 1);
    result.current.changeQuantity(meal, 1);
  });

  expect(result.current.draft).toMatchObject({ items: [{ quantity: 3 }], total: 75000, ready: false });
  expect(api.post).not.toHaveBeenCalled();
  await advance(300);
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post.mock.calls[0][1].draft.items).toEqual([{ _id: '1', quantity: 3 }]);
  expect(result.current.draft.ready).toBe(true);
});

test('bỏ phản hồi cũ và giữ ghi chú mới mà không gửi thêm yêu cầu', async () => {
  let resolveOld;
  let resolveNew;
  api.post.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve; }));
  const { result } = renderHook(useChatDraft);

  act(() => result.current.changeQuantity(meal, 1));
  await advance(300);
  act(() => result.current.changeQuantity(meal, 1));
  await advance(300);
  act(() => result.current.changeNote('Ít cay'));
  expect(api.post.mock.calls[0][2].signal.aborted).toBe(true);
  await act(async () => resolveNew({ data: serverView(2) }));
  await act(async () => resolveOld({ data: serverView(1) }));
  await advance(300);

  expect(result.current.draft).toMatchObject({ items: [{ quantity: 2 }], note: 'Ít cay', ready: true });
  expect(api.post).toHaveBeenCalledTimes(2);
});

test('hủy đơn nháp khi đang kiểm tra không khôi phục đơn từ phản hồi đến trễ', async () => {
  let resolve;
  api.post.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const { result } = renderHook(useChatDraft);

  act(() => result.current.changeQuantity(meal, 1));
  await advance(300);
  act(() => result.current.replaceDraft(null));
  await act(async () => resolve({ data: serverView(1) }));

  expect(result.current.draft).toBeNull();
  expect(result.current.syncing).toBe(false);
  expect(api.post.mock.calls[0][2].signal.aborted).toBe(true);
});

test('giữ bản sửa khi mất mạng và chỉ bật xác nhận sau khi thử lại thành công', async () => {
  api.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: serverView(1) });
  const { result } = renderHook(useChatDraft);

  act(() => result.current.changeQuantity(meal, 1));
  await advance(300);
  expect(result.current.syncError).toBeTruthy();
  expect(result.current.draft).toMatchObject({ items: [{ quantity: 1 }], ready: false });
  act(() => result.current.retrySync());
  await advance(1);

  expect(result.current.syncError).toBe('');
  expect(result.current.draft.ready).toBe(true);
});
