import { startVisiblePolling } from './visiblePolling';

test('refreshes when the tab returns and skips background ticks and overlapping work', async () => {
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  let finish;
  const load = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
  const stop = startVisiblePolling(load, 1000);
  try {
    jest.advanceTimersByTime(4000);
    expect(load).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(2000);
    expect(load).toHaveBeenCalledTimes(1);

    finish();
    await Promise.resolve();
    jest.advanceTimersByTime(1000);
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    finish?.();
    hidden.mockRestore();
    jest.useRealTimers();
  }
});
