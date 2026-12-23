// Vòng quay "Hôm nay ăn gì" trong chatbot — Gemini được giả lập, không gọi dịch vụ thật.
jest.mock('../../utils/geminiClient', () => ({ generateWithFallback: jest.fn() }));

const { generateWithFallback } = require('../../utils/geminiClient');
const { useTestDb } = require('../helpers/db');
const { makeVendor, makeItem, makeUser } = require('../helpers/factory');
const { handleChatTurn, isWheelRequest } = require('../../utils/chatAgent');
const { weekStartVN } = require('../../utils/weeklyBestSellers');
const Order = require('../../models/Order');

const DAY = 24 * 60 * 60 * 1000;
/** Ghi thẳng đơn vào DB để đặt được createdAt tuỳ ý */
const sold = (user, vendor, item, quantity, createdAt, extra = {}) => Order.collection.insertOne({
  user: user._id, vendor: vendor._id, items: [{ menuItem: item._id, quantity, price: item.price }],
  totalPrice: item.price * quantity, pickupSlot: '11:00 - 11:30', status: 'Completed', paymentStatus: 'Paid',
  createdAt, updatedAt: createdAt, ...extra,
});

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

  test('WHEEL-03 Tối đa 10 món, bỏ món hết hàng / quầy ngưng hoạt động', async () => {
    const { vendor } = await makeVendor();
    const { vendor: closed } = await makeVendor({ isActive: false });
    for (let i = 0; i < 12; i += 1) await makeItem(vendor, { name: `Bún ${i}` });
    const soldOut = await makeItem(vendor, { name: 'Món hết', countInStock: 0 });
    const inactive = await makeItem(closed, { name: 'Món quầy đóng' });
    geminiSays({ action: 'spin_wheel', criteria: {} });

    const turn = await handleChatTurn({ message: 'quay vòng quay', context: {}, user: await makeUser() });

    expect(turn.wheel.items).toHaveLength(10);
    const ids = turn.wheel.items.map((i) => String(i._id));
    expect(ids).not.toContain(String(soldOut._id));
    expect(ids).not.toContain(String(inactive._id));
    expect(turn.wheel.winnerIndex).toBeGreaterThanOrEqual(0);
    expect(turn.wheel.winnerIndex).toBeLessThan(10);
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

  test('WHEEL-07 Xếp theo món bán chạy trong tuần: tuần này trước, rồi các tuần gần đây, rồi món chưa bán; bỏ đơn huỷ / chưa trả / quá 4 tuần', async () => {
    const { vendor } = await makeVendor();
    const user = await makeUser();
    const [a, b, c, d, e, f] = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map((x) => makeItem(vendor, { name: `Món ${x}` })));
    const thisWeek = new Date(weekStartVN().getTime() + 60 * 1000);
    await sold(user, vendor, a, 2, thisWeek);
    await sold(user, vendor, b, 5, thisWeek);
    await sold(user, vendor, c, 9, new Date(weekStartVN().getTime() - 3 * DAY));        // tuần trước
    await sold(user, vendor, d, 50, thisWeek, { status: 'Cancelled' });                   // huỷ → không tính
    await sold(user, vendor, e, 50, thisWeek, { paymentStatus: 'Unpaid', status: 'Pending' }); // chưa trả → không tính
    await sold(user, vendor, f, 50, new Date(weekStartVN().getTime() - 40 * DAY));       // quá 4 tuần → không tính
    geminiSays({ action: 'spin_wheel', criteria: {} });

    const turn = await handleChatTurn({ message: 'hôm nay ăn gì', context: {}, user: null });

    const names = turn.wheel.items.map((i) => i.name);
    expect(names.slice(0, 3)).toEqual(['Món B', 'Món A', 'Món C']);
    expect(names.slice(3).sort()).toEqual(['Món D', 'Món E', 'Món F']);
    expect(turn.wheel.items[0]).toMatchObject({ rank: 1, weekSold: 5 });
    expect(turn.wheel.items[0].reason).toContain('tuần này');
    expect(turn.wheel.items[2].reason).toContain('tuần gần đây');
  });

  test('WHEEL-08 Mốc tuần tính theo giờ Việt Nam, bắt đầu thứ Hai 00:00', () => {
    // 03/12/2026 (thứ Năm) 08:00 giờ VN → thứ Hai 30/11/2026 00:00 VN = 29/11 17:00 UTC
    expect(weekStartVN(new Date('2026-12-03T01:00:00Z')).toISOString()).toBe('2026-11-29T17:00:00.000Z');
    // Chủ nhật 06/12 23:30 VN vẫn thuộc tuần đó
    expect(weekStartVN(new Date('2026-12-06T16:30:00Z')).toISOString()).toBe('2026-11-29T17:00:00.000Z');
    // Thứ Hai 07/12 00:10 VN → tuần mới
    expect(weekStartVN(new Date('2026-12-06T17:10:00Z')).toISOString()).toBe('2026-12-06T17:00:00.000Z');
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

describe('Slot AI phản hồi nhanh', () => {
  test('Chào hỏi không gọi Gemini hoặc tải thực đơn', async () => {
    const spy = jest.spyOn(require('../../models/MenuItem'), 'find');
    try {
      expect((await handleChatTurn({ message: 'Xin chào!' })).reply).toContain('Chào');
      expect(spy).not.toHaveBeenCalled();
      expect(generateWithFallback).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  test('Lọc giá và tìm đúng tên món không gọi Gemini', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Cơm gà', price: 25000 });
    await makeItem(vendor, { name: 'Cơm cá', price: 30000 });
    for (const message of ['Món dưới 30k', 'Tìm cơm gà', 'Món rẻ nhất']) {
      const turn = await handleChatTurn({ message });
      expect(turn.suggestions[0].name).toBe('Cơm gà');
      if (message === 'Món dưới 30k') expect(turn.suggestions).toHaveLength(1);
    }
    expect(generateWithFallback).not.toHaveBeenCalled();
  });

  test('Yêu cầu đặt món vẫn phân tích qua Gemini', async () => {
    geminiSays({ action: 'clarify', clarifyQuestion: 'Bạn chọn giờ nào?' });
    const deadline = Date.now() + 12000;
    const turn = await handleChatTurn({ message: 'Đặt 2 cơm gà', deadline });
    expect(turn.reply).toContain('chọn giờ');
    expect(generateWithFallback.mock.calls[0][2]).toBe(deadline);
  });
});

describe('Lọc món cơm trước khi so sánh calo', () => {
  test('Không lấy món ăn kèm, món thiếu calo hoặc hết hàng', async () => {
    const { vendor } = await makeVendor({ name: 'Quầy cơm' });
    await makeItem(vendor, { name: 'Đậu Hũ Sốt Cà', description: 'Đậu hũ ăn kèm cơm', calories: 350 });
    await makeItem(vendor, { name: 'Cơm gà', calories: 520 });
    await makeItem(vendor, { name: 'Cơm rau củ', calories: 410 });
    await makeItem(vendor, { name: 'Cơm thêm', calories: 100 });
    await makeItem(vendor, { name: 'Cơm cá', calories: 300, countInStock: 0 });
    await makeItem(vendor, { name: 'Cơm tấm' });
    const turn = await handleChatTurn({ message: 'Tôi cần gợi ý cơm ít calo' });
    expect(turn.suggestions.map(m => m.name)).toEqual(['Cơm rau củ']);
    expect(generateWithFallback).not.toHaveBeenCalled();
  });
  test('Gemini chỉ trả danh mục Cơm nhưng không có suất cơm', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Đậu Hũ Sốt Cà', description: 'ăn kèm cơm', calories: 350 });
    geminiSays({ action: 'search', criteria: { category: 'Cơm', sortBy: 'calories_asc' } });
    const turn = await handleChatTurn({ message: 'Có cơm ít calo nào không?' });
    expect(turn.suggestions).toEqual([]);
    expect(turn.reply).toContain('chưa tìm thấy món cơm');
  });
});

describe('Ngưỡng kcal theo khẩu phần', () => {
  test('Lọc đúng tại mỗi mốc, phân biệt xếp hạng và ngưỡng', async () => {
    const { vendor } = await makeVendor();
    for (const calories of [299, 300, 449, 450, 649, 650, 849, 850]) {
      await makeItem(vendor, { name: 'Cơm ' + calories, calories });
    }
    await makeItem(vendor, { name: 'Trà', category: 'Đồ uống', calories: 30 });
    for (const [message, values] of [
      ['Món rất ít calo', [299]],
      ['Món ít calo', [299, 300, 449]],
      ['Cơm calo trung bình', [450, 649]],
      ['Cơm nhiều calo', [850, 849, 650]],
      ['Cơm rất nhiều calo', [850]],
      ['Cơm dưới 450 kcal', [299, 300, 449]],
      ['Cơm tối đa 450 kcal', [299, 300, 449, 450]],
      ['Cơm ít calo nhất', [299, 300, 449, 450]],
      ['Cơm nhiều calo nhất', [850, 849, 650, 649]],
    ]) {
      const turn = await handleChatTurn({ message });
      expect([message, turn.suggestions.map(m => m.calories)]).toEqual([message, values]);
    }
    expect(generateWithFallback).not.toHaveBeenCalled();
  });
  test('Không đưa món vượt ngưỡng vào thẻ gợi ý', async () => {
    const { vendor } = await makeVendor();
    await makeItem(vendor, { name: 'Cơm gà', calories: 520 });
    const turn = await handleChatTurn({ message: 'Gợi ý cơm ít calo' });
    expect(turn.suggestions).toEqual([]);
    expect(turn.reply).toContain('450 kcal');
    expect(turn.reply).toContain('520 kcal');
  });
});
