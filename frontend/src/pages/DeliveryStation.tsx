import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useSelector } from 'react-redux';
import type { RootState } from '../store/store';
import { adminApi } from '../services/api';
import { createStaffSocket } from '../services/socket';

interface DeliveryAssignmentItem {
  _id: string;
  orderId: {
    _id: string;
    orderNumber?: string;
    totalAmount: number;
    payment?: { method: string; status: string };
    items?: { food: { name: string }; quantity: number; selectedPortion?: string }[];
    notes?: string;
  };
  driverId?: { _id: string; name: string; phone?: string; employeeId?: string };
  driverName?: string;
  customerName: string;
  customerPhone?: string;
  deliveryAddress: string;
  deliveryNotes?: string;
  status: 'pending' | 'assigned' | 'accepted' | 'picked_up' | 'in_transit' | 'delivered' | 'failed' | 'cancelled';
  failureReason?: string;
  createdAt: string;
}

interface UnassignedOrder {
  _id: string;
  orderNumber?: string;
  deliveryAddress?: string;
  phone?: string;
  totalAmount: number;
  status: string;
  user?: { name: string; phone?: string };
  items?: { food: { name: string }; quantity: number }[];
  createdAt: string;
}

interface DriverOption {
  _id: string;
  name: string;
  phone?: string;
  employeeId?: string;
}

const DeliveryStation = () => {
  const { staffUser } = useSelector((state: RootState) => state.staffAuth);
  const { admin } = useSelector((state: RootState) => state.auth);
  const currentUser = staffUser || admin;
  const isDispatcher =
    currentUser?.role &&
    ['delivery_manager', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'].includes(
      currentUser.role
    );

  const [assignments, setAssignments] = useState<DeliveryAssignmentItem[]>([]);
  const [unassignedOrders, setUnassignedOrders] = useState<UnassignedOrder[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'active' | 'unassigned' | 'history'>('active');

  // Assign Driver Modal (Dispatcher)
  const [assigningOrder, setAssigningOrder] = useState<UnassignedOrder | null>(null);
  const [selectedDriverId, setSelectedDriverId] = useState('');
  const [assignNotes, setAssignNotes] = useState('');

  // Failure Reason Modal (Driver)
  const [issueAssignment, setIssueAssignment] = useState<DeliveryAssignmentItem | null>(null);
  const [issueReason, setIssueReason] = useState('Customer unreachable by phone');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const calls: Promise<any>[] = [adminApi.get('/delivery-dispatch')];
      if (isDispatcher) {
        calls.push(adminApi.get('/delivery-dispatch/drivers').catch(() => ({ data: { drivers: [] } })));
      }
      const [dispatchRes, driversRes] = await Promise.all(calls);
      setAssignments(dispatchRes.data?.assignments || []);
      setUnassignedOrders(dispatchRes.data?.unassignedOrders || []);
      if (driversRes) {
        const list = driversRes.data?.drivers || [];
        setDrivers(list);
        if (list.length > 0 && !selectedDriverId) {
          setSelectedDriverId(list[0]._id);
        }
      }
    } catch (err) {
      console.error('Delivery dispatch load error:', err);
    } finally {
      setLoading(false);
    }
  }, [isDispatcher, selectedDriverId]);

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 15000);

    const socket = createStaffSocket(currentUser?.branchId, 'delivery');
    if (socket) {
      socket.on('delivery_assigned', loadData);
      socket.on('delivery_status_updated', loadData);
    }

    return () => {
      clearInterval(interval);
      socket?.disconnect();
    };
  }, [loadData, currentUser?.branchId]);

  const handleAssignDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningOrder || !selectedDriverId) return;
    try {
      await adminApi.post('/delivery-dispatch/assign', {
        orderId: assigningOrder._id,
        driverId: selectedDriverId,
        deliveryNotes: assignNotes,
      });
      setAssigningOrder(null);
      setAssignNotes('');
      await loadData();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Driver assignment failed');
    }
  };

  const handleUpdateStatus = async (assignmentId: string, status: string, failureReason?: string) => {
    try {
      await adminApi.put(`/delivery-dispatch/${assignmentId}/status`, {
        status,
        failureReason,
      });
      setIssueAssignment(null);
      await loadData();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Status update failed');
    }
  };

  const activeAssignments = assignments.filter((a) =>
    ['pending', 'assigned', 'accepted', 'picked_up', 'in_transit'].includes(a.status)
  );
  const historyAssignments = assignments.filter((a) =>
    ['delivered', 'failed', 'cancelled'].includes(a.status)
  );

  const displayedAssignments =
    activeTab === 'active' ? activeAssignments : historyAssignments;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans select-none pb-20 sm:pb-8">
      <header className="bg-slate-900 border-b border-slate-800 p-4 sm:px-6 sm:py-4 sticky top-0 z-30 shadow-xl backdrop-blur-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 bg-gradient-to-tr from-blue-500 to-indigo-500 rounded-2xl flex items-center justify-center text-2xl shadow-lg shadow-blue-500/20">
                🛵
              </div>
              <div>
                <h1 className="text-white font-extrabold text-lg sm:text-xl tracking-tight leading-none">
                  {isDispatcher ? 'Delivery Dispatch Center' : 'Courier Driver Workspace'}
                </h1>
                <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping inline-block" />
                  {isDispatcher
                    ? 'Assign Drivers • Monitor Live Transit • Handle Failed Deliveries'
                    : 'Your Assigned Deliveries • 1-Tap Maps & Call'}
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
            {isDispatcher && (
              <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Unassigned</span>
                <span className="font-mono font-black text-amber-400 text-base">{unassignedOrders.length}</span>
              </div>
            )}
            <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Active Runs</span>
              <span className="font-mono font-black text-blue-400 text-base">{activeAssignments.length}</span>
            </div>
            <div className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-center">
              <span className="text-[10px] text-slate-400 block uppercase font-bold">History</span>
              <span className="font-mono font-black text-emerald-400 text-base">{historyAssignments.length}</span>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-2">
            <button
              type="button"
              onClick={loadData}
              className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold px-3 py-2 rounded-xl text-xs transition"
            >
              🔄 Refresh
            </button>
          </div>
        </div>

        <div className="flex gap-2 mt-3 pt-3 border-t border-slate-800/80 overflow-x-auto">
          <button
            onClick={() => setActiveTab('active')}
            className={`py-2 px-3.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'active'
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/25'
                : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            <span>🛵 Active Deliveries</span>
            <span className="text-[10px] px-1.5 rounded-full bg-black/30 font-black">
              {activeAssignments.length}
            </span>
          </button>

          {isDispatcher && (
            <button
              onClick={() => setActiveTab('unassigned')}
              className={`py-2 px-3.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
                activeTab === 'unassigned'
                  ? 'bg-amber-500 text-slate-950 shadow-md'
                  : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              <span>📦 Unassigned Orders</span>
              <span className="text-[10px] px-1.5 rounded-full bg-black/30 text-white font-black">
                {unassignedOrders.length}
              </span>
            </button>
          )}

          <button
            onClick={() => setActiveTab('history')}
            className={`py-2 px-3.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'history'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            <span>✅ History &amp; Failed</span>
            <span className="text-[10px] px-1.5 rounded-full bg-black/30 font-black">
              {historyAssignments.length}
            </span>
          </button>
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 overflow-y-auto">
        {loading ? (
          <div className="py-16 text-center text-slate-500">Syncing delivery dispatch queue...</div>
        ) : activeTab === 'unassigned' && isDispatcher ? (
          unassignedOrders.length === 0 ? (
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-8 text-center max-w-md mx-auto">
              <span className="text-4xl block mb-2">📦</span>
              <h3 className="text-lg font-bold text-white">No Unassigned Delivery Orders</h3>
              <p className="text-xs text-slate-400 mt-1">All pending delivery orders have a courier assigned.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {unassignedOrders.map((ord) => (
                <div key={ord._id} className="bg-slate-900 border border-amber-500/30 rounded-3xl p-5 shadow-xl flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3">
                      <div>
                        <span className="font-mono font-black text-amber-400 text-base">
                          #{ord.orderNumber || ord._id.slice(-5).toUpperCase()}
                        </span>
                        <p className="text-xs font-bold text-white mt-0.5">{ord.user?.name || 'Delivery Customer'}</p>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold uppercase">
                        Needs Driver
                      </span>
                    </div>

                    <div className="bg-slate-950 p-3 rounded-2xl border border-slate-800 text-xs mb-3">
                      <p className="text-slate-400 font-bold text-[10px] uppercase">Drop-off Address</p>
                      <p className="text-white font-semibold mt-0.5">{ord.deliveryAddress || 'Address on file'}</p>
                      {(ord.phone || ord.user?.phone) && (
                        <p className="text-slate-400 font-mono mt-1">📞 {ord.phone || ord.user?.phone}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs text-slate-400">Order Total</span>
                      <span className="font-mono font-black text-white text-base">ETB {ord.totalAmount}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAssigningOrder(ord)}
                      className="w-full py-3 bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 font-black rounded-xl text-xs shadow-lg"
                    >
                      🛵 Assign Driver
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : displayedAssignments.length === 0 ? (
          <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-8 text-center max-w-md mx-auto">
            <span className="text-4xl block mb-2">🛵</span>
            <h3 className="text-lg font-bold text-white">No Deliveries in Queue</h3>
            <p className="text-xs text-slate-400 mt-1">
              {activeTab === 'active'
                ? 'No active runs assigned right now.'
                : 'No completed or failed deliveries yet.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {displayedAssignments.map((a) => {
              const ord = a.orderId;
              const isPaid = ord?.payment?.status === 'paid';
              return (
                <div
                  key={a._id}
                  className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800/80 mb-3">
                      <div>
                        <span className="font-mono font-black text-blue-400 text-base">
                          #{ord?.orderNumber || ord?._id?.slice(-5).toUpperCase() || a._id.slice(-5).toUpperCase()}
                        </span>
                        <p className="text-xs font-bold text-white mt-0.5">{a.customerName}</p>
                        {isDispatcher && a.driverName && (
                          <p className="text-[11px] text-emerald-400 font-medium">
                            Courier: {a.driverName}
                          </p>
                        )}
                      </div>

                      <div className="text-right">
                        <span
                          className={`text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-full border ${
                            a.status === 'delivered'
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                              : a.status === 'failed' || a.status === 'cancelled'
                              ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                              : 'bg-blue-500/20 text-blue-300 border-blue-500/30'
                          }`}
                        >
                          {a.status.replace(/_/g, ' ')}
                        </span>
                        {ord && (
                          <span className={`block text-[10px] font-bold mt-1 ${isPaid ? 'text-emerald-400' : 'text-amber-400'}`}>
                            {isPaid ? '✓ Paid Online' : '⚠️ Cash on Delivery'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2 mb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">📍 Drop-off</span>
                          <p className="text-white text-xs font-bold mt-0.5">{a.deliveryAddress}</p>
                        </div>
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.deliveryAddress)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1 bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white rounded-lg text-xs font-bold border border-blue-500/30 transition"
                        >
                          🗺️ Maps
                        </a>
                      </div>

                      {a.customerPhone && (
                        <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between">
                          <span className="text-xs text-slate-400 font-mono">📞 {a.customerPhone}</span>
                          <a
                            href={`tel:${a.customerPhone}`}
                            className="px-3 py-1 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white rounded-lg text-xs font-bold border border-emerald-500/30 transition"
                          >
                            Call 📞
                          </a>
                        </div>
                      )}
                    </div>

                    {a.deliveryNotes && (
                      <p className="text-[11px] text-amber-300 bg-amber-500/10 p-2 rounded-xl mb-2">
                        💬 {a.deliveryNotes}
                      </p>
                    )}
                    {a.failureReason && (
                      <p className="text-[11px] text-rose-300 bg-rose-500/10 p-2 rounded-xl mb-2">
                        ⚠️ Failure reason: {a.failureReason}
                      </p>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-800/80">
                    {ord && (
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-xs text-slate-400">Order Total</span>
                        <span className="font-mono font-black text-lg text-white">
                          ETB {Number(ord.totalAmount).toFixed(0)}
                        </span>
                      </div>
                    )}

                    {a.status === 'assigned' && (
                      <button
                        type="button"
                        onClick={() => handleUpdateStatus(a._id, 'picked_up')}
                        className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-black rounded-xl text-xs"
                      >
                        📦 Confirm Pickup from Kitchen
                      </button>
                    )}

                    {a.status === 'picked_up' && (
                      <button
                        type="button"
                        onClick={() => handleUpdateStatus(a._id, 'in_transit')}
                        className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-black rounded-xl text-xs"
                      >
                        🛵 Start Transit (On The Way)
                      </button>
                    )}

                    {(a.status === 'in_transit' || a.status === 'accepted') && (
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={() => handleUpdateStatus(a._id, 'delivered')}
                          className="col-span-2 py-3 bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-black rounded-xl text-xs"
                        >
                          ✅ Confirm Delivered
                        </button>
                        <button
                          type="button"
                          onClick={() => setIssueAssignment(a)}
                          className="py-3 bg-slate-800 hover:bg-rose-900/50 text-slate-400 hover:text-rose-300 font-bold rounded-xl text-xs"
                        >
                          Failed
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* ASSIGN DRIVER MODAL */}
      <AnimatePresence>
        {assigningOrder && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md shadow-2xl"
            >
              <h3 className="text-lg font-bold text-white mb-1">Assign Courier Driver</h3>
              <p className="text-xs text-slate-400 mb-4">
                Order #{assigningOrder.orderNumber || assigningOrder._id.slice(-5).toUpperCase()}
              </p>

              <form onSubmit={handleAssignDriver} className="space-y-4 text-xs">
                <div>
                  <label className="block font-semibold text-slate-400 mb-1">Select Active Branch Driver</label>
                  <select
                    required
                    value={selectedDriverId}
                    onChange={(e) => setSelectedDriverId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white"
                  >
                    {drivers.length === 0 ? (
                      <option value="">No active drivers available in branch</option>
                    ) : (
                      drivers.map((d) => (
                        <option key={d._id} value={d._id}>
                          {d.name} ({d.phone || d.employeeId || 'Driver'})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-400 mb-1">Delivery Instructions</label>
                  <input
                    type="text"
                    value={assignNotes}
                    onChange={(e) => setAssignNotes(e.target.value)}
                    placeholder="Gate code, call upon arrival..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAssigningOrder(null)}
                    className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!selectedDriverId}
                    className="px-4 py-2 bg-amber-500 text-slate-950 font-bold rounded-xl disabled:opacity-40"
                  >
                    Dispatch Driver
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* REPORT FAILED DELIVERY MODAL */}
      <AnimatePresence>
        {issueAssignment && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md shadow-2xl"
            >
              <h3 className="text-lg font-bold text-white mb-2">Report Failed Delivery</h3>
              <div className="space-y-4">
                <select
                  value={issueReason}
                  onChange={(e) => setIssueReason(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white text-xs"
                >
                  <option value="Customer unreachable by phone">Customer unreachable by phone</option>
                  <option value="Wrong delivery address provided">Wrong delivery address provided</option>
                  <option value="Customer refused parcel">Customer refused parcel</option>
                  <option value="Road blocked / emergency">Road blocked / emergency</option>
                </select>
              </div>
              <div className="flex items-center gap-2 justify-end mt-6">
                <button
                  type="button"
                  onClick={() => setIssueAssignment(null)}
                  className="px-4 py-2 text-slate-400 font-semibold text-xs"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => handleUpdateStatus(issueAssignment._id, 'failed', issueReason)}
                  className="bg-rose-600 hover:bg-rose-500 text-white font-bold px-4 py-2 rounded-xl text-xs"
                >
                  Confirm Failed Delivery
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default DeliveryStation;
