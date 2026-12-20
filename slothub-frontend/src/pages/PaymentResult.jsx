import React, { useContext, useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { getShared } from '../api/axios';
import { CheckCircle2, XCircle, Loader2, ArrowRight } from 'lucide-react';
import { useLocale } from '../context/LocaleContext';
import LanguageToggle from '../components/LanguageToggle';
import { AuthContext } from '../context/AuthContext';

const IS_LOCALHOST = ['localhost', '127.0.0.1'].includes(window.location.hostname);

const PaymentResult = () => {
    const navigate = useNavigate();
    const { search } = useLocation();
    const { t } = useLocale();
    const [status, setStatus] = useState('loading');
    const [message, setMessage] = useState('');
    // Trang này dùng chung cho thanh toán đơn hàng và NẠP VÍ (returnUrl có topup=1)
    const [isDeposit, setIsDeposit] = useState(false);
    const [newBalance, setNewBalance] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const { fetchBalance, setBalance } = useContext(AuthContext);

    useEffect(() => {
        setStatus('loading');
        setMessage('');
        setNewBalance(null);
        const urlParams = new URLSearchParams(search);
        const depositHint = urlParams.get('topup') === '1';
        setIsDeposit(depositHint);

        // CHẾ ĐỘ XEM THỬ (chỉ localhost): /payment-result?preview=success|failed
        // → hiện giao diện kết quả, KHÔNG gọi backend, không đụng tới đơn / tiền / giỏ hàng.
        const preview = urlParams.get('preview');
        if (IS_LOCALHOST && (preview === 'success' || preview === 'failed')) {
            setStatus(preview);
            if (preview === 'failed') setMessage('Bạn đã hủy thanh toán đơn hàng này.');
            return;
        }

        if (!search) {
            setStatus('failed');
            return;
        }

        // TÁCH URL ĐỂ KIỂM TRA KHÁCH CÓ BẤM HỦY HAY KHÔNG
        const isCancelled = urlParams.get('cancel') === 'true' || urlParams.get('vnp_ResponseCode') === '24';
        let active = true;

        const verifyPayment = async () => {
            try {
                // Vẫn gửi URL về Backend để xử lý Database
                // Lưu ý: Route này sếp có thể đổi tên thành /payment/return nếu muốn tổng quát
                const res = await getShared(`/payment/vnpay_return${search}`, { timeout: 20000 });
                if (!active) return;

                if (res.data?.type === 'deposit') {
                    setIsDeposit(true);
                    setStatus('success');
                    setMessage(res.data.message);
                    setNewBalance(res.data.newBalance ?? null);
                    if (typeof res.data.newBalance === 'number') setBalance?.(res.data.newBalance);
                    else fetchBalance?.(true);
                    return;
                }
                
                if (isCancelled) {
                    setStatus('failed');
                    setMessage('Bạn đã hủy thanh toán đơn hàng này.');
                    return;
                }

                setStatus('success');

            } catch (error) {
                if (!active) return;
                if (!error.response || error.response.status >= 500) {
                    setStatus('unconfirmed');
                    return;
                }
                setStatus('failed');
                if (error.response?.data?.type === 'deposit' || depositHint) {
                    setIsDeposit(true);
                    setMessage(error.response?.data?.message || 'Nạp tiền chưa thành công.');
                    return;
                }
                // Nếu là lỗi do khách bấm hủy thì báo rõ, còn lỗi mạng/hệ thống thì báo mặc định
                if (isCancelled) {
                    setMessage('Bạn đã hủy thanh toán giao dịch này.');
                } else {
                    setMessage(error.response?.data?.message || 'Giao dịch thất bại hoặc đã bị hủy!');
                }
            }
        };

        verifyPayment();
        return () => { active = false; };
    }, [search, attempt, fetchBalance, setBalance]);

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-[#F9FAFB] p-4 font-sans text-gray-800">
            <div className="absolute top-4 right-4"><LanguageToggle /></div>
            <div className="bg-white w-full max-w-md p-8 rounded-[2.5rem] shadow-2xl shadow-gray-200/50 border border-gray-100 flex flex-col items-center text-center animate-in zoom-in-95 duration-500">
                
                {status === 'loading' && (
                    <>
                        <Loader2 size={64} className="text-[#F27124] animate-spin mb-6" />
                        <h2 className="text-2xl font-black text-gray-800 mb-2">{t('paymentResult.loadingTitle')}</h2>
                        <p className="text-gray-500 font-medium">{t('paymentResult.processing')}</p>
                    </>
                )}

                {status === 'success' && (
                    <>
                        <div className="w-24 h-24 bg-green-50 text-green-500 rounded-full flex items-center justify-center mb-6">
                            <CheckCircle2 size={48} />
                        </div>
                        <h2 className="text-3xl font-black text-gray-800 mb-2">{isDeposit ? t('paymentResult.depositSuccessTitle') : t('paymentResult.successTitle')}</h2>
                        <p className="text-gray-500 font-medium mb-8">
                            {isDeposit ? message : t('paymentResult.successDesc')}
                            {isDeposit && newBalance != null && (
                                <span className="block mt-2 text-gray-800 font-black">{t('paymentResult.newBalance')}: {Number(newBalance).toLocaleString('vi-VN')}đ</span>
                            )}
                        </p>
                        {isDeposit ? (
                            <button
                                onClick={() => navigate('/')}
                                className="w-full bg-[#F27124] text-white py-4 rounded-2xl font-black flex items-center justify-center gap-2 shadow-lg shadow-orange-200 hover:bg-[#D95F1B] transition-colors"
                            >
                                {t('paymentResult.backHome')} <ArrowRight size={20} />
                            </button>
                        ) : (
                        <button 
                            onClick={() => navigate('/orders')}
                            className="w-full bg-[#F27124] text-white py-4 rounded-2xl font-black flex items-center justify-center gap-2 shadow-lg shadow-orange-200 hover:bg-[#D95F1B] transition-colors"
                        >
                            {t('paymentResult.viewPickup')} <ArrowRight size={20} />
                        </button>
                        )}
                    </>
                )}

                {status === 'unconfirmed' && (
                    <>
                        <h2 className="text-2xl font-black mb-2">Chưa xác nhận được giao dịch</h2>
                        <p className="text-gray-500 mb-6">Kiểm tra lại để lấy trạng thái mới nhất của giao dịch này.</p>
                        <button
                            type="button"
                            onClick={() => setAttempt((value) => value + 1)}
                            className="w-full bg-[#F27124] text-white py-4 rounded-2xl font-black"
                        >
                            Kiểm tra lại
                        </button>
                    </>
                )}

                {status === 'failed' && (
                    <>
                        <div className="w-24 h-24 bg-red-50 text-red-500 rounded-full flex items-center justify-center mb-6">
                            <XCircle size={48} />
                        </div>
                        <h2 className="text-3xl font-black text-gray-800 mb-2">{isDeposit ? t('paymentResult.depositFailTitle') : t('paymentResult.failTitle')}</h2>
                        <p className="text-gray-500 font-medium mb-8">
                            {message || t('paymentResult.invalid')}{!isDeposit && <><br/><span className="text-sm mt-1 inline-block">{t('paymentResult.failHint')}</span></>}
                        </p>
                        <button 
                            onClick={() => navigate(isDeposit ? '/' : '/checkout')}
                            className="w-full bg-gray-100 text-gray-700 hover:bg-gray-200 py-4 rounded-2xl font-black flex items-center justify-center gap-2 transition-colors"
                        >
                            {isDeposit ? t('paymentResult.backHome') : t('paymentResult.backCheckout')}
                        </button>
                    </>
                )}

            </div>
        </div>
    );
};

export default PaymentResult;
