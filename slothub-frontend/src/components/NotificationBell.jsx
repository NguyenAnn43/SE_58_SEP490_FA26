import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { useLocale } from '../context/LocaleContext';
import { useStudentNotifications } from '../context/StudentNotificationsContext';

/**
 * UC-08: chuông thông báo trên header của sinh viên.
 * Hiện số thông báo chưa đọc, tăng ngay khi có thông báo realtime, bấm để mở /notifications.
 */
const NotificationBell = () => {
  const navigate = useNavigate();
  const { t } = useLocale();
  const { data } = useStudentNotifications(true);
  const unread = data?.unreadCount || 0;

  return (
    <button
      type="button"
      onClick={() => navigate('/notifications')}
      className="relative p-2.5 sm:p-3 bg-white border border-gray-200 rounded-full text-gray-600 hover:text-[#F27124] hover:border-orange-200 hover:shadow-md transition-all"
      aria-label={t('nav.notifications')}
      title={t('nav.notifications')}
    >
      <Bell size={20} />
      {unread > 0 && (
        <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 bg-red-500 text-white text-[10px] font-black flex items-center justify-center rounded-full border-2 border-white">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </button>
  );
};

export default NotificationBell;
