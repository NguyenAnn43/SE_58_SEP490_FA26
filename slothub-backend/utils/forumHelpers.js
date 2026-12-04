const crypto = require('crypto');
const ForumPost = require('../models/ForumPost');
const ForumPostReward = require('../models/ForumPostReward');
const VendorForumRule = require('../models/VendorForumRule');
const VendorVoucher = require('../models/VendorVoucher');
const Vendor = require('../models/Vendor');
const Order = require('../models/Order');
const { notifyStudent } = require('./persistence');

/**
 * Điều kiện "đã mua ở quầy" để được viết bài diễn đàn về quầy đó:
 * đơn đã thanh toán và không bị huỷ / bị quầy từ chối.
 * (Đơn payOS bỏ dở, đơn bị huỷ hay bị từ chối không tính — khách chưa thực sự dùng món của quầy.)
 */
const PURCHASED_ORDER_FILTER = {
    paymentStatus: { $in: ['Paid', 'PartialRefunded'] },
    status: { $nin: ['Cancelled', 'Rejected'] },
};

/**
 * Danh sách quầy (vendor id dạng chuỗi) mà sinh viên đã từng mua.
 * Dùng cho cả dropdown "Chọn món" khi viết bài và kiểm tra ở API tạo bài.
 * @param {String} userId
 * @returns {Promise<String[]>}
 */
const getPurchasedVendorIds = async (userId) => {
    const ids = await Order.distinct('vendor', { user: userId, vendor: { $ne: null }, ...PURCHASED_ORDER_FILTER });
    return ids.map(String);
};

/**
 * Checks if a post is approved.
 * @param {Object} post 
 * @returns {Boolean}
 */
const isPostApproved = (post) => {
    return post && post.status === 'approved';
};

/**
 * Normalizes vendor id to string.
 * @param {Object|String} vendor 
 * @returns {String|Null}
 */
const normalizeVendorId = (vendor) => {
    if (!vendor) return null;
    if (typeof vendor === 'object' && vendor._id) {
        return String(vendor._id);
    }
    return String(vendor);
};

/**
 * Looks up an active, unexpired voucher for a user.
 * @param {Object} query 
 * @returns {Promise<Object|Null>}
 */
const lookupUserVoucher = async ({ code, userId }) => {
    if (!code) return null;
    return await VendorVoucher.findOne({
        code: code.toUpperCase(),
        issuedTo: userId,
        status: 'active',
        expiresAt: { $gt: new Date() }
    });
};

/**
 * Validates a voucher for a specific order.
 * @param {Object} params 
 * @returns {Promise<Object>}
 */
const validateVoucherForOrder = async ({ code, userId, vendorId, orderTotal }) => {
    const voucher = await lookupUserVoucher({ code, userId });
    if (!voucher) {
        return { error: 'Mã voucher không hợp lệ hoặc đã hết hạn.' };
    }

    if (normalizeVendorId(voucher.vendor) !== normalizeVendorId(vendorId)) {
        return { error: 'Voucher không áp dụng cho quầy này.' };
    }

    if (orderTotal < (voucher.minOrder || 0)) {
        return { error: `Đơn hàng tối thiểu để áp dụng voucher này là ${voucher.minOrder.toLocaleString('vi-VN')}đ.` };
    }

    const discount = Math.min(voucher.discountAmount, orderTotal);
    return { voucher, discount };
};

/**
 * Marks a voucher as used.
 * @param {String} voucherId 
 * @param {String} orderId 
 * @returns {Promise<void>}
 */
const markVoucherUsed = async (voucherId, orderId) => {
    if (!voucherId) return;
    await VendorVoucher.findByIdAndUpdate(voucherId, {
        status: 'used',
        usedAt: new Date(),
        usedOnOrder: orderId
    });
};

/**
 * Ensures a ForumPostReward is configured based on Vendor's active rules.
 * @param {String} vendorId 
 * @param {String} postId 
 * @param {String} userId 
 * @returns {Promise<Object|Null>}
 */
const ensurePostRewardFromGlobalRule = async (vendorId, postId, userId) => {
    const rule = await VendorForumRule.findOne({ vendor: vendorId, isActive: true });
    if (!rule) return null;

    let reward = await ForumPostReward.findOne({ post: postId, vendor: vendorId });
    if (!reward) {
        reward = new ForumPostReward({
            post: postId,
            vendor: vendorId,
            createdBy: userId,
            interactionThreshold: rule.interactionThreshold,
            discountAmount: rule.discountAmount,
            minOrder: rule.minOrder,
            validDays: rule.validDays,
            status: 'pending'
        });
        await reward.save();
    } else if (reward.status === 'pending' || reward.status === 'eligible') {
        reward.interactionThreshold = rule.interactionThreshold;
        reward.discountAmount = rule.discountAmount;
        reward.minOrder = rule.minOrder;
        reward.validDays = rule.validDays;
        await reward.save();
    }
    return reward;
};

/**
 * Syncs all post rewards for a vendor.
 * @param {String} vendorId 
 * @param {String} userId 
 * @returns {Promise<void>}
 */
const syncAllPostRewardsForVendor = async (vendorId, userId) => {
    const rule = await VendorForumRule.findOne({ vendor: vendorId, isActive: true });
    if (!rule) return;

    const posts = await ForumPost.find({
        vendor: vendorId,
        isActive: true,
        status: 'approved'
    });

    for (const post of posts) {
        await ensurePostRewardFromGlobalRule(vendorId, post._id, userId);
    }
};

/**
 * Issues a voucher from a post reward.
 * @param {Object} req 
 * @param {Object} reward 
 * @param {Object} post 
 * @returns {Promise<Object|Null>}
 */
const issueVoucherFromReward = async (req, reward, post) => {
    if (!reward || reward.status === 'issued') {
        return null;
    }

    // Giành quyền tặng một cách nguyên tử: 2 lượt vote / bình luận đến cùng lúc
    // chỉ một request chuyển được sang 'issued' → không bao giờ tặng 2 voucher cho cùng 1 bài
    const previousStatus = reward.status;
    const claimed = await ForumPostReward.findOneAndUpdate(
        { _id: reward._id, status: { $ne: 'issued' } },
        { $set: { status: 'issued', issuedAt: new Date() } },
        { returnDocument: 'after' }
    );
    if (!claimed) {
        reward.status = 'issued';
        return null;
    }

    let code;
    let codeExists = true;
    while (codeExists) {
        code = 'VH' + crypto.randomBytes(4).toString('hex').toUpperCase();
        const existing = await VendorVoucher.findOne({ code });
        if (!existing) {
            codeExists = false;
        }
    }

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + (reward.validDays || 14));

    const voucher = new VendorVoucher({
        vendor: reward.vendor,
        code,
        discountAmount: reward.discountAmount,
        minOrder: reward.minOrder,
        issuedTo: post.author,
        forumPost: post._id,
        forumReward: reward._id,
        status: 'active',
        expiresAt
    });
    try {
        await voucher.save();
    } catch (err) {
        // Tạo voucher lỗi → trả lại trạng thái cũ để lần tương tác sau / quầy bấm tay tặng lại được
        await ForumPostReward.updateOne({ _id: reward._id }, { $set: { status: previousStatus, issuedAt: null } });
        throw err;
    }

    await ForumPostReward.updateOne({ _id: reward._id }, { $set: { voucherIssued: voucher._id } });
    reward.status = 'issued';
    reward.voucherIssued = voucher._id;
    reward.issuedAt = claimed.issuedAt;

    try {
        const vendorDoc = await Vendor.findById(reward.vendor).select('name');
        await notifyStudent(req, {
            userId: post.author,
            title: 'Nhận voucher diễn đàn!',
            message: `Bài viết "${post.title}" đã đạt mốc tương tác. Bạn được tặng voucher ${code} giảm ${reward.discountAmount.toLocaleString('vi-VN')}đ tại ${vendorDoc?.name || 'gian hàng'}.`,
            type: 'SYSTEM',
        });
    } catch (err) {
        console.error('Error notifying student about issued voucher:', err.message);
    }

    return voucher;
};

/**
 * Checks and updates forum rewards eligibility when interaction count changes.
 * Khi bài đạt ngưỡng tương tác và quầy đang bật quy tắc voucher → tự động tặng voucher cho tác giả.
 * @param {Object} req
 * @param {String} postId
 * @returns {Promise<void>}
 */
const checkForumRewardsForPost = async (req, postId) => {
    const post = await ForumPost.findById(postId);
    if (!post || !post.isActive || post.status !== 'approved') return;

    post.interactionCount = (post.voteCount || 0) + (post.commentCount || 0);
    await post.save();

    let reward = await ForumPostReward.findOne({ post: postId, vendor: post.vendor });
    if (!reward) {
        reward = await ensurePostRewardFromGlobalRule(post.vendor, post._id, post.author);
    }

    if (reward) {
        if (post.interactionCount >= reward.interactionThreshold) {
            if (reward.status === 'pending') {
                reward.status = 'eligible';
                await reward.save();
            }
            // Tự tặng voucher (quầy tắt quy tắc thì không tự tặng — quầy vẫn tặng tay được)
            if (reward.status === 'eligible') {
                const ruleActive = await VendorForumRule.exists({ vendor: post.vendor, isActive: true });
                if (ruleActive) {
                    try {
                        await issueVoucherFromReward(req, reward, post);
                    } catch (err) {
                        console.error('[auto issue forum voucher]', err.message);
                    }
                }
            }
        } else {
            if (reward.status === 'eligible') {
                reward.status = 'pending';
                await reward.save();
            }
        }
    }
};

module.exports = {
    isPostApproved,
    normalizeVendorId,
    lookupUserVoucher,
    validateVoucherForOrder,
    markVoucherUsed,
    ensurePostRewardFromGlobalRule,
    syncAllPostRewardsForVendor,
    issueVoucherFromReward,
    checkForumRewardsForPost,
    PURCHASED_ORDER_FILTER,
    getPurchasedVendorIds
};
