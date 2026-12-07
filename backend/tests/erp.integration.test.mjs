import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Ensure clean test DB & non-production mode before loading backend modules
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'erp-test-secret-key';
process.env.TELEBIRR_APP_SECRET = '';
process.env.TELEBIRR_PRIVATE_KEY = '';
process.env.TELEBIRR_PRIVATE_KEY_PATH = '';
const TEST_DB_URI = process.env.TEST_MONGODB_URI || 'mongodb://localhost:27017/food-delivery-erp-test';

const mongoose = require('mongoose');
const emailUtil = require('../dist/utils/email');

// Capture outgoing emails cleanly in memory without touching real SMTP
const sentEmails = [];
emailUtil.sendEmail = async (to, subject, html) => {
  sentEmails.push({ to: String(to).toLowerCase(), subject, html: String(html || '') });
  return true;
};

const app = require('../dist/app').default;
const { initSocket } = require('../dist/services/socket.service');
const { clearRateLimits } = require('../dist/middlewares/rateLimit.middleware');
const { Organization } = require('../dist/models/Organization.model');
const { Branch } = require('../dist/models/Branch.model');
const { User } = require('../dist/models/User.model');
const { Order } = require('../dist/models/Order.model');
const { RestaurantTable } = require('../dist/models/RestaurantTable.model');
const { TableSession } = require('../dist/models/TableSession.model');
const { io: ioClient } = require('../../frontend/node_modules/socket.io-client/build/cjs/index.js');

let server;
let baseUrl = '';

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, body: json };
}

function extractTokenFromEmail(email, pattern) {
  const entry = [...sentEmails].reverse().find((e) => e.to === email.toLowerCase());
  assert.ok(entry, `Expected an email sent to ${email}`);
  const match = entry.html.match(pattern);
  assert.ok(match && match[1], `Expected token pattern ${pattern} in email to ${email}`);
  return match[1];
}

test('FoodHub Multi-Tenant Restaurant ERP Integration Suite', async (t) => {
  await mongoose.connect(TEST_DB_URI);
  await mongoose.connection.dropDatabase();
  clearRateLimits();

  server = http.createServer(app);
  initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const socketBase = `http://127.0.0.1:${addr.port}`;

  // Shared fixtures across sequential business-workflow tests
  const state = {
    orgA: null,
    branchA1: null,
    ownerA: null,
    ownerAToken: '',
    orgB: null,
    branchB1: null,
    ownerB: null,
    ownerBToken: '',
    waiterAToken: '',
    waiterAId: '',
    waiterAUser: null,
    cashierAToken: '',
    cashierAId: '',
    chefAToken: '',
    driverAToken: '',
    driverAId: '',
    waiterBToken: '',
    waiterBId: '',
    foodA: null,
    foodB: null,
    tablesA: [],
    tablesB: [],
    qrOrderId: '',
    waiterOrderId: '',
    cashRegisterId: '',
    customerToken: '',
    customerOrderId: '',
    deliveryOrderId: '',
    deliveryAssignmentId: '',
  };

  t.after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
      }
    } finally {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  });

  await t.test('1. Public admin registration backdoor (FOODHUB2024) is blocked', async () => {
    const res = await api('/auth/register-admin', {
      method: 'POST',
      body: {
        name: 'Rogue Admin',
        email: 'rogue@foodhub.test',
        password: 'password123',
        secretCode: 'FOODHUB2024',
      },
    });
    assert.equal(res.status, 403);
    assert.equal(await User.findOne({ email: 'rogue@foodhub.test' }), null);
  });

  await t.test('2. Owner registration requires email verification before provisioning Org/Branch/User', async () => {
    const regA = await api('/staff/register-restaurant', {
      method: 'POST',
      body: {
        ownerName: 'Abebe Bikila',
        email: 'owner.a@foodhub.test',
        password: 'OwnerPassword1!',
        restaurantName: 'Abyssinia Kitchen',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        currency: 'ETB',
      },
    });

    assert.equal(regA.status, 201);
    assert.equal(regA.body.requiresEmailVerification, true);
    assert.ok(regA.body.devVerificationCode);

    // Must NOT exist yet before verification
    assert.equal(await Organization.countDocuments(), 0);
    assert.equal(await Branch.countDocuments(), 0);
    assert.equal(await User.findOne({ email: 'owner.a@foodhub.test' }), null);

    // Unverified login fails
    const earlyLogin = await api('/staff/login', {
      method: 'POST',
      body: { email: 'owner.a@foodhub.test', password: 'OwnerPassword1!' },
    });
    assert.equal(earlyLogin.status, 401);

    // Complete Step 2 verification with OTP code
    const verifyA = await api('/staff/verify-email', {
      method: 'POST',
      body: { email: 'owner.a@foodhub.test', code: regA.body.devVerificationCode },
    });
    assert.equal(verifyA.status, 201);
    assert.ok(verifyA.body.token);
    assert.equal(verifyA.body.user.role, 'business_owner');
    assert.equal(verifyA.body.user.portal, '/admin');
    assert.equal(verifyA.body.user.workspaces.length, 5);

    state.ownerAToken = verifyA.body.token;
    state.ownerA = verifyA.body.user;
    state.orgA = verifyA.body.organization;
    state.branchA1 = verifyA.body.branch;

    // Verify Org B owner separately (tests isolation against second tenant)
    const regB = await api('/staff/register-restaurant', {
      method: 'POST',
      body: {
        ownerName: 'Sara Tadesse',
        email: 'owner.b@foodhub.test',
        password: 'OwnerPassword2!',
        restaurantName: 'Blue Nile Bistro',
        city: 'Hawassa',
        country: 'Ethiopia',
      },
    });
    assert.equal(regB.status, 201);
    const verifyB = await api('/staff/verify-email', {
      method: 'POST',
      body: { token: regB.body.devVerificationToken },
    });
    assert.equal(verifyB.status, 201);
    state.ownerBToken = verifyB.body.token;
    state.ownerB = verifyB.body.user;
    state.orgB = verifyB.body.organization;
    state.branchB1 = verifyB.body.branch;

    assert.notEqual(state.orgA._id, state.orgB._id);
    assert.equal(await Organization.countDocuments(), 2);
  });

  await t.test('3. Admin employee invitation: single-use, branch-scoped, revocable, cross-tenant blocked', async () => {
    // Owner A cannot invite staff into Owner B's branch
    const crossBranchInvite = await api('/admin/staff/invite', {
      method: 'POST',
      token: state.ownerAToken,
      body: {
        email: 'bad.invite@foodhub.test',
        name: 'Cross Tenant Waiter',
        role: 'waiter',
        branchId: state.branchB1._id,
      },
    });
    assert.equal(crossBranchInvite.status, 403);

    // Owner A invites Waiter A to Branch A1
    const inviteRes = await api('/admin/staff/invite', {
      method: 'POST',
      token: state.ownerAToken,
      body: {
        email: 'waiter.a@foodhub.test',
        name: 'Waiter Alpha',
        role: 'waiter',
        branchId: state.branchA1._id,
        permissions: ['waiter.serve'],
      },
    });
    assert.equal(inviteRes.status, 201);

    const inviteToken = extractTokenFromEmail('waiter.a@foodhub.test', /token=([a-f0-9]+)/i);

    // Waiter accepts invitation & creates own password
    const acceptRes = await api('/staff/accept-invitation', {
      method: 'POST',
      body: {
        token: inviteToken,
        password: 'WaiterPass1!',
        phone: '+251911111111',
      },
    });
    assert.equal(acceptRes.status, 200);
    assert.ok(acceptRes.body.token);
    assert.equal(acceptRes.body.user.role, 'waiter');
    assert.equal(acceptRes.body.user.organizationId, state.orgA._id);

    state.waiterAToken = acceptRes.body.token;
    state.waiterAId = acceptRes.body.user._id;
    state.waiterAUser = acceptRes.body.user;

    // Single-use guarantee: reusing same invite token fails
    const reuseRes = await api('/staff/accept-invitation', {
      method: 'POST',
      body: { token: inviteToken, password: 'OtherPassword1!' },
    });
    assert.equal(reuseRes.ok, false);

    // Revoked invitation cannot be accepted
    const inviteTemp = await api('/admin/staff/invite', {
      method: 'POST',
      token: state.ownerAToken,
      body: {
        email: 'revoked.waiter@foodhub.test',
        name: 'Revoked Staff',
        role: 'waiter',
        branchId: state.branchA1._id,
      },
    });
    assert.equal(inviteTemp.status, 201);
    const revokedToken = extractTokenFromEmail('revoked.waiter@foodhub.test', /token=([a-f0-9]+)/i);

    const revokeRes = await api(`/admin/staff/invitations/${inviteTemp.body.invitationId}/revoke`, {
      method: 'POST',
      token: state.ownerAToken,
    });
    assert.equal(revokeRes.status, 200);

    const acceptRevoked = await api('/staff/accept-invitation', {
      method: 'POST',
      body: { token: revokedToken, password: 'Password1!' },
    });
    assert.equal(acceptRevoked.ok, false);
  });

  await t.test('4. Employee join request requires admin approval; admin roles disallowed; cross-tenant admin blocked', async () => {
    // Public user cannot request admin/owner role
    const badReq = await api('/staff/register-request', {
      method: 'POST',
      body: {
        name: 'Fake Admin',
        email: 'fake.admin@foodhub.test',
        password: 'Password1!',
        requestedRole: 'restaurant_admin',
        organizationId: state.orgA._id,
      },
    });
    assert.equal(badReq.status, 400);

    // Cashier A, Chef A, Driver A, and Rejectee A submit requests for Org A
    const cashierReq = await api('/staff/register-request', {
      method: 'POST',
      body: {
        name: 'Cashier Alpha',
        email: 'cashier.a@foodhub.test',
        password: 'CashierPass1!',
        requestedRole: 'cashier',
        organizationId: state.orgA._id,
        requestedBranchId: state.branchA1._id,
      },
    });
    assert.equal(cashierReq.status, 201);

    const chefReq = await api('/staff/register-request', {
      method: 'POST',
      body: {
        name: 'Chef Alpha',
        email: 'chef.a@foodhub.test',
        password: 'ChefPass1!',
        requestedRole: 'chef',
        organizationId: state.orgA._id,
        requestedBranchId: state.branchA1._id,
      },
    });
    assert.equal(chefReq.status, 201);

    const driverReq = await api('/staff/register-request', {
      method: 'POST',
      body: {
        name: 'Driver Alpha',
        email: 'driver.a@foodhub.test',
        password: 'DriverPass1!',
        requestedRole: 'driver',
        organizationId: state.orgA._id,
        requestedBranchId: state.branchA1._id,
      },
    });
    assert.equal(driverReq.status, 201);

    const rejectReq = await api('/staff/register-request', {
      method: 'POST',
      body: {
        name: 'Unapproved Applicant',
        email: 'rejected.a@foodhub.test',
        password: 'RejectPass1!',
        requestedRole: 'waiter',
        organizationId: state.orgA._id,
        requestedBranchId: state.branchA1._id,
      },
    });
    assert.equal(rejectReq.status, 201);

    // Owner B (different org) CANNOT approve Org A's request
    const crossApprove = await api(`/admin/staff/requests/${cashierReq.body.requestId}/approve`, {
      method: 'POST',
      token: state.ownerBToken,
      body: {},
    });
    assert.equal(crossApprove.status, 403);

    // Approve Cashier A, Chef A, Driver A; Reject Rejectee A
    const appCashier = await api(`/admin/staff/requests/${cashierReq.body.requestId}/approve`, {
      method: 'POST',
      token: state.ownerAToken,
      body: { role: 'cashier', branchId: state.branchA1._id },
    });
    assert.equal(appCashier.status, 200);

    const appChef = await api(`/admin/staff/requests/${chefReq.body.requestId}/approve`, {
      method: 'POST',
      token: state.ownerAToken,
      body: { role: 'chef', branchId: state.branchA1._id },
    });
    assert.equal(appChef.status, 200);

    const appDriver = await api(`/admin/staff/requests/${driverReq.body.requestId}/approve`, {
      method: 'POST',
      token: state.ownerAToken,
      body: { role: 'driver', branchId: state.branchA1._id },
    });
    assert.equal(appDriver.status, 200);

    const rejRes = await api(`/admin/staff/requests/${rejectReq.body.requestId}/reject`, {
      method: 'POST',
      token: state.ownerAToken,
      body: { reason: 'No open shifts' },
    });
    assert.equal(rejRes.status, 200);

    // Login all three Org A staff members
    const loginCashier = await api('/staff/login', {
      method: 'POST',
      body: { email: 'cashier.a@foodhub.test', password: 'CashierPass1!' },
    });
    assert.equal(loginCashier.status, 200);
    state.cashierAToken = loginCashier.body.token;
    state.cashierAId = loginCashier.body.user._id;

    const loginChef = await api('/staff/login', {
      method: 'POST',
      body: { email: 'chef.a@foodhub.test', password: 'ChefPass1!' },
    });
    assert.equal(loginChef.status, 200);
    state.chefAToken = loginChef.body.token;

    const loginDriver = await api('/staff/login', {
      method: 'POST',
      body: { email: 'driver.a@foodhub.test', password: 'DriverPass1!' },
    });
    assert.equal(loginDriver.status, 200);
    state.driverAToken = loginDriver.body.token;
    state.driverAId = loginDriver.body.user._id;

    // Create a Waiter B in Org B via direct staff creation
    const directWaiterB = await api('/admin/staff/direct', {
      method: 'POST',
      token: state.ownerBToken,
      body: {
        name: 'Waiter Beta',
        email: 'waiter.b@foodhub.test',
        password: 'WaiterPass2!',
        role: 'waiter',
        branchId: state.branchB1._id,
      },
    });
    assert.equal(directWaiterB.status, 201);
    const loginWaiterB = await api('/staff/login', {
      method: 'POST',
      body: { email: 'waiter.b@foodhub.test', password: 'WaiterPass2!' },
    });
    assert.equal(loginWaiterB.status, 200);
    state.waiterBToken = loginWaiterB.body.token;
    state.waiterBId = loginWaiterB.body.user._id;
  });

  await t.test('5. Suspension, immediate session revocation, refresh rotation & password reset', async () => {
    // Waiter A logs in freshly to get refreshToken
    const loginRes = await api('/staff/login', {
      method: 'POST',
      body: { email: 'waiter.a@foodhub.test', password: 'WaiterPass1!' },
    });
    assert.equal(loginRes.status, 200);
    const oldAccess = loginRes.body.token;
    const oldRefresh = loginRes.body.refreshToken;

    // Refresh rotates tokens
    const refreshRes = await api('/staff/refresh', {
      method: 'POST',
      body: { refreshToken: oldRefresh },
    });
    assert.equal(refreshRes.status, 200);
    const rotatedAccess = refreshRes.body.token;

    // Reusing old refresh token must fail
    const staleRefresh = await api('/staff/refresh', {
      method: 'POST',
      body: { refreshToken: oldRefresh },
    });
    assert.equal(staleRefresh.status, 401);

    // Owner A suspends Waiter A -> existing JWTs are IMMEDIATELY rejected
    const suspRes = await api(`/admin/staff/${state.waiterAId}`, {
      method: 'PUT',
      token: state.ownerAToken,
      body: { registrationStatus: 'suspended' },
    });
    assert.equal(suspRes.status, 200);

    const blockedMe = await api('/staff/me', { token: rotatedAccess });
    assert.equal(blockedMe.status, 403);
    const blockedFirstToken = await api('/staff/me', { token: oldAccess });
    assert.equal(blockedFirstToken.status, 403);

    // Reactivate Waiter A & verify password reset revokes prior session and sets new password
    const reactRes = await api(`/admin/staff/${state.waiterAId}`, {
      method: 'PUT',
      token: state.ownerAToken,
      body: { registrationStatus: 'active' },
    });
    assert.equal(reactRes.status, 200);

    const forgotRes = await api('/staff/forgot-password', {
      method: 'POST',
      body: { email: 'waiter.a@foodhub.test' },
    });
    assert.equal(forgotRes.status, 200);
    const resetToken = extractTokenFromEmail('waiter.a@foodhub.test', /token=([a-f0-9]+)/i);

    const resetRes = await api('/staff/reset-password', {
      method: 'POST',
      body: { token: resetToken, newPassword: 'WaiterNewPass2!' },
    });
    assert.equal(resetRes.status, 200);

    const newLogin = await api('/staff/login', {
      method: 'POST',
      body: { email: 'waiter.a@foodhub.test', password: 'WaiterNewPass2!' },
    });
    assert.equal(newLogin.status, 200);
    state.waiterAToken = newLogin.body.token;
  });

  await t.test('6. Multi-tenant isolation across Foods, Tables, Org/Branches, HR, Inventory, Finance', async () => {
    // Create menu items in Org A and Org B
    const createFoodA = await api('/foods', {
      method: 'POST',
      token: state.ownerAToken,
      body: {
        name: 'Doro Wat Special',
        description: 'Traditional spiced chicken stew',
        price: 400,
        category: 'Main',
        isAvailable: true,
        portions: [
          { name: 'Regular', price: 400 },
          { name: 'Large', price: 550 },
        ],
        extras: [{ name: 'Extra Injera', price: 50 }],
      },
    });
    assert.equal(createFoodA.status, 201);
    state.foodA = createFoodA.body.data.food;

    const createFoodB = await api('/foods', {
      method: 'POST',
      token: state.ownerBToken,
      body: {
        name: 'Lake Tilapia Grill',
        description: 'Fresh Hawassa grilled tilapia',
        price: 520,
        category: 'Seafood',
        isAvailable: true,
      },
    });
    assert.equal(createFoodB.status, 201);
    state.foodB = createFoodB.body.data.food;

    // Org B Admin CANNOT update Org A's food
    const crossUpdateFood = await api(`/foods/${state.foodA._id}`, {
      method: 'PUT',
      token: state.ownerBToken,
      body: { price: 1 },
    });
    assert.equal(crossUpdateFood.status, 403);

    // Fetch tables for Org A and Org B
    const tablesARes = await api('/tables', { token: state.ownerAToken });
    const tablesBRes = await api('/tables', { token: state.ownerBToken });
    assert.equal(tablesARes.status, 200);
    assert.equal(tablesBRes.status, 200);
    state.tablesA = tablesARes.body.data.tables;
    state.tablesB = tablesBRes.body.data.tables;
    assert.ok(state.tablesA.length >= 2);
    assert.ok(state.tablesB.length >= 1);

    // Org B Admin CANNOT read Org A's table
    const crossTable = await api(`/tables/${state.tablesA[0]._id}`, {
      token: state.ownerBToken,
    });
    assert.equal(crossTable.status, 403);

    // Tenant Isolation in Finance Chart of Accounts & Organization branches & Staff directory
    const finA = await api('/finance/accounts', { token: state.ownerAToken });
    const finB = await api('/finance/accounts', { token: state.ownerBToken });
    assert.equal(finA.status, 200);
    assert.equal(finB.status, 200);
    assert.ok(finA.body.data.accounts.every((a) => a.organizationId === state.orgA._id));
    assert.ok(finB.body.data.accounts.every((a) => a.organizationId === state.orgB._id));

    const staffB = await api('/admin/staff', { token: state.ownerBToken });
    assert.equal(staffB.status, 200);
    assert.equal(
      staffB.body.staff.some((s) => s.email === 'waiter.a@foodhub.test'),
      false
    );
  });

  await t.test('7. QR ordering isolation & unpaid ticket creation', async () => {
    const tableA1 = await RestaurantTable.findById(state.tablesA[0]._id);
    assert.ok(tableA1?.qrToken);

    const scanRes = await api(`/qr/scan/${tableA1.qrToken}`);
    assert.equal(scanRes.status, 200);
    const scannedFoodIds = scanRes.body.data.menu.foods.map((f) => f._id);
    assert.ok(scannedFoodIds.includes(state.foodA._id));
    assert.equal(scannedFoodIds.includes(state.foodB._id), false);

    // Place QR dine-in order on Table A1 -> MUST be unpaid and scoped to Org A
    const qrOrderRes = await api('/qr/order', {
      method: 'POST',
      body: {
        qrToken: tableA1.qrToken,
        guestToken: scanRes.body.data.guest.token,
        items: [{ foodId: state.foodA._id, quantity: 1 }],
        specialInstructions: 'QR table order test',
      },
    });
    assert.equal(qrOrderRes.status, 201);
    const qrOrder = qrOrderRes.body.data.order;
    state.qrOrderId = qrOrder._id;
    assert.equal(qrOrder.payment.status, 'unpaid');
    assert.equal(qrOrder.organizationId, state.orgA._id);
  });

  await t.test('8. Waiter creates unpaid order & is blocked from KDS/Cashier routes; KDS prepares; Waiter serves & transfers table', async () => {
    const tableA2 = state.tablesA[1];
    const tableA3 = state.tablesA[2];

    // Waiter CANNOT access KDS or Cashier Unpaid
    const waiterBlockedKds = await api('/kds/orders', { token: state.waiterAToken });
    assert.equal(waiterBlockedKds.status, 403);
    const waiterBlockedPay = await api('/pos/unpaid', { token: state.waiterAToken });
    assert.equal(waiterBlockedPay.status, 403);

    // Waiter attempts collectPaymentNow: true -> MUST still save as unpaid
    const waiterOrderRes = await api('/pos/sale', {
      method: 'POST',
      token: state.waiterAToken,
      body: {
        orderType: 'dine_in',
        tableId: tableA2._id,
        tableNumber: tableA2.tableNumber,
        collectPaymentNow: true,
        items: [
          {
            foodId: state.foodA._id,
            quantity: 2,
            selectedPortion: 'Large',
            selectedExtras: [{ name: 'Extra Injera' }],
            instructions: 'Mild spice',
          },
        ],
      },
    });
    assert.equal(waiterOrderRes.status, 201);
    const waiterOrder = waiterOrderRes.body.data.order;
    state.waiterOrderId = waiterOrder._id;
    assert.equal(waiterOrder.payment.status, 'unpaid');

    // Waiter CANNOT refund orders
    const waiterBlockedRefund = await api(`/pos/sales/${state.waiterOrderId}/refund`, {
      method: 'PATCH',
      token: state.waiterAToken,
      body: { reason: 'Should fail' },
    });
    assert.equal(waiterBlockedRefund.status, 403);

    // Chef CANNOT access Waiter routes or Cashier payment settlement
    const chefBlockedWaiter = await api('/waiters/ready-orders', { token: state.chefAToken });
    assert.equal(chefBlockedWaiter.status, 403);
    const chefBlockedPay = await api(`/pos/orders/${state.waiterOrderId}/pay`, {
      method: 'POST',
      token: state.chefAToken,
      body: { amount: 100, method: 'cash' },
    });
    assert.equal(chefBlockedPay.status, 403);

    // Chef runs KDS lifecycle: accept -> start -> item ready -> order ready
    const acceptKds = await api(`/kds/orders/${state.waiterOrderId}/accept`, {
      method: 'PATCH',
      token: state.chefAToken,
    });
    assert.equal(acceptKds.status, 200);

    const startKds = await api(`/kds/orders/${state.waiterOrderId}/start`, {
      method: 'PATCH',
      token: state.chefAToken,
    });
    assert.equal(startKds.status, 200);

    const readyKds = await api(`/kds/orders/${state.waiterOrderId}/ready`, {
      method: 'PATCH',
      token: state.chefAToken,
    });
    assert.equal(readyKds.status, 200);

    // Waiter sees order in /waiters/ready-orders and marks served
    const waiterReady = await api('/waiters/ready-orders', { token: state.waiterAToken });
    assert.equal(waiterReady.status, 200);
    assert.ok(waiterReady.body.data.orders.some((o) => o._id === state.waiterOrderId));

    const serveRes = await api(`/waiters/orders/${state.waiterOrderId}/serve`, {
      method: 'PATCH',
      token: state.waiterAToken,
    });
    assert.equal(serveRes.status, 200);

    // Waiter checks Table A2 tab & requests bill
    const tabRes = await api(`/waiters/tables/${tableA2._id}/tab`, {
      token: state.waiterAToken,
    });
    assert.equal(tabRes.status, 200);
    assert.ok(tabRes.body.data.balanceDue > 0);

    // Transfer active session from Table A2 -> Table A3 (Waiter B transfer fails)
    const crossTransfer = await api('/waiters/tables/transfer', {
      method: 'POST',
      token: state.waiterBToken,
      body: { fromTableId: tableA2._id, toTableId: tableA3._id },
    });
    assert.equal(crossTransfer.status, 403);

    const transferRes = await api('/waiters/tables/transfer', {
      method: 'POST',
      token: state.waiterAToken,
      body: { fromTableId: tableA2._id, toTableId: tableA3._id },
    });
    assert.equal(transferRes.status, 200);

    const reqBillRes = await api(`/waiters/tables/${tableA3._id}/request-bill`, {
      method: 'POST',
      token: state.waiterAToken,
    });
    assert.equal(reqBillRes.status, 200);
  });

  await t.test('9. Cashier register session, partial/split payment settlement, duplicate tx block & refunds', async () => {
    // Open cash register for Cashier A
    const openReg = await api('/cash-register/open', {
      method: 'POST',
      token: state.cashierAToken,
      body: { openingBalance: 1000 },
    });
    assert.equal(openReg.status, 201);
    state.cashRegisterId = openReg.body.register._id;

    // Fetch unpaid queue & verify Waiter Order appears
    const unpaidRes = await api('/pos/unpaid', { token: state.cashierAToken });
    assert.equal(unpaidRes.status, 200);
    const targetOrder = unpaidRes.body.data.orders.find((o) => o._id === state.waiterOrderId);
    assert.ok(targetOrder);

    const total = Number(targetOrder.totalAmount);
    const firstPart = 500;
    const remainder = parseFloat((total - firstPart).toFixed(2));

    // Partial digital payment (mpesa)
    const pay1 = await api(`/pos/orders/${state.waiterOrderId}/pay`, {
      method: 'POST',
      token: state.cashierAToken,
      body: {
        amount: firstPart,
        method: 'mpesa',
        transactionReference: 'MPESA-SPLIT-001',
      },
    });
    assert.equal(pay1.status, 200);
    assert.equal(pay1.body.data.order.payment.status, 'partially_paid');

    // Duplicate digital reference is blocked
    const dupPay = await api(`/pos/orders/${state.waiterOrderId}/pay`, {
      method: 'POST',
      token: state.cashierAToken,
      body: {
        amount: 100,
        method: 'mpesa',
        transactionReference: 'MPESA-SPLIT-001',
      },
    });
    assert.equal(dupPay.status, 409);

    // Remaining cash split payment
    const pay2 = await api(`/pos/orders/${state.waiterOrderId}/pay`, {
      method: 'POST',
      token: state.cashierAToken,
      body: {
        amount: remainder,
        method: 'cash',
      },
    });
    assert.equal(pay2.status, 200);
    assert.equal(pay2.body.data.order.payment.status, 'paid');

    // Cashier WITHOUT refund permission is blocked from refunding
    const blockedRefund = await api(`/pos/sales/${state.waiterOrderId}/refund`, {
      method: 'PATCH',
      token: state.cashierAToken,
      body: { reason: 'Customer complaint', amount: 100 },
    });
    assert.equal(blockedRefund.status, 403);

    // Owner (authorized) issues partial refund & adjusts CashRegister expected drawer balance
    const ownerRefund = await api(`/pos/sales/${state.waiterOrderId}/refund`, {
      method: 'PATCH',
      token: state.ownerAToken,
      body: { reason: 'Overcharge correction', amount: 100 },
    });
    assert.equal(ownerRefund.status, 200);

    // Close Cashier A register -> difference matches counted cash
    const activeRegRes = await api('/cash-register/active', { token: state.cashierAToken });
    assert.equal(activeRegRes.status, 200);
    const expectedCash = Number(activeRegRes.body.register.expectedClosingBalance);
    assert.equal(expectedCash, parseFloat((1000 + remainder).toFixed(2)));

    const closeReg = await api(`/cash-register/${state.cashRegisterId}/close`, {
      method: 'POST',
      token: state.cashierAToken,
      body: { closingBalance: expectedCash, discrepancyNote: 'Shift balanced' },
    });
    assert.equal(closeReg.status, 200);
    assert.equal(closeReg.body.register.cashDifference, 0);
  });

  await t.test('10. M-Pesa SDK regression & verified webhook idempotency + Delivery Dispatch isolation', async () => {
    // Register customer account for delivery order + M-Pesa flow
    const custReg = await api('/auth/register', {
      method: 'POST',
      body: {
        name: 'Customer Addis',
        email: 'customer@foodhub.test',
        password: 'CustomerPass1!',
        phone: '0911223344',
      },
    });
    assert.equal(custReg.status, 201);
    state.customerToken = custReg.body.data.token;

    // Customer creates delivery order for Org A's food
    const custOrder = await api('/orders', {
      method: 'POST',
      token: state.customerToken,
      body: {
        items: [{ foodId: state.foodA._id, quantity: 1 }],
        location: { address: 'Bole Medhanialem', city: 'Addis Ababa', zipCode: '1000' },
        payment: { method: 'mpesa' },
        phone: '0911223344',
      },
    });
    assert.equal(custOrder.status, 201);
    state.customerOrderId = custOrder.body.data.order._id;
    state.deliveryOrderId = state.customerOrderId;
    const custOrderTotal = Number(custOrder.body.data.order.totalAmount);

    // M-Pesa payment initiation MUST NOT throw `mpesa.c2b is not a function`
    const mpesaInit = await api('/payments/initiate', {
      method: 'POST',
      token: state.customerToken,
      body: {
        orderId: state.customerOrderId,
        method: 'mpesa',
        phone: '0911223344',
      },
    });
    assert.equal(mpesaInit.status, 200);
    assert.equal(mpesaInit.body.status, 'success');
    const txId = mpesaInit.body.data.transactionId;
    assert.ok(txId);

    // Owner B cannot initiate payment on Org A customer's order
    const hijackPay = await api('/payments/initiate', {
      method: 'POST',
      token: state.ownerBToken,
      body: { orderId: state.customerOrderId, method: 'mpesa', phone: '0911000000' },
    });
    assert.equal(hijackPay.status, 403);

    // Underpaid M-Pesa callback fails
    const badCb = await api('/payments/mpesa/callback', {
      method: 'POST',
      body: { transactionId: txId, resultCode: '0', reference: state.customerOrderId, amount: 1 },
    });
    assert.equal(badCb.status, 400);

    // Valid M-Pesa callback settles order; duplicate callback is safely idempotent
    const goodCb = await api('/payments/mpesa/callback', {
      method: 'POST',
      body: {
        transactionId: txId,
        resultCode: '0',
        reference: state.customerOrderId,
        amount: custOrderTotal,
      },
    });
    assert.equal(goodCb.status, 200);

    const dupCb = await api('/payments/mpesa/callback', {
      method: 'POST',
      body: {
        transactionId: txId,
        resultCode: '0',
        reference: state.customerOrderId,
        amount: custOrderTotal,
      },
    });
    assert.equal(dupCb.status, 200);

    // Idempotency guarantee: duplicate callback must NOT double-credit or add duplicate payment entries
    const settledCustOrder = await Order.findById(state.customerOrderId).lean();
    assert.equal(settledCustOrder.payment.status, 'paid');
    assert.equal(settledCustOrder.payment.paidAmount, custOrderTotal);
    assert.equal(settledCustOrder.payment.payments.length, 1);

    // Telebirr payment initiation regression: missing telebirr-private.pem must NOT crash in dev
    const telebirrOrder = await api('/orders', {
      method: 'POST',
      token: state.customerToken,
      body: {
        items: [{ foodId: state.foodA._id, quantity: 1 }],
        location: { address: 'Piassa', city: 'Addis Ababa', zipCode: '1000' },
        payment: { method: 'telebirr' },
        phone: '0911223344',
      },
    });
    assert.equal(telebirrOrder.status, 201);
    const telebirrInit = await api('/payments/initiate', {
      method: 'POST',
      token: state.customerToken,
      body: {
        orderId: telebirrOrder.body.data.order._id,
        method: 'telebirr',
        phone: '0911223344',
      },
    });
    assert.equal(telebirrInit.status, 200);
    assert.equal(telebirrInit.body.status, 'success');

    // Telebirr Fabric callback format settles the order idempotently
    const telebirrCb = await api('/payments/telebirr/callback', {
      method: 'POST',
      body: {
        merch_order_id: telebirrInit.body.data.transactionId,
        trade_status: 'PAY_SUCCESS',
        trans_id: 'TB-TRANS-998877',
        total_amount: telebirrOrder.body.data.order.totalAmount,
      },
    });
    assert.equal(telebirrCb.status, 200);
    const paidTelebirrOrder = await Order.findById(telebirrOrder.body.data.order._id).lean();
    assert.equal(paidTelebirrOrder.payment.status, 'paid');

    // Driver A sees NO unassigned deliveries before assignment
    const driverBefore = await api('/delivery-dispatch', { token: state.driverAToken });
    assert.equal(driverBefore.status, 200);
    assert.equal(driverBefore.body.assignments.length, 0);
    assert.equal(driverBefore.body.unassignedOrders.length, 0);

    // Owner B cannot assign Org A's driver
    const crossAssign = await api('/delivery-dispatch/assign', {
      method: 'POST',
      token: state.ownerBToken,
      body: { orderId: state.deliveryOrderId, driverId: state.driverAId },
    });
    assert.equal(crossAssign.status, 403);

    // Owner A assigns Driver A to the delivery order
    const assignRes = await api('/delivery-dispatch/assign', {
      method: 'POST',
      token: state.ownerAToken,
      body: { orderId: state.deliveryOrderId, driverId: state.driverAId },
    });
    assert.equal(assignRes.status, 200);
    state.deliveryAssignmentId = assignRes.body.assignment._id;

    // Driver A progresses delivery status through delivered
    for (const nextStatus of ['accepted', 'picked_up', 'in_transit', 'delivered']) {
      const upd = await api(`/delivery-dispatch/${state.deliveryAssignmentId}/status`, {
        method: 'PUT',
        token: state.driverAToken,
        body: { status: nextStatus },
      });
      assert.equal(upd.status, 200);
    }
  });

  await t.test('11. Socket.IO authentication & cross-tenant room isolation', async () => {
    // Waiter A (Org A) joins Branch A1 waiters room; Waiter B (Org B) tries to join Branch A1 waiters room
    const socketA = ioClient(socketBase, {
      auth: { token: state.waiterAToken },
      transports: ['websocket'],
    });
    const socketB = ioClient(socketBase, {
      auth: { token: state.waiterBToken },
      transports: ['websocket'],
    });

    await Promise.all([
      new Promise((resolve, reject) => {
        socketA.on('connect', resolve);
        socketA.on('connect_error', reject);
      }),
      new Promise((resolve, reject) => {
        socketB.on('connect', resolve);
        socketB.on('connect_error', reject);
      }),
    ]);

    socketA.emit('join_branch', state.branchA1._id);
    socketA.emit('join_waiters', state.branchA1._id);

    // Cross-tenant join attempts should emit socket_error and NOT join room
    const bErrors = [];
    socketB.on('socket_error', (err) => bErrors.push(err));
    socketB.emit('join_branch', state.branchA1._id);
    socketB.emit('join_waiters', state.branchA1._id);

    let aReceived = 0;
    let bReceived = 0;
    socketA.on('waiter_called', () => {
      aReceived += 1;
    });
    socketB.on('waiter_called', () => {
      bReceived += 1;
    });

    // Allow room join acknowledgments to settle
    await new Promise((r) => setTimeout(r, 150));

    // Trigger real waiter_called event on Org A's Table A1 via QR call-waiter
    const tableA1 = await RestaurantTable.findById(state.tablesA[0]._id);
    const callRes = await api('/qr/call-waiter', {
      method: 'POST',
      body: { qrToken: tableA1.qrToken, requestType: 'water', note: 'Need cold water' },
    });
    assert.equal(callRes.status, 201);

    await new Promise((r) => setTimeout(r, 200));

    socketA.disconnect();
    socketB.disconnect();

    assert.ok(aReceived >= 1, 'Expected Waiter A in Branch A1 to receive waiter_called event');
    assert.equal(bReceived, 0, 'Cross-tenant Waiter B must NEVER receive Org A waiter_called event');
    assert.ok(bErrors.length >= 1, 'Expected socket_error when Waiter B tried joining Org A branch');
  });
});
