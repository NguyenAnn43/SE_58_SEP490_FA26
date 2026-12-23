// Server (Render) mặc định chạy giờ UTC — cố định giờ Việt Nam cho mọi phép tính / hiển thị giờ theo máy chủ
process.env.TZ = process.env.TZ || 'Asia/Ho_Chi_Minh';

const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const connectDB = require('./config/db'); 
const http = require('http'); 
const { Server } = require('socket.io');

dotenv.config();

const app = express();
const server = http.createServer(app);

// ==========================================
// 1. CẤU HÌNH SOCKET.IO
// ==========================================
const io = new Server(server, {
    cors: {
        origin: "*", 
        methods: ["GET", "POST", "PUT", "DELETE"]
    }
});

app.set('socketio', io); 

io.on('connection', (socket) => {
    console.log(`🔌 [Socket.io] Connected: ${socket.id}`);

    socket.on('join_user', (userId) => {
        if (userId) socket.join(`user_${userId}`);
    });

    socket.on('join_conversation', (conversationId) => {
        if (conversationId) socket.join(`conv_${conversationId}`);
    });

    socket.on('disconnect', () => {
        console.log(`❌ [Socket.io] Disconnected: ${socket.id}`);
    });
});

// ==========================================
// 2. MIDDLEWARE & DB
// ==========================================
app.use(cors({ maxAge: 600 }));
app.use(express.json()); 

connectDB();

// Tự động mở lại quầy khi hết thời gian tạm tắt (kiểm tra mỗi phút)
const { startVendorAutoResume } = require('./utils/vendorAutoResume');
startVendorAutoResume();

// Định mức món mỗi ngày: nạp lại số lượng đầu ngày (giờ VN) + báo chủ quầy khi món sắp hết / hết
const { startDailyRestock, setStockIo } = require('./utils/menuStock');
setStockIo(io);
startDailyRestock();

// Hết ngày nhận món: đơn Sẵn sàng không đến lấy → huỷ (không hoàn); đơn Đang làm quầy quên → hoàn 100% + voucher
const { startOrderDayEnd } = require('./utils/orderDayEnd');
startOrderDayEnd(io);

// Gói ăn tuần / tháng: mỗi phút tạo đơn ngày ăn, nhắc bữa chưa xếp ngày, đóng gói hết hạn
const { startMealPlanJobs } = require('./utils/mealPlanJobs');
startMealPlanJobs(app);

// ==========================================
// 3. ROUTES DECLARATION
// ==========================================
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes'); 
const uploadRoutes = require('./routes/uploadRoutes'); 
const dashboardRoutes = require('./routes/dashboardRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const chatRoutes = require('./routes/chatRoutes');

const vendorRoutes = require('./routes/vendorRoutes'); 
const menuItemRoutes = require('./routes/menuItemRoutes');
const orderRoutes = require('./routes/orderRoutes');

const notificationRoutes = require('./routes/notificationRoutes');
const timeSlotRoutes = require('./routes/timeSlotRoutes');
const transactionRoutes = require('./routes/transactionRoutes');
const reportRoutes = require('./routes/reportRoutes');
// 🌟 Route Refund mới
const refundRoutes = require('./routes/refundRoutes');
const cartRoutes = require('./routes/cartRoutes');
const adminRoutes = require('./routes/adminRoutes');
const messageRoutes = require('./routes/messageRoutes');
const ttsRoutes = require('./routes/ttsRoutes');
const forumRoutes = require('./routes/forumRoutes');
// --- MOUNT ROUTES ---
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/upload', uploadRoutes);
// (Đã bỏ /api/reviews — đánh giá quầy; chỉ còn đánh giá món: /api/menuitems/:id/reviews)
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/chat', chatRoutes);

app.use('/api/vendor', vendorRoutes);


app.use('/api/menuitems', menuItemRoutes); 

app.use('/api/orders', orderRoutes);

app.use('/api/notifications', notificationRoutes);
app.use('/api/timeslots', timeSlotRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/reports', reportRoutes);
// 🌟 Gắn Route Refund
app.use('/api/refunds', refundRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/tts', ttsRoutes);
app.use('/api/forum', forumRoutes);
app.use('/api/favorites', require('./routes/favoriteRoutes'));
app.use('/api/meal-plans', require('./routes/mealPlanRoutes'));
app.use('/api/voice', require('./routes/voiceRoutes'));
app.use('/api/image-search', require('./routes/imageSearchRoutes'));

// ==========================================
// 4. CHẠY SERVER
// ==========================================
const PORT = process.env.PORT || 5000;

// Lưới an toàn: một promise bị từ chối mà quên bắt không được làm sập cả server (Node 15+ mặc định thoát process)
process.on('unhandledRejection', (reason) => {
    console.error('⚠️ Unhandled promise rejection:', reason);
});

const { expireUnpaidOrders } = require('./controllers/paymentController');
server.listen(PORT, () => {
    const sweep = async () => {
        try { await expireUnpaidOrders(); }
        catch (err) { console.error('Stock expiry:', err); }
        finally { setTimeout(sweep, 60000).unref(); }
    };
    setTimeout(sweep, 60000).unref();
    console.log(`🚀 Server SlotHub running on port ${PORT}`);
    console.log(`📡 Real-time engine (Socket.io) is active!`);
});
