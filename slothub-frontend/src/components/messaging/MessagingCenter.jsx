import React, { useState, useEffect, useRef, useContext, useCallback } from 'react';
import api from '../../api/axios';
import { AuthContext } from '../../context/AuthContext';
import { connectUserSocket, joinConversation } from '../../utils/socket';
import { appConfirm } from '../../utils/appAlert';
import {
  MessageSquare, Send, Loader2, Store, Shield, Plus, ChevronLeft, User, LifeBuoy, UserCheck, XCircle
} from 'lucide-react';

const timeShort = (d) => {
  if (!d) return '';
  const date = new Date(d);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
};

/**
 * Nhãn + màu cho trạng thái "nhờ admin hỗ trợ" của cuộc trò chuyện khách ↔ quầy.
 * NONE / CLOSED không hiển thị nhãn (cuộc trò chuyện bình thường).
 */
const SUPPORT_BADGE = {
  REQUESTED: { label: 'Chờ admin', className: 'bg-amber-500/15 text-amber-500 border-amber-500/30' },
  ACTIVE: { label: 'Admin hỗ trợ', className: 'bg-purple-500/15 text-purple-400 border-purple-500/30' },
};

/** Trạng thái hỗ trợ của hội thoại (NONE nếu không phải chat khách ↔ quầy) */
const supportStatusOf = (conv) => conv?.adminSupport?.status || 'NONE';

/** Nhãn nhỏ hiển thị trạng thái hỗ trợ (dùng ở danh sách và tiêu đề khung chat) */
const SupportBadge = ({ status }) => {
  const meta = SUPPORT_BADGE[status];
  if (!meta) return null;
  return (
    <span className={`shrink-0 text-[9px] font-black uppercase px-1.5 py-0.5 rounded-md border ${meta.className}`}>
      {meta.label}
    </span>
  );
};

/**
 * @param {'student'|'vendor'|'admin'} mode
 * @param {'light'|'dark'} theme
 * @param {boolean} compact — giao diện nhỏ gọn (khách hàng), không chiếm full màn hình
 */
const MessagingCenter = ({ mode = 'student', theme = 'light', initialConversationId = null, compact = false }) => {
  const { user } = useContext(AuthContext);
  const [conversations, setConversations] = useState([]);
  const [activeId, selectId] = useState(null);
  const [activeMeta, setActiveMeta] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [vendors, setVendors] = useState([]);
  const [showNewChat, setShowNewChat] = useState(false);
  const [totalUnread, setTotalUnread] = useState(0);
  // Form "Nhờ admin hỗ trợ" của chủ quầy (nhập lý do ngay trong khung chat)
  const [showSupportForm, setShowSupportForm] = useState(false);
  const [supportReason, setSupportReason] = useState('');
  const [supportBusy, setSupportBusy] = useState(false);
  const bottomRef = useRef(null);
  const activeIdRef = useRef(activeId);
  const historyRequest = useRef(0);
  const listRequest = useRef(0);
  const setActiveId = useCallback((id) => {
    if (id === activeIdRef.current) return;
    activeIdRef.current = id;
    historyRequest.current += 1;
    selectId(id);
    setMessages([]);
    setActiveMeta(null);
    setInput('');
    setShowSupportForm(false);
    setSupportReason('');
  }, []);
  const userIdRef = useRef(null);

  userIdRef.current = user?._id || user?.id || null;

  const isDark = theme === 'dark';
  const panel = isDark ? 'portal-card border border-[var(--portal-border)]' : 'bg-white border-gray-200';
  const textMain = isDark ? 'text-[var(--portal-text)]' : 'text-gray-900';
  const textMuted = isDark ? 'portal-muted' : 'portal-muted';
  const hoverRow = isDark ? 'hover:bg-[var(--portal-surface)]/60' : 'hover:bg-orange-50';
  const activeRow = isDark ? 'bg-[#F27124]/15 border-[#F27124]/40' : 'bg-orange-50 border-orange-200';

  const loadConversations = useCallback(async () => {
    const request = ++listRequest.current;
    try {
      const res = await api.get('/messages/conversations');
      if (request !== listRequest.current) return;
      setConversations(res.data.conversations || []);
      setTotalUnread(res.data.totalUnread || 0);
    } catch (e) {
      console.error(e);
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, []);

  const loadMessages = useCallback(async (convId) => {
    if (activeIdRef.current !== convId) return;
    const request = ++historyRequest.current;
    try {
      const res = await api.get(`/messages/conversations/${convId}/messages`);
      if (request !== historyRequest.current) return;
      const history = res.data.messages || [];
      const ids = new Set(history.map(m => m._id));
      // Keep live messages received while the history request was in flight.
      setMessages(prev => [...history, ...prev.filter(m => !ids.has(m._id) &&
        (!history.length || m.createdAt >= history[history.length - 1].createdAt))]);
      setActiveMeta(res.data.conversation);
      await api.put(`/messages/conversations/${convId}/read`);
      loadConversations();
    } catch (e) {
      // Admin mất quyền xem (quầy đã kết thúc hỗ trợ) → đóng khung chat, tải lại danh sách
      if (request !== historyRequest.current) return;
      if (e.response?.status === 403) {
        setActiveId(null);
        setActiveMeta(null);
        setMessages([]);
        loadConversations();
        return;
      }
      console.error(e);
    }
  }, [loadConversations, setActiveId]);

  useEffect(() => {
    if (initialConversationId) {
      setActiveId(initialConversationId);
    }
  }, [initialConversationId, setActiveId]);

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    const uid = user?._id || user?.id;
    if (!uid) return;

    const s = connectUserSocket(uid);

    const onUpdate = () => loadConversations();

    const onNewMsg = (payload) => {
      const convId = String(payload?.conversationId || '');
      const msg = payload?.message;
      if (!msg) return;

      const msgId = String(msg._id || '');
      const senderId = String(msg.sender?._id || msg.sender || '');
      const isMine = senderId && senderId === String(userIdRef.current);

      if (convId === String(activeIdRef.current)) {
        // Tin của chính mình đã được thêm từ API response — bỏ qua socket trùng
        if (isMine) return;

        setMessages((prev) => {
          if (msgId && prev.some((m) => String(m._id) === msgId)) return prev;
          return [...prev, msg];
        });
        api.put(`/messages/conversations/${convId}/read`).then(loadConversations).catch(() => {});
        // Tin hệ thống = trạng thái hỗ trợ vừa đổi (mời / tham gia / kết thúc) → tải lại để cập nhật nút
        if (msg.messageType === 'SYSTEM') loadMessagesRef.current?.(convId);
      } else {
        loadConversations();
      }
    };

    // Kết nối lại (Render ngủ dậy / deploy lại / mạng chập chờn) → tải lại để bù tin nhắn bị lỡ
    const onReconnect = () => {
      loadConversations();
      if (activeIdRef.current) loadMessagesRef.current?.(activeIdRef.current);
    };

    s.on('conversation_updated', onUpdate);
    s.on('new_message', onNewMsg);
    s.io.on('reconnect', onReconnect);

    return () => {
      s.off('conversation_updated', onUpdate);
      s.off('new_message', onNewMsg);
      s.io.off('reconnect', onReconnect);
    };
  }, [user, loadConversations]);

  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;

  useEffect(() => {
    if (activeId) {
      loadMessages(activeId);
      joinConversation(activeId);
    }
  }, [activeId, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if ((mode === 'student' || mode === 'admin') && showNewChat) {
      api.get('/messages/vendors-for-chat').then((r) => setVendors(r.data || [])).catch(() => {});
    }
  }, [mode, showNewChat]);

  const openConversation = (id) => {
    setActiveId(id);
    setShowNewChat(false);
    setShowSupportForm(false);
    setSupportReason('');
  };

  const startVendorChat = async (vendorId) => {
    try {
      // Admin chủ động nhắn cho quầy → kênh VENDOR_ADMIN
      const type = mode === 'admin' ? 'VENDOR_ADMIN' : 'STUDENT_VENDOR';
      const res = await api.post('/messages/conversations', { type, vendorId });
      const conv = res.data.conversation;
      await loadConversations();
      if (conv?._id) openConversation(conv._id);
    } catch (e) {
      alert(e.response?.data?.message || 'Không mở được chat');
    }
  };

  const startAdminChat = async () => {
    try {
      const res = await api.post('/messages/conversations', { type: 'VENDOR_ADMIN' });
      const conv = res.data.conversation;
      await loadConversations();
      if (conv?._id) openConversation(conv._id);
    } catch (e) {
      alert(e.response?.data?.message || 'Không mở được chat admin');
    }
  };

  // ===== Nhờ admin hỗ trợ cuộc trò chuyện khách ↔ quầy =====

  /**
   * Gọi một API hỗ trợ rồi cập nhật lại khung chat + danh sách.
   * @param {() => Promise} request lời gọi axios
   * @param {string} fallbackError thông báo khi server không trả message
   */
  const runSupportAction = async (request, fallbackError) => {
    if (!activeId || supportBusy) return false;
    setSupportBusy(true);
    try {
      const res = await request();
      if (activeIdRef.current !== activeId) return false;
      if (res.data?.conversation) setActiveMeta(res.data.conversation);
      await loadMessages(activeId);
      return activeIdRef.current === activeId;
    } catch (e) {
      alert(e.response?.data?.message || fallbackError);
      return false;
    } finally {
      setSupportBusy(false);
    }
  };

  /** Chủ quầy gửi yêu cầu (cho phép admin xem lịch sử chat với khách này) */
  const requestSupport = async () => {
    const reason = supportReason.trim();
    if (!reason) return;
    const ok = await runSupportAction(
      () => api.post(`/messages/conversations/${activeId}/admin-support`, { reason }),
      'Không gửi được yêu cầu hỗ trợ'
    );
    if (ok) {
      setShowSupportForm(false);
      setSupportReason('');
    }
  };

  /** Admin tham gia hỗ trợ → được nhắn trong cuộc trò chuyện */
  const acceptSupport = () =>
    runSupportAction(
      () => api.put(`/messages/conversations/${activeId}/admin-support/accept`),
      'Không tham gia hỗ trợ được'
    );

  /** Chủ quầy / admin kết thúc hỗ trợ → admin không còn xem được cuộc trò chuyện */
  const closeSupport = async () => {
    const ok = await appConfirm(
      mode === 'admin'
        ? 'Kết thúc hỗ trợ? Bạn sẽ không còn xem được cuộc trò chuyện này.'
        : 'Kết thúc hỗ trợ? Ban quản lý sẽ không còn xem được cuộc trò chuyện với khách này.',
      { title: 'Kết thúc hỗ trợ' }
    );
    if (!ok || activeIdRef.current !== activeId) return;
    const done = await runSupportAction(
      () => api.put(`/messages/conversations/${activeId}/admin-support/close`),
      'Không kết thúc hỗ trợ được'
    );
    // Admin vừa tự đóng → mất quyền xem, rời khỏi cuộc trò chuyện
    if (done && mode === 'admin') {
      setActiveId(null);
      setActiveMeta(null);
      setMessages([]);
      loadConversations();
    }
  };

  const handleSend = async () => {
    if (!input.trim() || !activeId || !activeMeta || sending) return;
    setSending(true);
    const text = input.trim();
    setInput('');
    try {
      const res = await api.post(`/messages/conversations/${activeId}/messages`, { body: text });
      if (activeIdRef.current !== activeId) { loadConversations(); return; }
      const msg = res.data.message;
      setMessages((prev) => {
        const id = String(msg?._id || '');
        if (id && prev.some((m) => String(m._id) === id)) return prev;
        return [...prev, msg];
      });
      loadConversations();
    } catch (e) {
      alert(e.response?.data?.message || 'Gửi thất bại');
      if (activeIdRef.current === activeId) setInput(current => current || text);
    } finally {
      setSending(false);
    }
  };

  // Trạng thái hỗ trợ của hội thoại đang mở → quyết định nút trên header và ô nhập tin
  const activeSupport = supportStatusOf(activeMeta);
  const isStudentVendorChat = activeMeta?.type === 'STUDENT_VENDOR';
  // Admin chỉ nhắn được trong chat khách ↔ quầy sau khi bấm "Tham gia hỗ trợ"
  const adminReadOnly = mode === 'admin' && isStudentVendorChat && activeSupport !== 'ACTIVE';
  const supportOpen = ['REQUESTED', 'ACTIVE'].includes(activeSupport);

  const shellHeight = compact
    ? 'h-[min(440px,calc(100dvh-11rem))] max-h-[480px]'
    : 'h-[calc(100vh-12rem)] min-h-[520px]';
  const listWidth = compact ? 'lg:w-56' : 'lg:w-80';
  const bubbleMax = compact ? 'max-w-[78%]' : 'max-w-[85%]';

  if (loading) {
    return (
      <div className={`flex justify-center ${compact ? 'py-12' : 'py-20'} ${textMuted}`}>
        <Loader2 className="animate-spin text-[#F27124]" size={compact ? 32 : 40} />
      </div>
    );
  }

  return (
    <div
      className={`rounded-2xl border overflow-hidden flex flex-col sm:flex-row shadow-lg ${shellHeight} ${panel} ${
        compact ? 'w-full' : ''
      }`}
    >
      {/* Danh sách hội thoại */}
      <div
        className={`w-full ${listWidth} border-b sm:border-b-0 sm:border-r flex flex-col flex-1 sm:flex-none shrink-0 min-h-0 ${
          isDark ? 'border-[var(--portal-border)]' : 'border-gray-200'
        } ${activeId ? 'hidden sm:flex' : 'flex'}`}
      >
        <div className={`${compact ? 'p-3' : 'p-4'} border-b flex items-center justify-between ${isDark ? 'border-[var(--portal-border)]' : 'border-gray-100'}`}>
          <div>
            <h3 className={`font-black flex items-center gap-2 ${compact ? 'text-sm' : ''} ${textMain}`}>
              <MessageSquare size={compact ? 18 : 20} className="text-[#F27124]" /> Tin nhắn
              {totalUnread > 0 && (
                <span className="text-[10px] bg-red-500 text-white px-2 py-0.5 rounded-full">{totalUnread}</span>
              )}
            </h3>
            <p className={`text-xs mt-0.5 ${textMuted}`}>
              {mode === 'student' && 'Chat quầy · báo cáo đơn hàng'}
              {mode === 'vendor' && 'Khách hàng & Ban quản lý'}
              {mode === 'admin' && 'Hỗ trợ chủ quầy · chat quầy nhờ hỗ trợ'}
            </p>
          </div>
          {(mode === 'student' || mode === 'admin') && (
            <button
              type="button"
              onClick={() => setShowNewChat(!showNewChat)}
              className="p-2 rounded-xl bg-[#F27124]/10 text-[#F27124] hover:bg-[#F27124] hover:text-[var(--portal-text)] transition-colors"
              title={mode === 'admin' ? 'Nhắn cho quầy' : 'Chat quầy mới'}
            >
              <Plus size={20} />
            </button>
          )}
          {mode === 'vendor' && (
            <button
              type="button"
              onClick={startAdminChat}
              className="text-[10px] font-bold px-2 py-1.5 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30 hover:bg-purple-500/30"
            >
              <Shield size={12} className="inline mr-1" /> Admin
            </button>
          )}
        </div>

        {showNewChat && (mode === 'student' || mode === 'admin') && (
          <div className={`p-3 border-b max-h-48 overflow-y-auto ${isDark ? 'border-[var(--portal-border)] bg-[var(--portal-table-head)]' : 'border-gray-100 bg-gray-50'}`}>
            <p className={`text-xs font-bold mb-2 ${textMuted}`}>
              {mode === 'admin' ? 'Chọn quầy để nhắn hỗ trợ:' : 'Chọn quầy bạn đã đặt đơn để chat / report:'}
            </p>
            {mode === 'student' && vendors.length === 0 && (
              <p className={`text-xs px-1 py-2 ${textMuted}`}>
                Bạn chưa đặt đơn ở quầy nào. Đặt món xong là có thể chat với quầy đó.
              </p>
            )}
            {vendors.map((v) => (
              <button
                key={v._id}
                type="button"
                onClick={() => startVendorChat(v._id)}
                className={`w-full text-left px-3 py-2 rounded-xl text-sm font-medium mb-1 flex items-center gap-2 ${hoverRow} ${textMain}`}
              >
                <Store size={14} className="text-[#F27124] shrink-0" />
                <span className="truncate">{v.name}</span>
                {v.orderedBefore && <span className="text-[9px] text-green-500 font-bold">Đã mua</span>}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {conversations.length === 0 ? (
            <p className={`p-6 text-center text-sm ${textMuted}`}>
              {mode === 'student' ? 'Bấm + để chat với quầy' : mode === 'vendor' ? 'Bấm Admin hoặc chờ SV nhắn' : 'Bấm + để nhắn cho quầy, hoặc chờ quầy liên hệ'}
            </p>
          ) : (
            conversations.map((c) => (
              <button
                key={c._id}
                type="button"
                onClick={() => openConversation(c._id)}
                className={`w-full text-left ${compact ? 'p-3' : 'p-4'} border-b transition-colors ${
                  activeId === c._id ? activeRow : hoverRow
                } ${isDark ? 'border-[var(--portal-border)]/80' : 'border-gray-50'}`}
              >
                <div className="flex justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p className={`font-bold text-sm truncate ${textMain}`}>{c.title}</p>
                    <SupportBadge status={supportStatusOf(c)} />
                  </div>
                  {c.unreadCount > 0 && (
                    <span className="shrink-0 w-5 h-5 bg-red-500 text-white text-[10px] font-black rounded-full flex items-center justify-center">
                      {c.unreadCount}
                    </span>
                  )}
                </div>
                <p className={`text-xs truncate mt-0.5 ${textMuted}`}>{c.lastMessage || c.subtitle}</p>
                <p className="text-[10px] portal-muted mt-1">{timeShort(c.lastMessageAt)}</p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Khung chat */}
      <div className={`flex-1 flex flex-col min-w-0 min-h-0 ${!activeId ? 'hidden sm:flex' : 'flex'}`}>
        {!activeId ? (
          <div className={`flex-1 flex flex-col items-center justify-center ${textMuted} ${compact ? 'p-6' : 'p-8'}`}>
            <MessageSquare size={compact ? 36 : 48} className="opacity-20 mb-3" />
            <p className={`font-bold text-center ${compact ? 'text-sm' : ''}`}>Chọn quầy để chat</p>
            {compact && mode === 'student' && (
              <p className="text-xs text-center mt-1 max-w-[200px]">Bấm + bên trái hoặc chọn hội thoại</p>
            )}
          </div>
        ) : (
          <>
            <div className={`${compact ? 'p-3' : 'p-4'} border-b flex items-center gap-2 sm:gap-3 shrink-0 ${isDark ? 'border-[var(--portal-border)]' : 'border-gray-100'}`}>
              <button type="button" className="sm:hidden p-1.5 shrink-0" onClick={() => setActiveId(null)}>
                <ChevronLeft size={20} className={textMain} />
              </button>
              <div className={`${compact ? 'w-8 h-8' : 'w-10 h-10'} rounded-full flex items-center justify-center shrink-0 ${isDark ? 'bg-[var(--portal-surface)]' : 'bg-orange-100'}`}>
                {activeMeta?.type === 'VENDOR_ADMIN' ? (
                  <Shield className="text-purple-400" size={20} />
                ) : activeMeta?.avatar ? (
                  <img src={activeMeta.avatar} alt="" className="w-full h-full rounded-full object-cover" />
                ) : (
                  <User className="text-[#F27124]" size={20} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <p className={`font-black truncate ${textMain}`}>{activeMeta?.title}</p>
                  <SupportBadge status={activeSupport} />
                </div>
                <p className={`text-xs truncate ${textMuted}`}>{activeMeta?.subtitle}</p>
              </div>

              {/* Nút hỗ trợ theo vai trò: chủ quầy nhờ / kết thúc, admin tham gia / kết thúc */}
              {isStudentVendorChat && mode === 'vendor' && !supportOpen && (
                <button
                  type="button"
                  onClick={() => setShowSupportForm((v) => !v)}
                  className="shrink-0 text-[10px] font-bold px-2 py-1.5 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30 hover:bg-purple-500/30 flex items-center gap-1"
                  title="Cho phép Ban quản lý xem lịch sử chat với khách này để hỗ trợ"
                >
                  <LifeBuoy size={12} /> {compact ? 'Nhờ admin' : 'Nhờ admin hỗ trợ'}
                </button>
              )}
              {isStudentVendorChat && mode === 'admin' && activeSupport === 'REQUESTED' && (
                <button
                  type="button"
                  onClick={acceptSupport}
                  disabled={supportBusy}
                  className="shrink-0 text-[10px] font-bold px-2 py-1.5 rounded-lg bg-[#F27124] text-white hover:bg-[#D95F1B] disabled:opacity-50 flex items-center gap-1"
                >
                  <UserCheck size={12} /> Tham gia hỗ trợ
                </button>
              )}
              {isStudentVendorChat && (mode === 'vendor' || mode === 'admin') && supportOpen && (
                <button
                  type="button"
                  onClick={closeSupport}
                  disabled={supportBusy}
                  className="shrink-0 text-[10px] font-bold px-2 py-1.5 rounded-lg bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 disabled:opacity-50 flex items-center gap-1"
                >
                  <XCircle size={12} /> Kết thúc hỗ trợ
                </button>
              )}
            </div>

            {/* Lý do chủ quầy ghi khi nhờ hỗ trợ — admin đọc để nắm vấn đề trước khi tham gia */}
            {isStudentVendorChat && supportOpen && activeMeta?.adminSupport?.reason && mode !== 'student' && (
              <div className={`px-4 py-2 text-xs border-b shrink-0 ${isDark ? 'border-[var(--portal-border)] bg-purple-500/10 text-purple-200' : 'border-purple-100 bg-purple-50 text-purple-700'}`}>
                <span className="font-black">Lý do nhờ hỗ trợ:</span> {activeMeta.adminSupport.reason}
              </div>
            )}

            {/* Form chủ quầy nhập lý do nhờ hỗ trợ */}
            {showSupportForm && mode === 'vendor' && isStudentVendorChat && !supportOpen && (
              <div className={`p-3 border-b space-y-2 shrink-0 ${isDark ? 'border-[var(--portal-border)] bg-[var(--portal-table-head)]' : 'border-gray-100 bg-gray-50'}`}>
                <p className={`text-xs ${textMuted}`}>
                  Ban quản lý sẽ <b>xem được toàn bộ lịch sử</b> cuộc trò chuyện này cho tới khi bạn bấm “Kết thúc hỗ trợ”.
                  Khách hàng cũng được thông báo.
                </p>
                <textarea
                  value={supportReason}
                  onChange={(e) => setSupportReason(e.target.value.slice(0, 500))}
                  rows={2}
                  placeholder="Mô tả vấn đề cần admin hỗ trợ (VD: khách khiếu nại thiếu món, cần phân xử)"
                  className={`w-full rounded-xl px-3 py-2 text-sm outline-none border focus:border-[#F27124] resize-none ${
                    isDark ? 'bg-[var(--portal-input-bg)] border-[var(--portal-border)] text-white' : 'bg-white border-gray-200'
                  }`}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] portal-muted">{supportReason.length}/500</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => { setShowSupportForm(false); setSupportReason(''); }}
                      className={`text-xs font-bold px-3 py-1.5 rounded-lg ${textMuted} ${hoverRow}`}
                    >
                      Huỷ
                    </button>
                    <button
                      type="button"
                      onClick={requestSupport}
                      disabled={supportBusy || !supportReason.trim()}
                      className="text-xs font-bold px-3 py-1.5 rounded-lg bg-[#F27124] text-white hover:bg-[#D95F1B] disabled:opacity-50 flex items-center gap-1"
                    >
                      {supportBusy ? <Loader2 size={12} className="animate-spin" /> : <LifeBuoy size={12} />} Gửi yêu cầu
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className={`flex-1 overflow-y-auto ${compact ? 'p-3 space-y-2' : 'p-4 space-y-3'} custom-scrollbar min-h-0 ${isDark ? 'bg-[#0f172a]/50' : 'bg-gray-50/80'}`}>
              {messages.map((m) => {
                const mine = String(m.sender?._id || m.sender) === String(user?._id || user?.id);
                const isReport = m.messageType === 'REPORT';
                // Tin hệ thống (mời / tham gia / kết thúc hỗ trợ) → dòng thông báo căn giữa
                if (m.messageType === 'SYSTEM') {
                  return (
                    <div key={m._id} className="flex justify-center">
                      <div className={`max-w-[90%] text-center text-[11px] font-medium px-3 py-1.5 rounded-full border ${
                        isDark ? 'bg-purple-500/10 border-purple-500/30 text-purple-200' : 'bg-purple-50 border-purple-200 text-purple-700'
                      }`}>
                        <p className="whitespace-pre-wrap break-words">{m.body}</p>
                        <p className="text-[9px] opacity-70 mt-0.5">{timeShort(m.createdAt)}</p>
                      </div>
                    </div>
                  );
                }
                // Tin admin trong chat khách ↔ quầy → ghi rõ "Ban quản lý" để hai bên phân biệt
                const fromAdmin = m.sender?.role === 'admin';
                return (
                  <div key={m._id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`${bubbleMax} ${compact ? 'px-3 py-2 text-[13px]' : 'px-4 py-2.5 text-sm'} rounded-2xl ${
                        mine
                          ? 'bg-gradient-to-r from-[#F27124] to-[#ff985e] text-white rounded-br-md'
                          : isDark
                            ? 'bg-[var(--portal-surface)] text-gray-100 rounded-bl-md border border-[var(--portal-border)]'
                            : 'bg-white text-gray-800 rounded-bl-md border border-gray-200 shadow-sm'
                      } ${isReport ? 'border-2 border-amber-400/50' : ''}`}
                    >
                      {!mine && (
                        <p className={`text-[10px] font-bold mb-1 ${mine ? 'text-orange-100' : 'text-[#F27124]'}`}>
                          {m.sender?.name || 'Người dùng'}
                          {fromAdmin && isStudentVendorChat && <span className="text-purple-400"> · Ban quản lý</span>}
                        </p>
                      )}
                      {isReport && <p className="text-[10px] font-black uppercase opacity-80 mb-1">📋 Khiếu nại</p>}
                      <p className="whitespace-pre-wrap break-words">{m.body}</p>
                      <p className={`text-[10px] mt-1 ${mine ? 'text-orange-100/80' : 'portal-muted'}`}>
                        {timeShort(m.createdAt)}
                      </p>
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>

            <div className={`${compact ? 'p-3' : 'p-4'} border-t flex gap-2 shrink-0 ${isDark ? 'border-[var(--portal-border)] portal-card border' : 'border-gray-100 bg-white'}`}>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleSend())}
                disabled={!activeMeta || adminReadOnly}
                placeholder={adminReadOnly ? 'Bấm “Tham gia hỗ trợ” để nhắn trong cuộc trò chuyện này' : 'Nhập tin nhắn...'}
                className={`flex-1 rounded-xl ${compact ? 'px-3 py-2 text-sm' : 'px-4 py-3 text-sm'} font-medium outline-none border focus:border-[#F27124] ${
                  isDark ? 'bg-[var(--portal-input-bg)] border-[var(--portal-border)] text-white' : 'bg-gray-50 border-gray-200'
                }`}
              />
              <button
                type="button"
                onClick={handleSend}
                disabled={sending || !input.trim() || adminReadOnly}
                className={`bg-[#F27124] text-white rounded-xl hover:bg-[#D95F1B] disabled:opacity-50 transition-colors shrink-0 ${compact ? 'p-2.5' : 'p-3'}`}
              >
                {sending ? <Loader2 className="animate-spin" size={compact ? 18 : 22} /> : <Send size={compact ? 18 : 22} />}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default MessagingCenter;
