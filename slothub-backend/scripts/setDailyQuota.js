/**
 * Đổi định mức mỗi ngày (dailyQuota) của các món đang để định mức cũ sang định mức mới.
 *
 *   node scripts/setDailyQuota.js                      # xem trước (không ghi): món đang 100 phần → 30 phần
 *   node scripts/setDailyQuota.js --apply              # ghi vào DB trong MONGODB_URI
 *   node scripts/setDailyQuota.js --from=100 --to=30 --apply
 *
 * Chỉ đổi món có dailyQuota đúng bằng --from (định mức mặc định cũ) → không đè món chủ quầy đã tự đặt.
 * Số còn lại hôm nay giữ đúng số đã bán: còn = max(0, định mức mới − đã bán hôm nay), không bao giờ tăng lên.
 * Món chưa nạp hôm nay thì đặt luôn bằng định mức mới.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const MenuItem = require('../models/MenuItem');
const { vnDateKey } = require('../utils/mealPlanRules');

const applyDailyQuota = async ({ from = 100, to = 30, apply = false, today = vnDateKey() } = {}) => {
    const items = await MenuItem.find({ dailyQuota: from }).select('name vendor dailyQuota countInStock stockDay').lean();
    const changes = items.map((it) => {
        const left = Math.max(0, Number(it.countInStock) || 0);
        const countInStock = it.stockDay === today
            ? Math.min(left, Math.max(0, to - Math.max(0, from - left)))
            : to;
        return { _id: it._id, name: it.name, before: [left, it.dailyQuota], after: [countInStock, to] };
    });
    if (apply && changes.length) {
        await MenuItem.bulkWrite(changes.map((c) => ({
            updateOne: {
                // dailyQuota: from → bỏ qua món vừa được chủ quầy sửa trong lúc chạy
                filter: { _id: c._id, dailyQuota: from },
                update: { $set: { dailyQuota: to, countInStock: c.after[0], stockDay: today } },
            },
        })));
    }
    return changes;
};

if (require.main === module) {
    const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
    const from = Number(arg('from') ?? 100);
    const to = Number(arg('to') ?? 30);
    const apply = process.argv.includes('--apply');
    (async () => {
        if (!Number.isInteger(from) || !Number.isInteger(to) || to < 0) throw new Error('--from / --to phải là số nguyên ≥ 0');
        await mongoose.connect(process.env.MONGODB_URI);
        const changes = await applyDailyQuota({ from, to, apply });
        changes.forEach((c) => console.log(`${c.name}: còn ${c.before[0]}/${c.before[1]} → ${c.after[0]}/${c.after[1]}`));
        console.log(`${apply ? 'Đã đổi' : 'Sẽ đổi (chạy lại với --apply để ghi)'} ${changes.length} món: ${from} → ${to} phần/ngày`);
        await mongoose.disconnect();
    })().catch(async (err) => {
        console.error(err.message);
        await mongoose.disconnect();
        process.exit(1);
    });
}

module.exports = { applyDailyQuota };
