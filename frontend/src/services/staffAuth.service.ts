const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:5000/api';

export const staffAuthService = {
  async registerRestaurant(body: {
    ownerName: string;
    email: string;
    password: string;
    restaurantName: string;
    phone: string;
    businessType?: string;
    city?: string;
    country?: string;
    street?: string;
    currency?: string;
  }) {
    const res = await fetch(`${API_URL}/staff/register-restaurant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Restaurant registration failed');
    return data;
  },

  async verifyOwnerEmail(body: { email?: string; code?: string; token?: string }) {
    const res = await fetch(`${API_URL}/staff/verify-owner-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Email verification failed');
    return data;
  },

  async resendOwnerVerification(email: string) {
    const res = await fetch(`${API_URL}/staff/resend-owner-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to resend verification code');
    return data;
  },

  async getOrganizations() {
    const res = await fetch(`${API_URL}/staff/organizations`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to fetch restaurants');
    return data.organizations || [];
  },

  async login(email: string, password: string) {
    const res = await fetch(`${API_URL}/staff/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Staff login failed');
    return data;
  },

  async submitRegistration(body: {
    name: string;
    email: string;
    phone?: string;
    requestedRole: string;
    requestedBranchId?: string;
    organizationId?: string;
    password: string;
  }) {
    const res = await fetch(`${API_URL}/staff/register-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Registration request failed');
    return data;
  },

  async acceptInvitation(body: {
    token: string;
    password: string;
    name?: string;
    phone?: string;
  }) {
    const res = await fetch(`${API_URL}/staff/accept-invitation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to accept invitation');
    return data;
  },

  async forgotPassword(email: string) {
    const res = await fetch(`${API_URL}/staff/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Password reset request failed');
    return data;
  },

  async resetPassword(token: string, newPassword: string) {
    const res = await fetch(`${API_URL}/staff/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, newPassword }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Password reset failed');
    return data;
  },

  async logout() {
    const token = localStorage.getItem('staffToken') || localStorage.getItem('adminToken');
    const refreshToken = localStorage.getItem('staffRefreshToken');
    try {
      if (token) {
        await fetch(`${API_URL}/staff/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ refreshToken }),
        });
      }
    } catch (e) {
      console.warn('Logout API error:', e);
    }
  },

  async getMe() {
    const token = localStorage.getItem('staffToken') || localStorage.getItem('adminToken');
    if (!token) throw new Error('No staff token');
    const res = await fetch(`${API_URL}/staff/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to fetch staff profile');
    return data.user;
  },
};
