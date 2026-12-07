import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTsModule(relPath) {
  const fullPath = path.resolve(process.cwd(), relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const fn = new vm.Script(`(function(exports, require, module) {\n${transpiled.outputText}\n})`).runInThisContext();
  fn(mod.exports, require, mod);
  return mod.exports;
}

const rbac = loadTsModule('src/utils/rbac.ts');

test('Frontend RBAC & Portal Routing Verification', async (t) => {
  await t.test('getDefaultPortalForRole routes each role to its authorized station', () => {
    assert.equal(rbac.getDefaultPortalForRole('business_owner'), '/admin');
    assert.equal(rbac.getDefaultPortalForRole('restaurant_admin'), '/admin');
    assert.equal(rbac.getDefaultPortalForRole('branch_manager'), '/admin');
    assert.equal(rbac.getDefaultPortalForRole('waiter'), '/waiter');
    assert.equal(rbac.getDefaultPortalForRole('cashier'), '/cashier');
    assert.equal(rbac.getDefaultPortalForRole('chef'), '/kds');
    assert.equal(rbac.getDefaultPortalForRole('kitchen_staff'), '/kds');
    assert.equal(rbac.getDefaultPortalForRole('driver'), '/delivery');
    assert.equal(rbac.getDefaultPortalForRole('delivery_manager'), '/delivery');
    assert.equal(rbac.getDefaultPortalForRole('user'), '/staff/login');
  });

  await t.test('canAccessPortal enforces strict role isolation between workstations', () => {
    // Waiter can access /waiter only
    assert.equal(rbac.canAccessPortal(['waiter'], '/waiter'), true);
    assert.equal(rbac.canAccessPortal(['waiter'], '/waiter-station'), true);
    assert.equal(rbac.canAccessPortal(['waiter'], '/kds'), false);
    assert.equal(rbac.canAccessPortal(['waiter'], '/cashier'), false);
    assert.equal(rbac.canAccessPortal(['waiter'], '/admin'), false);
    assert.equal(rbac.canAccessPortal(['waiter'], '/delivery'), false);

    // Chef can access /kds only
    assert.equal(rbac.canAccessPortal(['chef'], '/kds'), true);
    assert.equal(rbac.canAccessPortal(['chef'], '/waiter'), false);
    assert.equal(rbac.canAccessPortal(['chef'], '/cashier'), false);
    assert.equal(rbac.canAccessPortal(['chef'], '/admin'), false);

    // Cashier can access /cashier, /pos, /waiter but NOT /kds or /admin
    assert.equal(rbac.canAccessPortal(['cashier'], '/cashier'), true);
    assert.equal(rbac.canAccessPortal(['cashier'], '/pos'), true);
    assert.equal(rbac.canAccessPortal(['cashier'], '/kds'), false);
    assert.equal(rbac.canAccessPortal(['cashier'], '/admin'), false);

    // Driver can access /delivery only
    assert.equal(rbac.canAccessPortal(['driver'], '/delivery'), true);
    assert.equal(rbac.canAccessPortal(['driver'], '/cashier'), false);
    assert.equal(rbac.canAccessPortal(['driver'], '/admin'), false);

    // Business owner & branch manager can access all ERP stations
    for (const role of ['business_owner', 'restaurant_admin', 'branch_manager']) {
      for (const pathName of ['/admin', '/waiter', '/cashier', '/kds', '/delivery', '/pos']) {
        assert.equal(rbac.canAccessPortal([role], pathName), true, `${role} should access ${pathName}`);
      }
    }

    // Customer or empty roles cannot access any ERP portal
    assert.equal(rbac.canAccessPortal(['user'], '/admin'), false);
    assert.equal(rbac.canAccessPortal([], '/waiter'), false);
  });

  await t.test('Frontend pages enforce secure endpoints and remove insecure legacy patterns', () => {
    const readSrc = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const adminSrc = readSrc('src/pages/Admin.tsx');
    assert.equal(adminSrc.includes('FOODHUB2024'), false, 'Admin.tsx must not expose hardcoded FOODHUB2024 secret');

    const waiterSrc = readSrc('src/pages/WaiterStation.tsx');
    assert.equal(waiterSrc.includes('/kds/orders'), false, 'WaiterStation must not call /kds/orders');
    assert.ok(waiterSrc.includes('/waiters/ready-orders'));
    assert.ok(waiterSrc.includes('/waiters/orders/'));

    const cashierSrc = readSrc('src/pages/CashierStation.tsx');
    assert.equal(cashierSrc.includes('/kds/orders'), false, 'CashierStation must not call /kds/orders');
    assert.equal(cashierSrc.includes('localStorage.getItem(\'cashDrawer'), false, 'CashierStation must use DB CashRegister');
    assert.ok(cashierSrc.includes('/pos/unpaid'));
    assert.ok(cashierSrc.includes('/cash-register/'));

    const deliverySrc = readSrc('src/pages/DeliveryStation.tsx');
    assert.equal(deliverySrc.includes('/orders/all'), false, 'DeliveryStation must not call /orders/all');
    assert.ok(deliverySrc.includes('/delivery-dispatch'));
  });
});
