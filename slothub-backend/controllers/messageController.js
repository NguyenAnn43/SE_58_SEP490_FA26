const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Vendor = require('../models/Vendor');
const User = require('../models/User');
const Order = require('../models/Order');
const { Types } = require('mongoose');
const { notifyAdmin } = require('../utils/adminNotify');

const isVendorRole = (role) => ['vendor', 'vendor_owner'].includes(role);
const uid = (u) => String(u?._id || u?.id || u);

const getAdminUser = async () => User.findOne({ role: 'admin' });

// ===================== HỖ TRỢ CỦA ADMIN TRONG CHAT KHÁCH ↔ QUẦY =====================
// Mặc định admin KHÔNG đọc được tin nhắn giữa sinh viên và quầy.
// Chủ quầy có thể "nhờ admin hỗ trợ" một cuộc trò chuyện (cho phép admin xem lịch sử),
// admin tham gia để nhắn cùng, và chủ quầy / admin kết thúc để thu hồi quyền xem.

/** Trạng thái hỗ trợ hiện tại của hội thoại (bản ghi cũ chưa có field → NONE) */
const supportStatus = (conv) => conv?.adminSupport?.status || 'NONE';

/** Admin được XEM hội thoại khách ↔ quầy khi chủ quầy đã nhờ (đang chờ hoặc đang hỗ trợ) */
const adminCanViewSupport = (conv) =>
    conv.type === 'STUDENT_VENDOR' && ['REQUESTED', 'ACTIVE'].includes(supportStatus(conv));

/** Admin được NHẮN vào hội thoại khách ↔ quầy chỉ khi đã bấm tham gia hỗ trợ */
const adminCanWriteSupport = (conv) =>
    conv.type === 'STUDENT_VENDOR' && supportStatus(conv) === 'ACTIVE';

/** Tất cả tài khoản admin (để báo realtime có yêu cầu hỗ trợ mới) */
const getAdminIds = async () => (await User.find({ role: 'admin' }).select('_id').lean()).map((a) => String(a._id));

/** Sinh viên chỉ chat được với quầy đã từng đặt đơn (kể cả đơn đã huỷ / bị từ chối — để còn khiếu nại) */
const hasOrderedFromVendor = async (studentId, vendorId) =>
    !!(await Order.exists({ user: studentId, vendor: vendorId }));

/**
 * Kiểm tra quyền với hội thoại.
 * @param {object} user người đang thao tác
 * @param {object} conversation hội thoại
 * @param {{ write?: boolean }} opts write = true khi gửi tin (admin cần quyền nhắn, không chỉ xem)
 */
const canAccessConversation = async (user, conversation, { write = false } = {}) => {
    const userId = uid(user);
    if (user.role === 'admin') {
        if (conversation.type === 'VENDOR_ADMIN') return true;
        // Hội thoại khách ↔ quầy: chỉ khi chủ quầy nhờ hỗ trợ
        return write ? adminCanWriteSupport(conversation) : adminCanViewSupport(conversation);
    }
    if (user.role === 'student') {
        return conversation.type === 'STUDENT_VENDOR' && uid(conversation.student) === userId;
    }
    if (isVendorRole(user.role)) {
        if (uid(conversation.vendorOwner) !== userId) return false;
        return true;
    }
    return false;
};

const formatConversation = (conv, viewer) => {
    const viewerId = uid(viewer);
    let title = 'Hội thoại';
    let subtitle = '';
    let avatar = null;

    const support = supportStatus(conv);

    if (conv.type === 'STUDENT_VENDOR') {
        if (viewer.role === 'admin') {
            // Admin chỉ thấy hội thoại này khi quầy nhờ hỗ trợ → ghi rõ hai bên
            title = `${conv.vendor?.name || 'Quầy'} ↔ ${conv.student?.name || 'Khách hàng'}`;
            subtitle = support === 'ACTIVE' ? 'Đang hỗ trợ' : 'Quầy nhờ hỗ trợ — chờ bạn tham gia';
            avatar = conv.student?.avatar;
        } else if (viewer.role === 'student') {
            title = conv.vendor?.name || 'Quầy';
            subtitle = support === 'ACTIVE'
                ? 'Ban quản lý SlotHub đang hỗ trợ cuộc trò chuyện'
                : 'Chat với quầy · báo cáo / khiếu nại';
        } else {
            title = conv.student?.name || 'Khách hàng';
            subtitle = conv.student?.email || '';
            avatar = conv.student?.avatar;
        }
    } else if (conv.type === 'VENDOR_ADMIN') {
        if (viewer.role === 'admin') {
            title = conv.vendor?.name || 'Gian hàng';
            subtitle = conv.vendorOwner?.name || conv.vendorOwner?.email || 'Chủ quầy';
        } else {
            title = 'Ban quản lý SlotHub';
            subtitle = 'Hỗ trợ & báo cáo hệ thống';
        }
    }

    return {
        _id: conv._id,
        type: conv.type,
        title,
        subtitle,
        avatar,
        vendorId: conv.vendor?._id || conv.vendor,
        lastMessage: conv.lastMessage,
        lastMessageAt: conv.lastMessageAt,
        unreadCount: conv.unreadCount || 0,
        // Trạng thái nhờ admin hỗ trợ (giao diện dựng nút "Nhờ admin" / "Tham gia" / "Kết thúc")
        adminSupport: conv.type === 'STUDENT_VENDOR'
            ? {
                status: support,
                reason: conv.adminSupport?.reason || '',
                requestedAt: conv.adminSupport?.requestedAt || null,
                acceptedAt: conv.adminSupport?.acceptedAt || null,
            }
            : null
    };
};

/**
 * Những người cần nhận báo realtime khi hội thoại có tin mới.
 * Với hội thoại khách ↔ quầy, admin chỉ nhận khi đang tham gia hỗ trợ (ACTIVE);
 * sau khi kết thúc hỗ trợ admin không còn nhận tin của cuộc trò chuyện đó nữa.
 */
const conversationRecipients = (conversation) => {
    const ids = [];
    if (conversation.student) ids.push(uid(conversation.student));
    if (conversation.vendorOwner) ids.push(uid(conversation.vendorOwner));
    const adminAllowed = conversation.type === 'VENDOR_ADMIN' || adminCanWriteSupport(conversation);
    if (conversation.admin && adminAllowed) ids.push(uid(conversation.admin));
    return ids;
};

/**
 * Ghi một tin hệ thống vào hội thoại (căn giữa trên giao diện) và báo realtime cho các bên.
 * @param {object} req request Express (lấy socket.io)
 * @param {object} conversation hội thoại (document Mongoose)
 * @param {object} actor người thực hiện thao tác (lưu làm sender)
 * @param {string} text nội dung tin hệ thống
 * @param {string[]} extraRecipients id người nhận thêm (VD toàn bộ admin khi có yêu cầu mới)
 */
const postSystemMessage = async (req, conversation, actor, text, extraRecipients = []) => {
    const message = await Message.create({
        conversation: conversation._id,
        sender: actor._id,
        body: text.slice(0, 2000),
        messageType: 'SYSTEM',
        readBy: [actor._id],
    });
    conversation.lastMessage = text.slice(0, 120);
    conversation.lastMessageAt = new Date();
    await conversation.save();
    await message.populate('sender', 'name email avatar role');

    const io = req?.app?.get('socketio');
    if (io) {
        const payload = { message, conversationId: String(conversation._id) };
        io.to(`conv_${conversation._id}`).emit('new_message', payload);
        [...new Set([...conversationRecipients(conversation), ...extraRecipients])]
            .filter((id) => id !== uid(actor))
            .forEach((id) => io.to(`user_${id}`).emit('conversation_updated', payload));
    }
    return message;
};

// [GET] Danh sách hội thoại
const getMyConversations = async (req, res) => {
    try {
        const user = req.user;
        const userId = uid(user);
        let filter = {};

        if (user.role === 'student') {
            filter = { type: 'STUDENT_VENDOR', student: userId };
        } else if (isVendorRole(user.role)) {
            filter = { vendorOwner: userId };
        } else if (user.role === 'admin') {
            // Kênh hỗ trợ chủ quầy + các hội thoại khách ↔ quầy mà chủ quầy đã nhờ hỗ trợ
            filter = {
                $or: [
                    { type: 'VENDOR_ADMIN' },
                    { type: 'STUDENT_VENDOR', 'adminSupport.status': { $in: ['REQUESTED', 'ACTIVE'] } },
                ],
            };
        } else {
            return res.status(403).json({ message: 'Không có quyền truy cập tin nhắn' });
        }

        const summaryOnly = req.query?.summary === 'unread';
        const query = Conversation.find(filter);
        const conversations = await (summaryOnly
            ? query.select('_id').lean()
            : query.populate('vendor', 'name imageUrl')
                .populate('student', 'name email avatar')
                .populate('vendorOwner', 'name email')
                .sort({ lastMessageAt: -1 }));

        const viewerId = new Types.ObjectId(userId);
        const counts = conversations.length ? await Message.aggregate([
            { $match: { conversation: { $in: conversations.map((c) => c._id) }, sender: { $ne: viewerId }, readBy: { $ne: viewerId } } },
            { $group: { _id: summaryOnly ? null : '$conversation', count: { $sum: 1 } } }
        ]) : [];
        const totalUnread = counts.reduce((sum, row) => sum + row.count, 0);
        if (summaryOnly) return res.status(200).json({ totalUnread });

        const unreadByConversation = new Map(counts.map((row) => [String(row._id), row.count]));
        const result = conversations.map((c) => formatConversation({
            ...c.toObject(), unreadCount: unreadByConversation.get(String(c._id)) || 0
        }, user));
        res.status(200).json({ conversations: result, totalUnread });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi lấy hội thoại', error: error.message });
    }
};

// [GET] Quầy để bắt đầu chat — SV: chỉ quầy đã từng đặt đơn; Admin: mọi quầy đang hoạt động
const getVendorsForChat = async (req, res) => {
    try {
        // Sinh viên chọn quầy để chat; Admin chọn quầy để chủ động nhắn hỗ trợ
        if (!['student', 'admin'].includes(req.user.role)) {
            return res.status(403).json({ message: 'Chỉ khách hàng hoặc admin mới dùng được' });
        }

        const isStudent = req.user.role === 'student';
        const orders = isStudent
            ? await Order.find({ user: req.user._id }).distinct('vendor')
            : [];
        const vendorFilter = { isActive: { $ne: false } };
        if (isStudent) vendorFilter._id = { $in: orders };
        const vendors = await Vendor.find(vendorFilter)
            .select('name imageUrl openTime closeTime')
            .sort({ name: 1 });

        const orderedSet = new Set(orders.map(String));
        const list = vendors.map((v) => ({
            _id: v._id,
            name: v.name,
            imageUrl: v.imageUrl,
            orderedBefore: orderedSet.has(String(v._id))
        }));

        res.status(200).json(list);
    } catch (error) {
        res.status(500).json({ message: 'Lỗi lấy danh sách quầy', error: error.message });
    }
};

// [POST] Tạo hoặc lấy hội thoại
const startConversation = async (req, res) => {
    try {
        const user = req.user;
        const { type, vendorId } = req.body;

        if (type === 'STUDENT_VENDOR') {
            if (user.role !== 'student') {
                return res.status(403).json({ message: 'Chỉ khách hàng chat với quầy' });
            }
            if (!vendorId) return res.status(400).json({ message: 'Thiếu vendorId' });

            const vendor = await Vendor.findById(vendorId);
            if (!vendor?.owner) return res.status(404).json({ message: 'Không tìm thấy quầy' });

            let conv = await Conversation.findOne({
                type: 'STUDENT_VENDOR',
                student: user._id,
                vendor: vendorId
            });
            // Hội thoại đã có (VD tạo từ khiếu nại) thì vẫn mở lại được; tạo mới phải từng đặt đơn ở quầy
            if (!conv && !(await hasOrderedFromVendor(user._id, vendor._id))) {
                return res.status(403).json({ message: 'Bạn chỉ chat được với quầy mình đã từng đặt đơn.' });
            }
            if (!conv) {
                conv = await Conversation.create({
                    type: 'STUDENT_VENDOR',
                    student: user._id,
                    vendor: vendorId,
                    vendorOwner: vendor.owner,
                    lastMessage: '',
                    lastMessageAt: new Date()
                });
            }
            await conv.populate(['vendor', 'student', 'vendorOwner']);
            return res.status(200).json({
                conversation: formatConversation({ ...conv.toObject(), unreadCount: 0 }, user)
            });
        }

        if (type === 'VENDOR_ADMIN') {
            // Chủ quầy mở chat với admin, hoặc Admin chủ động mở chat với 1 quầy (gửi kèm vendorId)
            let vendor;
            let admin;
            if (isVendorRole(user.role)) {
                vendor = await Vendor.findOne({ owner: user._id });
                if (!vendor) return res.status(404).json({ message: 'Bạn chưa có gian hàng' });
                admin = await getAdminUser();
                if (!admin) return res.status(404).json({ message: 'Hệ thống chưa có admin' });
            } else if (user.role === 'admin') {
                if (!vendorId) return res.status(400).json({ message: 'Thiếu vendorId' });
                vendor = await Vendor.findById(vendorId);
                if (!vendor?.owner) return res.status(404).json({ message: 'Không tìm thấy quầy' });
                admin = user;
            } else {
                return res.status(403).json({ message: 'Chỉ chủ quầy và admin dùng kênh này' });
            }

            let conv = await Conversation.findOne({
                type: 'VENDOR_ADMIN',
                vendorOwner: vendor.owner
            });
            if (!conv) {
                conv = await Conversation.create({
                    type: 'VENDOR_ADMIN',
                    vendor: vendor._id,
                    vendorOwner: vendor.owner,
                    admin: admin._id,
                    lastMessage: '',
                    lastMessageAt: new Date()
                });
            }
            await conv.populate(['vendor', 'vendorOwner', 'admin']);
            return res.status(200).json({
                conversation: formatConversation({ ...conv.toObject(), unreadCount: 0 }, user)
            });
        }

        return res.status(400).json({ message: 'Loại hội thoại không hợp lệ' });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(200).json({ message: 'Hội thoại đã tồn tại' });
        }
        res.status(500).json({ message: 'Lỗi tạo hội thoại', error: error.message });
    }
};

// [GET] Tin nhắn trong hội thoại
const getMessages = async (req, res) => {
    try {
        const conversation = await Conversation.findById(req.params.id)
            .populate('vendor', 'name')
            .populate('student', 'name email avatar')
            .populate('vendorOwner', 'name email');

        if (!conversation) return res.status(404).json({ message: 'Không tìm thấy hội thoại' });
        if (!(await canAccessConversation(req.user, conversation))) {
            return res.status(403).json({ message: 'Không có quyền xem hội thoại này' });
        }

        const messages = await Message.find({ conversation: conversation._id })
            .populate('sender', 'name email avatar role')
            .sort({ createdAt: 1 })
            .limit(200);

        res.status(200).json({
            conversation: formatConversation(
                { ...conversation.toObject(), unreadCount: 0 },
                req.user
            ),
            messages
        });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi lấy tin nhắn', error: error.message });
    }
};

// [POST] Gửi tin nhắn
const sendMessage = async (req, res) => {
    try {
        const { body, messageType, reportId } = req.body;
        if (!body?.trim()) return res.status(400).json({ message: 'Nội dung tin nhắn trống' });

        const conversation = await Conversation.findById(req.params.id);
        if (!conversation) return res.status(404).json({ message: 'Không tìm thấy hội thoại' });
        if (!(await canAccessConversation(req.user, conversation, { write: true }))) {
            return res.status(403).json({
                message: req.user.role === 'admin' && adminCanViewSupport(conversation)
                    ? 'Bấm "Tham gia hỗ trợ" trước khi nhắn trong cuộc trò chuyện này.'
                    : 'Không có quyền gửi tin'
            });
        }

        const message = await Message.create({
            conversation: conversation._id,
            sender: req.user._id,
            body: body.trim(),
            // Tin SYSTEM chỉ do server tạo (mời / tham gia / kết thúc hỗ trợ) — client không giả mạo được
            messageType: messageType === 'REPORT' ? 'REPORT' : 'TEXT',
            reportId: reportId || undefined,
            readBy: [req.user._id]
        });

        conversation.lastMessage = body.trim().slice(0, 120);
        conversation.lastMessageAt = new Date();
        await conversation.save();

        await message.populate('sender', 'name email avatar role');

        const io = req.app.get('socketio');
        const payload = { message, conversationId: String(conversation._id) };
        if (io) {
            io.to(`conv_${conversation._id}`).emit('new_message', payload);
            conversationRecipients(conversation)
                .filter((id) => id !== uid(req.user))
                .forEach((id) => io.to(`user_${id}`).emit('conversation_updated', payload));
        }

        res.status(201).json({ message });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi gửi tin nhắn', error: error.message });
    }
};

// [PUT] Đánh dấu đã đọc
const markConversationRead = async (req, res) => {
    try {
        const conversation = await Conversation.findById(req.params.id);
        if (!conversation) return res.status(404).json({ message: 'Không tìm thấy hội thoại' });
        if (!(await canAccessConversation(req.user, conversation))) {
            return res.status(403).json({ message: 'Không có quyền' });
        }

        await Message.updateMany(
            {
                conversation: conversation._id,
                sender: { $ne: req.user._id },
                readBy: { $ne: req.user._id }
            },
            { $addToSet: { readBy: req.user._id } }
        );

        res.status(200).json({ message: 'Đã đọc' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi đánh dấu đọc', error: error.message });
    }
};

/** Gửi tin nhắn hệ thống khi có report (gọi từ reportController) */
const sendReportMessage = async (req, report, order) => {
    try {
        const vendor = await Vendor.findById(report.vendor);
        if (!vendor?.owner) return;

        let conv = await Conversation.findOne({
            type: 'STUDENT_VENDOR',
            student: report.user,
            vendor: report.vendor
        });
        if (!conv) {
            conv = await Conversation.create({
                type: 'STUDENT_VENDOR',
                student: report.user,
                vendor: report.vendor,
                vendorOwner: vendor.owner
            });
        }

        const issueLabels = {
            MISSING_ITEM: 'Thiếu món',
            BAD_QUALITY: 'Chất lượng kém',
            WRONG_ITEM: 'Sai món',
            ATTITUDE: 'Thái độ phục vụ',
            OTHER: 'Khác'
        };
        const ref = String(order?._id || report.order).slice(-6);
        const text = `📋 Khiếu nại đơn #${ref}: ${issueLabels[report.issueType] || report.issueType}. ${report.description}`;

        const message = await Message.create({
            conversation: conv._id,
            sender: report.user,
            body: text,
            messageType: 'REPORT',
            reportId: report._id,
            readBy: [report.user]
        });

        conv.lastMessage = text.slice(0, 120);
        conv.lastMessageAt = new Date();
        await conv.save();
        await message.populate('sender', 'name email avatar role');

        const io = req?.app?.get('socketio');
        if (io) {
            io.to(`conv_${conv._id}`).emit('new_message', { message, conversationId: String(conv._id) });
            io.to(`user_${vendor.owner}`).emit('conversation_updated', { message, conversationId: String(conv._id) });
        }
        return { conversation: conv, message };
    } catch (e) {
        console.error('[sendReportMessage]', e.message);
        return null;
    }
};

// ===================== API: NHỜ ADMIN HỖ TRỢ =====================

/** Lấy hội thoại khách ↔ quầy theo :id kèm thông tin hiển thị; trả null nếu không phải loại này */
const loadStudentVendorConversation = async (id) => {
    const conv = await Conversation.findById(id)
        .populate('vendor', 'name')
        .populate('student', 'name email avatar')
        .populate('vendorOwner', 'name email');
    return conv && conv.type === 'STUDENT_VENDOR' ? conv : null;
};

/** Trả hội thoại (đã format theo người xem) để giao diện cập nhật ngay trạng thái mới */
const respondConversation = (res, conv, user, extra = {}) =>
    res.status(200).json({
        conversation: formatConversation({ ...conv.toObject(), unreadCount: 0 }, user),
        ...extra,
    });

/**
 * [POST] /messages/conversations/:id/admin-support
 * Chủ quầy cho phép admin xem lịch sử chat với khách này và nhờ hỗ trợ.
 * body: { reason } — mô tả vấn đề (bắt buộc, ≤ 500 ký tự)
 */
const requestAdminSupport = async (req, res) => {
    try {
        if (!isVendorRole(req.user.role)) {
            return res.status(403).json({ message: 'Chỉ chủ quầy mới nhờ được admin hỗ trợ' });
        }
        const reason = String(req.body?.reason || '').trim();
        if (!reason) return res.status(400).json({ message: 'Vui lòng ghi rõ vấn đề cần admin hỗ trợ' });
        if (reason.length > 500) return res.status(400).json({ message: 'Lý do tối đa 500 ký tự' });

        const conv = await loadStudentVendorConversation(req.params.id);
        if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện với khách' });
        // Chỉ đúng chủ quầy của cuộc trò chuyện mới được cấp quyền xem cho admin
        if (uid(conv.vendorOwner) !== uid(req.user)) {
            return res.status(403).json({ message: 'Không có quyền với cuộc trò chuyện này' });
        }
        if (['REQUESTED', 'ACTIVE'].includes(supportStatus(conv))) {
            return res.status(409).json({ message: 'Cuộc trò chuyện này đang được nhờ admin hỗ trợ' });
        }

        // Mỗi lần nhờ là một phiên mới: xoá thông tin tham gia / kết thúc của phiên trước
        conv.adminSupport = {
            status: 'REQUESTED',
            reason,
            requestedBy: req.user._id,
            requestedAt: new Date(),
            acceptedBy: null,
            acceptedAt: null,
            closedBy: null,
            closedAt: null,
        };
        await conv.save();

        // Tin hệ thống trong cuộc trò chuyện → khách biết admin sắp xem lịch sử (minh bạch)
        const vendorName = conv.vendor?.name || 'Quầy';
        await postSystemMessage(
            req, conv, req.user,
            `🛟 ${vendorName} đã nhờ Ban quản lý SlotHub hỗ trợ cuộc trò chuyện này. Lý do: ${reason}`,
            await getAdminIds()
        );

        // Chuông thông báo admin — bấm vào sẽ mở tab Tin nhắn
        await notifyAdmin(req, {
            title: 'Quầy nhờ hỗ trợ cuộc trò chuyện',
            message: `${vendorName} nhờ hỗ trợ cuộc trò chuyện với ${conv.student?.name || 'khách hàng'}: ${reason}`,
            type: 'SYSTEM',
            actionLink: 'messages',
        });

        respondConversation(res, conv, req.user, { message: 'Đã gửi yêu cầu hỗ trợ tới admin' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi gửi yêu cầu hỗ trợ', error: error.message });
    }
};

/**
 * [PUT] /messages/conversations/:id/admin-support/accept
 * Admin tham gia hỗ trợ: từ đây admin nhắn được trong cuộc trò chuyện.
 */
const acceptAdminSupport = async (req, res) => {
    try {
        if (req.user.role !== 'admin') return res.status(403).json({ message: 'Chỉ admin mới tham gia hỗ trợ' });

        const conv = await loadStudentVendorConversation(req.params.id);
        if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện với khách' });
        if (supportStatus(conv) !== 'REQUESTED') {
            return res.status(409).json({
                message: supportStatus(conv) === 'ACTIVE'
                    ? 'Cuộc trò chuyện đã có admin hỗ trợ'
                    : 'Quầy chưa nhờ hỗ trợ hoặc yêu cầu đã kết thúc'
            });
        }

        conv.adminSupport.status = 'ACTIVE';
        conv.adminSupport.acceptedBy = req.user._id;
        conv.adminSupport.acceptedAt = new Date();
        // Gắn admin vào hội thoại để nhận báo tin mới realtime (conversationRecipients)
        conv.admin = req.user._id;
        await conv.save();

        await postSystemMessage(req, conv, req.user, '👮 Ban quản lý SlotHub đã tham gia hỗ trợ cuộc trò chuyện.');

        respondConversation(res, conv, req.user, { message: 'Đã tham gia hỗ trợ' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi tham gia hỗ trợ', error: error.message });
    }
};

/**
 * [PUT] /messages/conversations/:id/admin-support/close
 * Chủ quầy (rút lại / đã xong) hoặc admin (đã giải quyết) kết thúc hỗ trợ → admin mất quyền xem.
 */
const closeAdminSupport = async (req, res) => {
    try {
        const conv = await loadStudentVendorConversation(req.params.id);
        if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện với khách' });

        const isOwner = isVendorRole(req.user.role) && uid(conv.vendorOwner) === uid(req.user);
        const isAdmin = req.user.role === 'admin';
        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: 'Không có quyền kết thúc hỗ trợ' });
        }
        if (!['REQUESTED', 'ACTIVE'].includes(supportStatus(conv))) {
            return res.status(409).json({ message: 'Cuộc trò chuyện không có yêu cầu hỗ trợ nào đang mở' });
        }

        // Lưu admin cũ để vẫn báo cho họ biết hỗ trợ đã kết thúc (sau khi CLOSED họ không còn là recipient)
        const previousAdmins = isAdmin ? [] : await getAdminIds();

        conv.adminSupport.status = 'CLOSED';
        conv.adminSupport.closedBy = req.user._id;
        conv.adminSupport.closedAt = new Date();
        await conv.save();

        const who = isAdmin ? 'Ban quản lý SlotHub' : (conv.vendor?.name || 'Quầy');
        await postSystemMessage(
            req, conv, req.user,
            `✅ ${who} đã kết thúc hỗ trợ. Ban quản lý không còn xem được cuộc trò chuyện này.`,
            previousAdmins
        );

        respondConversation(res, conv, req.user, { message: 'Đã kết thúc hỗ trợ' });
    } catch (error) {
        res.status(500).json({ message: 'Lỗi kết thúc hỗ trợ', error: error.message });
    }
};

module.exports = {
    getMyConversations,
    getVendorsForChat,
    startConversation,
    getMessages,
    sendMessage,
    markConversationRead,
    sendReportMessage,
    requestAdminSupport,
    acceptAdminSupport,
    closeAdminSupport
};
