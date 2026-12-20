const { Types } = require('mongoose');
const { getDashboardStats } = require('../../controllers/adminController');
const { getMyConversations } = require('../../controllers/messageController');
const Conversation = require('../../models/Conversation');
const Message = require('../../models/Message');
const Order = require('../../models/Order');
const Transaction = require('../../models/Transaction');
const User = require('../../models/User');
const { clearBestsellerCache, getBestsellerRanking } = require('../../utils/bestsellers');
const { call } = require('../helpers/factory');

const id = () => new Types.ObjectId();

afterEach(() => {
  clearBestsellerCache();
  jest.restoreAllMocks();
});

test.each([false, true])('đếm chưa đọc một lần cho các hội thoại được phép (summary=%s)', async (summaryOnly) => {
  const student = { _id: id(), role: 'student' };
  const conversation = () => {
    const data = { _id: id(), type: 'STUDENT_VENDOR', student: student._id, vendor: { name: 'Quầy' } };
    return { ...data, toObject: () => data };
  };
  const conversations = [conversation(), conversation()];
  const query = {
    populate: jest.fn().mockReturnThis(), sort: jest.fn().mockResolvedValue(conversations),
    select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(conversations),
  };
  jest.spyOn(Conversation, 'find').mockReturnValue(query);
  jest.spyOn(Message, 'aggregate').mockResolvedValue([
    { _id: summaryOnly ? null : conversations[0]._id, count: 2 },
  ]);

  const res = await call(getMyConversations, { user: student, query: summaryOnly ? { summary: 'unread' } : {} });

  expect(res.statusCode).toBe(200);
  expect(Conversation.find).toHaveBeenCalledWith({ type: 'STUDENT_VENDOR', student: String(student._id) });
  expect(Message.aggregate).toHaveBeenCalledTimes(1);
  expect(Message.aggregate).toHaveBeenCalledWith([
    { $match: { conversation: { $in: conversations.map((c) => c._id) }, sender: { $ne: student._id }, readBy: { $ne: student._id } } },
    { $group: { _id: summaryOnly ? null : '$conversation', count: { $sum: 1 } } },
  ]);
  expect(res.body.totalUnread).toBe(2);
  if (summaryOnly) {
    expect(query.populate).not.toHaveBeenCalled();
    expect(res.body).toEqual({ totalUnread: 2 });
  } else {
    expect(res.body.conversations.map((c) => c.unreadCount)).toEqual([2, 0]);
  }
});

test('thống kê admin nhóm các giao dịch thành công trong một lần đọc', async () => {
  jest.spyOn(Transaction, 'aggregate').mockResolvedValue([
    { _id: 'DEPOSIT', totalAmount: 50000 }, { _id: 'PAYMENT', totalAmount: 20000 },
  ]);
  jest.spyOn(Transaction, 'countDocuments').mockResolvedValueOnce(1).mockResolvedValueOnce(10);
  jest.spyOn(User, 'findById').mockReturnValue({ select: jest.fn().mockResolvedValue({ walletBalance: 6000 }) });
  jest.spyOn(User, 'countDocuments').mockResolvedValueOnce(3).mockResolvedValueOnce(2);

  const res = await call(getDashboardStats, { user: { _id: id(), role: 'admin' } });

  expect(Transaction.aggregate).toHaveBeenCalledTimes(1);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({
    totalDeposits: 50000, totalOrderVolume: 20000, totalPlatformFee: 0, adminWalletBalance: 6000,
    pendingDeposits: 1, todayTxCount: 10, studentCount: 3, vendorCount: 2,
  });
});

test('các lượt tải menu đồng thời dùng chung phép tính xếp hạng khi cache trống', async () => {
  const menuItemId = id();
  jest.spyOn(Order, 'aggregate').mockResolvedValue([{ _id: menuItemId, sold: 5, orderCount: 3 }]);

  const [first, second] = await Promise.all([getBestsellerRanking(), getBestsellerRanking()]);

  expect(first).toEqual({ period: 'today', ranking: [{ menuItemId: String(menuItemId), sold: 5, orderCount: 3, rank: 1 }] });
  expect(second).toBe(first);
  expect(await getBestsellerRanking()).toBe(first);
  expect(Order.aggregate).toHaveBeenCalledTimes(1);
});
