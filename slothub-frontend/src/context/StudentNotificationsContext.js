import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getShared } from '../api/axios';
import { connectUserSocket } from '../utils/socket';
import { AuthContext } from './AuthContext';

const StudentNotificationsContext = createContext(null);
const EMPTY_FEED = { data: null, error: null };

export const useStudentNotifications = (watchFeed = false, fullFeed = false) => {
  const feed = useContext(StudentNotificationsContext);
  const { watch } = feed;
  useEffect(() => (watchFeed ? watch(fullFeed) : undefined), [watchFeed, fullFeed, watch]);
  return feed;
};

export const StudentNotificationsProvider = ({ children }) => {
  const { user } = useContext(AuthContext);
  const userId = user?.role === 'student' ? (user._id || user.id) : null;
  const [feed, setFeed] = useState(null);
  const scheduleRef = useRef(null);
  const watchers = useRef(0);
  const inboxWatchers = useRef(0);
  const stale = useRef(true);
  const lastLoaded = useRef(0);
  const lastFull = useRef(false);
  const refresh = useCallback(() => {
    stale.current = true;
    if (watchers.current) scheduleRef.current?.();
  }, []);
  const watch = useCallback((fullFeed) => {
    watchers.current += 1;
    if (fullFeed) inboxWatchers.current += 1;
    if (stale.current || Date.now() - lastLoaded.current >= 30000 || (fullFeed && !lastFull.current)) {
      scheduleRef.current?.();
    }
    return () => {
      watchers.current -= 1;
      if (fullFeed) inboxWatchers.current -= 1;
    };
  }, []);

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    let pendingRequest = false;
    let needsFull = true;
    let timer;

    const schedule = (delay = 150) => {
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (watchers.current && !pendingRequest) load();
      }, delay);
    };

    const load = async () => {
      stale.current = false;
      pendingRequest = true;
      const full = needsFull || inboxWatchers.current > 0;
      lastLoaded.current = Date.now();
      try {
        const { data } = await getShared(full ? '/notifications/me' : '/notifications/me?summary=1', { timeout: 12000 });
        if (!active) return;
        needsFull = false;
        lastFull.current = full;
        setFeed((current) => ({
          userId,
          data: { ...(current?.userId === userId ? current.data : null), ...data },
          error: null,
        }));
        // Bù một lần nếu có sự kiện mới hoặc mở hộp thư khi đang tải số chưa đọc.
        if (watchers.current && !timer && (stale.current || (inboxWatchers.current && !full))) schedule();
      } catch (error) {
        if (!active) return;
        stale.current = true;
        setFeed((current) => ({ userId, data: current?.userId === userId ? current.data : null, error }));
      } finally {
        pendingRequest = false;
      }
    };

    scheduleRef.current = schedule;
    lastFull.current = false;
    load();
    const socket = connectUserSocket(userId);
    // Chờ popup xử lý nhóm thông báo trước khi đồng bộ danh sách và số chưa đọc.
    const onNotification = () => {
      stale.current = true;
      if (watchers.current) schedule(1000);
    };
    socket.on('student_notification', onNotification);
    // Đồng bộ cả thông báo bị lỡ và trạng thái đã đọc từ thiết bị khác.
    const refreshWhenVisible = () => {
      if (!document.hidden && watchers.current && !pendingRequest
        && (stale.current || Date.now() - lastLoaded.current >= 30000)) schedule();
    };
    const interval = setInterval(refreshWhenVisible, 15000);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      active = false;
      scheduleRef.current = null;
      clearTimeout(timer);
      clearInterval(interval);
      socket.off('student_notification', onNotification);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [userId]);

  const { data, error } = feed?.userId === userId ? feed : EMPTY_FEED;
  return (
    <StudentNotificationsContext.Provider value={{ data, error, refresh, watch }}>
      {children}
    </StudentNotificationsContext.Provider>
  );
};
