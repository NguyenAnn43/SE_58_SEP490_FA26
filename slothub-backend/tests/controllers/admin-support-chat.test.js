// Chủ quầy nhờ admin hỗ trợ cuộc trò chuyện với khách (controllers/messageController)
//  - Mặc định admin không xem được chat khách ↔ quầy
//  - Chủ quầy nhờ → admin XEM được lịch sử (REQUESTED)
//  - Admin tham gia → NHẮN được (ACTIVE)
//  - Chủ quầy / admin kết thúc → admin mất quyền xem (CLOSED)
jest.mock('../../utils/sendEmail', () => jest.fn().mockResolvedValue({}));
const Order = require('../../models/Order');
const Message = require('../../models/Message');
const Notification = require('../../models/Notification');
const msg = require('../../controllers/messageController');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, call } = require('../helpers/factory');

useTestDb();

/**
 * Dựng sẵn: 1 admin, 1 quầy, 1 sinh viên đã đặt đơn và đã nhắn 1 tin cho quầy.
 * Trả về id hội thoại để các test thao tác tiếp.
 */
const setup = async () => {
  const admin = await makeUser('admin');
  const sv = await makeUser('student');
  const { owner, vendor } = await makeVendor();
  await Order.create({
    user: sv._id, vendor: vendor._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30',
    status: 'Completed', paymentStatus: 'Paid', paymentMethod: 'wallet',
  });
  const start = await call(msg.startConversation, {
    user: sv, body: { type: 'STUDENT_VENDOR', vendorId: String(vendor._id) },
  });
  const id = String(start.body.conversation._id);
  await call(msg.sendMessage, { user: sv, params: { id }, body: { body: 'Đơn của em bị thiếu món' } });
  return { admin, sv, owner, vendor, id };
};

/** Chủ quầy nhờ admin hỗ trợ với lý do mặc định */
const request = (owner, id, reason = 'Khách khiếu nại thiếu món, cần admin phân xử') =>
  call(msg.requestAdminSupport, { user: owner, params: { id }, body: { reason } });

describe('Nhờ admin hỗ trợ cuộc trò chuyện khách ↔ quầy', () => {
  test('SUP-01 Chưa nhờ hỗ trợ → admin không xem được và không thấy trong danh sách', async () => {
    const { admin, id } = await setup();
    expect((await call(msg.getMessages, { user: admin, params: { id } })).statusCode).toBe(403);
    const list = await call(msg.getMyConversations, { user: admin });
    expect(list.body.conversations.map((c) => String(c._id))).not.toContain(id);
  });

  test('SUP-02 Chủ quầy nhờ hỗ trợ → admin xem được lịch sử, có thông báo + tin hệ thống', async () => {
    const { admin, owner, id } = await setup();
    const res = await request(owner, id);
    expect(res.statusCode).toBe(200);
    expect(res.body.conversation.adminSupport.status).toBe('REQUESTED');

    const list = await call(msg.getMyConversations, { user: admin });
    const conv = list.body.conversations.find((c) => String(c._id) === id);
    expect(conv).toBeTruthy();
    expect(conv.title).toContain('↔');

    const read = await call(msg.getMessages, { user: admin, params: { id } });
    expect(read.statusCode).toBe(200);
    expect(read.body.messages.map((m) => m.body)).toContain('Đơn của em bị thiếu món');
    expect(read.body.messages.some((m) => m.messageType === 'SYSTEM')).toBe(true);

    const noti = await Notification.findOne({ audience: 'admin', actionLink: 'messages' });
    expect(noti).toBeTruthy();
  });

  test('SUP-03 Đang chờ (chưa tham gia) → admin chưa nhắn được', async () => {
    const { admin, owner, id } = await setup();
    await request(owner, id);
    const send = await call(msg.sendMessage, { user: admin, params: { id }, body: { body: 'Chào bạn' } });
    expect(send.statusCode).toBe(403);
  });

  test('SUP-04 Admin tham gia → nhắn được, khách đọc được tin admin', async () => {
    const { admin, sv, owner, id } = await setup();
    await request(owner, id);
    const accept = await call(msg.acceptAdminSupport, { user: admin, params: { id } });
    expect(accept.statusCode).toBe(200);
    expect(accept.body.conversation.adminSupport.status).toBe('ACTIVE');

    const send = await call(msg.sendMessage, { user: admin, params: { id }, body: { body: 'Admin đã nắm vấn đề' } });
    expect(send.statusCode).toBe(201);
    const read = await call(msg.getMessages, { user: sv, params: { id } });
    expect(read.body.messages.map((m) => m.body)).toContain('Admin đã nắm vấn đề');
  });

  test('SUP-05 Chủ quầy kết thúc → admin mất quyền xem', async () => {
    const { admin, owner, id } = await setup();
    await request(owner, id);
    await call(msg.acceptAdminSupport, { user: admin, params: { id } });
    const close = await call(msg.closeAdminSupport, { user: owner, params: { id } });
    expect(close.statusCode).toBe(200);
    expect(close.body.conversation.adminSupport.status).toBe('CLOSED');
    expect((await call(msg.getMessages, { user: admin, params: { id } })).statusCode).toBe(403);
    expect((await call(msg.sendMessage, { user: admin, params: { id }, body: { body: 'x' } })).statusCode).toBe(403);
  });

  test('SUP-06 Admin cũng kết thúc được hỗ trợ', async () => {
    const { admin, owner, id } = await setup();
    await request(owner, id);
    const close = await call(msg.closeAdminSupport, { user: admin, params: { id } });
    expect(close.statusCode).toBe(200);
    expect((await call(msg.getMessages, { user: admin, params: { id } })).statusCode).toBe(403);
  });

  test('SUP-07 Sinh viên / quầy khác không nhờ hoặc kết thúc hỗ trợ được', async () => {
    const { sv, owner, id } = await setup();
    expect((await request(sv, id)).statusCode).toBe(403);
    const { owner: otherOwner } = await makeVendor();
    expect((await request(otherOwner, id)).statusCode).toBe(403);
    await request(owner, id);
    expect((await call(msg.closeAdminSupport, { user: sv, params: { id } })).statusCode).toBe(403);
  });

  test('SUP-08 Thiếu lý do → 400; nhờ trùng khi đang mở → 409', async () => {
    const { owner, id } = await setup();
    expect((await request(owner, id, '   ')).statusCode).toBe(400);
    expect((await request(owner, id)).statusCode).toBe(200);
    expect((await request(owner, id)).statusCode).toBe(409);
  });

  test('SUP-09 Sau khi kết thúc, chủ quầy nhờ lại được (phiên mới)', async () => {
    const { admin, owner, id } = await setup();
    await request(owner, id);
    await call(msg.acceptAdminSupport, { user: admin, params: { id } });
    await call(msg.closeAdminSupport, { user: owner, params: { id } });
    const again = await request(owner, id, 'Khách nhắn tiếp, nhờ admin xem lại');
    expect(again.statusCode).toBe(200);
    expect(again.body.conversation.adminSupport.status).toBe('REQUESTED');
    // Phiên mới: admin phải bấm tham gia lại mới nhắn được
    expect((await call(msg.sendMessage, { user: admin, params: { id }, body: { body: 'x' } })).statusCode).toBe(403);
  });

  test('SUP-10 Client không giả được tin SYSTEM', async () => {
    const { sv, id } = await setup();
    await call(msg.sendMessage, { user: sv, params: { id }, body: { body: 'Giả hệ thống', messageType: 'SYSTEM' } });
    const m = await Message.findOne({ body: 'Giả hệ thống' });
    expect(m.messageType).toBe('TEXT');
  });

  test('SUP-11 Tham gia khi quầy chưa nhờ → 409; người không phải admin → 403', async () => {
    const { admin, owner, id } = await setup();
    expect((await call(msg.acceptAdminSupport, { user: admin, params: { id } })).statusCode).toBe(409);
    await request(owner, id);
    expect((await call(msg.acceptAdminSupport, { user: owner, params: { id } })).statusCode).toBe(403);
  });
});
