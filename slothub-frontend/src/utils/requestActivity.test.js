import { beginRequestActivity, getActivityLabel, getRequestActivity } from './requestActivity';

test('keeps pending actions visible until each finishes without showing background GETs', () => {
  expect(getActivityLabel({ method: 'get', url: '/admin/notifications' })).toBeNull();
  expect(getActivityLabel({ method: 'put', url: '/messages/conversations/abc/read' })).toBeNull();
  expect(getActivityLabel({ method: 'get', url: '/payment/vnpay_return?orderCode=123' })).toMatch(/xác nhận thanh toán/);

  const finishOrder = beginRequestActivity(getActivityLabel({ method: 'post', url: '/orders' }));
  const finishUpload = beginRequestActivity(getActivityLabel({ method: 'post', url: '/upload' }));
  expect(getRequestActivity()).toHaveLength(2);
  finishOrder();
  expect(getRequestActivity().map(({ label }) => label)).toEqual(['Đang tải ảnh lên…']);
  finishUpload();
  expect(getRequestActivity()).toEqual([]);
});
