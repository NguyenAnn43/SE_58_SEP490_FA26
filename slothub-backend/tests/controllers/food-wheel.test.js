// Vòng quay "Hôm nay ăn gì" trong chatbot — Gemini được giả lập, không gọi dịch vụ thật.
jest.mock('../../utils/geminiClient', () => ({ generateWithFallback: jest.fn() }));

const { generateWithFallback } = require('../../utils/geminiClient');
const { useTestDb } = require('../helpers/db');
const { makeVendor, makeItem, makeUser } = require('../helpers/factory');
const { handleChatTurn, isWheelRequest } = require('../../utils/chatAgent');

useTestDb();

const geminiSays = (obj) => generateWithFallback.mockResolvedValue({ result: { response: { text: () => JSON.stringify(obj) } } });

beforeEach(() => jest.clearAllMocks());

describe('Vòng quay chọn món (chatbot)', () => {
  test('WHEEL-01 Nhận ra câu "không biết ăn gì / random / vòng quay"', () => {
    ['Hôm nay tôi không biết ăn gì', 'random cho tôi 1 món', 'Quay vòng quay đi', 'trưa nay ăn gì đây', 'chọn đại 1 món giúp mình'].forEach((m) => {
      expect(isWheelRequest(m)).toBe(true);
    });
    ['Món ăn ít calo nhất', 'Đặt 1 cơm gà và 1 trà đào', 'xác nhận', 'Xem đơn của tôi'].forEach((m) => {
      expect(isWheelRequest(m)).toBe(false);
    });
  });

  test('WHEEL-02 Trả về vòng quay gồm món thật, món trúng nằm trong vòng và là món gợi ý, mặc định bỏ đồ uống', async () => {
    const { vendor } = await makeVendor();
    const foods = await Promise.all([1, 2, 3].map((i) => makeItem(vendor, { name: `Cơm ${i}` })));
    await makeItem(vendor, { name: 'Trà đá', category: 'Đồ uống' });
    geminiSays({ action: 'chat', criteria: {} });

    const turn = await handleChatTurn({ message: 'Hôm nay tôi không biết ăn gì, random giúp', context: {}, user: null });

    expect(turn.wheel.items).toHaveLength(3);
    const ids = turn.wheel.items.map((i) => String(i._id)).sort();
    expect(ids).toEqual(foods.map((f) => String(f._id)).sort());
    const winner = turn.wheel.items[turn.wheel.winnerIndex];
    expect(winner).toBeDefined();
    expect(String(turn.suggestions[0]._id)).toBe(String(winner._id));
    expect(turn.reply).toContain(winner.name);
  });

  test('WHEEL-03 Tối đa 8 món, bỏ món hết hàng / quầy ngưng hoạt động', async () => {
    const { vendor } = await makeVendor();
    const { vendor: closed } = await makeVendor({ isActive: false });
    for (let i = 0; i < 12; i += 1) await makeItem(vendor, { name: `Bún ${i}` });
    const soldOut = await makeItem(vendor, { name: 'Món hết', countInStock: 0 });
    const inactive = await makeItem(closed, { name: 'Món quầy đóng' });
    geminiSays({ action: 'spin_wheel', criteria: {} });

    const turn = await handleChatTurn({ message: 'quay vòng quay', context: {}, user: await makeUser() });

    expect(turn.wheel.items).toHaveLength(8);
    const ids = turn.wheel.items.map((i) => String(i._id));
    expect(ids).not.toContain(String(soldOut._id));
    expect(ids).not.toContain(String(inactive._id));
    expect(turn.wheel.winnerIndex).toBeGreaterThanOrEqual(0);
    expect(turn.wheel.winnerIndex).toBeLessThan(8);
  });

  test('WHEEL-04 Áp dụng tiêu chí khách nêu (giá tối đa) do AI phân tích', async () => {
    const { vendor } = await makeVendor();
    const cheap = await makeItem(vendor, { name: 'Xôi', price: 20000 });
    const cheap2 = await makeItem(vendor, { name: 'Bánh mì', price: 25000 });
    await makeItem(vendor, { name: 'Lẩu', price: 90000 });
    geminiSays({ action: 'spin_wheel', criteria: { maxPrice: 30000 } });

    const turn = await handleChatTurn({ message: 'random món dưới 30k', context: {}, user: null });

    expect(turn.wheel.items.map((i) => String(i._id)).sort()).toEqual([cheap, cheap2].map((x) => String(x._id)).sort());
  });

  test('WHEEL-05 AI lỗi vẫn quay được (dựa vào nhận dạng câu)', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Phở' });
    await makeItem(vendor, { name: 'Mì Quảng' });
    generateWithFallback.mockRejectedValue(new Error('503 overloaded'));

    const turn = await handleChatTurn({ message: 'không biết ăn gì luôn', context: {}, user: null });

    expect(turn.wheel.items).toHaveLength(2);
  });

  test('WHEEL-06 Không có món phù hợp → báo không có món, không trả vòng quay', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Lẩu', price: 90000 });
    geminiSays({ action: 'spin_wheel', criteria: { maxPrice: 10000 } });

    const turn = await handleChatTurn({ message: 'random món dưới 10k', context: {}, user: null });

    expect(turn.wheel).toBeUndefined();
    expect(turn.reply).toMatch(/chưa có món/);
  });
});
