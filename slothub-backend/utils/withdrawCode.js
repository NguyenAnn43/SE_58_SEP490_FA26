/**
 * Mã nội dung chuyển khoản cho lệnh rút tiền (sinh viên WITHDRAW / chủ quầy PAYOUT).
 * Admin quét VietQR có sẵn nội dung này → khi tiền rời tài khoản, webhook ngân hàng (SePay)
 * đọc lại mã trong nội dung CK để biết lệnh rút nào đã được chuyển và tự duyệt.
 *
 * Mã = "SHRUT" + 8 ký tự cuối của _id (chữ hoa). Chỉ gồm chữ + số vì nhiều ngân hàng
 * tự bỏ dấu cách / ký tự đặc biệt trong nội dung chuyển khoản.
 */
const PREFIX = 'SHRUT';

const withdrawCodeOf = (id) => `${PREFIX}${String(id || '').slice(-8).toUpperCase()}`;

/** Tìm mã rút tiền trong nội dung chuyển khoản (bỏ dấu cách, ký tự đặc biệt trước khi dò) */
const findWithdrawCode = (text) => {
    const clean = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const m = clean.match(new RegExp(`${PREFIX}([0-9A-F]{8})`));
    return m ? `${PREFIX}${m[1]}` : null;
};

module.exports = { withdrawCodeOf, findWithdrawCode };
