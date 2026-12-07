import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

// Regular customer user API
export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      if (
        !window.location.pathname.startsWith('/admin') &&
        !window.location.pathname.startsWith('/staff') &&
        !window.location.pathname.startsWith('/restaurant') &&
        !window.location.pathname.startsWith('/table') &&
        !window.location.pathname.startsWith('/dine')
      ) {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

// Unified Staff & Admin API (uses staffToken or adminToken + supports refresh rotation)
export const adminApi = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

export const staffApi = adminApi;

adminApi.interceptors.request.use(
  (config) => {
    const token =
      localStorage.getItem('staffToken') || localStorage.getItem('adminToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    const selectedBranchId = localStorage.getItem('selectedBranchId');
    if (selectedBranchId && selectedBranchId !== 'all') {
      config.headers['x-branch-id'] = selectedBranchId;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

adminApi.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (
      error.response?.status === 401 &&
      !originalRequest?._retry &&
      localStorage.getItem('staffRefreshToken')
    ) {
      originalRequest._retry = true;
      try {
        const refreshToken = localStorage.getItem('staffRefreshToken');
        const refreshRes = await axios.post(`${API_BASE_URL}/staff/refresh`, {
          refreshToken,
        });
        if (refreshRes.data?.token) {
          localStorage.setItem('staffToken', refreshRes.data.token);
          localStorage.setItem('adminToken', refreshRes.data.token);
          if (refreshRes.data.refreshToken) {
            localStorage.setItem('staffRefreshToken', refreshRes.data.refreshToken);
          }
          originalRequest.headers.Authorization = `Bearer ${refreshRes.data.token}`;
          return adminApi(originalRequest);
        }
      } catch {
        localStorage.removeItem('staffToken');
        localStorage.removeItem('staffUser');
        localStorage.removeItem('staffRefreshToken');
        localStorage.removeItem('adminToken');
        localStorage.removeItem('admin');
      }
    } else if (error.response?.status === 401) {
      localStorage.removeItem('adminToken');
      localStorage.removeItem('admin');
      localStorage.removeItem('staffToken');
      localStorage.removeItem('staffUser');
    }
    return Promise.reject(error);
  }
);

export default api;
