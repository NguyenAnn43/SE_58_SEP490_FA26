const listeners = new Set();
let activities = [];

const publish = (next) => {
  activities = next;
  listeners.forEach((listener) => listener());
};

export const subscribeRequestActivity = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getRequestActivity = () => activities;

export const beginRequestActivity = (label) => {
  const activity = { label };
  publish([...activities, activity]);
  return () => publish(activities.filter((pending) => pending !== activity));
};

export const getActivityLabel = ({ method, url = '', activity }) => {
  const path = url.split('?')[0];
  if (activity === false || (path.startsWith('/messages/') && path.endsWith('/read'))) return null;
  if (path === '/payment/vnpay_return') return 'Đang xác nhận thanh toán…';
  if (path.endsWith('/cancel-preview')) return 'Đang kiểm tra điều kiện hủy…';
  if (path.endsWith('/export-excel')) return 'Đang chuẩn bị tệp Excel…';
  if (method === 'get' || method === 'head' || method === 'options') return null;
  if (path === '/orders' || path === '/orders/from-draft') return 'Đang xác nhận đơn hàng…';
  if (path.startsWith('/payment/')) return 'Đang xử lý yêu cầu thanh toán…';
  if (path.startsWith('/chat/')) return 'SlotAI đang xử lý…';
  if (path.startsWith('/voice/')) return 'Đang xử lý âm thanh…';
  if (path.startsWith('/image-search/')) return 'Đang tìm món từ ảnh…';
  if (path.startsWith('/messages/')) return 'Đang gửi yêu cầu trò chuyện…';
  if (path.startsWith('/auth/')) return 'Đang xử lý yêu cầu tài khoản…';
  if (path === '/upload') return 'Đang tải ảnh lên…';
  return 'Đang xử lý yêu cầu…';
};
