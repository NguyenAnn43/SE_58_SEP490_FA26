const mockGenerate = jest.fn();
jest.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel() { return { generateContent: mockGenerate }; }
  },
}));
const { generateWithFallback } = require('../../utils/geminiClient');

test('Slot AI aborts stalled calls and shares one deadline across models', async () => {
  jest.useFakeTimers();
  try {
    mockGenerate.mockImplementation(() => new Promise(() => {}));
    const deadline = Date.now() + 12000;
    const failed = expect(generateWithFallback('test', {}, deadline))
      .rejects.toMatchObject({ code: 'GEMINI_TIMEOUT' });
    await jest.advanceTimersByTimeAsync(12000);
    await failed;
    expect(mockGenerate).toHaveBeenCalledTimes(2);
    for (const [, opts] of mockGenerate.mock.calls) expect(opts.signal.aborted).toBe(true);
    await expect(generateWithFallback('expired', {}, deadline))
      .rejects.toMatchObject({ code: 'GEMINI_TIMEOUT' });
    expect(mockGenerate).toHaveBeenCalledTimes(2);
  } finally { jest.useRealTimers(); }
});
