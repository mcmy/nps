import assert from 'node:assert/strict';
import { choose } from './pickers.mjs';

export async function verifyLanguage(browser, panel) {
  const context = await browser.newContext({ locale: 'zh-CN' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('dialog', dialog => dialog.accept());
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const nav = name => button(page.getByRole('navigation'), name).click();
    const drawer = page.locator('.drawer');
    const tab = name => drawer.getByRole('tab', { name, exact: true }).click();
    const close = async () => {
      await button(drawer, 'Close').first().click();
      await drawer.waitFor({ state: 'detached' });
    };
    const text = (scope, label) => scope.getByText(label, { exact: true }).first().waitFor();
    const lang = () => page.locator('html').getAttribute('lang');

    await page.goto(panel + '/');
    await button(page, '切换语言').click();
    await page.getByRole('heading', { name: 'Sign in to the console' }).waitFor();
    await page.getByLabel('Username', { exact: true }).fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('console-fixture');
    await button(page, 'Sign in').click();
    await button(page, 'Sign out').waitFor();
    assert.equal(await lang(), 'en');

    // Exercise the update-available button without installing an update.
    const overview = '**/auth/page/index/index?*';
    await page.route(overview, async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.server_update_available = true;
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await button(page, 'Update server').click();
    const confirm = page.getByRole('alertdialog', { name: 'Update server' });
    await button(confirm, 'Cancel').click();
    await confirm.waitFor({ state: 'detached' });
    await page.unroute(overview);
    await nav('Global settings');
    await button(page, 'Update').first().waitFor();
    await page.getByLabel('Rate limit (KB/s)', { exact: true }).waitFor();

    async function create(path, form) {
      const result = await (await page.request.post(panel + '/api/v1/' + path, { form })).json();
      assert.equal(result.status, 1, path + ': ' + JSON.stringify(result));
      return String(result.id);
    }
    // This remark deliberately equals a dictionary key.
    const client = await create('client/add', { remark: '全部客户端' });
    const tunnel = await create('index/add', { client_id: client, type: 'tcp', port: '0', target: '127.0.0.1:8080' });
    const hostname = 'language-fixture.example';
    const host = await create('index/addhost', {
      client_id: client, host: hostname, scheme: 'http', location: '/original/', target: '127.0.0.1:8080',
      path_rewrite: '/rewritten${suffix}',
    });

    await nav('Clients');
    const clientRow = page.locator('#resource-' + client);
    await text(clientRow, '全部客户端');
    await button(clientRow, 'Connection commands').click();
    await button(drawer, 'Run as').waitFor();
    await button(drawer, 'Upstream scheduling').waitFor();
    await button(drawer, 'Add local access').click();
    await drawer.locator('details').last().getByLabel('Port', { exact: true }).fill('65536');
    await drawer.getByRole('alert').filter({ hasText: 'Enter a port between 1 and 65535.' }).waitFor();
    await close();

    await nav('Tunnels');
    const clientFilter = button(page, 'Client ID');
    await text(clientFilter, 'All clients');
    await clientFilter.click();
    const allClients = page.getByRole('option', { name: 'All clients', exact: true });
    assert.equal(await allClients.getAttribute('data-value'), '');
    await page.getByRole('option', { name: client + ' · 全部客户端', exact: true }).waitFor();
    await allClients.click();
    await button(page.locator('#resource-' + tunnel), 'Edit').click();
    await tab('Health check');
    await choose(drawer.locator('[data-picker=health_check]'), '1');
    await choose(button(drawer, 'Check protocol'), 'http');
    for (const label of ['Check path', 'Check interval (seconds)', 'Check timeout (seconds)', 'Maximum failures']) {
      await drawer.getByLabel(label, { exact: true }).waitFor();
    }
    assert.equal(await drawer.locator('input[name=health_check_type]').inputValue(), 'http');
    await close();

    await nav('Host proxies');
    await button(page.locator('.host-site-row').filter({ hasText: hostname }), 'Edit').click();
    await button(page.locator('#site-rule-' + host), 'Edit').click();
    await tab('Request handling');
    await text(button(drawer, 'Match type'), 'Path prefix');
    const rewrite = button(drawer, 'Path rewrite');
    await text(rewrite, 'Replace prefix');
    await rewrite.click();
    assert.equal(await page.getByRole('option', { name: 'Strip prefix', exact: true }).getAttribute('data-value'), 'strip');
    await rewrite.press('Escape');
    assert.equal(await drawer.getByLabel('New path', { exact: true }).inputValue(), '/rewritten');
    await button(drawer, 'Close').first().click();
    await drawer.locator('.site-panel').waitFor();
    await close();

    await button(page, 'Route match test').click();
    await drawer.getByLabel('Host', { exact: true }).fill(hostname);
    await drawer.getByLabel('Path', { exact: true }).fill('/original/test');
    await choose(button(drawer, 'Protocol'), 'http');
    await button(drawer, 'Test').click();
    await text(drawer, 'Matched route');
    await text(drawer, 'Primary site');
    await text(drawer, 'Matched');
    await text(drawer, '/rewritten/test');
    await choose(button(drawer, 'Protocol'), 'https');
    await button(drawer, 'Test').click();
    await text(drawer, 'No enabled site matches this protocol');

    // Check the route error shown for a known message.
    await page.route('**/api/v1/index/hostmatch', route => route.fulfill({ json: { code: 0, msg: '请求失败' } }));
    await button(drawer, 'Test').click();
    await text(drawer.getByRole('alert'), 'Request failed');
    await close();
    await page.reload();
    await button(page, 'Route match test').waitFor();
    assert.equal(await lang(), 'en');
    await button(page, 'Switch language').click();
    await button(page, '路由命中测试').waitFor();
    await text(button(page, '客户端 ID'), '全部客户端');
    await page.reload();
    await button(page, '路由命中测试').waitFor();
    assert.equal(await lang(), 'zh-CN');
    console.log('passed: English update, settings, launch validation, client picker, health check, path rewrite and real route results; Chinese switch and both reloads');
  } finally {
    await context.close();
  }
}
