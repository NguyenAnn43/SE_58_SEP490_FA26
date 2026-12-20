import React, { useState, useContext, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { PortalThemeProvider, usePortalTheme } from '../../context/PortalThemeContext';
import api, { getShared } from '../../api/axios';
import {
  LayoutDashboard, Users, Store, ArrowLeftRight,
  Settings, LogOut, Bell, ExternalLink, Zap, MessageSquare, MessagesSquare, Menu, X
} from 'lucide-react';

import AdminDashboard from './subpages/AdminDashboard';
import AdminTransactions from './subpages/AdminTransactions';
import AdminUsers from './subpages/AdminUsers';
import AdminSettings from './subpages/AdminSettings';
import AdminVendors from './subpages/AdminVendors';
import AdminNotifications from './subpages/AdminNotifications';
import AdminForum from './subpages/AdminForum';
import MessagingCenter from '../../components/messaging/MessagingCenter';
import BrandLogo from '../../components/BrandLogo';
import PortalThemeToggle from '../../components/PortalThemeToggle';
import { startVisiblePolling } from '../../utils/visiblePolling';

const AdminPageContent = () => {
  const { user, logout } = useContext(AuthContext);
  const { theme, isDark } = usePortalTheme();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [msgUnread, setMsgUnread] = useState(0);
  const [forumPending, setForumPending] = useState(0);
  const [time, setTime] = useState(new Date());
  const userId = user?._id || user?.id;
  const isAdmin = user?.role === 'admin';
  const notificationsTab = ['notifications', 'dashboard'].includes(activeTab) ? activeTab : null;
  const isForumTab = activeTab === 'forum';
  const isMessagesTab = activeTab === 'messages';

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isAdmin || !userId) return undefined;
    const fetchUnreadCount = async () => {
      try {
        const res = await getShared(notificationsTab === 'notifications' ? '/admin/notifications' : '/admin/notifications?summary=unread');
        setUnreadCount(res.data.unreadCount);
      } catch (error) {
        console.error('Lỗi check thông báo:', error);
      }
    };
    return startVisiblePolling(fetchUnreadCount);
  }, [userId, isAdmin, notificationsTab]);

  useEffect(() => {
    if (!isAdmin || !userId) return undefined;
    const fetchForumPending = async () => {
      try {
        const res = await api.get('/forum/admin/posts', { params: { status: 'pending', limit: 1 } });
        setForumPending(res.data.pendingCount || 0);
      } catch (e) {
        console.error(e);
      }
    };
    return startVisiblePolling(fetchForumPending);
  }, [userId, isAdmin, isForumTab]);

  useEffect(() => {
    if (!isAdmin || !userId || isMessagesTab) return undefined;
    const fetchMsgUnread = async () => {
      try {
        const res = await getShared('/messages/conversations?summary=unread');
        setMsgUnread(res.data.totalUnread || 0);
      } catch (e) {
        console.error(e);
      }
    };
    return startVisiblePolling(fetchMsgUnread);
  }, [userId, isAdmin, isMessagesTab]);

  const menuItems = [
    { id: 'dashboard', label: 'Tổng quan hệ thống', icon: <LayoutDashboard size={20} /> },
    { id: 'transactions', label: 'Duyệt lệnh Nạp/Rút', icon: <ArrowLeftRight size={20} /> },
    { id: 'users', label: 'Quản lý Tài khoản', icon: <Users size={20} /> },
    { id: 'vendors', label: 'Quản lý Gian hàng', icon: <Store size={20} /> },
    { id: 'forum', label: 'Kiểm duyệt Diễn đàn', icon: <MessagesSquare size={20} /> },
    { id: 'messages', label: 'Tin nhắn quầy', icon: <MessageSquare size={20} /> },
    { id: 'notifications', label: 'Thông báo hệ thống', icon: <Bell size={20} /> },
    { id: 'settings', label: 'Cấu hình hệ thống', icon: <Settings size={20} /> },
  ];

  return (
    <div
      className="portal-app flex h-screen font-sans overflow-hidden selection:bg-[#F27124] selection:text-white"
      data-portal-theme={theme}
    >
      {/* Backdrop overlay for mobile */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-40 lg:hidden backdrop-blur-sm transition-opacity duration-300"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      <aside
        className={`portal-sidebar w-72 border-r flex flex-col shrink-0 z-50 shadow-2xl fixed inset-y-0 left-0 lg:static transform ${
          isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } lg:translate-x-0 transition-transform duration-300 ease-in-out`}
      >
        <div className="absolute top-0 left-0 w-full h-40 bg-gradient-to-b from-[#F27124]/10 to-transparent pointer-events-none" />

        <div className="p-7 border-b border-[var(--portal-border-soft)] relative z-10 flex items-center justify-between">
          <div>
            <BrandLogo size="md" variant={isDark ? 'dark' : 'light'} showTagline={false} />
            <p className="text-[#F27124] text-[10px] font-black tracking-widest uppercase mt-2 flex items-center gap-1">
              <Zap size={10} className="fill-[#F27124]" /> Admin Portal
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsSidebarOpen(false)}
            className="lg:hidden p-1.5 rounded-lg border portal-icon-btn hover:text-red-500 transition-all"
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 py-6 space-y-1.5 overflow-y-auto custom-scrollbar relative z-10 px-3">
          {menuItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setIsSidebarOpen(false);
                }}
                className={`portal-menu-btn w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold transition-all duration-300 relative group overflow-hidden border-l-4 ${
                  isActive ? 'portal-menu-btn-active' : ''
                }`}
              >
                <div className="flex items-center gap-3 relative z-10">
                  <span className={`transition-transform duration-300 ${isActive ? 'scale-110 text-[#F27124]' : ''}`}>
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </div>
                {item.id === 'notifications' && unreadCount > 0 && (
                  <span className="relative z-10 bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full shadow-lg animate-pulse">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
                {item.id === 'forum' && forumPending > 0 && (
                  <span className="relative z-10 bg-amber-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full">
                    {forumPending > 99 ? '99+' : forumPending}
                  </span>
                )}
                {item.id === 'messages' && msgUnread > 0 && (
                  <span className="relative z-10 bg-blue-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full">
                    {msgUnread > 99 ? '99+' : msgUnread}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="p-5 border-t border-[var(--portal-border-soft)] relative z-10">
          <div className="flex items-center gap-3 mb-4 px-2">
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center border font-black shadow-sm"
              style={{ backgroundColor: 'var(--portal-surface)', borderColor: 'var(--portal-border)', color: 'var(--portal-muted)' }}
            >
              {user?.name?.charAt(0).toUpperCase() || 'A'}
            </div>
            <div className="flex-1 overflow-hidden">
              <p className="text-sm font-bold truncate" style={{ color: 'var(--portal-text)' }}>
                {user?.name || 'Administrator'}
              </p>
              <p className="text-[10px] text-green-500 font-bold uppercase tracking-wider flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                Online
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              logout();
              setIsSidebarOpen(false);
              navigate('/login');
            }}
            className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white rounded-xl font-black transition-all active:scale-95 border border-red-500/20 hover:shadow-lg hover:shadow-red-500/20"
          >
            <LogOut size={18} strokeWidth={2.5} /> THOÁT HỆ THỐNG
          </button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col overflow-hidden relative">
        <header className="portal-header px-4 sm:px-8 py-4 sm:py-5 flex items-center justify-between border-b shrink-0 z-20 sticky top-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden p-2 rounded-xl border portal-icon-btn hover:text-[#F27124] transition-all"
              aria-label="Open sidebar"
            >
              <Menu size={20} />
            </button>
            <div>
              <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2" style={{ color: 'var(--portal-text)' }}>
                <span className="shrink-0">{menuItems.find((m) => m.id === activeTab)?.icon}</span>
                <span className="truncate">{menuItems.find((m) => m.id === activeTab)?.label}</span>
              </h2>
              <p className="text-xs portal-muted font-medium mt-1 hidden md:block">
                {time.toLocaleDateString('vi-VN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} •{' '}
                {time.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <PortalThemeToggle />
            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className={`w-10 h-10 rounded-full border flex items-center justify-center transition-all relative ${activeTab === 'notifications' ? 'portal-icon-btn-active' : 'portal-icon-btn'
                }`}
            >
              <Bell size={18} />
              {unreadCount > 0 && (
                <span
                  className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 border-2 rounded-full flex items-center justify-center text-[8px] font-black text-white shadow-sm"
                  style={{ borderColor: 'var(--portal-badge-border)' }}
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="portal-external-btn flex items-center gap-2 text-sm font-black px-5 py-2.5 rounded-full transition-all duration-300 shadow-sm hover:shadow-lg hover:scale-105 border"
            >
              VỀ TRANG BÁN HÀNG <ExternalLink size={16} />
            </button>
          </div>
        </header>

        <div className="portal-main-scroll flex-1 overflow-y-auto p-4 sm:p-8 custom-scrollbar">
          <div key={activeTab} className="animate-in fade-in slide-in-from-bottom-4 duration-500 fill-mode-both h-full">
            {activeTab === 'dashboard' && <AdminDashboard onNavigateTab={setActiveTab} />}
            {activeTab === 'transactions' && <AdminTransactions />}
            {activeTab === 'users' && <AdminUsers />}
            {activeTab === 'settings' && <AdminSettings />}
            {activeTab === 'vendors' && <AdminVendors />}
            {activeTab === 'forum' && <AdminForum />}
            {activeTab === 'messages' && <MessagingCenter mode="admin" theme={theme} onUnreadChange={setMsgUnread} />}
            {activeTab === 'notifications' && <AdminNotifications onNavigateTab={setActiveTab} />}
          </div>
        </div>
      </main>

      <style
        dangerouslySetInnerHTML={{
          __html: `
        .custom-scrollbar::-webkit-scrollbar { width: 6px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
      `,
        }}
      />
    </div>
  );
};

const AdminPage = () => (
  <PortalThemeProvider>
    <AdminPageContent />
  </PortalThemeProvider>
);

export default AdminPage;
