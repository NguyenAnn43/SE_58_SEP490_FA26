// Diễn đàn: tự động tặng voucher khi bài đạt ngưỡng tương tác quầy đã cài
// (controllers/forumController, utils/forumHelpers)
const ForumPost = require('../../models/ForumPost');
const ForumPostReward = require('../../models/ForumPostReward');
const VendorVoucher = require('../../models/VendorVoucher');
const forum = require('../../controllers/forumController');
const { checkForumRewardsForPost } = require('../../utils/forumHelpers');
const { useTestDb } = require('../helpers/db');
const { makeUser, makeVendor, makeItem, call } = require('../helpers/factory');

useTestDb();

/** Quầy có quy tắc voucher + 1 bài đã duyệt của sinh viên về món của quầy */
const setup = async ({ threshold = 2, ruleActive = true } = {}) => {
  const author = await makeUser('student');
  const admin = await makeUser('admin');
  const { owner, vendor } = await makeVendor();
  const dish = await makeItem(vendor);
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
