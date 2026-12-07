import { useState, useEffect } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { setStaffCredentials } from '../../store/staffAuthSlice';
import { setAdminCredentials } from '../../store/authSlice';
import { staffAuthService } from '../../services/staffAuth.service';

export default function RestaurantRegister() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [searchParams] = useSearchParams();

  const [step, setStep] = useState<'form' | 'verify'>('form');
  const [formData, setFormData] = useState({
    ownerName: '',
    email: '',
    password: '',
    confirmPassword: '',
    restaurantName: '',
    phone: '',
    businessType: 'restaurant',
    city: 'Addis Ababa',
    country: 'Ethiopia',
    street: 'Bole Road',
    currency: 'ETB',
  });

  const [verificationCode, setVerificationCode] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const businessTypes = [
    { id: 'restaurant', label: 'Restaurant & Dining', icon: '🍽️' },
    { id: 'hotel', label: 'Hotel & Resort Dining', icon: '🏨' },
    { id: 'cafe', label: 'Cafe & Bistro', icon: '☕' },
    { id: 'cloud_kitchen', label: 'Cloud Kitchen & Delivery', icon: '🥡' },
    { id: 'chain', label: 'Restaurant Multi-Branch Chain', icon: '🏢' },
  ];

  // Auto-verify if verification link token is in URL query string
  useEffect(() => {
    const token = searchParams.get('token');
    if (token) {
      setLoading(true);
      staffAuthService
        .verifyOwnerEmail({ token })
        .then((data) => {
          completeOwnerLogin(data);
        })
        .catch((err) => {
          setError(err.message || 'Verification link expired or invalid');
        })
        .finally(() => setLoading(false));
    }
  }, [searchParams]);

  const completeOwnerLogin = (data: any) => {
    dispatch(
      setStaffCredentials({
        user: data.user,
        token: data.token,
        refreshToken: data.refreshToken,
      })
    );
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
    navigate('/admin');
  };

  const handleSubmitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);

    if (formData.password !== formData.confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    if (formData.password.length < 6) {
      setError('Password must be at least 6 characters');
      return;
    }

    setLoading(true);
    try {
      const data = await staffAuthService.registerRestaurant({
        ownerName: formData.ownerName,
        email: formData.email,
        password: formData.password,
        restaurantName: formData.restaurantName,
        phone: formData.phone,
        businessType: formData.businessType,
        city: formData.city,
        country: formData.country,
        street: formData.street,
        currency: formData.currency,
      });

      if (data.requiresEmailVerification) {
        setStep('verify');
        setInfoMsg(data.message);
        if (data.devVerificationCode) {
          setDevCodeHint(data.devVerificationCode);
        }
      } else if (data.token) {
        completeOwnerLogin(data);
      }
    } catch (err: any) {
      setError(err.message || 'Restaurant organization registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await staffAuthService.verifyOwnerEmail({
        email: formData.email,
        code: verificationCode.trim(),
      });
      completeOwnerLogin(data);
    } catch (err: any) {
      setError(err.message || 'Invalid verification code');
    } finally {
      setLoading(false);
    }
  };

  const handleResendCode = async () => {
    setError(null);
    setInfoMsg(null);
    try {
      const data = await staffAuthService.resendOwnerVerification(formData.email);
      setInfoMsg(data.message);
      if (data.devVerificationCode) {
        setDevCodeHint(data.devVerificationCode);
      }
    } catch (err: any) {
      setError(err.message || 'Could not resend verification code');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center px-4 py-12 relative overflow-hidden">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-emerald-500/10 blur-[130px] rounded-full pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-blue-500/10 blur-[130px] rounded-full pointer-events-none" />

      <div className="w-full max-w-2xl relative z-10">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-emerald-500 via-teal-500 to-cyan-500 text-3xl shadow-xl shadow-emerald-500/20 mb-3 border border-emerald-400/30">
            🏢
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-white">
            {step === 'form' ? 'Register New Restaurant Organization' : 'Verify Your Email Address'}
          </h1>
          <p className="text-sm text-slate-400 mt-2 max-w-md mx-auto">
            {step === 'form'
              ? 'Deploy your dedicated multi-tenant Restaurant ERP workspace with QR ordering, POS, kitchen displays, and accounting.'
              : `Enter the 6-digit verification code sent to ${formData.email} to activate your organization.`}
          </p>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl backdrop-blur-xl">
          {error && (
            <div className="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center space-x-2">
              <span className="text-base">⚠️</span>
              <span className="font-medium">{error}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
              {infoMsg}
            </div>
          )}

          {step === 'verify' ? (
            <form onSubmit={handleVerifyCode} className="space-y-5">
              {devCodeHint && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center justify-between">
                  <div>
                    <p className="font-bold text-amber-300">Development Email Preview</p>
                    <p>
                      Verification Code: <strong className="font-mono text-base">{devCodeHint}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setVerificationCode(devCodeHint)}
                    className="px-3 py-1.5 bg-amber-500 text-slate-950 font-bold rounded-lg text-xs"
                  >
                    Fill Code
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-2 uppercase tracking-wider">
                  6-Digit Verification Code
                </label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-4 py-4 bg-slate-950 border border-slate-800 rounded-xl text-center text-2xl font-mono tracking-[0.4em] text-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-4 px-6 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-slate-950 font-bold rounded-xl shadow-xl text-sm transition disabled:opacity-50"
              >
                {loading ? 'Provisioning Organization & ERP...' : 'Verify Email & Launch Command Center 🚀'}
              </button>

              <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
                <button
                  type="button"
                  onClick={handleResendCode}
                  className="text-emerald-400 hover:underline font-medium"
                >
                  Resend verification code
                </button>
                <button
                  type="button"
                  onClick={() => setStep('form')}
                  className="text-slate-400 hover:text-white"
                >
                  ← Edit registration details
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmitRegistration} className="space-y-6">
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-400 mb-3 flex items-center gap-2">
                  <span>1. Business Details</span>
                  <span className="h-px bg-slate-800 flex-1" />
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Restaurant / Establishment Name *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Abyssinia Gourmet Dining"
                      value={formData.restaurantName}
                      onChange={(e) => setFormData({ ...formData, restaurantName: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Business Type
                    </label>
                    <select
                      value={formData.businessType}
                      onChange={(e) => setFormData({ ...formData, businessType: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white"
                    >
                      {businessTypes.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.icon} {b.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Primary Currency
                    </label>
                    <select
                      value={formData.currency}
                      onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white"
                    >
                      <option value="ETB">ETB (Ethiopian Birr)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      City / Region
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Addis Ababa"
                      value={formData.city}
                      onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Business Contact Phone *
                    </label>
                    <input
                      type="tel"
                      required
                      placeholder="+251 911 234 567"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>
                </div>
              </div>

              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-400 mb-3 flex items-center gap-2">
                  <span>2. Owner Account</span>
                  <span className="h-px bg-slate-800 flex-1" />
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Owner Full Name *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Abebe Bikila"
                      value={formData.ownerName}
                      onChange={(e) => setFormData({ ...formData, ownerName: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Owner Email Address *
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="owner@your-restaurant.com"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-slate-300">
                        Owner Password *
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="text-[11px] text-slate-400 hover:text-white"
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      placeholder="••••••••"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Confirm Password *
                    </label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      placeholder="••••••••"
                      value={formData.confirmPassword}
                      onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                      className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-white placeholder-slate-600"
                    />
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-4 px-6 bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 hover:from-emerald-600 hover:to-teal-600 text-slate-950 font-bold rounded-xl shadow-xl shadow-emerald-500/25 transition disabled:opacity-50 text-sm flex items-center justify-center space-x-2"
              >
                {loading ? (
                  <span>Sending Verification Code...</span>
                ) : (
                  <>
                    <span>Continue &amp; Verify Email</span>
                    <span>→</span>
                  </>
                )}
              </button>
            </form>
          )}

          <div className="mt-8 pt-6 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
            <Link to="/staff/login" className="hover:text-emerald-400 transition">
              Already have an account? <strong className="text-emerald-400 font-semibold">Sign In</strong>
            </Link>
            <Link to="/staff/register" className="hover:text-blue-400 transition">
              Employee looking to join a restaurant? <strong className="text-blue-400 font-semibold">Request Access</strong>
            </Link>
          </div>
        </div>

        <div className="mt-6 text-center">
          <Link to="/" className="text-xs text-slate-500 hover:text-slate-400 transition">
            ← Return to Customer Storefront
          </Link>
        </div>
      </div>
    </div>
  );
}
