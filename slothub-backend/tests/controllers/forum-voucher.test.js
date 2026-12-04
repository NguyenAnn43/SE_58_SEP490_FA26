// Diễn đàn: tự động tặng voucher khi bài đạt ngưỡng tương tác quầy đã cài
// (controllers/forumController, utils/forumHelpers)
const ForumPost = require('../../models/ForumPost');
const ForumPostReward = require('../../models/ForumPostReward');
const VendorVoucher = require('../../models/VendorVoucher');
const Order = require('../../models/Order');
const forum = require('../../controllers/forumController');
const { checkForumRewardsForPost } = require('../../utils/forumHelpers');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, call, mockReq, mockRes } = require('../helpers/factory');

useTestDb();

/** Đơn của sinh viên tại quầy (mặc định: đã thanh toán, đã nhận món) — điều kiện để được viết bài */
const orderAt = (user, vendor, extra = {}) => Order.create({
  user: user._id, vendor: vendor._id, items: [], totalPrice: 30000, pickupSlot: '11:00 - 11:30',
  status: 'Completed', paymentStatus: 'Paid', paymentMethod: 'wallet', ...extra,
});

/** Quầy có quy tắc voucher + 1 bài đã duyệt của sinh viên về món của quầy */
const setup = async ({ threshold = 2, ruleActive = true } = {}) => {
  const author = await makeUser('student');
  const admin = await makeUser('admin');
  const { owner, vendor } = await makeVendor();
  const dish = await makeItem(vendor);
  await orderAt(author, vendor);
  await call(forum.setVendorForumRule, {
    user: owner,
    body: { interactionThreshold: threshold, discountAmount: 15000, minOrder: 0, validDays: 7, isActive: ruleActive },
  });
  const created = await call(forum.createPost, {
    user: author, body: { menuItemId: String(dish._id), title: 'Cơm ngon', content: 'Rất đáng thử', rating: 5 },
  });
  const postId = String(created.body.post._id);
  await call(forum.approveAdminPost, { user: admin, params: { id: postId } });
  return { author, owner, vendor, postId };
};

const vote = async (postId) => call(forum.toggleVote, { user: await makeUser('student'), params: { id: postId } });

describe('Tự động tặng voucher diễn đàn', () => {
  test('FRM-01 Bài chưa đạt ngưỡng → chưa có voucher', async () => {
    const { author, postId } = await setup({ threshold: 2 });
    await vote(postId);
    expect(await VendorVoucher.countDocuments({ issuedTo: author._id })).toBe(0);
  });

  test('FRM-02 Bài đạt ngưỡng (vote + bình luận) → tự tặng đúng 1 voucher theo cấu hình quầy', async () => {
    const { author, vendor, postId } = await setup({ threshold: 2 });
    await vote(postId);
    await call(forum.addComment, { user: await makeUser('student'), params: { id: postId }, body: { content: 'Đồng ý!' } });

    const vouchers = await VendorVoucher.find({ issuedTo: author._id });
    expect(vouchers).toHaveLength(1);
    expect(String(vouchers[0].vendor)).toBe(String(vendor._id));
    expect(vouchers[0].discountAmount).toBe(15000);
    const reward = await ForumPostReward.findOne({ post: postId });
    expect(reward.status).toBe('issued');
    expect(String(reward.voucherIssued)).toBe(String(vouchers[0]._id));
  });

  test('FRM-03 Tương tác tiếp sau khi đã tặng → không tặng thêm', async () => {
    const { author, postId } = await setup({ threshold: 1 });
    await vote(postId);
    await vote(postId);
    await vote(postId);
    expect(await VendorVoucher.countDocuments({ issuedTo: author._id })).toBe(1);
  });

  test('FRM-04 Nhiều tương tác đến cùng lúc → vẫn chỉ 1 voucher', async () => {
    const { author, postId } = await setup({ threshold: 1 });
    await ForumPost.updateOne({ _id: postId }, { $set: { voteCount: 5 } });
    await Promise.all(Array.from({ length: 5 }, () => checkForumRewardsForPost(null, postId)));
    expect(await VendorVoucher.countDocuments({ issuedTo: author._id })).toBe(1);
  });

  test('FRM-05 Quầy tắt quy tắc → không tự tặng', async () => {
    const { author, postId } = await setup({ threshold: 1, ruleActive: false });
    await vote(postId);
    expect(await VendorVoucher.countDocuments({ issuedTo: author._id })).toBe(0);
  });

  test('FRM-06 Quầy bấm tặng tay sau khi đã tự tặng → báo đã tặng, không tạo thêm', async () => {
    const { author, owner, postId } = await setup({ threshold: 1 });
    await vote(postId);
    const reward = await ForumPostReward.findOne({ post: postId });
    const res = await call(forum.giftVoucherManually, { user: owner, params: { rewardId: String(reward._id) } });
    expect(res.statusCode).toBe(400);
    expect(await VendorVoucher.countDocuments({ issuedTo: author._id })).toBe(1);
  });
});

describe('Chỉ viết bài về quầy đã từng mua', () => {
  const postAbout = (user, dish) => call(forum.createPost, {
    user, body: { menuItemId: String(dish._id), title: 'Review', content: 'Nội dung', rating: 4 },
  });

  test('FRM-07 Chưa từng mua ở quầy → không đăng được bài về món của quầy', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    const res = await postAbout(sv, dish);
    expect(res.statusCode).toBe(403);
    expect(await ForumPost.countDocuments({ author: sv._id })).toBe(0);
  });

  test('FRM-08 Đơn bị huỷ / bị từ chối / chưa thanh toán không tính là đã mua', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    await orderAt(sv, vendor, { status: 'Cancelled', paymentStatus: 'Refunded' });
    await orderAt(sv, vendor, { status: 'Rejected', paymentStatus: 'Refunded' });
    await orderAt(sv, vendor, { status: 'Pending', paymentStatus: 'Unpaid', paymentMethod: 'payos' });
    expect((await postAbout(sv, dish)).statusCode).toBe(403);
  });

  test('FRM-09 Đã mua → đăng được bài (chờ duyệt)', async () => {
    const sv = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    await orderAt(sv, vendor, { status: 'Processing' });
    const res = await postAbout(sv, dish);
    expect(res.statusCode).toBe(201);
    expect(res.body.post.status).toBe('pending');
  });

  test('FRM-10 Dropdown chọn món chỉ có món của quầy đã mua', async () => {
    const sv = await makeUser('student');
    const { vendor: bought } = await makeVendor();
    const { vendor: other } = await makeVendor();
    const dishA = await makeItem(bought);
    const dishB = await makeItem(other);
    await orderAt(sv, bought);
    const res = await call(forum.getPostableMenuItems, { user: sv });
    const ids = res.body.items.map((i) => String(i._id));
    expect(ids).toContain(String(dishA._id));
    expect(ids).not.toContain(String(dishB._id));
    expect(res.body.vendors.map((v) => String(v._id))).toEqual([String(bought._id)]);
  });
});

/** Socket.io giả: ghi lại mọi sự kiện io.emit(...) để kiểm tra realtime */
const fakeIo = () => {
  const events = [];
  return { events, emit: (event, payload) => events.push({ event, payload }) };
};

/** Gọi controller với req có socket giả (factory.call mặc định không có socket) */
const callWithIo = async (handler, io, opts) => {
  const req = mockReq(opts);
  req.app = { get: (key) => (key === 'socketio' ? io : null) };
  const res = mockRes();
  await handler(req, res);
  return res;
};

/** Sinh viên đã mua ở quầy và gửi 1 bài (đang chờ duyệt) */
const pendingPost = async (title = 'Bài chờ duyệt') => {
  const author = await makeUser('student');
  const { vendor } = await makeVendor();
  const dish = await makeItem(vendor);
  await orderAt(author, vendor);
  const created = await call(forum.createPost, {
    user: author, body: { menuItemId: String(dish._id), title, content: 'Nội dung', rating: 5 },
  });
  return String(created.body.post._id);
};

describe('Duyệt bài diễn đàn realtime + bài mới nhất lên đầu', () => {
  test('FRM-11 Admin duyệt → phát forum_post_approved kèm bài đầy đủ để chèn vào feed', async () => {
    const admin = await makeUser('admin');
    const postId = await pendingPost('Cơm tấm ngon');
    const io = fakeIo();
    const res = await callWithIo(forum.approveAdminPost, io, { user: admin, params: { id: postId } });
    expect(res.statusCode).toBe(200);
    const approved = io.events.find((e) => e.event === 'forum_post_approved');
    expect(approved).toBeTruthy();
    expect(String(approved.payload.post._id)).toBe(postId);
    expect(approved.payload.post.status).toBe('approved');
    expect(approved.payload.post.author?.name).toBeTruthy();
    expect(approved.payload.post.hasVoted).toBe(false);
    expect(io.events.some((e) => e.event === 'forum_moderation_updated')).toBe(true);
  });

  test('FRM-12 Từ chối / xoá bài → phát forum_post_removed để gỡ khỏi feed', async () => {
    const admin = await makeUser('admin');
    const a = await pendingPost();
    const b = await pendingPost();
    const io = fakeIo();
    await callWithIo(forum.rejectAdminPost, io, { user: admin, params: { id: a }, body: { reason: 'Spam' } });
    await callWithIo(forum.deleteAdminPost, io, { user: admin, params: { id: b } });
    const removed = io.events.filter((e) => e.event === 'forum_post_removed').map((e) => e.payload.postId);
    expect(removed).toEqual([a, b]);
  });

  test('FRM-13 sort=new → bài vừa được duyệt nằm đầu, kể cả khi được viết trước', async () => {
    const admin = await makeUser('admin');
    const older = await pendingPost('Viết trước, duyệt sau');
    const newer = await pendingPost('Viết sau, duyệt trước');
    await call(forum.approveAdminPost, { user: admin, params: { id: newer } });
    await new Promise((r) => setTimeout(r, 15)); // moderatedAt khác nhau
    await call(forum.approveAdminPost, { user: admin, params: { id: older } });
    const res = await call(forum.listPosts, { user: await makeUser('student'), query: { sort: 'new' } });
    expect(res.body.posts.map((p) => String(p._id)).slice(0, 2)).toEqual([older, newer]);
  });

  test('FRM-14 Gửi bài mới → báo trang kiểm duyệt của admin', async () => {
    const author = await makeUser('student');
    const { vendor } = await makeVendor();
    const dish = await makeItem(vendor);
    await orderAt(author, vendor);
    const io = fakeIo();
    await callWithIo(forum.createPost, io, {
      user: author, body: { menuItemId: String(dish._id), title: 'Mới', content: 'Nội dung', rating: 4 },
    });
    const ev = io.events.find((e) => e.event === 'forum_moderation_updated');
    expect(ev?.payload.status).toBe('pending');
  });
});
