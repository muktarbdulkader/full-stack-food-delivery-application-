import { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useSelector } from 'react-redux';
import { adminApi } from '../services/api';
import { adminService } from '../services/admin.service';
import { createStaffSocket } from '../services/socket';
import type { RootState } from '../store/store';

interface FoodPortion {
  name: string;
  price: number;
}

interface FoodExtra {
  name: string;
  price: number;
}

interface WaiterFood {
  _id: string;
  name: string;
  description?: string;
  price: number;
  category: string;
  image?: string;
  isAvailable: boolean;
  portions?: FoodPortion[];
  extras?: FoodExtra[];
}

interface WaiterCall {
  _id: string;
  tableNumber: string;
  requestType: 'waiter' | 'water' | 'bill' | 'assistance' | 'other';
  status: 'pending' | 'acknowledged' | 'in_progress' | 'resolved';
  customerNote?: string;
  note?: string;
  createdAt: string;
}

interface TableItem {
  _id: string;
  tableNumber: string;
  area?: string;
  diningArea?: string;
  capacity: number;
  status:
    | 'available'
    | 'occupied'
    | 'reserved'
    | 'cleaning'
    | 'out_of_service'
    | 'food_ready'
    | 'waiting_for_payment';
  branchId?: string | { _id: string; name?: string };
  currentSessionId?: string;
}

interface KitchenReadyOrder {
  _id: string;
  orderNumber: string;
  tableNumber?: string;
  tableId?: { _id: string; tableNumber?: string } | string;
  orderType: string;
  items: {
    food?: { name?: string };
    quantity: number;
    selectedPortion?: string;
    instructions?: string;
  }[];
  totalAmount: number;
  status: string;
  servingStatus?: string;
  createdAt: string;
}

interface OrderCartItem {
  key: string;
  food: WaiterFood;
  quantity: number;
  selectedPortion?: string;
  unitPrice: number;
  selectedExtras: FoodExtra[];
  instructions: string;
}

interface TableTabData {
  table: TableItem;
  session: any;
  orders: any[];
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
}

const WaiterStation = () => {
  const staffUser = useSelector((state: RootState) => state.staffAuth.staffUser);

  const [activeTab, setActiveTab] = useState<'buzzers' | 'readyOrders' | 'tables' | 'orderMenu'>('buzzers');
  const [buzzers, setBuzzers] = useState<WaiterCall[]>([]);
  const [readyOrders, setReadyOrders] = useState<KitchenReadyOrder[]>([]);
  const [activeOrders, setActiveOrders] = useState<KitchenReadyOrder[]>([]);
  const [tables, setTables] = useState<TableItem[]>([]);
  const [foods, setFoods] = useState<WaiterFood[]>([]);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [socketConnected, setSocketConnected] = useState(false);

  // Bill Settlement Modal
  const [selectedTableForBill, setSelectedTableForBill] = useState<TableItem | null>(null);
  const [billTab, setBillTab] = useState<TableTabData | null>(null);
  const [billLoading, setBillLoading] = useState(false);
  const [requestingBill, setRequestingBill] = useState(false);

  // Table Transfer Modal
  const [transferSourceTable, setTransferSourceTable] = useState<TableItem | null>(null);
  const [transferDestId, setTransferDestId] = useState('');
  const [transferring, setTransferring] = useState(false);

  // Order Creation & Menu States
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [orderTableNumber, setOrderTableNumber] = useState('01');
  const [orderCart, setOrderCart] = useState<OrderCartItem[]>([]);
  const [orderCategory, setOrderCategory] = useState('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [orderSuccessMsg, setOrderSuccessMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [waitersRes, readyRes, activeRes, tablesRes, foodsRes] = await Promise.all([
        adminService.getWaiterRequests().catch(() => ({ data: { requests: [] } })),
        adminApi.get('/waiters/ready-orders').catch(() => ({ data: { data: { orders: [] } } })),
        adminApi.get('/waiters/active-orders').catch(() => ({ data: { data: { orders: [] } } })),
        adminService.getAllTables().catch(() => ({ data: { tables: [] } })),
        adminApi.get('/foods').catch(() => ({ data: { foods: [] } })),
      ]);

      setBuzzers(waitersRes.data?.requests || []);
      setReadyOrders(readyRes.data?.data?.orders || []);
      setActiveOrders(activeRes.data?.data?.orders || []);

      const fetchedTables: TableItem[] = tablesRes.data?.tables || [];
      setTables(fetchedTables);
      if (fetchedTables.length > 0) {
        setOrderTableNumber((prev) =>
          fetchedTables.some((t) => t.tableNumber === prev) ? prev : fetchedTables[0].tableNumber
        );
      }

      const fetchedFoods = foodsRes.data?.data?.foods || foodsRes.data?.foods || [];
      setFoods(fetchedFoods);
    } catch (err) {
      console.error('Waiter station load error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    let interval: ReturnType<typeof setInterval> | undefined;
    if (autoRefresh) {
      interval = setInterval(loadData, 10000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [autoRefresh, loadData]);

  // Socket.IO live notifications for waiters room
  useEffect(() => {
    const branchFromTable =
      typeof tables[0]?.branchId === 'object' ? tables[0]?.branchId?._id : tables[0]?.branchId;
    const branchId = staffUser?.branchId || branchFromTable;
    if (!branchId) return;

    const socket = createStaffSocket(branchId, 'waiters');
    if (!socket) return;

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));

    const handleRealtimeRefresh = () => {
      loadData();
    };

    socket.on('order_ready', handleRealtimeRefresh);
    socket.on('waiter_called', handleRealtimeRefresh);
    socket.on('table_status_changed', handleRealtimeRefresh);
    socket.on('payment_received', handleRealtimeRefresh);

    return () => {
      socket.disconnect();
    };
  }, [staffUser?.branchId, tables, loadData]);

  const handleUpdateBuzzer = async (id: string, status: 'acknowledged' | 'resolved') => {
    try {
      await adminService.updateWaiterRequest(id, status);
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to update request');
    }
  };

  const handleMarkServed = async (orderId: string) => {
    try {
      await adminApi.patch(`/waiters/orders/${orderId}/serve`, {});
      setOrderSuccessMsg('🍽️ Order marked as served to guest table!');
      setTimeout(() => setOrderSuccessMsg(null), 4000);
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to mark served');
    }
  };

  const handleUpdateTableStatus = async (tableId: string, status: string) => {
    try {
      await adminApi.patch(`/tables/${tableId}/status`, { status });
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to update table status');
    }
  };

  const handleFetchTableBill = async (table: TableItem) => {
    setSelectedTableForBill(table);
    setBillLoading(true);
    try {
      const res = await adminApi.get(`/waiters/tables/${table._id}/tab`);
      setBillTab(res.data?.data || null);
    } catch {
      setBillTab(null);
    } finally {
      setBillLoading(false);
    }
  };

  const handleRequestBillFromCashier = async (tableId: string) => {
    setRequestingBill(true);
    try {
      const res = await adminApi.post(`/waiters/tables/${tableId}/request-bill`, {});
      setOrderSuccessMsg(
        res.data?.message || '🔔 Bill requested! Cashier desk notified for payment settlement.'
      );
      setTimeout(() => setOrderSuccessMsg(null), 5000);
      setSelectedTableForBill(null);
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to request bill');
    } finally {
      setRequestingBill(false);
    }
  };

  const handleConfirmTableTransfer = async () => {
    if (!transferSourceTable || !transferDestId) return;
    setTransferring(true);
    try {
      const res = await adminApi.post('/waiters/tables/transfer', {
        fromTableId: transferSourceTable._id,
        toTableId: transferDestId,
      });
      setOrderSuccessMsg(res.data?.message || 'Table transferred successfully');
      setTimeout(() => setOrderSuccessMsg(null), 5000);
      setTransferSourceTable(null);
      setTransferDestId('');
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to transfer table');
    } finally {
      setTransferring(false);
    }
  };

  // Cart Management for Waiter Table Orders
  const handleAddToCart = (food: WaiterFood, portionName?: string) => {
    const portion = portionName
      ? food.portions?.find((p) => p.name === portionName)
      : food.portions?.[0];
    const resolvedPortion = portion?.name;
    const unitPrice = portion ? portion.price : food.price;
    const key = `${food._id}::${resolvedPortion || 'std'}`;

    setOrderCart((prev) => {
      const idx = prev.findIndex((i) => i.key === key);
      if (idx > -1) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          key,
          food,
          quantity: 1,
          selectedPortion: resolvedPortion,
          unitPrice,
          selectedExtras: [],
          instructions: '',
        },
      ];
    });
  };

  const handleChangePortion = (itemKey: string, portionName: string) => {
    setOrderCart((prev) =>
      prev.map((item) => {
        if (item.key !== itemKey) return item;
        const found = item.food.portions?.find((p) => p.name === portionName);
        return {
          ...item,
          selectedPortion: found?.name || portionName,
          unitPrice: found ? found.price : item.food.price,
        };
      })
    );
  };

  const handleToggleExtra = (itemKey: string, extra: FoodExtra) => {
    setOrderCart((prev) =>
      prev.map((item) => {
        if (item.key !== itemKey) return item;
        const exists = item.selectedExtras.some((e) => e.name === extra.name);
        return {
          ...item,
          selectedExtras: exists
            ? item.selectedExtras.filter((e) => e.name !== extra.name)
            : [...item.selectedExtras, extra],
        };
      })
    );
  };

  const handleUpdateQty = (itemKey: string, delta: number) => {
    setOrderCart((prev) =>
      prev
        .map((item) => {
          if (item.key === itemKey) {
            const newQ = item.quantity + delta;
            return newQ > 0 ? { ...item, quantity: newQ } : null;
          }
          return item;
        })
        .filter(Boolean) as OrderCartItem[]
    );
  };

  const handleUpdateInstructions = (itemKey: string, text: string) => {
    setOrderCart((prev) =>
      prev.map((i) => (i.key === itemKey ? { ...i, instructions: text } : i))
    );
  };

  const cartSubtotal = useMemo(() => {
    return orderCart.reduce((sum, item) => {
      const extrasCost = item.selectedExtras.reduce((es, e) => es + e.price, 0);
      return sum + (item.unitPrice + extrasCost) * item.quantity;
    }, 0);
  }, [orderCart]);

  const handleFireOrderToKitchen = async () => {
    if (!orderTableNumber) {
      alert('Please select a target table number');
      return;
    }
    if (orderCart.length === 0) {
      alert('Please add at least one dish from the menu to create this order');
      return;
    }

    setOrderSubmitting(true);
    try {
      const targetTable = tables.find((t) => t.tableNumber === orderTableNumber);
      const isWalkIn = orderTableNumber === 'Walk-in' || !targetTable;

      const payload = {
        orderType: isWalkIn ? 'takeaway' : 'dine_in',
        tableId: isWalkIn ? undefined : targetTable._id,
        tableNumber: isWalkIn ? undefined : orderTableNumber,
        items: orderCart.map((i) => ({
          foodId: i.food._id,
          quantity: i.quantity,
          selectedPortion: i.selectedPortion,
          selectedExtras: i.selectedExtras.map((e) => ({ name: e.name })),
          instructions: i.instructions || undefined,
        })),
        notes: isWalkIn
          ? 'Walk-in ticket created by Waiter'
          : `Order taken by Waiter for Table ${orderTableNumber}`,
        collectPaymentNow: false,
      };

      const res = await adminApi.post('/pos/sale', payload);
      setOrderSuccessMsg(
        `🎉 Kitchen ticket #${res.data?.data?.orderNumber || 'OK'} (${orderTableNumber}) sent to KDS as Unpaid Tab!`
      );
      setOrderCart([]);
      setShowOrderModal(false);
      await loadData();
      setTimeout(() => setOrderSuccessMsg(null), 6000);
    } catch (err: any) {
      alert(err?.response?.data?.message || err.message || 'Failed to submit order to kitchen');
    } finally {
      setOrderSubmitting(false);
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    foods.forEach((f) => {
      if (f.category) set.add(f.category);
    });
    return ['all', ...Array.from(set)];
  }, [foods]);

  const filteredFoods = useMemo(() => {
    return foods.filter((f) => {
      if (f.isAvailable === false) return false;
      const matchCat = orderCategory === 'all' || f.category === orderCategory;
      const matchSearch =
        f.name.toLowerCase().includes(orderSearch.toLowerCase()) ||
        (f.description && f.description.toLowerCase().includes(orderSearch.toLowerCase()));
      return matchCat && matchSearch;
    });
  }, [foods, orderCategory, orderSearch]);

  const pendingBuzzers = buzzers.filter((b) => b.status === 'pending');

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-6 lg:p-8 pb-24 sm:pb-8 font-sans select-none">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-3xl">🛎️</span>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight bg-gradient-to-r from-amber-400 to-orange-400 bg-clip-text text-transparent">
                Waiter Service Station
              </h1>
              <p className="text-slate-400 text-xs sm:text-sm mt-0.5 flex items-center gap-2">
                <span>Front-of-house table service, dining tabs &amp; kitchen dispatch</span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    socketConnected
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {socketConnected ? '⚡ Live Socket' : '⏱ Polling'}
                </span>
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <button
            onClick={() => setShowOrderModal(true)}
            className="flex items-center gap-2 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black px-4 py-2.5 rounded-xl text-xs transition shadow-lg shadow-amber-950/40"
          >
            <span>➕</span> Take Table Order
          </button>

          <button
            onClick={() => setAutoRefresh(!autoRefresh)}
            className={`text-xs font-bold px-3 py-2.5 rounded-xl border transition-all ${
              autoRefresh
                ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800'
            }`}
          >
            {autoRefresh ? '🟢 Live Sync' : '⚪ Paused'}
          </button>
          <button
            onClick={loadData}
            className="bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-300 font-semibold px-4 py-2.5 rounded-xl text-xs transition-all"
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* Success Notification Banner */}
      {orderSuccessMsg && (
        <div className="mb-6 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs sm:text-sm font-semibold flex items-center justify-between shadow-xl">
          <span>{orderSuccessMsg}</span>
          <button onClick={() => setOrderSuccessMsg(null)} className="text-emerald-400 font-bold ml-4">
            ✕
          </button>
        </div>
      )}

      {/* KPI Stats Bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
          <p className="text-amber-400 text-xs font-semibold uppercase">Pending Calls</p>
          <p className="text-2xl sm:text-3xl font-black text-amber-400 mt-1">
            {pendingBuzzers.length}
          </p>
        </div>
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
          <p className="text-emerald-400 text-xs font-semibold uppercase">Ready for Pickup</p>
          <p className="text-2xl sm:text-3xl font-black text-emerald-400 mt-1">
            {readyOrders.length}
          </p>
        </div>
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
          <p className="text-blue-400 text-xs font-semibold uppercase">Active Floor Orders</p>
          <p className="text-2xl sm:text-3xl font-black text-blue-400 mt-1">
            {activeOrders.length}
          </p>
        </div>
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
          <p className="text-purple-400 text-xs font-semibold uppercase">Available Tables</p>
          <p className="text-2xl sm:text-3xl font-black text-purple-400 mt-1">
            {tables.filter((t) => t.status === 'available').length}
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex gap-2 border-b border-slate-800 mb-6 overflow-x-auto pb-1">
        <button
          onClick={() => setActiveTab('buzzers')}
          className={`pb-3 px-4 font-bold text-sm whitespace-nowrap transition-all border-b-2 flex items-center gap-2 ${
            activeTab === 'buzzers'
              ? 'border-amber-400 text-amber-300'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <span>🛎️ Customer Calls ({pendingBuzzers.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('readyOrders')}
          className={`pb-3 px-4 font-bold text-sm whitespace-nowrap transition-all border-b-2 flex items-center gap-2 ${
            activeTab === 'readyOrders'
              ? 'border-emerald-400 text-emerald-300'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <span>🍽️ Ready to Serve ({readyOrders.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('tables')}
          className={`pb-3 px-4 font-bold text-sm whitespace-nowrap transition-all border-b-2 flex items-center gap-2 ${
            activeTab === 'tables'
              ? 'border-blue-400 text-blue-300'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <span>🪑 Floor Plan &amp; Tables ({tables.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('orderMenu')}
          className={`pb-3 px-4 font-bold text-sm whitespace-nowrap transition-all border-b-2 flex items-center gap-2 ${
            activeTab === 'orderMenu'
              ? 'border-orange-400 text-orange-300'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <span>📋 Take Table Order &amp; Menu</span>
        </button>
      </div>

      {/* TAB 1: BUZZERS / CALLS */}
      {activeTab === 'buzzers' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {loading && buzzers.length === 0 ? (
            <div className="col-span-full py-16 text-center text-slate-500">
              Loading table buzzers...
            </div>
          ) : buzzers.length === 0 ? (
            <div className="col-span-full py-16 text-center text-slate-500">
              <span className="text-4xl block mb-2">🎉</span>
              No active customer requests. Everything is running smoothly!
            </div>
          ) : (
            buzzers.map((call) => {
              const isPending = call.status === 'pending';
              const isAck = call.status === 'acknowledged' || call.status === 'in_progress';
              const displayNote = call.customerNote || call.note;
              return (
                <motion.div
                  key={call._id}
                  layout
                  className={`border rounded-3xl p-5 flex flex-col justify-between transition-all shadow-xl ${
                    isPending
                      ? 'bg-amber-950/30 border-amber-500/50 shadow-amber-950/20'
                      : isAck
                      ? 'bg-blue-950/20 border-blue-500/40'
                      : 'bg-slate-900/60 border-slate-800 opacity-60'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xl font-black text-white">
                        Table {call.tableNumber}
                      </span>
                      <span
                        className={`text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-full border ${
                          isPending
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 animate-pulse'
                            : isAck
                            ? 'bg-blue-500/20 text-blue-300 border-blue-500/40'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {call.status}
                      </span>
                    </div>

                    <div className="bg-slate-950/60 rounded-2xl p-3 mb-3 border border-slate-800/80">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-base">
                          {call.requestType === 'water'
                            ? '💧'
                            : call.requestType === 'bill'
                            ? '🧾'
                            : call.requestType === 'assistance'
                            ? '🆘'
                            : '🛎️'}
                        </span>
                        <span className="text-xs font-bold uppercase text-slate-300">
                          {call.requestType} Request
                        </span>
                      </div>
                      {displayNote && (
                        <p className="text-xs text-slate-400 italic mt-1">
                          &ldquo;{displayNote}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-slate-800/60 gap-2">
                    <span className="text-[10px] text-slate-500">
                      {new Date(call.createdAt).toLocaleTimeString()}
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          setOrderTableNumber(call.tableNumber);
                          setShowOrderModal(true);
                        }}
                        className="bg-slate-800 hover:bg-slate-700 text-amber-400 px-3 py-1.5 rounded-xl text-xs font-bold transition border border-slate-700"
                        title="Take order for this table"
                      >
                        ➕ Add Food
                      </button>

                      {isPending && (
                        <button
                          onClick={() => handleUpdateBuzzer(call._id, 'acknowledged')}
                          className="bg-amber-600 hover:bg-amber-500 text-white font-extrabold px-3 py-1.5 rounded-xl text-xs transition"
                        >
                          Acknowledge
                        </button>
                      )}
                      {call.status !== 'resolved' && (
                        <button
                          onClick={() => handleUpdateBuzzer(call._id, 'resolved')}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold px-3 py-1.5 rounded-xl text-xs transition"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: KITCHEN READY DISHES + ACTIVE FLOOR TRACKING */}
      {activeTab === 'readyOrders' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {readyOrders.length === 0 ? (
              <div className="col-span-full py-12 text-center text-slate-500 bg-slate-900/40 rounded-3xl border border-slate-800/60">
                <span className="text-4xl block mb-2">👨‍🍳</span>
                No plates waiting for pickup right now.
              </div>
            ) : (
              readyOrders.map((order) => (
                <div
                  key={order._id}
                  className="bg-slate-900/90 border-2 border-emerald-500/40 rounded-3xl p-5 shadow-2xl flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between mb-3 border-b border-slate-800 pb-3">
                      <div>
                        <span className="text-xs font-mono font-bold text-emerald-400">
                          {order.orderNumber}
                        </span>
                        <h3 className="text-xl font-black text-white mt-0.5">
                          Table {order.tableNumber || 'Walk-in'}
                        </h3>
                      </div>
                      <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-black px-2.5 py-1 rounded-full uppercase">
                        Ready to Serve
                      </span>
                    </div>

                    <div className="space-y-2 mb-4">
                      {order.items?.map((it, idx) => (
                        <div
                          key={idx}
                          className="flex justify-between items-center text-sm bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/80"
                        >
                          <span className="text-slate-200 font-semibold">
                            <strong className="text-emerald-400 font-black mr-2">{it.quantity}×</strong>
                            {it.food?.name || 'Dish'}
                          </span>
                          {it.selectedPortion && (
                            <span className="text-xs text-slate-400 font-mono">
                              {it.selectedPortion}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-800 flex items-center justify-between">
                    <span className="text-sm font-black text-slate-200">
                      ETB {Number(order.totalAmount || 0).toFixed(2)}
                    </span>
                    <button
                      onClick={() => handleMarkServed(order._id)}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold px-4 py-2 rounded-xl text-xs transition-all shadow-lg shadow-emerald-950/40"
                    >
                      🍽️ Deliver to Table (Mark Served)
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {activeOrders.length > 0 && (
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-400 mb-3">
                Kitchen Progress for Floor Tables ({activeOrders.length})
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {activeOrders.map((ord) => (
                  <div
                    key={ord._id}
                    className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-amber-400 font-bold">
                          {ord.orderNumber}
                        </span>
                        <span className="text-xs font-bold text-white">
                          Table {ord.tableNumber || 'Walk-in'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {ord.items?.length || 0} items • ETB {Number(ord.totalAmount || 0).toFixed(2)}
                      </p>
                    </div>
                    <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                      {ord.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: TABLES & FLOOR PLAN */}
      {activeTab === 'tables' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {tables.map((table) => {
            const isOccupied =
              table.status === 'occupied' ||
              table.status === 'food_ready' ||
              table.status === 'waiting_for_payment';
            const isAvailable = table.status === 'available';
            return (
              <div
                key={table._id}
                className={`border rounded-3xl p-4 flex flex-col justify-between transition-all ${
                  table.status === 'food_ready'
                    ? 'bg-emerald-950/30 border-emerald-500/60'
                    : table.status === 'waiting_for_payment'
                    ? 'bg-amber-950/30 border-amber-500/50'
                    : isOccupied
                    ? 'bg-blue-950/30 border-blue-500/50'
                    : isAvailable
                    ? 'bg-emerald-950/15 border-emerald-500/30'
                    : 'bg-slate-900/60 border-slate-800'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xl font-black text-white">
                      #{table.tableNumber}
                    </span>
                    <span className="text-xs text-slate-400">
                      👥 {table.capacity}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mb-3">
                    {table.diningArea || table.area || 'Dining Area'}
                  </p>

                  <select
                    value={table.status}
                    onChange={(e) => handleUpdateTableStatus(table._id, e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-amber-500 mb-3"
                  >
                    <option value="available">🟢 Available</option>
                    <option value="occupied">🔵 Occupied</option>
                    <option value="food_ready">🍽️ Food Ready</option>
                    <option value="waiting_for_payment">💳 Waiting for Payment</option>
                    <option value="reserved">🟡 Reserved</option>
                    <option value="cleaning">🧹 Cleaning</option>
                    <option value="out_of_service">🚫 Out of Service</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <button
                    onClick={() => {
                      setOrderTableNumber(table.tableNumber);
                      setShowOrderModal(true);
                    }}
                    className={`w-full font-black py-2 rounded-xl text-xs transition shadow-md flex items-center justify-center gap-1.5 ${
                      isOccupied
                        ? 'bg-gradient-to-r from-blue-500 to-indigo-500 hover:from-blue-400 hover:to-indigo-400 text-white shadow-blue-900/30'
                        : 'bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950'
                    }`}
                  >
                    <span>{isOccupied ? '➕' : '🍽️'}</span>
                    <span>{isOccupied ? 'Add More Food (+)' : 'Take Order'}</span>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => handleFetchTableBill(table)}
                      className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold py-1.5 rounded-xl text-[11px] transition border border-slate-700"
                    >
                      🧾 Tab
                    </button>
                    <button
                      onClick={() => {
                        setTransferSourceTable(table);
                        setTransferDestId('');
                      }}
                      disabled={!isOccupied}
                      className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 font-bold py-1.5 rounded-xl text-[11px] transition border border-slate-700"
                    >
                      ⇄ Move
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 4: DIRECT TAKE ORDER / FOOD MENU EXPLORER */}
      {activeTab === 'orderMenu' && (
        <div className="space-y-6">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 mb-6">
              <div>
                <h3 className="text-xl font-bold text-white">Full Menu &amp; Direct Ordering</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Select dishes and send unpaid kitchen tickets to KDS — Cashier handles final payment
                </p>
              </div>

              <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-2xl px-4 py-2">
                <span className="text-xs text-slate-400">Target Table:</span>
                <select
                  value={orderTableNumber}
                  onChange={(e) => setOrderTableNumber(e.target.value)}
                  className="bg-transparent text-amber-400 font-black text-sm focus:outline-none cursor-pointer"
                >
                  {tables.map((t) => (
                    <option key={t._id} value={t.tableNumber} className="bg-slate-900 text-white">
                      Table #{t.tableNumber} ({t.status})
                    </option>
                  ))}
                  <option value="Walk-in" className="bg-slate-900 text-white">
                    Walk-in Customer
                  </option>
                </select>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mb-6">
              <div className="flex items-center gap-2 overflow-x-auto pb-2 w-full sm:w-auto">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setOrderCategory(cat)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize whitespace-nowrap transition ${
                      orderCategory === cat
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-white'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <input
                type="text"
                placeholder="Search food menu..."
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                className="w-full sm:w-64 bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredFoods.map((food) => (
                <div
                  key={food._id}
                  className="bg-slate-950/70 border border-slate-800/80 rounded-2xl p-4 flex flex-col justify-between hover:border-amber-500/40 transition group"
                >
                  <div>
                    {food.image && (
                      <div className="h-32 rounded-xl overflow-hidden mb-3 bg-slate-900">
                        <img
                          src={food.image}
                          alt={food.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <h4 className="font-bold text-white text-sm leading-snug">{food.name}</h4>
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 bg-slate-900 text-slate-400 rounded-md whitespace-nowrap">
                        {food.category}
                      </span>
                    </div>
                    {food.description && (
                      <p className="text-xs text-slate-400 line-clamp-2 mb-3">
                        {food.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-slate-800 mt-2">
                    <span className="text-base font-black text-amber-400">
                      ETB {food.price}
                    </span>
                    <button
                      onClick={() => handleAddToCart(food)}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-xl text-xs transition flex items-center gap-1 shadow-md shadow-emerald-950/30"
                    >
                      <span>+</span> Add to Table
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* FULL ORDER CREATION MODAL / TICKET SHEET */}
      <AnimatePresence>
        {showOrderModal && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-4xl max-h-[90vh] shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-950">
                <div>
                  <h3 className="text-xl font-black text-white flex items-center gap-2">
                    <span>🍽️</span>
                    <span>
                      Take Order &amp; Fire to Kitchen ({orderTableNumber})
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Creates an unpaid kitchen ticket linked to this table session for KDS preparation
                  </p>
                </div>

                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl">
                    <span className="text-xs text-slate-400">Table:</span>
                    <select
                      value={orderTableNumber}
                      onChange={(e) => setOrderTableNumber(e.target.value)}
                      className="bg-transparent text-amber-400 font-black text-sm focus:outline-none cursor-pointer"
                    >
                      {tables.map((t) => (
                        <option key={t._id} value={t.tableNumber} className="bg-slate-900 text-white">
                          Table #{t.tableNumber}
                        </option>
                      ))}
                      <option value="Walk-in" className="bg-slate-900 text-white">
                        Walk-in
                      </option>
                    </select>
                  </div>

                  <button
                    onClick={() => setShowOrderModal(false)}
                    className="text-slate-400 hover:text-white text-lg p-2 rounded-xl hover:bg-slate-800 transition"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="flex-1 grid grid-cols-1 md:grid-cols-12 overflow-hidden">
                <div className="md:col-span-7 p-4 border-r border-slate-800 flex flex-col overflow-hidden">
                  <div className="flex items-center gap-2 mb-3">
                    <input
                      type="text"
                      placeholder="Quick search dishes..."
                      value={orderSearch}
                      onChange={(e) => setOrderSearch(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 overflow-x-auto pb-2 mb-2">
                    {categories.map((c) => (
                      <button
                        key={c}
                        onClick={() => setOrderCategory(c)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize transition whitespace-nowrap ${
                          orderCategory === c
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-slate-950 text-slate-400 border border-slate-800'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>

                  <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                    {filteredFoods.map((f) => (
                      <div
                        key={f._id}
                        className="p-3 bg-slate-950 rounded-xl border border-slate-800/80 flex items-center justify-between hover:border-slate-700 transition"
                      >
                        <div>
                          <p className="font-bold text-white text-sm">{f.name}</p>
                          <p className="text-[11px] text-amber-400 font-mono font-bold">
                            ETB {f.price}
                            {f.portions && f.portions.length > 0 ? ` • ${f.portions.length} portions` : ''}
                          </p>
                        </div>
                        <button
                          onClick={() => handleAddToCart(f)}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-lg text-xs transition"
                        >
                          + Add
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="md:col-span-5 p-4 flex flex-col justify-between bg-slate-950/60 overflow-hidden">
                  <div className="flex-1 overflow-y-auto pr-1">
                    <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800">
                      <span className="font-bold text-white text-sm">
                        Table #{orderTableNumber} Ticket
                      </span>
                      <span className="text-xs text-slate-400">
                        {orderCart.length} item(s)
                      </span>
                    </div>

                    {orderCart.length === 0 ? (
                      <div className="text-center py-16 text-slate-500 text-xs">
                        <span className="text-3xl block mb-2">🍽️</span>
                        No dishes added yet. Click &ldquo;+ Add&rdquo; from the menu on the left!
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {orderCart.map((item) => {
                          const extrasSum = item.selectedExtras.reduce((s, e) => s + e.price, 0);
                          return (
                            <div
                              key={item.key}
                              className="p-3 bg-slate-900 rounded-xl border border-slate-800 space-y-2"
                            >
                              <div className="flex items-center justify-between">
                                <div>
                                  <p className="font-semibold text-white text-xs">{item.food.name}</p>
                                  <p className="text-[11px] text-slate-400 font-mono">
                                    ETB {item.unitPrice + extrasSum} × {item.quantity} ={' '}
                                    <strong className="text-emerald-400">
                                      ETB {(item.unitPrice + extrasSum) * item.quantity}
                                    </strong>
                                  </p>
                                </div>

                                <div className="flex items-center gap-1.5 bg-slate-950 rounded-lg p-1 border border-slate-800">
                                  <button
                                    onClick={() => handleUpdateQty(item.key, -1)}
                                    className="w-5 h-5 flex items-center justify-center bg-slate-800 rounded text-xs font-bold text-white hover:bg-slate-700"
                                  >
                                    -
                                  </button>
                                  <span className="text-xs font-bold px-1.5">{item.quantity}</span>
                                  <button
                                    onClick={() => handleUpdateQty(item.key, 1)}
                                    className="w-5 h-5 flex items-center justify-center bg-slate-800 rounded text-xs font-bold text-white hover:bg-slate-700"
                                  >
                                    +
                                  </button>
                                </div>
                              </div>

                              {item.food.portions && item.food.portions.length > 0 && (
                                <select
                                  value={item.selectedPortion || ''}
                                  onChange={(e) => handleChangePortion(item.key, e.target.value)}
                                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[11px] text-amber-300"
                                >
                                  {item.food.portions.map((p) => (
                                    <option key={p.name} value={p.name}>
                                      Portion: {p.name} (ETB {p.price})
                                    </option>
                                  ))}
                                </select>
                              )}

                              {item.food.extras && item.food.extras.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {item.food.extras.map((ex) => {
                                    const active = item.selectedExtras.some((e) => e.name === ex.name);
                                    return (
                                      <button
                                        key={ex.name}
                                        type="button"
                                        onClick={() => handleToggleExtra(item.key, ex)}
                                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition ${
                                          active
                                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                            : 'bg-slate-950 text-slate-400 border-slate-800'
                                        }`}
                                      >
                                        +{ex.name} ({ex.price})
                                      </button>
                                    );
                                  })}
                                </div>
                              )}

                              <input
                                type="text"
                                placeholder="Kitchen notes (e.g. no pepper, extra sauce)..."
                                value={item.instructions}
                                onChange={(e) => handleUpdateInstructions(item.key, e.target.value)}
                                className="w-full bg-slate-950 border border-slate-800/80 rounded-lg px-2.5 py-1 text-[11px] text-slate-300 placeholder-slate-600 focus:outline-none focus:border-amber-500"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="pt-4 border-t border-slate-800 mt-4 space-y-3">
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-slate-400 font-medium">Estimated Subtotal (+15% tax at billing):</span>
                      <span className="text-xl font-black text-amber-400 font-mono">
                        ETB {cartSubtotal.toFixed(0)}
                      </span>
                    </div>

                    <button
                      onClick={handleFireOrderToKitchen}
                      disabled={orderSubmitting || orderCart.length === 0}
                      className="w-full py-3 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black rounded-xl text-sm transition disabled:opacity-40 flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20"
                    >
                      {orderSubmitting ? (
                        <span>Firing to Kitchen...</span>
                      ) : (
                        <span>🚀 Fire Unpaid Kitchen Ticket (KDS)</span>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Table Tab / Bill Modal */}
      <AnimatePresence>
        {selectedTableForBill && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4 border-b border-slate-800 pb-3">
                <h3 className="text-xl font-bold text-white">
                  Table #{selectedTableForBill.tableNumber} Dining Tab
                </h3>
                <button
                  onClick={() => setSelectedTableForBill(null)}
                  className="text-slate-400 hover:text-white font-bold"
                >
                  ✕
                </button>
              </div>

              {billLoading ? (
                <p className="text-center text-slate-400 py-6 text-xs">Loading table session...</p>
              ) : billTab && billTab.orders && billTab.orders.length > 0 ? (
                <div className="space-y-4">
                  <div className="max-h-60 overflow-y-auto space-y-3">
                    {billTab.orders.map((order: any) => (
                      <div
                        key={order._id}
                        className="bg-slate-950 p-3 rounded-2xl border border-slate-800 text-xs"
                      >
                        <div className="flex justify-between items-center mb-1">
                          <span className="font-mono text-emerald-400 font-bold">
                            {order.orderNumber}
                          </span>
                          <span className="font-bold text-white">
                            ETB {Number(order.totalAmount || 0).toFixed(2)}
                          </span>
                        </div>
                        <p className="text-slate-400 text-[11px]">
                          {order.items?.length || 0} dishes • Status: {order.status} • Payment:{' '}
                          <span className="text-amber-300 font-semibold">
                            {order.payment?.status || 'unpaid'}
                          </span>
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="pt-3 border-t border-slate-800 space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Session Total:</span>
                      <span>ETB {Number(billTab.totalAmount || 0).toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-emerald-400">
                      <span>Paid Amount:</span>
                      <span>ETB {Number(billTab.paidAmount || 0).toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between items-center pt-1">
                      <span className="font-bold text-slate-200 text-sm">Balance Due:</span>
                      <span className="text-lg font-black text-amber-400">
                        ETB {Number(billTab.balanceDue || 0).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <button
                      onClick={() => {
                        setOrderTableNumber(selectedTableForBill.tableNumber);
                        setSelectedTableForBill(null);
                        setShowOrderModal(true);
                      }}
                      className="py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs transition"
                    >
                      ➕ Add More Food
                    </button>
                    <button
                      disabled={requestingBill}
                      onClick={() => handleRequestBillFromCashier(selectedTableForBill._id)}
                      className="py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold rounded-xl text-xs transition"
                    >
                      {requestingBill ? 'Notifying...' : '🔔 Notify Cashier for Bill'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="text-center py-8">
                  <p className="text-slate-500 text-xs mb-4">No active dining session for this table.</p>
                  <button
                    onClick={() => {
                      setOrderTableNumber(selectedTableForBill.tableNumber);
                      setSelectedTableForBill(null);
                      setShowOrderModal(true);
                    }}
                    className="px-4 py-2 bg-amber-500 text-slate-950 font-bold rounded-xl text-xs"
                  >
                    Open Table &amp; Take Order
                  </button>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Table Transfer Modal */}
      <AnimatePresence>
        {transferSourceTable && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-sm shadow-2xl space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-white">
                  Transfer Table #{transferSourceTable.tableNumber}
                </h3>
                <button
                  onClick={() => setTransferSourceTable(null)}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-slate-400">
                Move all open orders and balance from Table #{transferSourceTable.tableNumber} to an available table:
              </p>
              <select
                value={transferDestId}
                onChange={(e) => setTransferDestId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="">-- Select destination table --</option>
                {tables
                  .filter((t) => t._id !== transferSourceTable._id && t.status === 'available')
                  .map((t) => (
                    <option key={t._id} value={t._id}>
                      Table #{t.tableNumber} ({t.diningArea || t.area || 'Main'}, {t.capacity} seats)
                    </option>
                  ))}
              </select>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setTransferSourceTable(null)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  disabled={!transferDestId || transferring}
                  onClick={handleConfirmTableTransfer}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold"
                >
                  {transferring ? 'Moving...' : 'Confirm Transfer'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Floating Action Button on Mobile */}
      <button
        type="button"
        onClick={() => setShowOrderModal(true)}
        className="fixed bottom-20 right-4 sm:hidden z-40 bg-gradient-to-tr from-amber-500 to-orange-500 text-slate-950 font-black p-3.5 rounded-full shadow-2xl shadow-amber-500/40 active:scale-95 flex items-center justify-center border-2 border-amber-300"
        title="Take New Table Order"
      >
        <span className="text-xl">➕</span>
      </button>

      {/* Floating Cart Indicator */}
      {orderCart.length > 0 && !showOrderModal && (
        <div className="fixed bottom-20 left-4 right-16 sm:left-auto sm:right-6 sm:bottom-6 z-40">
          <motion.button
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            type="button"
            onClick={() => setShowOrderModal(true)}
            className="w-full sm:w-auto px-4 py-3 bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-black rounded-2xl shadow-2xl shadow-emerald-500/30 flex items-center justify-between gap-3 text-xs"
          >
            <div className="flex items-center gap-2">
              <span className="text-base">🛒</span>
              <span>{orderCart.length} dishes in ticket</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono font-black text-sm">ETB {cartSubtotal.toFixed(0)}</span>
              <span>Review &amp; Fire →</span>
            </div>
          </motion.button>
        </div>
      )}

      {/* Sticky Mobile Bottom Navigation Bar */}
      <nav className="sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 p-1.5 flex items-center justify-around shadow-2xl">
        {[
          { id: 'buzzers', label: 'Calls', icon: '🛎️', count: pendingBuzzers.length },
          { id: 'readyOrders', label: 'Pickup Ready', icon: '🍽️', count: readyOrders.length },
          { id: 'tables', label: 'Floor Plan', icon: '🪑', count: null },
          { id: 'orderMenu', label: 'Menu Pad', icon: '📖', count: null },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as any)}
            className={`flex flex-col items-center justify-center py-1.5 px-3 rounded-2xl relative transition ${
              activeTab === tab.id
                ? 'bg-slate-800 text-amber-300 font-extrabold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="text-lg relative">
              {tab.icon}
              {tab.count !== null && tab.count > 0 && (
                <span className="absolute -top-1 -right-2 bg-rose-500 text-white font-mono font-black text-[9px] px-1.5 rounded-full animate-pulse">
                  {tab.count}
                </span>
              )}
            </span>
            <span className="text-[10px] mt-0.5">{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
};

export default WaiterStation;
