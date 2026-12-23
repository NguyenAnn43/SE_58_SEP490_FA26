const { cancelUnpaid, expireUnpaid } = require('../utils/orderStock');
const Order = require('../models/Order');

const { settleOrderPayment } = require('../utils/settleOrderPayment');

const { notifyVendorNewOrder } = require('../utils/vendorNotify');
const { markVoucherUsed } = require('../utils/forumHelpers');

const { issuePickupCode } = require('../utils/pickupCode');


const { logOrderStatus } = require('../utils/persistence');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const { MIN_TOPUP, MAX_TOPUP, findPayosDeposit, creditPayosDeposit, cancelPayosDeposit } = require('../utils/walletTopup');
const jwt = require('jsonwebtoken');

/** Trang kết quả không bắt buộc đăng nhập — có token thì biết người xem là ai (chỉ chủ giao dịch mới thấy số dư) */
const getOptionalUserId = (req) => {
    const header = req.headers?.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    try {
        return String(jwt.verify(header.split(' ')[1], process.env.JWT_SECRET).id);
    } catch {
        return null;
    }
};



// 🌟 KHỞI TẠO PAYOS 🌟

const { PayOS } = require('@payos/node');



const payos = new PayOS({

    clientId: process.env.PAYOS_CLIENT_ID,

    apiKey: process.env.PAYOS_API_KEY,

    checksumKey: process.env.PAYOS_CHECKSUM_KEY

});



const getBatchOrders = async (order) => {

    if (order.checkoutBatchId) {

        return Order.find({

            checkoutBatchId: order.checkoutBatchId,

            paymentStatus: { $ne: 'Paid' }

        }).populate('user').populate('vendor', 'name').populate('items.menuItem', 'name price');

    }

    return [order];

};



const finalizePaidOrders = async (req, orders, transactionId) => {

    const paidOrders = [];

    const vendorNames = {};



    for (const order of orders) {

        if (order.paymentStatus !== 'Unpaid' || order.status !== 'Pending') continue;



        order.paymentStatus = 'Paid';

        // Đã thanh toán → vẫn ở Pending, chờ chủ quầy duyệt (Approve/Reject)
        order.status = 'Pending';
        order.approvalStatus = 'PENDING';

        if (transactionId) order.transactionId = transactionId;

        issuePickupCode(order);

        const paid = await Order.updateOne(
            { _id: order._id, paymentStatus: 'Unpaid', status: 'Pending' },
            { $set: { paymentStatus: 'Paid', approvalStatus: 'PENDING', transactionId: order.transactionId,
                otpCode: order.otpCode, pickupCodeIssuedAt: order.pickupCodeIssuedAt,
                pickupCodeExpiresAt: order.pickupCodeExpiresAt } }
        );
        if (!paid.modifiedCount) continue;



        await logOrderStatus({

            orderId: order._id,

            fromStatus: 'Pending',

            toStatus: 'Pending',

            changedBy: order.user._id || order.user,

            changedByRole: 'student',

            note: 'PayOS thanh toán thành công — chờ quầy duyệt'

        });



        await settleOrderPayment({

            orderId: order._id,

            studentUserId: order.user._id || order.user,

            vendorDocId: order.vendor._id || order.vendor,

            totalAmount: order.totalPrice,

            paymentMethod: 'payos'

        });

        if (order.voucherId) {
            await markVoucherUsed(order.voucherId, order._id);
        }



        await notifyVendorNewOrder(req, order, order.user);



        const vid = String(order.vendor?._id || order.vendor);

        vendorNames[vid] = order.vendor?.name || 'Quầy căng tin';

        paidOrders.push(order);

    }



    // Email mã nhận món được gửi khi chủ quầy XÁC NHẬN đơn (orderApprovalController.approveOrder)



    return paidOrders;

};



// [POST] Tạo link thanh toán PayOS

const createPaymentLink = async (req, res) => {

    try {

        const { orderId, batchId } = req.body;



        let primaryOrder = await Order.findById(orderId);

        if (primaryOrder && (primaryOrder.paymentStatus !== 'Unpaid' || primaryOrder.status !== 'Pending')) {
            return res.status(409).json({ message: 'Đơn hàng không còn chờ thanh toán.' });
        }
        if (!primaryOrder) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });



        let batchOrders = [primaryOrder];

        if (batchId || primaryOrder.checkoutBatchId) {

            const bid = batchId || primaryOrder.checkoutBatchId;

            batchOrders = await Order.find({

                checkoutBatchId: bid,

                paymentStatus: 'Unpaid',

                status: { $nin: ['Cancelled', 'Rejected'] }

            });

            if (!batchOrders.length) batchOrders = [primaryOrder];

            primaryOrder = batchOrders[0];

        }



        const totalAmount = batchOrders.reduce((sum, o) => sum + o.totalPrice, 0);

        const generatedOrderCode = Number(String(Date.now()).slice(-6) + Math.floor(Math.random() * 1000));



        primaryOrder.orderCode = generatedOrderCode;

        await primaryOrder.save();



        // URL Frontend: FE gửi kèm origin; nếu thiếu thì localhost:3000 (dev) hoặc FRONTEND_URL (biến môi trường khi deploy)
        const isLocal = req.headers.referer && (req.headers.referer.includes('localhost') || req.headers.referer.includes('127.0.0.1'));
        const origin = req.body.origin || (isLocal ? 'http://localhost:3000' : (process.env.FRONTEND_URL || 'https://ngkhanh04.github.io/SlotHub-Toivoa'));

        const cleanOrigin = origin.replace(/\/$/, '');

        const requestData = {

            orderCode: generatedOrderCode,

            amount: totalAmount,

            description: `Thanh toan ${generatedOrderCode}`,

            returnUrl: `${cleanOrigin}/?orderCode=${generatedOrderCode}`,

            cancelUrl: `${cleanOrigin}/?cancel=true&orderCode=${generatedOrderCode}`

        };



        const paymentLink = await payos.paymentRequests.create(requestData);



        res.status(200).json({

            paymentUrl: paymentLink.checkoutUrl,

            orderCount: batchOrders.length,

            totalAmount

        });



    } catch (error) {

        console.error("❌ LỖI TẠO LINK PAYOS:", error);

        res.status(500).json({ message: 'Lỗi tạo thanh toán', error: error.message });

    }

};



/** URL frontend để payOS chuyển khách về (giống createPaymentLink) */
const resolveFrontendOrigin = (req) => {
    const isLocal = req.headers.referer && (req.headers.referer.includes('localhost') || req.headers.referer.includes('127.0.0.1'));
    const origin = req.body.origin || (isLocal ? 'http://localhost:3000' : (process.env.FRONTEND_URL || 'https://ngkhanh04.github.io/SlotHub-Toivoa'));
    return origin.replace(/\/$/, '');
};

/** Mã payOS 9 chữ số, không trùng với đơn hàng / giao dịch nạp khác */
const generateUniqueOrderCode = async () => {
    for (let i = 0; i < 5; i++) {
        const code = Number(String(Date.now()).slice(-6) + Math.floor(Math.random() * 1000));
        const [order, tx] = await Promise.all([Order.exists({ orderCode: code }), Transaction.exists({ orderCode: code })]);
        if (!order && !tx) return code;
    }
    throw new Error('Không tạo được mã thanh toán, vui lòng thử lại');
};

// [POST] /api/payment/create_deposit_link — sinh viên nạp ví qua payOS, tiền TỰ VÀO ví khi payOS xác nhận
const createDepositLink = async (req, res) => {
    try {
        if (req.user.role !== 'student') {
            return res.status(403).json({ message: 'Chỉ tài khoản sinh viên mới nạp ví.' });
        }
        const amount = Math.floor(Number(req.body.amount));
        if (!Number.isFinite(amount) || amount < MIN_TOPUP || amount > MAX_TOPUP) {
            return res.status(400).json({
                message: `Số tiền nạp phải từ ${MIN_TOPUP.toLocaleString('vi-VN')}đ đến ${MAX_TOPUP.toLocaleString('vi-VN')}đ.`,
            });
        }

        const orderCode = await generateUniqueOrderCode();
        const cleanOrigin = resolveFrontendOrigin(req);
        const tx = await Transaction.create({
            userId: req.user._id,
            amount,
            type: 'DEPOSIT',
            paymentMethod: 'PAYOS',
            status: 'PENDING',
            orderCode,
            description: `Nạp ${amount.toLocaleString('vi-VN')}đ qua payOS`,
        });

        try {
            const paymentLink = await payos.paymentRequests.create({
                orderCode,
                amount,
                description: `Nap vi ${orderCode}`,
                returnUrl: `${cleanOrigin}/?orderCode=${orderCode}&topup=1`,
                cancelUrl: `${cleanOrigin}/?cancel=true&orderCode=${orderCode}&topup=1`,
            });
            return res.status(200).json({ paymentUrl: paymentLink.checkoutUrl, orderCode, amount, transactionId: tx._id });
        } catch (err) {
            await Transaction.updateOne({ _id: tx._id, status: 'PENDING' }, { $set: { status: 'FAILED', adminNote: 'Không tạo được link payOS' } });
            throw err;
        }
    } catch (error) {
        console.error('❌ LỖI TẠO LINK NẠP VÍ PAYOS:', error);
        return res.status(500).json({ message: 'Không tạo được link nạp tiền, vui lòng thử lại!', error: error.message });
    }
};

// [POST] Xử lý Webhook (Nơi PayOS báo tiền nổ)

const payosWebhook = async (req, res) => {
    // verify() của @payos/node v2 là hàm async và trả về đúng phần "data" đã kiểm chữ ký.
    // Phải await + bắt lỗi ở đây: promise bị từ chối mà không bắt sẽ làm sập cả process Node.
    let data;
    try {
        data = await payos.webhooks.verify(req.body);
    } catch (error) {
        console.warn('Webhook payOS không hợp lệ:', error.message);
        return res.status(400).json({ success: false, message: 'Webhook không hợp lệ' });
    }

    try {
        if (data?.code !== '00') {
            return res.status(400).json({ success: false, message: 'Giao dịch bị lỗi hoặc hủy' });
        }

        const orderCode = data.orderCode;
        const order = await Order.findOne({ orderCode }).populate('user').populate('vendor', 'name');

        if (!order) {
            // Không phải đơn hàng → có thể là giao dịch NẠP VÍ
            const topup = await creditPayosDeposit(req, {
                orderCode,
                paidAmount: data.amount,
                reference: data.reference,
            });
            // Mã không khớp gì (VD dữ liệu thử khi xác nhận Webhook URL trên trang payOS) → vẫn trả 2xx để payOS không gửi lại
            if (topup.reason === 'NOT_FOUND') return res.status(200).json({ success: true, message: 'Không tìm thấy đơn hàng' });
            return res.status(200).json({ success: true, topup: topup.credited ? 'credited' : topup.reason });
        }

        const batchOrders = await getBatchOrders(order);
        await finalizePaidOrders(req, batchOrders, data.reference);

        return res.status(200).json({ success: true });
    } catch (error) {
        console.error("Lỗi xử lý Webhook:", error);
        return res.status(500).json({ success: false, error: error.message });
    }
};



// 🌟 Xử lý Return URL từ Frontend để chặn đứng lỗi Pending 🌟

const verifyPaymentReturn = async (req, res) => {

    try {

        const { cancel, orderCode, vnp_ResponseCode } = req.query;



        const isCancelled = cancel === 'true' || vnp_ResponseCode === '24';

        // ===== NẠP VÍ payOS (orderCode thuộc giao dịch nạp, không phải đơn hàng) =====
        if (orderCode) {
            const deposit = await findPayosDeposit(orderCode);
            if (deposit) {
                const isOwner = getOptionalUserId(req) === String(deposit.userId);
                if (isCancelled) {
                    await cancelPayosDeposit(orderCode);
                    return res.status(400).json({ type: 'deposit', message: 'Bạn đã huỷ nạp tiền. Ví chưa bị trừ hay cộng tiền nào.' });
                }
                let newBalance = null;
                if (deposit.status !== 'SUCCESS') {
                    let paymentInfo;
                    try {
                        paymentInfo = await payos.paymentRequests.get(Number(orderCode));
                    } catch (payosErr) {
                        console.error('❌ Lỗi xác thực nạp ví từ PayOS:', payosErr.message);
                        return res.status(502).json({ type: 'deposit', message: 'Chưa xác thực được với payOS. Nếu bạn đã chuyển khoản, tiền sẽ tự vào ví trong ít phút.' });
                    }
                    if (paymentInfo?.status !== 'PAID') {
                        return res.status(400).json({ type: 'deposit', message: 'payOS chưa ghi nhận thanh toán. Nếu bạn đã chuyển khoản, tiền sẽ tự vào ví trong ít phút.' });
                    }
                    const result = await creditPayosDeposit(req, {
                        orderCode,
                        paidAmount: paymentInfo.amountPaid ?? paymentInfo.amount,
                        reference: paymentInfo.transactions?.[0]?.reference || 'PAYOS_RETURN',
                    });
                    if (result.reason === 'AMOUNT_MISMATCH') {
                        return res.status(409).json({ type: 'deposit', message: 'Số tiền thanh toán không khớp, vui lòng liên hệ admin.' });
                    }
                    newBalance = result.newBalance ?? null;
                }
                if (newBalance == null && isOwner) newBalance = (await User.findById(deposit.userId).select('walletBalance'))?.walletBalance ?? null;
                return res.status(200).json({
                    type: 'deposit',
                    message: `Nạp ${Number(deposit.amount).toLocaleString('vi-VN')}đ thành công! Tiền đã vào ví SlotHub.`,
                    amount: deposit.amount,
                    newBalance: isOwner ? newBalance : undefined,
                });
            }
        }



        if (isCancelled) {

            if (orderCode) {

                const primaryOrder = await Order.findOne({ orderCode: Number(orderCode) });

                if (primaryOrder) {
                    await cancelUnpaid(primaryOrder.checkoutBatchId
                        ? { checkoutBatchId: primaryOrder.checkoutBatchId }
                        : { _id: primaryOrder._id });
                }
            }

            return res.status(400).json({ message: "Giao dịch đã bị hủy bởi người dùng." });

        }



        if (orderCode) {
            const orderCodeNum = Number(orderCode);
            const primaryOrder = await Order.findOne({ orderCode: orderCodeNum }).populate('user').populate('vendor', 'name');

            if (primaryOrder && primaryOrder.paymentStatus !== 'Paid') {
                if (primaryOrder.paymentMethod === 'payos') {
                    try {
                        const paymentInfo = await payos.paymentRequests.get(orderCodeNum);
                        if (paymentInfo && paymentInfo.status === 'PAID') {
                            const batchOrders = await getBatchOrders(primaryOrder);
                            await finalizePaidOrders(req, batchOrders, paymentInfo.transactions?.[0]?.reference || 'PAYOS_RETURN');
                        } else {
                            console.log(`⚠️ Đơn hàng ${orderCodeNum} chưa được thanh toán thành công trên PayOS. Trạng thái: ${paymentInfo?.status}`);
                            return res.status(400).json({ message: "Đơn hàng chưa được thanh toán thành công trên PayOS." });
                        }
                    } catch (payosErr) {
                        console.error("❌ Lỗi khi xác thực thanh toán từ PayOS:", payosErr.message);
                        return res.status(500).json({ message: "Không thể xác thực trạng thái thanh toán từ PayOS." });
                    }
                }
            }
        }

        return res.status(200).json({ message: "Giao dịch thành công!" });



    } catch (error) {

        console.error("❌ LỖI CODE TRONG HÀM VERIFY RETURN:", error);

        res.status(500).json({ message: 'Lỗi xác minh thanh toán', error: error.message });

    }

};



const expireUnpaidOrders = () => expireUnpaid(code => payos.paymentRequests.get(code));

module.exports = { expireUnpaidOrders, createPaymentLink, createDepositLink, payosWebhook, verifyPaymentReturn };
