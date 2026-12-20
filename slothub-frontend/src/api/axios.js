import axios from 'axios';
import { beginRequestActivity, getActivityLabel } from '../utils/requestActivity';

const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
// Bản deploy: đặt REACT_APP_API_URL (VD https://ten-backend.onrender.com/api) trong biến môi trường của Vercel
const baseURL = process.env.REACT_APP_API_URL
  || (isLocalhost ? 'http://localhost:5001/api' : 'https://slothub-toivoa.onrender.com/api');

const api = axios.create({
    baseURL,
});

// Tự động đính kèm Token khi gọi API
api.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    const label = getActivityLabel(config);
    if (label) config.finishActivity = beginRequestActivity(label);
    return config;
}, (error) => {
    return Promise.reject(error);
});

api.interceptors.response.use((response) => {
    response.config?.finishActivity?.();
    return response;
}, (error) => {
    error.config?.finishActivity?.();
    return Promise.reject(error);
});

const pendingGets = new Map();

// Dùng chung GET đang chạy trong cùng phiên. Lần gọi sau khi hoàn tất vẫn lấy dữ liệu mới.
export const getShared = (url, { timeout } = {}) => {
    const key = JSON.stringify([localStorage.getItem('token'), url, timeout]);
    if (!pendingGets.has(key)) {
        const request = timeout ? api.get(url, { timeout }) : api.get(url);
        pendingGets.set(key, request.finally(() => pendingGets.delete(key)));
    }
    return pendingGets.get(key);
};

export default api;
