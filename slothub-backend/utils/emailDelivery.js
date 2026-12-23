// utils/emailDelivery.js — Gửi email quan trọng (mã nhận món, đã giao món) có thử lại + ghi kết quả vào AuditLog
// để tra được vì sao sinh viên không nhận mail (thiếu BREVO_API_KEY, Brevo từ chối, hết thời gian chờ…).
const { logAudit } = require('./persistence');

const RETRY_DELAY_MS = 1500;
// Mỗi lần gửi tối đa ~20s — quầy đang chờ kết quả, không để treo nhiều phút
const attemptTimeoutMs = () => Number(process.env.EMAIL_SEND_TIMEOUT_MS) || 20000;

/** "hoanglng2107@gmail.com" → "ho***@gmail.com" */
const maskEmail = (email) => {
    const [name, domain] = String(email || '').split('@');
    if (!domain) return '';
    return `${name.slice(0, 2)}***@${domain}`;
};

const provider = () => (process.env.BREVO_API_KEY ? 'brevo' : 'smtp');

// Chỉ thử lại khi Brevo lỗi tạm thời (5xx / 429); lỗi mạng, sai khoá, hết giờ thì thử lại cũng vô ích
const isRetryable = (err) => /Brevo trả lỗi (5\d\d|429)/.test(err?.message || '');

const withTimeout = (promise, ms) => {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Gửi email quá ${Math.round(ms / 1000)}s không xong`)), ms); }),
    ]).finally(() => clearTimeout(timer));
};

/**
 * send: hàm async thực hiện gửi (ném lỗi nếu thất bại).
 * Thử tối đa 2 lần (chỉ khi lỗi tạm thời), mỗi lần tối đa ~20s.
 * Trả về { ok, error } — không bao giờ ném lỗi.
 */
const deliverEmail = async (send, { kind, to, orderId = null, actor = null, actorRole = 'system' } = {}) => {
    let lastError = null;
    let attempts = 0;
    while (attempts < 2) {
        attempts += 1;
        try {
            await withTimeout(Promise.resolve().then(send), attemptTimeoutMs());
            lastError = null;
            break;
        } catch (err) {
            lastError = err;
            if (!isRetryable(err) || attempts >= 2) break;
            await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
    }
    const ok = !lastError;
    if (!ok) console.error(`[EmailDelivery] ${kind} ${orderId || ''} thất bại (${provider()}):`, lastError?.message);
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
