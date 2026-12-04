/**
 * Chia mốc thời gian cho biểu đồ dòng tiền của Admin (UC-44 - View Cash Flow Chart).
 *
 * Biểu đồ xem được theo 3 kiểu kỳ:
 *  - 'day'   : từng ngày   — 7 / 14 / 30 / 90 ngày gần nhất
 *  - 'month' : từng tháng  — 3 / 6 / 12 tháng gần nhất
 *  - 'year'  : từng năm    — 3 / 5 năm gần nhất
 *
 * Mọi mốc được tính theo giờ Việt Nam (UTC+7, không có giờ mùa hè) để khớp với
 * `$dateToString(... timezone: 'Asia/Ho_Chi_Minh')` trong aggregate của MongoDB:
 * một giao dịch lúc 23:30 ngày 01/12 (giờ VN) luôn rơi vào ngày 01/12, không bị đẩy sang 02/12.
 */

/** Độ lệch giờ VN so với UTC (ms) */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Cấu hình từng kiểu kỳ:
 *  - ranges       : các lựa chọn "bao nhiêu kỳ gần nhất" hiển thị trên giao diện
 *  - defaultRange : số kỳ mặc định khi client không gửi / gửi giá trị lạ
 *  - mongoFormat  : định dạng gom nhóm cho $dateToString (khoá của từng cột trên biểu đồ)
 */
const PERIODS = {
    day: { ranges: [7, 14, 30, 90], defaultRange: 7, mongoFormat: '%Y-%m-%d' },
    month: { ranges: [3, 6, 12], defaultRange: 6, mongoFormat: '%Y-%m' },
    year: { ranges: [3, 5], defaultRange: 3, mongoFormat: '%Y' },
};

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Đọc tham số query của client thành { period, range } hợp lệ.
 * - Hỗ trợ tham số cũ `?days=7` (bản trước chỉ có biểu đồ theo ngày) → period 'day'.
 * - `range` ngoài danh sách cho phép thì dùng giá trị mặc định của kỳ đó,
 *   tránh client gửi range quá lớn làm aggregate quét cả database.
 */
const parsePeriodQuery = (query = {}) => {
    const period = PERIODS[query.period] ? query.period : 'day';
    const cfg = PERIODS[period];
    const raw = parseInt(query.range ?? (period === 'day' ? query.days : undefined), 10);
    const range = cfg.ranges.includes(raw) ? raw : cfg.defaultRange;
    return { period, range };
};

/**
 * Tạo danh sách mốc (cột) của biểu đồ, cũ → mới.
 * @param {'day'|'month'|'year'} period kiểu kỳ
 * @param {number} range số kỳ gần nhất cần hiển thị (tính cả kỳ hiện tại)
 * @param {Date} now thời điểm hiện tại (truyền vào để test được)
 * @returns {{ start: Date, buckets: Array<{ key: string, label: string }> }}
 *   - start  : thời điểm bắt đầu kỳ đầu tiên (UTC) — dùng làm điều kiện $gte khi lọc giao dịch
 *   - key    : trùng định dạng mongoFormat để ghép với kết quả aggregate
 *   - label  : nhãn hiển thị trên trục X và bảng đối soát
 */
const buildBuckets = (period, range, now = new Date()) => {
    // "Giờ VN" biểu diễn bằng các getter UTC của một Date đã cộng 7 giờ
    const vnNow = new Date(now.getTime() + VN_OFFSET_MS);
    const y = vnNow.getUTCFullYear();
    const m = vnNow.getUTCMonth();
    const d = vnNow.getUTCDate();
    const buckets = [];
    let startVnMs;

    if (period === 'month') {
        // Date.UTC tự xử lý tháng âm (VD tháng -1 = tháng 12 năm trước)
        startVnMs = Date.UTC(y, m - (range - 1), 1);
        for (let i = range - 1; i >= 0; i -= 1) {
            const t = new Date(Date.UTC(y, m - i, 1));
            const key = `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}`;
            buckets.push({ key, label: `Th${t.getUTCMonth() + 1}/${t.getUTCFullYear()}` });
        }
    } else if (period === 'year') {
        startVnMs = Date.UTC(y - (range - 1), 0, 1);
        for (let i = range - 1; i >= 0; i -= 1) {
            const key = String(y - i);
            buckets.push({ key, label: `Năm ${key}` });
        }
    } else {
        startVnMs = Date.UTC(y, m, d - (range - 1));
        for (let i = range - 1; i >= 0; i -= 1) {
            const t = new Date(Date.UTC(y, m, d - i));
            const key = `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
            // Nhãn kiểu "T2, 01/12" giống bản cũ; đặt giữa trưa VN để không lệch ngày khi định dạng
            const label = new Date(`${key}T12:00:00+07:00`).toLocaleDateString('vi-VN', {
                weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh',
            });
            buckets.push({ key, label });
        }
    }

    // Nửa đêm giờ VN của kỳ đầu tiên → đổi ngược về UTC thật
    return { start: new Date(startVnMs - VN_OFFSET_MS), buckets };
};

/** Nhãn mô tả khoảng thời gian, VD "7 ngày", "6 tháng", "3 năm" (dùng cho tiêu đề / thông báo rỗng) */
const rangeLabel = (period, range) => `${range} ${period === 'month' ? 'tháng' : period === 'year' ? 'năm' : 'ngày'}`;

module.exports = { PERIODS, parsePeriodQuery, buildBuckets, rangeLabel, VN_OFFSET_MS };
