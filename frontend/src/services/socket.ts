import { io, Socket } from 'socket.io-client';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const SOCKET_URL = API_BASE.replace(/\/api\/?$/, '');

export const createStaffSocket = (branchId?: string, roomType?: 'kitchen' | 'waiters' | 'cashier' | 'delivery'): Socket | null => {
  const token = localStorage.getItem('staffToken') || localStorage.getItem('adminToken');
  if (!token) return null;

  const socket = io(SOCKET_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
  });

  socket.on('connect', () => {
    if (branchId) {
      socket.emit('join_branch', branchId);
      if (roomType === 'kitchen') socket.emit('join_kitchen', branchId);
      if (roomType === 'waiters') socket.emit('join_waiters', branchId);
      if (roomType === 'cashier') socket.emit('join_cashier', branchId);
      if (roomType === 'delivery') socket.emit('join_delivery', branchId);
    }
  });

  return socket;
};
