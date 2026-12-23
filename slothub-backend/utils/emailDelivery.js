// utils/emailDelivery.js — Gửi email quan trọng (mã nhận món, đã giao món) có thử lại + ghi kết quả vào AuditLog
// để tra được vì sao sinh viên không nhận mail (thiếu BREVO_API_KEY, Brevo từ chối, hết thời gian chờ…).
const { logAudit } = require('./persistence');

const RETRY_DELAY_MS = 1500;

/** "hoanglng2107@gmail.com" → "ho***@gmail.com" */
const maskEmail = (email) => {
    const [name, domain] = String(email || '').split('@');
    if (!domain) return '';
    return `${name.slice(0, 2)}***@${domain}`;
};

const provider = () => (process.env.BREVO_API_KEY ? 'brevo' : 'smtp');

/**
 * send: hàm async thực hiện gửi (ném lỗi nếu thất bại).
 * Thử tối đa 2 lần (không thử lại khi đã hết thời gian chờ để quầy không phải đợi lâu).
 * Trả về { ok, error } — không bao giờ ném lỗi.
 */
const deliverEmail = async (send, { kind, to, orderId = null, actor = null, actorRole = 'system' } = {}) => {
    let lastError = null;
    let attempts = 0;
    for (; attempts < 2; ) {
        attempts += 1;
        try {
            await send();
            lastError = null;
            break;
        } catch (err) {
            lastError = err;
            if (/không phản hồi|timeout/i.test(err?.message || '') || attempts >= 2) break;
            await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
    }
    const ok = !lastError;
    if (!ok) console.error(`[EmailDelivery] ${kind} ${orderId || ''} thất bại:`, lastError?.message);
    await logAudit({
        actor, actorRole,
        action: ok ? 'EMAIL_SENT' : 'EMAIL_FAILED',
        entityType: orderId ? 'Order' : '',
        entityId: orderId,
        metadata: {
            kind, to: maskEmail(to), provider: provider(), attempts,
            ...(ok ? {} : { error: String(lastError?.message || lastError).slice(0, 300) }),
        },
    });
    return { ok, error: ok ? null : String(lastError?.message || lastError) };
};

module.exports = { deliverEmail, maskEmail };
