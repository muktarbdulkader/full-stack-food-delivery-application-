import { Server as SocketIOServer, Socket } from 'socket.io';
import { Server as HTTPServer } from 'http';
import { verifyToken } from '../utils/jwt';
import { User } from '../models/User.model';
import { Branch } from '../models/Branch.model';
import { RestaurantTable } from '../models/RestaurantTable.model';

let io: SocketIOServer | null = null;

const canAccessBranch = async (
  socket: Socket,
  branchId: string,
  allowedRoles?: string[]
): Promise<boolean> => {
  const authUser = socket.data?.user;
  if (!authUser) return false;

  if (allowedRoles && authUser.role !== 'super_admin') {
    const effective: string[] = Array.from(
      new Set([authUser.role, ...(authUser.roles || [])])
    );
    const hasRole = effective.some((r) => allowedRoles.includes(r));
    if (!hasRole) return false;
  }

  if (authUser.role === 'super_admin') return true;
  if (!authUser.organizationId) return false;

  const branch = await Branch.findOne({
    _id: branchId,
    organizationId: authUser.organizationId,
  })
    .select('_id organizationId')
    .lean();

  if (!branch) return false;

  const isOrgAdmin = ['business_owner', 'restaurant_admin', 'admin'].includes(authUser.role);
  if (isOrgAdmin) return true;

  if (authUser.branchId && authUser.branchId.toString() === branchId.toString()) {
    return true;
  }
  if (
    Array.isArray(authUser.assignedBranches) &&
    authUser.assignedBranches.some((b: any) => b.toString() === branchId.toString())
  ) {
    return true;
  }

  return false;
};

export const initSocket = (server: HTTPServer): SocketIOServer => {
  io = new SocketIOServer(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    },
  });

  // Authenticate every socket connection via staff/user JWT or valid QR token
  io.use(async (socket, next) => {
    try {
      const rawToken =
        (socket.handshake.auth?.token as string) ||
        (socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '') as string);
      const qrToken = socket.handshake.auth?.qrToken as string;

      if (rawToken) {
        const decoded = verifyToken(rawToken);
        const user = await User.findById(decoded.userId)
          .select('_id role roles organizationId branchId assignedBranches isActive registrationStatus')
          .lean();

        if (
          !user ||
          user.isActive === false ||
          user.registrationStatus === 'suspended' ||
          user.registrationStatus === 'rejected'
        ) {
          return next(new Error('Unauthorized or suspended account'));
        }

        socket.data.user = {
          userId: user._id.toString(),
          role: user.role,
          roles: user.roles || [user.role],
          organizationId: user.organizationId?.toString(),
          branchId: user.branchId?.toString(),
          assignedBranches: (user.assignedBranches || []).map((b: any) => b.toString()),
        };
        return next();
      }

      if (qrToken) {
        const table = await RestaurantTable.findOne({ qrToken, isActive: true })
          .select('_id branchId organizationId')
          .lean();
        if (!table) {
          return next(new Error('Invalid QR token'));
        }
        socket.data.qrTable = {
          tableId: table._id.toString(),
          branchId: table.branchId.toString(),
          organizationId: table.organizationId.toString(),
        };
        return next();
      }

      return next(new Error('Authentication required for real-time connection'));
    } catch {
      return next(new Error('Invalid authentication token'));
    }
  });

  io.on('connection', (socket) => {
    // Auto-join driver personal room when authenticated as driver
    if (socket.data?.user?.role === 'driver') {
      socket.join(`driver_${socket.data.user.userId}`);
    }

    socket.on('join_branch', async (branchId: string) => {
      if (await canAccessBranch(socket, branchId)) {
        socket.join(`branch_${branchId}`);
      } else {
        socket.emit('socket_error', { message: 'Access denied to branch room' });
      }
    });

    socket.on('join_kitchen', async (branchId: string) => {
      const allowed = ['chef', 'kitchen_staff', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin'];
      if (await canAccessBranch(socket, branchId, allowed)) {
        socket.join(`kitchen_${branchId}`);
      } else {
        socket.emit('socket_error', { message: 'Access denied to kitchen room' });
      }
    });

    socket.on('join_waiters', async (branchId: string) => {
      const allowed = ['waiter', 'cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin'];
      if (await canAccessBranch(socket, branchId, allowed)) {
        socket.join(`waiters_${branchId}`);
      } else {
        socket.emit('socket_error', { message: 'Access denied to waiters room' });
      }
    });

    socket.on('join_cashier', async (branchId: string) => {
      const allowed = ['cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin'];
      if (await canAccessBranch(socket, branchId, allowed)) {
        socket.join(`cashier_${branchId}`);
      } else {
        socket.emit('socket_error', { message: 'Access denied to cashier room' });
      }
    });

    socket.on('join_delivery', async (branchId: string) => {
      const allowed = ['driver', 'delivery_manager', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin'];
      if (await canAccessBranch(socket, branchId, allowed)) {
        socket.join(`delivery_${branchId}`);
      } else {
        socket.emit('socket_error', { message: 'Access denied to delivery room' });
      }
    });

    socket.on('join_table', async (tableId: string) => {
      if (socket.data?.qrTable?.tableId === tableId) {
        socket.join(`table_${tableId}`);
        return;
      }
      if (socket.data?.user?.organizationId || socket.data?.user?.role === 'super_admin') {
        const table = await RestaurantTable.findById(tableId).select('organizationId').lean();
        if (
          table &&
          (socket.data.user.role === 'super_admin' ||
            table.organizationId.toString() === socket.data.user.organizationId)
        ) {
          socket.join(`table_${tableId}`);
          return;
        }
      }
      socket.emit('socket_error', { message: 'Access denied to table room' });
    });
  });

  return io;
};

export const getIO = (): SocketIOServer | null => {
  return io;
};

export const emitOrderToKitchen = (branchId: string, orderData: any): void => {
  if (io && branchId) {
    io.to(`kitchen_${branchId}`).emit('new_kitchen_order', orderData);
    io.to(`branch_${branchId}`).emit('order_created', orderData);
    io.to(`waiters_${branchId}`).emit('order_created', orderData);
  }
};

export const emitWaiterCall = (branchId: string, requestData: any): void => {
  if (io && branchId) {
    io.to(`waiters_${branchId}`).emit('waiter_called', requestData);
    io.to(`branch_${branchId}`).emit('waiter_called', requestData);
  }
};

export const emitTableStatusUpdate = (
  branchId: string,
  tableId: string,
  status: string,
  _organizationId?: string
): void => {
  if (io) {
    if (tableId) io.to(`table_${tableId}`).emit('table_status_changed', { tableId, status });
    if (branchId) {
      io.to(`branch_${branchId}`).emit('table_status_changed', { tableId, status });
      io.to(`waiters_${branchId}`).emit('table_status_changed', { tableId, status });
    }
  }
};

export const emitOrderStatusUpdate = (
  tableId: string,
  orderId: string,
  status: string,
  branchId?: string
): void => {
  if (io) {
    if (tableId) io.to(`table_${tableId}`).emit('order_status_updated', { orderId, status });
    if (branchId) {
      io.to(`branch_${branchId}`).emit('order_status_updated', { orderId, status });
      io.to(`waiters_${branchId}`).emit('order_status_updated', { orderId, status });
      io.to(`kitchen_${branchId}`).emit('order_status_updated', { orderId, status });
    }
  }
};

export const emitPaymentReceived = (branchId: string, data: any): void => {
  if (io && branchId) {
    io.to(`cashier_${branchId}`).emit('payment_received', data);
    io.to(`branch_${branchId}`).emit('payment_received', data);
    io.to(`waiters_${branchId}`).emit('payment_received', data);
  }
};

export const emitDeliveryUpdate = (
  branchId: string | undefined,
  driverId: string | undefined,
  event: string,
  data: any
): void => {
  if (!io) return;
  if (branchId) {
    io.to(`delivery_${branchId}`).emit(event, data);
    io.to(`branch_${branchId}`).emit(event, data);
  }
  if (driverId) {
    io.to(`driver_${driverId}`).emit(event, data);
  }
};
