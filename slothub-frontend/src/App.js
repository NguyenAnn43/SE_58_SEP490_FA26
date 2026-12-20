import React, { lazy, Suspense, useContext } from 'react';
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, AuthContext } from './context/AuthContext';
import { LocaleProvider } from './context/LocaleContext';
import { AppAlertProvider } from './context/AppAlertProvider';
import { GoogleOAuthProvider } from '@react-oauth/google'; 
import './App.css'; 
import './index.css'; 

// ================= IMPORT CÁC TRANG (PAGES) =================
// Dành cho Khách hàng
import Home from './pages/Home';
import StudentOrderNotifier from './components/StudentOrderNotifier';
import RequestActivity from './components/RequestActivity';
import { loadCheckoutPage, loadOrdersPage } from './utils/orderPages';
import { StudentNotificationsProvider } from './context/StudentNotificationsContext';

// Dành cho Admin & Vendor
import AdminRoute from './components/AdminRoute';

const Orders = lazy(loadOrdersPage);
const Checkout = lazy(loadCheckoutPage);
const Login = lazy(() => import('./pages/Login'));
const FoodDetail = lazy(() => import('./pages/FoodDetail'));
const PaymentResult = lazy(() => import('./pages/PaymentResult'));
const Profile = lazy(() => import('./pages/Profile'));
const StudentMessages = lazy(() => import('./pages/StudentMessages'));
const StudentNotifications = lazy(() => import('./pages/StudentNotifications'));
const Forum = lazy(() => import('./pages/Forum'));
const Favorites = lazy(() => import('./pages/Favorites'));
const MealPlans = lazy(() => import('./pages/MealPlans'));
const AdminPage = lazy(() => import('./pages/admin/AdminPage'));
const VendorPage = lazy(() => import('./pages/vendor/VendorPage'));
const ChatWidget = lazy(() => import('./components/ChatWidget'));

const PageLoading = () => (
  <div role="status" aria-label="Đang mở trang…" className="flex h-screen w-full items-center justify-center bg-[#F9FAFB]">
    <div className="w-12 h-12 border-4 border-[#F27124] border-t-transparent rounded-full animate-spin" />
  </div>
);

// ========================================================
// 🌟 ĐIỀU HƯỚNG TỐI ƯU: Chia luồng ngay từ cửa theo Role
// ========================================================
const InitialRoute = () => {
  const { user, loading } = useContext(AuthContext);
  const token = localStorage.getItem('token');

  // Nếu Context đang tải thông tin User, hiện màn hình chờ mượt mà
  if (loading) {
     return <PageLoading />;
  }

  // Chưa đăng nhập → vẫn xem được thực đơn (chế độ khách).
  // Bấm "Thêm" / "Đặt món" sẽ báo "Vui lòng đăng nhập để đặt món!" rồi chuyển sang trang Đăng nhập.
  if (!token || !user) {
    return <Home />;
  }

  // Đã đăng nhập -> Phân luồng về đúng "nhà" của từng người
  if (user.role === 'admin') {
     return <Navigate to="/admin" replace />;
  }
  if (user.role === 'vendor' || user.role === 'vendor_owner') {
     return <Navigate to="/vendor" replace />;
  }

  // Mặc định là Khách hàng thì cho vào Trang chủ đặt cơm
  return <Home />;
};

// ========================================================
// 🌟 BẬT/TẮT AI CHATBOT THÔNG MINH
// ========================================================
const ConditionalChatWidget = () => {
  const { user } = useContext(AuthContext);
  
  // Chỉ khách hàng mới được chat với AI
  if (user && user.role === 'student') {
    return (
      <>
        <Suspense fallback={null}><ChatWidget key={user._id || user.id} /></Suspense>
        {/* Thông báo đơn hàng (bị từ chối, hoàn tiền, quầy duyệt...) ở mọi trang */}
        <StudentOrderNotifier key={user._id || user.id} />
      </>
    );
  }
  
  // Admin, Vendor không bị vướng tầm nhìn
  return null;
};

function App() {
  // Tự động xử lý và làm sạch URL khi PayOS/VNPay redirect chứa query parameters trước dấu hash (#)
  const search = window.location.search;
  if (search && (search.includes('orderCode') || search.includes('vnp_'))) {
    window.history.replaceState({}, document.title, window.location.pathname);
    window.location.hash = `#/payment-result${search}`;
  }

  return (
    <GoogleOAuthProvider clientId={process.env.REACT_APP_GOOGLE_CLIENT_ID || "583792662650-dvoaqprusu2f1ueef2rdl8bsb46i5j76.apps.googleusercontent.com"}>
      <AuthProvider>
        <LocaleProvider>
        {/* Hộp thông báo dùng chung cho appAlert()/appConfirm() — thiếu provider này thì mọi thông báo bị nuốt mất */}
        <AppAlertProvider>
        <StudentNotificationsProvider>
        <Router>
          <div className="App font-sans bg-[#F9FAFB] min-h-screen relative">
            <Suspense fallback={<PageLoading />}>
            <Routes>
              {/* Trang chủ - Chứa bộ lọc điều hướng thông minh */}
              <Route path="/" element={<InitialRoute />} />
              
              {/* CÁC ROUTE CHUNG & kHÁCH HÀNG */}
              <Route path="/login" element={<Login />} />
              <Route path="/checkout" element={<Checkout />} />
              <Route path="/orders" element={<Orders />} />
              <Route path="/product/:id" element={<FoodDetail />} />
              <Route path="/payment-result" element={<PaymentResult />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/messages" element={<StudentMessages />} />
              <Route path="/notifications" element={<StudentNotifications />} />
              <Route path="/forum" element={<Forum />} />
              <Route path="/favorites" element={<Favorites />} />
              <Route path="/meal-plans" element={<MealPlans />} />
              
              {/* 🌟 ROUTE DÀNH CHO NGƯỜI BÁN (VENDOR) */}
              <Route path="/vendor/*" element={<VendorPage />} />
              
              {/* 🌟 ROUTE BẢO MẬT DÀNH RIÊNG CHO ADMIN */}
              <Route 
                path="/admin/*" 
                element={
                  <AdminRoute>
                    <AdminPage />
                  </AdminRoute>
                } 
              />

              {/* Bắt lỗi 404: Gõ link bậy bạ tự động đá về trang chủ để phân luồng lại */}
              <Route path="*" element={<Navigate to="/" />} />
            </Routes>
            </Suspense>
            
            {/* Widget AI nằm lơ lửng góc dưới (Đã set điều kiện chỉ hiện cho Khách hàng) */}
            <ConditionalChatWidget />
            <RequestActivity />
            
          </div>
        </Router>
        </StudentNotificationsProvider>
        </AppAlertProvider>
        </LocaleProvider>
      </AuthProvider>
    </GoogleOAuthProvider>
  );
}

export default App;
