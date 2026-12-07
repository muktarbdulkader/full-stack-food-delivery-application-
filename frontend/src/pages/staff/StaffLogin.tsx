import { useState, useEffect } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { setStaffCredentials } from '../../store/staffAuthSlice';
import { setAdminCredentials } from '../../store/authSlice';
import { staffAuthService } from '../../services/staffAuth.service';

interface WorkspaceOption {
  id: string;
  label: string;
  path: string;
  icon: string;
  desc: string;
}

export default function StaffLogin() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Multi-workspace selection state
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [authenticatedUser, setAuthenticatedUser] = useState<any>(null);
  const [authorizedWorkspaces, setAuthorizedWorkspaces] = useState<WorkspaceOption[]>([]);

  // Password reset modal state
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [resetStep, setResetStep] = useState<'request' | 'complete'>('request');
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [devResetHint, setDevResetHint] = useState<string | null>(null);

  useEffect(() => {
    const rt = searchParams.get('resetToken');
    if (rt) {
      setResetToken(rt);
      setResetStep('complete');
      setShowForgotModal(true);
    }
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const data = await staffAuthService.login(email, password);
      dispatch(
        setStaffCredentials({
          user: data.user,
          token: data.token,
          refreshToken: data.refreshToken,
        })
      );

      // Sync admin credentials slice if user is authorized for /admin
      const adminRoles = ['business_owner', 'super_admin', 'admin', 'restaurant_admin', 'branch_manager', 'accountant', 'hr_manager', 'inventory_manager'];
      if (adminRoles.includes(data.user.role)) {
        dispatch(
          setAdminCredentials({
            user: {
              id: data.user._id,
              _id: data.user._id,
              name: data.user.name,
              email: data.user.email,
              role: data.user.role,
              organizationId: data.user.organizationId,
              branchId: data.user.branchId,
              permissions: data.user.permissions,
            },
            token: data.token,
          })
        );
      }

      const workspaces: WorkspaceOption[] = data.user.workspaces || [];
      if (workspaces.length > 1) {
        setAuthenticatedUser(data.user);
        setAuthorizedWorkspaces(workspaces);
        setShowWorkspaceModal(true);
      } else {
        const portal = data.user.portal || workspaces[0]?.path || '/cashier';
        navigate(portal);
      }
    } catch (err: any) {
      setError(err.message || 'Staff authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectWorkspace = (path: string) => {
    setShowWorkspaceModal(false);
    navigate(path);
  };

  const handleRequestPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetMsg(null);
    try {
      const res = await staffAuthService.forgotPassword(resetEmail);
      setResetMsg(res.message);
      if (res.devResetToken) {
        setDevResetHint(res.devResetToken);
        setResetToken(res.devResetToken);
      }
      setResetStep('complete');
    } catch (err: any) {
      setResetMsg(err.message || 'Request failed');
    }
  };

  const handleCompletePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetMsg(null);
    try {
      const res = await staffAuthService.resetPassword(resetToken, newPassword);
      setResetMsg(res.message);
      setTimeout(() => {
        setShowForgotModal(false);
        setResetStep('request');
      }, 1500);
    } catch (err: any) {
      setResetMsg(err.message || 'Password reset failed');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center px-4 py-8 relative">
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-emerald-500/10 blur-[130px] rounded-full pointer-events-none" />

      {/* Workspace Selector Modal */}
      {showWorkspaceModal && authenticatedUser && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl">
            <div className="text-center mb-6">
              <div className="w-14 h-14 bg-emerald-500/10 text-emerald-400 rounded-2xl flex items-center justify-center text-3xl mx-auto mb-3 border border-emerald-500/20">
                🚀
              </div>
              <h2 className="text-2xl font-bold text-white">Select Active Workspace</h2>
              <p className="text-xs text-slate-400 mt-1">
                Welcome back, <strong className="text-white">{authenticatedUser.name}</strong> ({authenticatedUser.role}). Choose an authorized workspace for this shift.
              </p>
            </div>

            <div className="space-y-2.5 mb-6">
              {authorizedWorkspaces.map((ws) => (
                <button
                  key={ws.id}
                  onClick={() => handleSelectWorkspace(ws.path)}
                  className="w-full p-3.5 bg-slate-950/80 hover:bg-slate-800/80 border border-slate-800 hover:border-emerald-500/50 rounded-2xl transition flex items-center space-x-3 text-left group"
                >
                  <span className="text-2xl p-2 bg-slate-900 rounded-xl group-hover:scale-110 transition">
                    {ws.icon}
                  </span>
                  <div className="flex-1">
                    <h3 className="text-sm font-semibold text-white group-hover:text-emerald-400 transition">
                      {ws.label}
                    </h3>
                    <p className="text-[11px] text-slate-400">{ws.desc}</p>
                  </div>
                  <span className="text-slate-600 group-hover:text-emerald-400 text-sm font-bold">
                    →
                  </span>
                </button>
              ))}
            </div>

            <button
              onClick={() => handleSelectWorkspace(authenticatedUser.portal || '/admin')}
              className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition"
            >
              Enter Default Station ({authenticatedUser.portal || '/admin'})
            </button>
          </div>
        </div>
      )}

      {/* Password Reset Modal */}
      {showForgotModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-white">Reset Staff Password</h3>
              <button
                onClick={() => setShowForgotModal(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            {resetMsg && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
                {resetMsg}
              </div>
            )}

            {resetStep === 'request' ? (
              <form onSubmit={handleRequestPasswordReset} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">
                    Registered Staff Email
                  </label>
                  <input
                    type="email"
                    required
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="staff@restaurant.com"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm"
                >
                  Send Reset Link / Token
                </button>
              </form>
            ) : (
              <form onSubmit={handleCompletePasswordReset} className="space-y-4">
                {devResetHint && (
                  <p className="text-[11px] text-amber-300 bg-amber-500/10 p-2 rounded-lg font-mono break-all">
                    Dev Reset Token pre-filled: {devResetHint}
                  </p>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Reset Token</label>
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">New Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm"
                >
                  Update Password &amp; Revoke Old Sessions
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-400 text-3xl shadow-lg shadow-emerald-500/20 mb-3">
            ⚡
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight">Restaurant &amp; Staff Portal</h1>
          <p className="text-sm text-slate-400 mt-1">
            FoodHub ERP Centralized Multi-Tenant Operations Login
          </p>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-7 shadow-2xl backdrop-blur-xl">
          {error && (
            <div className="mb-5 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center space-x-2">
              <span>⚠️</span>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider">
                Work Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="staff@restaurant.com"
                className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500 transition"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-slate-400 uppercase tracking-wider">
                  Password
                </label>
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setResetStep('request');
                      setShowForgotModal(true);
                    }}
                    className="text-slate-400 hover:text-white"
                  >
                    Forgot password?
                  </button>
                  <Link
                    to="/staff/accept-invitation"
                    className="text-emerald-400 hover:underline"
                  >
                    Accept invite
                  </Link>
                </div>
              </div>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500 transition"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-slate-950 font-bold rounded-xl shadow-lg shadow-emerald-500/25 transition disabled:opacity-50 text-sm mt-2 flex items-center justify-center space-x-2"
            >
              {loading ? (
                <span>Authenticating...</span>
              ) : (
                <>
                  <span>Sign In to Workspace</span>
                  <span>→</span>
                </>
              )}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-800 space-y-2 text-center text-xs">
            <div>
              <Link
                to="/restaurant/register"
                className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold hover:underline"
              >
                <span>🏢</span>
                <span>Create a Restaurant Account (Owner Registration)</span>
              </Link>
            </div>
            <div className="text-slate-400">
              Employee joining an existing restaurant?{' '}
              <Link to="/staff/register" className="text-blue-400 font-semibold hover:underline">
                Request Access
              </Link>
            </div>
          </div>
        </div>

        <div className="mt-6 text-center flex items-center justify-center gap-4 text-xs">
          <Link to="/" className="text-slate-500 hover:text-slate-300 transition">
            ← Customer Storefront
          </Link>
          <span className="text-slate-700">•</span>
          <Link to="/login" className="text-slate-500 hover:text-slate-300 transition">
            Customer Login
          </Link>
        </div>
      </div>
    </div>
  );
}
