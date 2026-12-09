import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as reservePort } from 'node:net';

export async function verifyLocalProxy(browser, panel) {
  const page = await browser.newPage();
  const origin = new URL(panel).origin;
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  page.setDefaultTimeout(10_000);
  const endpoint = name => panel + '/api/v1/client/' + name;
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const row = id => page.locator('#resource-' + id);
  const local = row(-1);
  const post = (action, form) => page.request.post(endpoint(action), { form });
  const readLocal = async () => {
    const response = await post('getclient', { id: '-1' });
    assert.equal(response.status(), 200);
    const result = await response.json();
    assert.equal(result.code, 1);
    assert.equal(result.data.Id, -1);
    return result.data;
  };
  async function login(username, password) {
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill(username);
    await page.locator('#auth-password').fill(password);
    await page.locator('button[type=submit]').click();
    await button(page.getByRole('navigation'), '客户端').click();
  }

  try {
    await login('admin', 'console-fixture');
    await local.getByText('Local Proxy', { exact: true }).waitFor();
    assert.equal((await readLocal()).Status, true);
    for (const [label, enabled] of [['停用', false], ['启用', true]]) {
      await button(local, label).click();
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === endpoint('changestatus')),
        button(page.getByRole('alertdialog'), '确认').click(),
      ]);
      const submitted = new URLSearchParams(response.request().postData());
      assert.equal(submitted.get('id'), '-1');
      assert.equal(submitted.get('status'), String(enabled));
      assert.equal((await response.json()).status, 1);
      assert.equal((await readLocal()).Status, enabled);
    }
    await button(local, '停用').waitFor();
    assert.equal(await local.getByRole('checkbox').isDisabled(), true);
    for (const label of ['查看详情', '编辑', '重置流量']) assert.equal(await button(local, label).count(), 1, label);
    for (const label of ['删除', '强制下线', '升级客户端', '连接命令']) assert.equal(await button(local, label).count(), 0, label);

    const list = await (await post('list', { offset: '0', limit: '0' })).json();
    assert.deepEqual(list.rows.map(client => client.Id), [-1], 'public and visitor key rows are hidden');

    // Expose representative protected rows only in this browser to check the action predicates.
    const protectedRows = [
      { Id: -2, Remark: 'Other negative ID' },
      { Id: 0, Remark: 'Reserved zero ID' },
      { Id: 900, Remark: 'Unstored key', NoStore: true },
      { Id: 901, Remark: 'Read only', ReadOnly: true },
    ].map(item => ({ Status: true, IsConnect: true, CanUpdate: true, ...item }));
    await page.route('**/api/v1/client/list?*', route => route.fulfill({ json: { rows: protectedRows, total: protectedRows.length } }));
    await button(page, '刷新').click();
    for (const { Id } of protectedRows) {
      await row(Id).waitFor();
      assert.equal(await row(Id).getByRole('checkbox').isDisabled(), true, String(Id));
      for (const label of ['启用', '停用', '删除', '强制下线', '升级客户端']) assert.equal(await button(row(Id), label).count(), 0, `${Id}: ${label}`);
    }
    await page.unroute('**/api/v1/client/list?*');

    const target = createServer((_, response) => response.end('first request through the HTTP tunnel'));
    target.listen(0, '127.0.0.1');
    await once(target, 'listening');
    try {
      const reservation = reservePort();
      reservation.listen(0, '127.0.0.1');
      await once(reservation, 'listening');
      const { port } = reservation.address();
      await new Promise(resolve => reservation.close(resolve));
      const tunnel = await (await page.request.post(panel + '/api/v1/index/add', {
        form: { client_id: '-1', type: 'tcp', server_ip: '127.0.0.1', port: String(port),
          target: '127.0.0.1:' + target.address().port },
      })).json();
      assert.equal(tunnel.status, 1);
      await button(page.getByRole('navigation'), '隧道').click();
      const entry = row(tunnel.id);
      const http = entry.getByRole('link', { name: '打开 HTTP 入口' });
      assert.equal(await http.getAttribute('href'), `http://127.0.0.1:${port}/`);
      assert.equal(await entry.getByRole('link', { name: '打开 HTTPS 入口' }).getAttribute('href'), `https://127.0.0.1:${port}/`);
      assert.equal(await entry.getByRole('link', { name: '打开 TCP 入口' }).count(), 0);
      const [popup] = await Promise.all([page.waitForEvent('popup'), http.click()]);
      assert.equal(await popup.locator('body').innerText(), 'first request through the HTTP tunnel');
      await popup.close();
      await button(page, '刷新').click();
      assert.equal(await entry.getByRole('link', { name: '打开 TCP 入口' }).getAttribute('href'), `http://127.0.0.1:${port}/`);
      assert.equal(await entry.getByRole('link', { name: '打开 HTTPS 入口' }).count(), 0);
    } finally {
      target.closeAllConnections();
      await new Promise(resolve => target.close(resolve));
    }

    const owner = 'local-proxy-review-user';
    const password = 'local-proxy-review-password';
    const created = await (await post('add', { remark: owner, web_username: owner, web_password: password })).json();
    assert.equal(created.status, 1);
    await button(page, '退出登录').click();
    await page.locator('#auth-username').waitFor();
    await login(owner, password);
    await row(created.id).waitFor();
    assert.equal(await local.count(), 0);
    assert.equal(await row(created.id).getByRole('checkbox').count(), 0);
    for (const label of ['启用', '停用', '删除']) assert.equal(await button(row(created.id), label).count(), 0, label);
    assert.equal((await post('changestatus', { id: '-1', status: '0' })).status(), 403);
    console.log('passed: modern Local Proxy status true → false → true via UI, first HTTP visit, protected rows and ordinary user permissions');
  } finally {
    await page.context().close();
  }
}
