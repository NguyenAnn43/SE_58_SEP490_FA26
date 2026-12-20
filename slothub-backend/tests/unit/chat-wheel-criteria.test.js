jest.mock('../../utils/geminiClient', () => ({ generateWithFallback: jest.fn() }));
jest.mock('../../utils/weeklyBestSellers', () => ({ getWeeklyBestSellers: jest.fn() }));

const { Types } = require('mongoose');
const MenuItem = require('../../models/MenuItem');
const TimeSlot = require('../../models/TimeSlot');
const { handleChatTurn, refreshDraft } = require('../../utils/chatAgent');
const { generateWithFallback } = require('../../utils/geminiClient');
const { getWeeklyBestSellers } = require('../../utils/weeklyBestSellers');

const dish = (id, extra = {}) => ({
  _id: id, name: `Món ${id}`, category: 'Cơm', price: 25000, rating: 4, numReviews: 3, countInStock: 5,
  vendor: { _id: 'stall-1', name: 'Quầy Xanh', isActive: true, openTime: '00:00', closeTime: '00:00' },
  ...extra,
});

const mockCatalog = (items) => {
  jest.spyOn(MenuItem, 'find').mockReturnValue({ populate: () => ({ lean: async () => items }) });
  jest.spyOn(TimeSlot, 'find').mockReturnValue({ sort: () => ({ lean: async () => [] }) });
};

const run = (message, context = {}) => handleChatTurn({ message, context, user: null });

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

test('tra đúng ID món hợp lệ trong bản nháp và bỏ qua đọc thực đơn nếu đơn trống', async () => {
  const itemId = new Types.ObjectId();
  mockCatalog([dish(itemId)]);

  const view = await refreshDraft({ draft: { items: [
    { _id: itemId, quantity: 2 },
    { _id: 'khong-hop-le', quantity: 1 },
    { _id: itemId, quantity: 1 },
  ] } });

  expect(MenuItem.find).toHaveBeenCalledWith({ isAvailable: true, _id: { $in: [String(itemId)] } });
  expect(view.items).toHaveLength(1);
  expect(view.total).toBe(50000);
  expect((await refreshDraft({ draft: { items: [] } })).items).toHaveLength(0);
  expect(MenuItem.find).toHaveBeenCalledTimes(1);
});

test('quay các món ít calo nhất theo dữ liệu, không bị thứ hạng bán chạy lấn át', async () => {
  const foods = Array.from({ length: 12 }, (_, i) => dish(`meal-${i}`, { calories: 100 + i * 70 }));
  mockCatalog([...foods.reverse(), dish('unknown')]);
  getWeeklyBestSellers.mockResolvedValue([{ menuItem: 'meal-11', weekQty: 100 }]);

  const turn = await run('quay vòng quay với các món ít calo');

  expect(turn.wheel.items.map((item) => item.calories)).toEqual(Array.from({ length: 10 }, (_, i) => 100 + i * 70));
  expect(turn.wheel.criteriaLabel).toContain('ít calo nhất');
  expect(turn.suggestions[0]).toBe(turn.wheel.items[turn.wheel.winnerIndex]);
  expect(turn.reply).toContain(turn.suggestions[0].name);
  expect(getWeeklyBestSellers).not.toHaveBeenCalled();
  expect(generateWithFallback).not.toHaveBeenCalled();
});

test('áp dụng cùng lúc giá, calo và số sao, rồi giữ tiêu chí khi nhắn quay lại', async () => {
  mockCatalog([
    dish('match', { calories: 390, rating: 4.5 }),
    dish('equal-price', { calories: 200, rating: 5, price: 30000 }),
    dish('equal-calories', { calories: 400, rating: 5 }),
    dish('unrated', { calories: 200, rating: 5, numReviews: 0 }),
    dish('no-calories'),
  ]);
  getWeeklyBestSellers.mockResolvedValue([]);

  const first = await run('Quay món dưới 30k, dưới 400 kcal và 4,5 sao trở lên');
  const second = await run('Quay lại', { criteria: first.criteria });

  expect(first.wheel.items.map((item) => item._id)).toEqual(['match']);
  expect(second.wheel.items.map((item) => item._id)).toEqual(['match']);
  expect(second.criteria).toEqual(first.criteria);
  expect(generateWithFallback).not.toHaveBeenCalled();
});

test('dùng Gemini cho thêm tiêu chí quầy, vẫn giữ cách xếp ít calo', async () => {
  mockCatalog([
    dish('selected', { calories: 450 }),
    dish('other-stall', { calories: 100, vendor: { name: 'Quầy Cơm', openTime: '00:00', closeTime: '00:00' } }),
  ]);
  generateWithFallback.mockResolvedValue({ result: { response: { text: () => JSON.stringify({ action: 'spin_wheel', criteria: { vendorName: 'Quầy Xanh' } }) } } });

  const turn = await run('quay vòng quay với món ít calo của Quầy Xanh');

  expect(turn.wheel.items.map((item) => item._id)).toEqual(['selected']);
  expect(turn.wheel.criteriaLabel).toContain('Quầy Xanh');
  expect(getWeeklyBestSellers).not.toHaveBeenCalled();
});

test('không thay tiêu chí bằng món bán chạy khi không có món khớp hoặc AI không đọc được yêu cầu', async () => {
  mockCatalog([dish('popular', { calories: 800 })]);
  getWeeklyBestSellers.mockResolvedValue([{ menuItem: 'popular', weekQty: 10 }]);
  generateWithFallback.mockRejectedValue(new Error('503'));

  const noMatch = await run('random món dưới 300 kcal');
  const unclear = await run('quay vòng quay các món chay');

  expect(noMatch.wheel).toBeUndefined();
  expect(noMatch.reply).toContain('chưa có món nào');
  expect(unclear.wheel).toBeUndefined();
  expect(unclear.reply).toContain('chưa đọc được hết tiêu chí');
  expect(getWeeklyBestSellers).toHaveBeenCalledTimes(1);
});
