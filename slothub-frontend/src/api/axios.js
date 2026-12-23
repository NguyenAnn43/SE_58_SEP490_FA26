import axios from 'axios';

const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
// Bản deploy: đặt REACT_APP_API_URL (VD https://ten-backend.onrender.com/api) trong biến môi trường của Vercel
// trim(): giá trị dán vào Vercel hay dính khoảng trắng / xuống dòng ở cuối
const baseURL = (process.env.REACT_APP_API_URL || '').trim()
  || (isLocalhost ? 'http://localhost:5000/api' : 'https://se-58-sep490-fa26.onrender.com/api');

const api = axios.create({
    baseURL,
});

// Tự động đính kèm Token khi gọi API
api.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
}, (error) => {
    return Promise.reject(error);
});

// Share only concurrent reads within one session, never a completed response.
const pending = new Map();
export const getShared = (url) => {
    const key = JSON.stringify([localStorage.getItem('token'), url]);
    if (!pending.has(key)) {
        pending.set(key, api.get(url, { timeout: 12000 }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
};

export default api;