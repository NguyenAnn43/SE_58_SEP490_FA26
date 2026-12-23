import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ImageSearchButton from './ImageSearchButton';

jest.mock('../api/axios', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('./FoodDetailModal', () => () => null);

const stop = jest.fn();
const fakeStream = { getTracks: () => [{ stop }] };

beforeEach(() => {
  stop.mockClear();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: jest.fn().mockResolvedValue(fakeStream),
      enumerateDevices: jest.fn().mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]),
    },
  });
  window.HTMLMediaElement.prototype.play = jest.fn().mockResolvedValue();
});

test('bấm "Chụp ảnh" mở camera trực tiếp (không chỉ chọn file), Huỷ thì tắt camera', async () => {
  render(<ImageSearchButton onSearchText={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tìm món bằng hình ảnh' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chụp ảnh/ })); });

  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.objectContaining({ facingMode: { ideal: 'environment' } }) }));
  const video = await screen.findByTestId('camera-preview');
  await waitFor(() => expect(video.srcObject).toBe(fakeStream));
  expect(screen.getByRole('button', { name: 'Chụp' })).toBeDisabled(); // chờ camera có hình
  fireEvent.loadedData(video);
  expect(screen.getByRole('button', { name: 'Chụp' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Đổi camera' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
  expect(stop).toHaveBeenCalled();
  expect(screen.queryByTestId('camera-preview')).toBeNull();
});

test('không cho phép camera → báo cách bật quyền và vẫn chọn ảnh có sẵn được', async () => {
  navigator.mediaDevices.getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  render(<ImageSearchButton onSearchText={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tìm món bằng hình ảnh' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chụp ảnh/ })); });
  expect(await screen.findByRole('alert')).toHaveTextContent('chưa cho phép dùng camera');
  expect(screen.getByRole('button', { name: /Chọn ảnh/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
});
