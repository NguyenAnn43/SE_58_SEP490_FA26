import React, { createContext, useState, useEffect, useCallback } from 'react';
import api, { getShared } from '../api/axios';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
    const [balance, setBalance] = useState(0);
    
    // 🌟 KHỞI TẠO USER TỪ LOCALSTORAGE (GIÚP F5 KHÔNG BỊ VĂNG)
    const [user, setUser] = useState(() => {
        const savedUser = localStorage.getItem('user');
        try {
            return savedUser ? JSON.parse(savedUser) : null;
        } catch {
            localStorage.removeItem('user');
            return null;
        }
    });

    const fetchBalance = useCallback(async (initial = false) => {
        try {
            const token = localStorage.getItem('token');
            if (!token) return;
            const res = await (initial === true ? getShared('/auth/profile') : api.get('/auth/profile'));
            if (token !== localStorage.getItem('token')) return;
            setBalance(res.data.walletBalance);
            setUser(res.data);
            localStorage.setItem('user', JSON.stringify(res.data)); // Đồng bộ lại localStorage
        } catch (err) {
            console.error("Không lấy được số dư ví:", err);
        }
    }, []);

    // 🌟 HÀM ĐĂNG XUẤT CHUẨN MỰC
    const logout = async () => {
        // Thu hồi token phía server; lỗi mạng vẫn cho đăng xuất ở máy này
        if (localStorage.getItem('token')) {
            try { await api.post('/auth/logout'); } catch (e) { /* bỏ qua */ }
        }
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setUser(null);
        window.location.href = window.location.origin + window.location.pathname + '#/login';
    };

    useEffect(() => {
        // Chỉ gọi fetchBalance nếu đã có token (đã đăng nhập)
        if(localStorage.getItem('token')){
            fetchBalance(true);
        }
    }, [fetchBalance]);

    return (
        <AuthContext.Provider value={{ balance, setBalance, fetchBalance, user, setUser, logout }}>
            {children}
        </AuthContext.Provider>
    );
};