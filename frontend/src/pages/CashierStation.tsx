import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { adminApi } from '../services/api';
import { createStaffSocket } from '../services/socket';

interface CashierSale {
  _id: string;
  orderNumber: string;
  orderType: 'dine_in' | 'takeaway' | 'delivery';
  tableNumber?: string;
  totalAmount: number;
  subtotal: number;
  tax: number;
  discount?: number;
  payment: {
    method: 'cash' | 'telebirr' | 'cbebirr' | 'mpesa' | 'card';
    status: 'unpaid' | 'pending' | 'partially_paid' | 'paid' | 'refunded';
    paidAmount?: number;
    balanceDue?: number;
    paidAt?: string;
  };
  items?: {
    food: { name: string; price?: number };
    quantity: number;
    price?: number;
    selectedPortion?: string;
  }[];
  notes?: string;
  createdAt: string;
}

interface UnpaidOrder {
  _id: string;
  orderNumber?: string;
  orderType: string;
  tableNumber?: string;
  totalAmount: number;
  payment?: {
    status: string;
    paidAmount?: number;
    balanceDue?: number;
  };
  items: {
    food: { name: string; price?: number };
    quantity: number;
    price?: number;
  }[];
  createdAt: string;
}

interface CashRegisterSession {
  _id: string;
  cashierName: string;
  openingBalance: number;
  closingBalance?: number;
  expectedClosingBalance?: number;
  cashDifference?: number;
  totalCashSales: number;
  totalDigitalSales: number;
  totalRefunds: number;
  cashMovements?: {
    type: 'cash_in' | 'cash_out';
    amount: number;
    reason: string;
    recordedAt: string;
  }[];
  status: 'open' | 'closed';
  openedAt: string;
  closedAt?: string;
}

const CashierStation = () => {
  const [activeTab, setActiveTab] = useState<'unpaid' | 'transactions' | 'drawer'>('unpaid');
  const [sales, setSales] = useState<CashierSale[]>([]);
  const [unpaidOrders, setUnpaidOrders] = useState<UnpaidOrder[]>([]);
  const [stats, setStats] = useState({ totalOrders: 0, totalRevenue: 0 });
  const [activeRegister, setActiveRegister] = useState<CashRegisterSession | null>(null);
  const [registerHistory, setRegisterHistory] = useState<CashRegisterSession[]>([]);
  const [loading, setLoading] = useState(true);

  // Drawer Inputs
  const [openingInput, setOpeningInput] = useState<number>(1000);
  const [closingInput, setClosingInput] = useState<number>(0);
  const [discrepancyNote, setDiscrepancyNote] = useState('');
  const [movementType, setMovementType] = useState<'cash_in' | 'cash_out'>('cash_out');
  const [movementAmount, setMovementAmount] = useState<string>('');
  const [movementReason, setMovementReason] = useState('');

  // Settlement Modal (Supports Full, Partial & Split Payment)
  const [selectedOrderForPay, setSelectedOrderForPay] = useState<UnpaidOrder | null>(null);
  const [payMethod, setPayMethod] = useState<'cash' | 'telebirr' | 'cbebirr' | 'mpesa' | 'card'>('cash');
  const [paymentAmountInput, setPaymentAmountInput] = useState<number>(0);
  const [cashTendered, setCashTendered] = useState<number>(0);
  const [discountAmount, setDiscountAmount] = useState<number>(0);
  const [digitalRef, setDigitalRef] = useState<string>('');
  const [useSplitMode, setUseSplitMode] = useState(false);
  const [splitRows, setSplitRows] = useState<
    Array<{ method: 'cash' | 'telebirr' | 'cbebirr' | 'mpesa' | 'card'; amount: number; reference: string }>
  >([
    { method: 'cash', amount: 0, reference: '' },
    { method: 'telebirr', amount: 0, reference: '' },
  ]);
  const [settling, setSettling] = useState(false);

  // Receipt & Refund Modals
  const [receiptSale, setReceiptSale] = useState<CashierSale | null>(null);
  const [showRefundModal, setShowRefundModal] = useState<CashierSale | null>(null);
  const [refundReason, setRefundReason] = useState('');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [unpaidRes, salesRes, statsRes, regRes, histRes] = await Promise.all([
        adminApi.get('/pos/unpaid').catch(() => ({ data: { data: { orders: [] } } })),
        adminApi.get('/pos/sales?limit=50').catch(() => ({ data: { data: { orders: [] } } })),
        adminApi
          .get(`/pos/stats?date=${new Date().toISOString().slice(0, 10)}`)
          .catch(() => ({ data: { data: { stats: { totalOrders: 0, totalRevenue: 0 } } } })),
        adminApi.get('/cash-register/active').catch(() => ({ data: { register: null } })),
        adminApi.get('/cash-register/history?limit=10').catch(() => ({ data: { registers: [] } })),
      ]);

      setUnpaidOrders(unpaidRes.data?.data?.orders || []);
      setSales(salesRes.data?.data?.orders || []);
      setStats(statsRes.data?.data?.stats || { totalOrders: 0, totalRevenue: 0 });
      setActiveRegister(regRes.data?.register || null);
      setRegisterHistory(histRes.data?.registers || []);
    } catch (err) {
      console.error('Cashier station load error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 15000);

    const staffUserStr = localStorage.getItem('staffUser');
    const branchId = staffUserStr ? JSON.parse(staffUserStr)?.branchId : undefined;
    const socket = createStaffSocket(branchId, 'cashier');
    if (socket) {
      socket.on('order_created', loadData);
      socket.on('payment_received', loadData);
      socket.on('waiter_called', loadData);
    }

    return () => {
      clearInterval(interval);
      socket?.disconnect();
    };
  }, [loadData]);

  const handleOpenDrawer = async () => {
    try {
      await adminApi.post('/cash-register/open', { openingBalance: Number(openingInput) });
      await loadData();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Failed to open cash register');
    }
  };

  const handleRecordMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRegister) return;
    try {
      await adminApi.post(`/cash-register/${activeRegister._id}/cash-movement`, {
        type: movementType,
        amount: Number(movementAmount),
        reason: movementReason,
      });
      setMovementAmount('');
      setMovementReason('');
      await loadData();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Failed to record cash movement');
    }
  };

  const handleCloseDrawer = async () => {
    if (!activeRegister) return;
    try {
      await adminApi.post(`/cash-register/${activeRegister._id}/close`, {
        closingBalance: Number(closingInput),
        discrepancyNote,
      });
      setDiscrepancyNote('');
      await loadData();
      alert('Cash register closed and reconciled.');
    } catch (err: any) {
      alert(err.response?.data?.message || 'Failed to close register');
    }
  };

  const handleInitiatePayment = (order: UnpaidOrder) => {
    const remaining =
      order.payment?.balanceDue !== undefined
        ? order.payment.balanceDue
        : Math.max(0, order.totalAmount - (order.payment?.paidAmount || 0));

    setSelectedOrderForPay(order);
    setDiscountAmount(0);
    setPaymentAmountInput(remaining);
    setCashTendered(remaining);
    setDigitalRef('');
    setPayMethod('cash');
    setUseSplitMode(false);
    setSplitRows([
      { method: 'cash', amount: Math.floor(remaining / 2), reference: '' },
      { method: 'telebirr', amount: remaining - Math.floor(remaining / 2), reference: '' },
    ]);
  };

  const orderRemainingAfterDiscount = selectedOrderForPay
    ? Math.max(
        0,
        (selectedOrderForPay.payment?.balanceDue ??
          selectedOrderForPay.totalAmount - (selectedOrderForPay.payment?.paidAmount || 0)) -
          discountAmount
      )
    : 0;

  const changeDue = Math.max(0, (cashTendered || 0) - paymentAmountInput);

  const handleConfirmSettlement = async () => {
    if (!selectedOrderForPay) return;
    setSettling(true);
    try {
      const payload = useSplitMode
        ? {
            discount: discountAmount,
            splits: splitRows.filter((r) => r.amount > 0),
          }
        : {
            method: payMethod,
            amount: paymentAmountInput,
            discount: discountAmount,
            reference: digitalRef || undefined,
          };

      const res = await adminApi.post(`/pos/orders/${selectedOrderForPay._id}/pay`, payload);
      const settledSale = res.data?.data?.sale;
      setSelectedOrderForPay(null);
      await loadData();
      if (settledSale) setReceiptSale(settledSale);
    } catch (err: any) {
      alert(err.response?.data?.message || 'Settlement failed');
    } finally {
      setSettling(false);
    }
  };

  const handleProcessRefund = async () => {
    if (!showRefundModal) return;
    try {
      await adminApi.patch(`/pos/sales/${showRefundModal._id}/refund`, {
        reason: refundReason || 'Cashier authorized return',
      });
      setShowRefundModal(null);
      setRefundReason('');
      await loadData();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Refund authorization failed');
    }
  };

  const cashTotal = sales
    .filter((s) => s.payment?.method === 'cash' && s.payment?.status === 'paid')
    .reduce((sum, s) => sum + (s.totalAmount || 0), 0);

  const digitalTotal = sales
    .filter((s) => s.payment?.method !== 'cash' && s.payment?.status === 'paid')
    .reduce((sum, s) => sum + (s.totalAmount || 0), 0);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans select-none pb-20 sm:pb-8">
      <header className="bg-slate-900 border-b border-slate-800 p-4 sm:px-6 sm:py-4 sticky top-0 z-30 shadow-xl backdrop-blur-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 bg-gradient-to-tr from-emerald-500 to-teal-500 rounded-2xl flex items-center justify-center text-2xl shadow-lg shadow-emerald-500/20">
                💰
              </div>
              <div>
                <h1 className="text-white font-extrabold text-lg sm:text-xl tracking-tight leading-none">
                  Cashier &amp; Settlement Desk
                </h1>
                <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5">
                  <span
                    className={`w-2 h-2 rounded-full inline-block ${
                      activeRegister ? 'bg-emerald-500 animate-ping' : 'bg-rose-500'
                    }`}
                  />
                  {activeRegister
                    ? `Register Open (${activeRegister.cashierName})`
                    : 'Register Closed — Open Drawer to Begin'}
                </p>
              </div>
            </div>

            <button
              onClick={loadData}
              className="sm:hidden p-2 bg-slate-800 rounded-xl text-xs text-slate-300"
            >
              🔄
            </button>
          </div>

          <div className="grid grid-cols-3 sm:flex items-center gap-2">
            <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Unpaid Tabs</span>
              <span className="font-mono font-black text-amber-400 text-base">{unpaidOrders.length}</span>
            </div>
            <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Cash Sales</span>
              <span className="font-mono font-black text-emerald-400 text-base">ETB {cashTotal.toFixed(0)}</span>
            </div>
            <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Digital Pay</span>
              <span className="font-mono font-black text-cyan-400 text-base">ETB {digitalTotal.toFixed(0)}</span>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-2">
            <button
              onClick={loadData}
              className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold px-3 py-2 rounded-xl text-xs transition"
            >
              🔄 Refresh
            </button>
          </div>
        </div>

        <div className="flex gap-2 mt-3 pt-3 border-t border-slate-800/80 overflow-x-auto">
          {[
            { id: 'unpaid', label: '💳 Unpaid & Partial Bills', count: unpaidOrders.length },
            { id: 'transactions', label: '🧾 Sales & Refund Ledger', count: sales.length },
            { id: 'drawer', label: '🏧 Cash Drawer & Reconciliation', count: null },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`py-2 px-3.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/25'
                  : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span
                  className={`text-[10px] px-1.5 rounded-full font-black ${
                    activeTab === tab.id ? 'bg-black/30 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 overflow-y-auto">
        {activeTab === 'unpaid' && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white">Authoritative Unpaid &amp; Partial Orders</h2>
                <p className="text-xs text-slate-400">
                  Real balances synced directly from Waiter, QR Dining, and POS orders.
                </p>
              </div>
            </div>

            {loading ? (
              <div className="py-16 text-center text-slate-500">Scanning pending bills...</div>
            ) : unpaidOrders.length === 0 ? (
              <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-8 text-center max-w-md mx-auto">
                <span className="text-4xl block mb-2">🎉</span>
                <h3 className="text-lg font-bold text-white">All Bills Settled!</h3>
                <p className="text-xs text-slate-400 mt-1">
                  No outstanding dine-in or takeaway balances pending settlement.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {unpaidOrders.map((order) => {
                  const balance =
                    order.payment?.balanceDue !== undefined
                      ? order.payment.balanceDue
                      : Math.max(0, order.totalAmount - (order.payment?.paidAmount || 0));

                  return (
                    <div
                      key={order._id}
                      className="bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-3xl p-4 shadow-xl flex flex-col justify-between transition"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-mono font-black text-amber-400 text-base">
                            #{order.orderNumber || order._id.slice(-5).toUpperCase()}
                          </span>
                          {order.tableNumber ? (
                            <span className="px-2.5 py-0.5 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30 font-extrabold text-xs">
                              TABLE {order.tableNumber}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-400 text-xs capitalize">
                              {order.orderType}
                            </span>
                          )}
                        </div>

                        {order.payment?.status === 'partially_paid' && (
                          <div className="mb-2 px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 font-bold">
                            Partially Paid: ETB {(order.payment.paidAmount || 0).toFixed(2)}
                          </div>
                        )}

                        <div className="space-y-1.5 py-2 border-t border-b border-slate-800/80 my-2 max-h-36 overflow-y-auto">
                          {order.items?.map((it, idx) => (
                            <div key={idx} className="flex justify-between text-xs">
                              <span className="text-slate-300">
                                <span className="text-amber-400 font-bold">{it.quantity}×</span> {it.food?.name}
                              </span>
                              <span className="text-slate-400 font-mono">
                                ETB {((it.price || 0) * it.quantity).toFixed(0)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="pt-2">
                        <div className="flex items-center justify-between mb-3">
                          <span className="text-xs text-slate-400 font-medium">Balance Due</span>
                          <span className="font-mono font-black text-lg text-emerald-400">
                            ETB {balance.toFixed(2)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleInitiatePayment(order)}
                          className="w-full py-3 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 active:scale-95 text-slate-950 font-black rounded-xl text-sm transition shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-1.5"
                        >
                          <span>💵</span>
                          <span>Settle &amp; Checkout</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'transactions' && (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-950 text-slate-400 text-[11px] uppercase tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="py-3.5 px-4">Order #</th>
                    <th className="py-3.5 px-3">Type</th>
                    <th className="py-3.5 px-3">Total / Paid</th>
                    <th className="py-3.5 px-3">Method</th>
                    <th className="py-3.5 px-3">Status</th>
                    <th className="py-3.5 px-3">Time</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {sales.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center py-12 text-slate-500">
                        No transactions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    sales.map((sale) => (
                      <tr key={sale._id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 font-mono font-bold text-teal-400">
                          {sale.orderNumber || sale._id.slice(-6).toUpperCase()}
                        </td>
                        <td className="py-3.5 px-3 capitalize text-slate-300 text-xs">
                          {sale.orderType === 'dine_in'
                            ? `🍽️ Table ${sale.tableNumber || ''}`
                            : sale.orderType}
                        </td>
                        <td className="py-3.5 px-3 font-mono font-black text-white text-sm">
                          ETB {Number(sale.totalAmount).toFixed(2)}
                        </td>
                        <td className="py-3.5 px-3">
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-800 text-cyan-300 border border-slate-700">
                            {sale.payment?.method}
                          </span>
                        </td>
                        <td className="py-3.5 px-3">
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                              sale.payment?.status === 'paid'
                                ? 'bg-emerald-500/20 text-emerald-400'
                                : sale.payment?.status === 'refunded'
                                ? 'bg-rose-500/20 text-rose-400'
                                : 'bg-amber-500/20 text-amber-400'
                            }`}
                          >
                            {sale.payment?.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 text-xs text-slate-400 font-mono">
                          {new Date(sale.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-3.5 px-4 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => setReceiptSale(sale)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg"
                          >
                            🖨️ Receipt
                          </button>
                          {(sale.payment?.status === 'paid' || sale.payment?.status === 'partially_paid') && (
                            <button
                              type="button"
                              onClick={() => setShowRefundModal(sale)}
                              className="text-xs bg-rose-600/10 hover:bg-rose-600 text-rose-400 hover:text-white px-2.5 py-1 rounded-lg border border-rose-500/30 font-semibold"
                            >
                              Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'drawer' && (
          <div className="space-y-6 max-w-5xl mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-xl">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-bold text-white flex items-center gap-2">
                    <span>🏧</span>
                    <span>{activeRegister ? 'Open Register Session' : 'Start New Register Shift'}</span>
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                      activeRegister ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                    }`}
                  >
                    {activeRegister ? 'Open' : 'Closed'}
                  </span>
                </div>

                {!activeRegister ? (
                  <div className="space-y-4">
                    <p className="text-xs text-slate-400">
                      Open your register session in the database by counting your opening cash float.
                    </p>
                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">
                        Opening Cash Float (ETB)
                      </label>
                      <input
                        type="number"
                        value={openingInput}
                        onChange={(e) => setOpeningInput(parseFloat(e.target.value) || 0)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white text-lg font-bold"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleOpenDrawer}
                      className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3.5 rounded-xl transition"
                    >
                      🔓 Open Cash Register
                    </button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-2 text-xs">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Opened At:</span>
                        <span className="text-white font-mono">
                          {new Date(activeRegister.openedAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Opening Float:</span>
                        <span className="text-emerald-400 font-bold">
                          ETB {activeRegister.openingBalance.toFixed(2)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Recorded Cash Sales:</span>
                        <span className="text-white font-bold">
                          ETB {(activeRegister.totalCashSales || 0).toFixed(2)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Digital Sales (Shift):</span>
                        <span className="text-cyan-400 font-bold">
                          ETB {(activeRegister.totalDigitalSales || 0).toFixed(2)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Cash Refunds:</span>
                        <span className="text-rose-400 font-bold">
                          -ETB {(activeRegister.totalRefunds || 0).toFixed(2)}
                        </span>
                      </div>
                      <div className="border-t border-slate-800 pt-2 flex justify-between text-sm font-black">
                        <span className="text-slate-200">Expected Cash In Drawer:</span>
                        <span className="text-emerald-400 font-mono">
                          ETB {(activeRegister.expectedClosingBalance ?? activeRegister.openingBalance).toFixed(2)}
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">
                        Counted Cash at Closing (ETB)
                      </label>
                      <input
                        type="number"
                        value={closingInput || ''}
                        onChange={(e) => setClosingInput(parseFloat(e.target.value) || 0)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white font-bold text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">
                        Reconciliation / Variance Note
                      </label>
                      <input
                        type="text"
                        value={discrepancyNote}
                        onChange={(e) => setDiscrepancyNote(e.target.value)}
                        placeholder="Optional variance explanation..."
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-white text-xs"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleCloseDrawer}
                      className="w-full bg-rose-600 hover:bg-rose-500 text-white font-bold py-3 rounded-xl text-sm"
                    >
                      🔒 Close &amp; Reconcile Register Shift
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-6">
                {activeRegister && (
                  <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-xl">
                    <h3 className="text-base font-bold text-white mb-3">Cash In / Cash Out Ledger</h3>
                    <form onSubmit={handleRecordMovement} className="space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={movementType}
                          onChange={(e) => setMovementType(e.target.value as any)}
                          className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white"
                        >
                          <option value="cash_out">Cash Out (Paid Out)</option>
                          <option value="cash_in">Cash In (Float Top-up)</option>
                        </select>
                        <input
                          type="number"
                          required
                          min="1"
                          value={movementAmount}
                          onChange={(e) => setMovementAmount(e.target.value)}
                          placeholder="Amount (ETB)"
                          className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white"
                        />
                      </div>
                      <input
                        type="text"
                        required
                        value={movementReason}
                        onChange={(e) => setMovementReason(e.target.value)}
                        placeholder="Reason (e.g. Emergency ice delivery, Petty cash)"
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white"
                      />
                      <button
                        type="submit"
                        className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 font-bold rounded-xl"
                      >
                        Record Cash Movement
                      </button>
                    </form>

                    {activeRegister.cashMovements && activeRegister.cashMovements.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-slate-800 space-y-1.5 max-h-32 overflow-y-auto text-xs">
                        {activeRegister.cashMovements.map((m, i) => (
                          <div key={i} className="flex justify-between text-slate-300">
                            <span>
                              {m.type === 'cash_in' ? '➕' : '➖'} {m.reason}
                            </span>
                            <span className="font-mono font-bold">
                              {m.type === 'cash_in' ? '+' : '-'}ETB {m.amount}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-xl">
                  <div className="flex justify-between items-center mb-3">
                    <h3 className="text-base font-bold text-white">Recent Register Shifts</h3>
                    <span className="text-xs text-slate-400">{stats.totalOrders} Paid Today</span>
                  </div>
                  <div className="space-y-2 max-h-52 overflow-y-auto text-xs">
                    {registerHistory.length === 0 ? (
                      <p className="text-slate-500">No shift history recorded yet.</p>
                    ) : (
                      registerHistory.map((reg) => (
                        <div key={reg._id} className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center">
                          <div>
                            <p className="font-bold text-white">{reg.cashierName}</p>
                            <p className="text-[10px] text-slate-500">
                              {new Date(reg.openedAt).toLocaleString()}
                            </p>
                          </div>
                          <div className="text-right">
                            <span
                              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                reg.status === 'open'
                                  ? 'bg-emerald-500/20 text-emerald-400'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {reg.status}
                            </span>
                            {reg.closingBalance !== undefined && (
                              <p className="font-mono text-[11px] text-slate-300 mt-1">
                                Closed: ETB {reg.closingBalance.toFixed(2)} (Diff: {(reg.cashDifference || 0).toFixed(2)})
                              </p>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* SETTLEMENT MODAL (Full / Partial / Split) */}
      <AnimatePresence>
        {selectedOrderForPay && (
          <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-lg shadow-2xl max-h-[92vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
                <div>
                  <h3 className="text-xl font-bold text-white">Settle Order Payment</h3>
                  <p className="text-xs text-slate-400">
                    Order #{selectedOrderForPay.orderNumber || selectedOrderForPay._id.slice(-5).toUpperCase()}
                    {selectedOrderForPay.tableNumber && ` • Table ${selectedOrderForPay.tableNumber}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOrderForPay(null)}
                  className="w-8 h-8 rounded-full bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center font-bold"
                >
                  ✕
                </button>
              </div>

              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 mb-4 flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-400 block">Remaining Balance Due</span>
                  <span className="text-[11px] text-emerald-400 font-medium">
                    Discount Applied: ETB {discountAmount.toFixed(2)}
                  </span>
                </div>
                <span className="font-mono font-black text-2xl text-emerald-400">
                  ETB {orderRemainingAfterDiscount.toFixed(2)}
                </span>
              </div>

              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2 text-xs">
                  <label className="text-slate-400">Discount (ETB):</label>
                  <input
                    type="number"
                    min="0"
                    value={discountAmount}
                    onChange={(e) => {
                      const d = Math.max(0, Number(e.target.value) || 0);
                      setDiscountAmount(d);
                      const baseBal =
                        selectedOrderForPay.payment?.balanceDue ??
                        selectedOrderForPay.totalAmount - (selectedOrderForPay.payment?.paidAmount || 0);
                      const rem = Math.max(0, baseBal - d);
                      setPaymentAmountInput(rem);
                      setCashTendered(rem);
                    }}
                    className="w-24 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-white font-mono"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setUseSplitMode(!useSplitMode)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    useSplitMode
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-slate-950 border-slate-800 text-slate-300'
                  }`}
                >
                  {useSplitMode ? '✓ Split Payment Active' : 'Split Payment'}
                </button>
              </div>

              {useSplitMode ? (
                <div className="space-y-3 mb-5 bg-slate-950 p-4 rounded-2xl border border-slate-800">
                  <p className="text-xs font-bold text-white">Split Payment Breakdown</p>
                  {splitRows.map((row, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center text-xs">
                      <select
                        value={row.method}
                        onChange={(e) => {
                          const next = [...splitRows];
                          next[idx].method = e.target.value as any;
                          setSplitRows(next);
                        }}
                        className="col-span-4 bg-slate-900 border border-slate-800 rounded-lg px-2 py-2 text-white"
                      >
                        <option value="cash">Cash</option>
                        <option value="telebirr">Telebirr</option>
                        <option value="cbebirr">CBE Birr</option>
                        <option value="mpesa">M-Pesa</option>
                        <option value="card">Card</option>
                      </select>
                      <input
                        type="number"
                        value={row.amount}
                        onChange={(e) => {
                          const next = [...splitRows];
                          next[idx].amount = Number(e.target.value) || 0;
                          setSplitRows(next);
                        }}
                        className="col-span-4 bg-slate-900 border border-slate-800 rounded-lg px-2 py-2 text-white font-mono"
                        placeholder="Amount"
                      />
                      <input
                        type="text"
                        value={row.reference}
                        onChange={(e) => {
                          const next = [...splitRows];
                          next[idx].reference = e.target.value;
                          setSplitRows(next);
                        }}
                        className="col-span-4 bg-slate-900 border border-slate-800 rounded-lg px-2 py-2 text-white font-mono"
                        placeholder="Ref #"
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <div className="mb-4">
                    <label className="block text-[11px] text-slate-400 uppercase font-bold mb-1.5">
                      Payment Method
                    </label>
                    <div className="grid grid-cols-5 gap-1.5">
                      {[
                        { id: 'cash', label: 'Cash', icon: '💵' },
                        { id: 'telebirr', label: 'Telebirr', icon: '📱' },
                        { id: 'cbebirr', label: 'CBE', icon: '🏦' },
                        { id: 'mpesa', label: 'M-Pesa', icon: '📲' },
                        { id: 'card', label: 'Card', icon: '💳' },
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setPayMethod(m.id as any)}
                          className={`p-2 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1 ${
                            payMethod === m.id
                              ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          <span className="text-base">{m.icon}</span>
                          <span className="text-[10px] font-bold">{m.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mb-4">
                    <div className="flex justify-between items-center mb-1">
                      <label className="text-xs font-semibold text-slate-300">
                        Amount Collecting Now (Partial or Full)
                      </label>
                      <button
                        type="button"
                        onClick={() => setPaymentAmountInput(orderRemainingAfterDiscount)}
                        className="text-[11px] text-emerald-400 font-bold hover:underline"
                      >
                        Full Balance (ETB {orderRemainingAfterDiscount.toFixed(2)})
                      </button>
                    </div>
                    <input
                      type="number"
                      value={paymentAmountInput}
                      onChange={(e) => setPaymentAmountInput(Number(e.target.value) || 0)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white font-mono font-bold text-lg"
                    />
                  </div>

                  {payMethod === 'cash' ? (
                    <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2 mb-5">
                      <label className="text-xs font-semibold text-slate-300 block">Cash Tendered</label>
                      <input
                        type="number"
                        value={cashTendered || ''}
                        onChange={(e) => setCashTendered(parseFloat(e.target.value) || 0)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-4 py-2 text-white font-mono font-bold"
                      />
                      <div className="flex justify-between pt-2 border-t border-slate-800 text-xs">
                        <span className="text-slate-400 font-bold">Change Due:</span>
                        <span className="font-mono font-black text-amber-400 text-base">
                          ETB {changeDue.toFixed(2)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2 mb-5">
                      <label className="text-xs font-semibold text-slate-300 block">
                        Provider Transaction Reference #
                      </label>
                      <input
                        type="text"
                        placeholder="Enter SMS / Bank reference..."
                        value={digitalRef}
                        onChange={(e) => setDigitalRef(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2 text-white text-xs font-mono"
                      />
                    </div>
                  )}
                </>
              )}

              <button
                type="button"
                disabled={settling}
                onClick={handleConfirmSettlement}
                className="w-full py-4 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-slate-950 font-black rounded-2xl shadow-xl text-sm transition"
              >
                {settling ? 'Recording Payment...' : 'Confirm & Record Payment ✓'}
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* PRINTABLE RECEIPT MODAL */}
      <AnimatePresence>
        {receiptSale && (
          <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white text-slate-950 rounded-3xl p-6 w-full max-w-sm shadow-2xl font-mono text-xs"
            >
              <div className="text-center pb-3 border-b-2 border-dashed border-slate-300">
                <h4 className="font-extrabold text-base tracking-wider uppercase">FoodHub ERP</h4>
                <p className="text-[11px] text-slate-500">Official Receipt</p>
              </div>

              <div className="py-2 border-b-2 border-dashed border-slate-300 space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span>Order #:</span>
                  <span className="font-bold">{receiptSale.orderNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span>Status:</span>
                  <span className="uppercase font-bold">{receiptSale.payment?.status}</span>
                </div>
                <div className="flex justify-between">
                  <span>Method:</span>
                  <span className="uppercase font-bold">{receiptSale.payment?.method}</span>
                </div>
                {receiptSale.tableNumber && (
                  <div className="flex justify-between">
                    <span>Table:</span>
                    <span className="font-bold">Table {receiptSale.tableNumber}</span>
                  </div>
                )}
              </div>

              <div className="py-2.5 border-b-2 border-dashed border-slate-300 space-y-1">
                {receiptSale.items?.map((it, idx) => (
                  <div key={idx} className="flex justify-between">
                    <span>{it.quantity}x {it.food?.name}</span>
                    <span>ETB {((it.price || it.food?.price || 0) * it.quantity).toFixed(2)}</span>
                  </div>
                ))}
              </div>

              <div className="py-2 border-b-2 border-dashed border-slate-300 space-y-1">
                <div className="flex justify-between font-black text-sm">
                  <span>TOTAL:</span>
                  <span>ETB {receiptSale.totalAmount.toFixed(2)}</span>
                </div>
              </div>

              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 py-2.5 bg-slate-900 text-white font-bold rounded-xl text-xs"
                >
                  🖨️ Print
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptSale(null)}
                  className="flex-1 py-2.5 bg-slate-200 text-slate-800 font-bold rounded-xl text-xs"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* REFUND MODAL */}
      <AnimatePresence>
        {showRefundModal && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md shadow-2xl"
            >
              <h3 className="text-lg font-bold text-white mb-2">Authorized Refund / Void</h3>
              <p className="text-xs text-slate-400 mb-4">
                Order <strong className="text-white font-mono">{showRefundModal.orderNumber}</strong> • ETB {showRefundModal.totalAmount}
              </p>

              <input
                type="text"
                required
                placeholder="Refund justification note (required for audit)"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-xs mb-4"
              />

              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowRefundModal(null)}
                  className="px-4 py-2 text-slate-400 font-semibold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleProcessRefund}
                  className="bg-rose-600 hover:bg-rose-500 text-white font-bold px-4 py-2 rounded-xl text-xs"
                >
                  Confirm Refund
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default CashierStation;
