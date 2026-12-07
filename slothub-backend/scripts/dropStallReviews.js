// scripts/dropStallReviews.js — Xoá dữ liệu ĐÁNH GIÁ QUẦY cũ (tính năng đã bỏ, chỉ còn đánh giá món)
// Chạy:  node scripts/dropStallReviews.js                         (chỉ đếm, KHÔNG xoá)
//        node scripts/dropStallReviews.js --apply                 (sao lưu ra JSON rồi xoá)
//        node scripts/dropStallReviews.js --apply --db=slothub    (chỉ định tên DB khác)
//        node scripts/dropStallReviews.js --apply --backup=đường/dẫn.json
// Xoá gồm:
//  - collection `reviews` (model Review cũ của /api/reviews)
//  - thông báo chủ quầy "Đánh giá quầy mới" (Notification type NEW_REVIEW, title cố định)
// KHÔNG đụng tới đánh giá món: menuitems.reviews và collection menuitemreviews giữ nguyên.
// An toàn khi chạy lại: lần sau không còn gì để xoá.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

/** Đọc tham số dạng --key=value / --flag */
const arg = (name) => {
    const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!hit) return null;
    return hit.includes('=') ? hit.split('=').slice(1).join('=') : true;
};

const APPLY = !!arg('apply');
const dbName = arg('db');
const backupPath = arg('backup')
    || path.join(__dirname, `stall-reviews-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);

// Thông báo được tạo bởi notifyVendorNewStallReview (đã xoá) — lọc đúng title để không chạm thông báo đánh giá món
const STALL_REVIEW_NOTI = { audience: 'vendor', type: 'NEW_REVIEW', title: 'Đánh giá quầy mới' };

const run = async () => {
    await mongoose.connect(process.env.MONGODB_URI, dbName ? { dbName } : {});
    const db = mongoose.connection.db;
    console.log(`🗄️  DB: ${mongoose.connection.name}`);

    const hasReviews = (await db.listCollections({ name: 'reviews' }).toArray()).length > 0;
    const reviews = hasReviews ? await db.collection('reviews').find({}).toArray() : [];
    const notis = await db.collection('notifications').find(STALL_REVIEW_NOTI).toArray();

    console.log(`📋 Đánh giá quầy (reviews): ${reviews.length}${hasReviews ? '' : ' (không có collection)'}`);
    console.log(`🔔 Thông báo "Đánh giá quầy mới": ${notis.length}`);

    if (!APPLY) {
        console.log('ℹ️  Chạy thử — chưa xoá gì. Thêm --apply để sao lưu và xoá.');
        return mongoose.disconnect();
    }

    // Sao lưu trước khi xoá (khôi phục được bằng insertMany nếu cần)
    fs.writeFileSync(backupPath, JSON.stringify({ db: mongoose.connection.name, reviews, notifications: notis }, null, 2));
    console.log(`💾 Đã sao lưu: ${backupPath}`);

    if (hasReviews) {
        await db.collection('reviews').drop();
        console.log('✅ Đã xoá collection reviews');
    }
    const del = await db.collection('notifications').deleteMany(STALL_REVIEW_NOTI);
    console.log(`✅ Đã xoá ${del.deletedCount} thông báo đánh giá quầy`);

    await mongoose.disconnect();
};

run().catch((err) => {
    console.error('❌ Lỗi:', err.message);
    process.exit(1);
});
