import assert from 'node:assert/strict';

export async function verifyPasskeys(browser, panel, switchMode, rotateAdminPassword) {
  const page = await browser.newPage();
  page.on('dialog', dialog => dialog.accept());
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const selectors = { modern: /\/static\/console\//, legacy: /\/static\/(css|js|page|img|webfonts)\// };
  let mode = 'modern';
  const violations = [];
  page.on('request', request => {
    if (!request.url().startsWith(panel)) return;
    const opposite = mode === 'modern' ? 'legacy' : 'modern';
    if (selectors[opposite].test(request.url())) violations.push(request.url());
    if (request.isNavigationRequest() && mode === 'modern' && /\/(login|index|client|global)\//.test(new URL(request.url()).pathname)) {
      violations.push(request.url());
    }
  });
  async function changeMode(next) {
    await page.goto('about:blank');
    await switchMode(next);
    mode = next;
  }
  const session = async () => (await (await page.request.get(panel + '/api/v1/auth/bootstrap')).json()).session;
  const finish = () => page.waitForResponse(response => response.url().endsWith('/passkeys/login/finish'));

  async function modernPassword(username, password) {
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill(username);
    await page.locator('#auth-password').fill(password);
    const verified = page.waitForResponse(response => response.url().endsWith('/api/v1/login/verify'));
    await page.locator('button[type=submit]').click();
    assert.equal((await (await verified).json()).status, 1);
    await page.getByRole('button', { name: '退出登录' }).waitFor();
  }
  async function legacyPassword(username, password) {
    await page.goto(panel + '/login/index');
    await page.locator('input[name=username]').fill(username);
    await page.locator('input[name=password]').fill(password);
    await page.locator('#loginBtn').click();
    await page.waitForURL('**/index/index');
  }

  await modernPassword('admin', 'console-fixture');
  await page.getByRole('button', { name: '安全密钥', exact: true }).click();
  await page.locator('#key-name').fill('modern-admin');
  await page.getByRole('button', { name: '绑定安全密钥', exact: true }).click();
  await page.getByText('modern-admin', { exact: true }).waitFor();
  await page.getByRole('button', { name: '退出登录' }).click();
  await page.locator('#auth-username').waitFor();
  assert.equal((await session()).authenticated, false);
  assert.equal((await page.request.get(panel + '/login/index')).status(), 404);
  assert.equal((await page.request.get(panel + '/static/js/language.js')).status(), 404);

  await changeMode('legacy');
  assert.equal((await page.request.get(panel + '/console')).status(), 404);
  await page.goto(panel + '/login/index');
  let login = finish();
  await page.locator('#passkeyLogin').click();
  assert.equal((await login).status(), 200);
  await page.waitForURL('**/index/index');
  assert.equal((await session()).is_admin, true);
  await page.locator('a[href$="/security/passkeys"]').click();
  await page.locator('#passkeyList li').filter({ hasText: 'modern-admin' }).waitFor();
  await page.locator('[aria-label="Remove passkey modern-admin"]').click();
  await page.waitForURL('**/login/index');
  assert.equal((await session()).authenticated, false);
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 401);
  await cdp.send('WebAuthn.clearCredentials', { authenticatorId });
  await page.goto(panel + '/login/out');
  assert.equal((await session()).authenticated, false);

  const user = 'fixture-client';
  await page.goto(panel + '/login/register');
  await page.locator('input[name=username]').fill(user);
  await page.locator('input[name=password]').fill('fixture-password');
  const registered = page.waitForResponse(response => response.url().endsWith('/login/register') && response.request().method() === 'POST');
  await page.locator('#registerBtn').click();
  assert.equal((await (await registered).json()).status, 1);
  await legacyPassword(user, 'fixture-password');
  const client = await session();
  assert.equal(client.is_admin, false);
  assert.equal(client.client_ids.length, 1);
  await page.locator('a[href$="/security/passkeys"]').click();
  await page.locator('#passkeyName').fill('legacy-user');
  await page.locator('#passkeyRegister button').click();
  await page.locator('#passkeyList li').filter({ hasText: 'legacy-user' }).waitFor();
  await page.goto(panel + '/login/out');
  assert.equal((await session()).authenticated, false);

  await changeMode('modern');
  await page.goto(panel + '/');
  login = finish();
  await page.getByRole('button', { name: '使用安全密钥登录' }).click();
  assert.equal((await login).status(), 200);
  const modern = await session();
  assert.equal(modern.is_admin, false);
  assert.equal(modern.username, client.username);
  assert.deepEqual(modern.client_ids, client.client_ids);
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 403);
  await page.getByRole('button', { name: '安全密钥', exact: true }).click();
  await page.getByText('legacy-user', { exact: true }).waitFor();
  await page.getByRole('button', { name: '移除密钥 legacy-user' }).click();
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await page.locator('#auth-username').waitFor();
  assert.equal((await session()).authenticated, false);
  await modernPassword(user, 'fixture-password');
  assert.deepEqual((await session()).client_ids, client.client_ids);

  await page.getByRole('button', { name: '退出登录' }).click();
  await page.locator('#auth-username').waitFor();
  await cdp.send('WebAuthn.clearCredentials', { authenticatorId });
  await modernPassword('admin', 'console-fixture');
  await page.getByRole('button', { name: '安全密钥', exact: true }).click();
  await page.locator('#key-name').fill('rotation-fixture');
  await page.getByRole('button', { name: '绑定安全密钥', exact: true }).click();
  await page.getByText('rotation-fixture', { exact: true }).waitFor();
  await page.getByRole('button', { name: '退出登录' }).click();
  login = finish();
  await page.getByRole('button', { name: '使用安全密钥登录' }).click();
  assert.equal((await login).status(), 200);
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 200);
  await rotateAdminPassword(page.request, 'console-rotated');
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 401);
  assert.equal((await session()).authenticated, false);
  await modernPassword('admin', 'console-rotated');
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 200);
  await rotateAdminPassword(page.request, 'console-fixture');

  assert.deepEqual(violations, []);
  await page.context().close();
  console.log('passed: Passkey enrollment and removal in both consoles, cross-console login and role scope, live administrator password rotation');
}
