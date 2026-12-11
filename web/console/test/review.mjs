import assert from 'node:assert/strict';
import { choose } from './pickers.mjs';

export async function verifyModernReview(browser, panel) {
  const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    document.addEventListener('copy', () => {
      window.copiedNPSValue = document.activeElement?.value;
    });
  });
  const page = await context.newPage();
  const origin = new URL(panel).origin;
  await page.context().route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  page.on('dialog', dialog => dialog.accept());
  page.setDefaultTimeout(12_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const row = id => page.locator('#resource-' + id);
  const rule = id => page.locator('#site-rule-' + id);
  const siteRow = name => page.locator('.host-site-row').filter({ has: page.getByText(name, { exact: true }) });
  const openSite = (name, action = '编辑') => siteRow(name).getByRole('button', { name: action, exact: true }).click();
  const input = name => page.locator(`[name=${name}]`);
  const dialog = () => page.getByRole('dialog');
  const editor = () => dialog();
  const group = name => editor().getByRole('tab', { name, exact: true }).click();
  const close = async () => {
    await dialog().getByRole('button', { name: '关闭', exact: true }).last().click();
    await dialog().waitFor({ state: 'detached' });
  };
  const api = async (path, form) => {
    const response = await page.request.post(panel + '/api/v1/' + path, { form });
    assert.equal(response.status(), 200, path);
    const json = await response.json();
    assert.equal(json.status ?? json.code, 1, JSON.stringify(json));
    return json.data ?? json;
  };
  const save = async path => {
    const pending = page.waitForResponse(response => response.url().endsWith('/api/v1/' + path) && response.request().method() === 'POST');
    await button('保存').click();
    const result = await (await pending).json();
    assert.equal(result.status, 1, JSON.stringify(result));
    return result;
  };
  const nav = name => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
  async function password(username, secret) {
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill(username);
    await page.locator('#auth-password').fill(secret);
    await page.locator('button[type=submit]').click();
    await button('退出登录').waitFor();
  }

  await password('admin', 'console-fixture');

  // Only this browser sees update availability and the simulated restart.
  let updateAttempts = 0;
  let polls = 0;
  let upgraded = false;
  await page.route('**/auth/page/index/index?*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.allow_server_update = true;
    body.data.server_update_available = updateAttempts > 0;
    body.data.data.version = upgraded ? 'review-new' : 'review-old';
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/v1/index/updateserver', async route => {
    updateAttempts++;
    const msg = updateAttempts === 1 ? 'server is already the latest version' : 'server updated, restarting';
    await route.fulfill({ json: { status: 1, msg } });
  });
  await page.route('**/api/v1/index/stats', async route => {
    polls++;
    if (polls === 1) { await route.abort(); return; }
    upgraded = true;
    await route.fulfill({ json: { code: 1, data: { version: 'review-new' } } });
  });
  await page.reload();
  await button('检查更新').click();
  await button('确认').click();
  await button('更新服务端').click();
  const reload = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  await button('确认').click();
  await button('等待服务重启').waitFor();
  await reload;
  await page.getByText('review-new', { exact: true }).waitFor();
  assert.equal(updateAttempts, 2);
  assert.equal(polls, 2);
  await page.unroute('**/auth/page/index/index?*');
  await page.unroute('**/api/v1/index/updateserver');
  await page.unroute('**/api/v1/index/stats');

  const original = '2035-03-04T12:30:17.123456789Z';
  const { id: client } = await api('client/add', {
    remark: 'review-client', time_limit: original, register_key: 'review-registration', register_max_hours: '2',
    web_username: 'review-user', web_password: 'review-password', config_conn_allow: '1',
  });
  const { id: tunnel } = await api('index/add', {
    client_id: String(client), type: 'tcp', port: '0', target: '127.0.0.1:8080', time_limit: original, compress: 'snappy',
  });
  const hostname = 'routes-review.example';
  const { id: host } = await api('index/addhost', {
    client_id: String(client), host: hostname, scheme: 'http', location: '= /status', target: '127.0.0.1:8080', time_limit: original, compress: 'zstd',
  });

  for (const [name, id, read, edit, oldCompression, newCompression] of [
    ['客户端', client, 'client/getclient', 'client/edit'],
    ['隧道', tunnel, 'index/getonetunnel', 'index/edit', 'snappy', 'zstd'],
    ['域名代理', host, 'index/gethost', 'index/edithost', 'zstd', 'off'],
  ]) {
    await nav(name);
    if (name === '域名代理') await openSite(hostname);
    await (name === '域名代理' ? rule(id) : row(id)).getByRole('button', { name: '编辑', exact: true }).click();
    await input('remark').fill(`review-remark-${id}`);
    await group('配额');
    assert.equal(await input('time_limit').inputValue(), '2035-03-04T20:30:17');
    let generatedKey;
    if (oldCompression) {
      await group(name === '隧道' ? '路由' : '请求处理');
      const compression = editor().locator('[data-picker=compress]');
      await compression.click();
      assert.deepEqual(await compression.locator('..').getByRole('option').evaluateAll(options => options.map(option => option.dataset.value)), ['', 'snappy', 'zstd', 'off']);
      assert.equal(await input('compress').inputValue(), oldCompression);
      await choose(compression, newCompression);
    }
    if (name === '客户端') {
      assert.equal(await input('config_conn_allow').inputValue(), '1');
      assert.equal(await input('shaping').count(), 0);
      await group('安全');
      const link = await editor().getByRole('link', { name: '登记链接', exact: true }).getAttribute('href');
      assert.equal(link, '/manage/ip/register?key=review-registration');
      const registration = await page.context().newPage();
      await registration.goto(new URL(link, panel).href);
      assert.equal(await registration.locator('[name=key]').inputValue(), 'review-registration');
      assert.equal(await registration.locator('[name=hours]').inputValue(), '0');
      const submitted = registration.waitForResponse(response => response.url().endsWith('/ip/register') && response.request().method() === 'POST');
      await registration.getByRole('button', { name: '登记访问 IP', exact: true }).click();
      const result = await (await submitted).json();
      assert.equal(result.status, 1, JSON.stringify(result));
      assert(Math.abs(new Date(result.until).getTime() - Date.now() - 7200_000) < 30_000, result.until);
      await registration.close();
      const generate = editor().getByRole('button', { name: '生成密钥' });
      await generate.press('Enter');
      generatedKey = await input('register_key').inputValue();
      assert.match(generatedKey, /^[a-f0-9]{32}$/);
      assert.equal(await editor().getByRole('link', { name: '登记链接', exact: true }).getAttribute('href'), '/manage/ip/register?key=' + generatedKey);
    }
    if (name === '域名代理') {
      assert.equal(await input('cert_mode').count(), 0);
      await group('基础');
      await choose(editor().locator('[data-picker=scheme]'), 'all');
      await group('TLS');
      await choose(editor().locator('[data-picker=cert_mode]'), 'auto');
      assert.equal(await input('cert_file').count(), 0);
      await choose(editor().locator('[data-picker=https_mode]'), 'passthrough');
      assert.equal(await input('cert_mode').count(), 0);
      await choose(editor().locator('[data-picker=https_mode]'), 'offload');
      assert.equal(await input('cert_mode').inputValue(), 'auto');
      await choose(editor().locator('[data-picker=cert_mode]'), 'default');
      await group('基础');
      await choose(editor().locator('[data-picker=scheme]'), 'http');
      await choose(editor().locator('[data-picker=scheme]'), 'all');
      await group('TLS');
      await choose(editor().locator('[data-picker=https_mode]'), 'proxy');
      await group('基础');
      await choose(editor().locator('[data-picker=scheme]'), 'http');
    }
    await save(edit);
    if (name === '域名代理') await close();
    const stored = await api(read, { id });
    assert.equal(stored.Flow.TimeLimit, original);
    if (newCompression) assert.equal(stored.Compress, newCompression);
    if (generatedKey) assert.equal(stored.RegisterKey, generatedKey);
  }

  await nav('客户端');
  const showColumns = button('显示列');
  await showColumns.click();
  const columnID = page.locator('.column-options').getByRole('checkbox', { name: 'ID', exact: true });
  assert(await columnID.evaluate(element => element === document.activeElement));
  await page.keyboard.press('Space');
  assert.equal(await columnID.isChecked(), false);
  assert.equal(await page.getByRole('columnheader', { name: 'ID', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await showColumns.getAttribute('aria-expanded'), 'false');
  assert(await showColumns.evaluate(element => element === document.activeElement));
  await page.reload();
  await showColumns.click();
  assert.equal(await columnID.isChecked(), false);
  await columnID.check();
  await page.locator('h1').click();
  assert.equal(await showColumns.getAttribute('aria-expanded'), 'false');

  await button('新增').click();
  assert.equal(await input('config_conn_allow').inputValue(), '1');
  assert.equal(await input('crypt').inputValue(), '1');
  await button('取消').click();
  await dialog().waitFor({ state: 'detached' });
  await row(client).getByRole('button', { name: '编辑', exact: true }).click();
  await group('配额');
  await input('time_limit').fill('2036-01-01T20:00');
  await group('基础');
  await choose(editor().locator('[data-picker=config_conn_allow]'), '0');
  await save('client/edit');
  assert.equal((await api('client/getclient', { id: client })).Flow.TimeLimit, '2036-01-01T20:00:00+08:00');
  await row(client).getByRole('button', { name: '编辑', exact: true }).click();
  assert.equal(await input('config_conn_allow').inputValue(), '0');
  await group('配额');
  await input('time_limit').fill('');
  await save('client/edit');
  const cleared = await api('client/getclient', { id: client });
  assert.equal(cleared.Flow.TimeLimit, '0001-01-01T00:00:00Z');
  assert.equal(cleared.ConfigConnAllow, false);
  await row(client).getByRole('button', { name: '复制验证密钥', exact: true }).click();
  assert.equal(await page.evaluate(() => window.copiedNPSValue), cleared.VerifyKey);

  await row(client).getByRole('button', { name: '连接命令', exact: true }).click();
  const carrier = dialog().locator('[data-picker=carrier]');
  await choose(carrier, 'tcp');
  assert.equal(await dialog().getByText('HTTP 版本', { exact: true }).count(), 0);
  await choose(carrier, 'https');
  const versions = dialog().getByRole('group', { name: 'HTTP 版本', exact: true });
  await versions.getByLabel('h3', { exact: true }).check();
  await versions.getByLabel('h2', { exact: true }).check();
  assert.equal(await versions.locator('output').textContent(), 'h3 → h2');
  const dirs = dialog().locator('[data-picker=dirs]');
  await dirs.click();
  assert.deepEqual(await dirs.locator('..').getByRole('option').evaluateAll(options => options.map(option => option.dataset.value)), ['']);
  await page.keyboard.press('Escape');
  assert.equal(await dirs.getAttribute('aria-expanded'), 'false');
  await dialog().getByRole('button', { name: '新增路径', exact: true }).click();
  assert.equal(await carrier.count(), 2);
  await dialog().getByRole('button', { name: '新增本地访问', exact: true }).click();
  await choose(dialog().locator('[data-picker=access_type]'), 'socks5');
  assert.equal(await dialog().getByLabel('目标地址', { exact: true }).count(), 0);
  await dialog().getByRole('button', { name: '添加代理账号', exact: true }).click();
  await dialog().getByLabel('用户名', { exact: true }).fill('example-user');
  assert.equal(await dialog().getByRole('group', { name: '代理账号', exact: true }).getByLabel('用户名').inputValue(), 'example-user');
  await close();

  // Simulate one specific failed start and prove that the UI continues.
  const starts = [];
  await page.route('**/api/v1/index/gettunnel?*', route => route.fulfill({ json: { total: 4, rows: [
    { Id: 1001, Remark: 'already running', Mode: 'tcp', RunStatus: true, Status: true },
    { Id: 1002, Remark: 'failure', Mode: 'tcp', RunStatus: false, Status: false },
    { Id: 1003, Remark: 'success', Mode: 'tcp', RunStatus: false, Status: false },
    { Id: 1004, Remark: 'read-only', Mode: 'service', NoStore: true },
  ] } }));
  await page.route('**/api/v1/index/start', route => {
    const id = Number(new URLSearchParams(route.request().postData()).get('id'));
    starts.push(id);
    return route.fulfill({ json: id === 1002 ? { status: 0, msg: 'fixture failure' } : { status: 1 } });
  });
  await nav('隧道');
  await row(1001).waitFor();
  assert(await row(1004).getByRole('checkbox').isDisabled());
  await page.getByRole('checkbox', { name: '选择全部' }).check();
  await page.locator('.bulk-bar').getByRole('button', { name: '启动', exact: true }).click();
  await button('确认').click();
  const result = page.locator('.toast.error').filter({ hasText: '#1002' });
  await result.waitFor();
  assert.match(await result.textContent(), /成功 1 · 失败 1 · 跳过 1/);
  assert.deepEqual(starts, [1002, 1003]);
  const stops = [];
  await page.route('**/api/v1/index/stop', route => {
    stops.push(Number(new URLSearchParams(route.request().postData()).get('id')));
    return route.fulfill({ json: { status: 1 } });
  });
  await page.getByRole('checkbox', { name: '选择全部' }).check();
  await page.locator('.bulk-bar').getByRole('button', { name: '停止', exact: true }).click();
  await button('确认').click();
  await page.getByText('成功 1 · 失败 0 · 跳过 2', { exact: true }).waitFor();
  assert.deepEqual(stops, [1001]);
  await page.unroute('**/api/v1/index/gettunnel?*');
  await page.unroute('**/api/v1/index/start');
  await page.unroute('**/api/v1/index/stop');

  const { id: regex } = await api('index/addhost', {
    client_id: String(client), host: hostname, scheme: 'http', location: '~ ^/.*', target: '127.0.0.1:9090',
  });
  await nav('域名代理');
  await openSite(hostname, '更多操作');
  assert.equal(await dialog().getByRole('link', { name: '打开站点' }).getAttribute('href'), `http://${hostname}:18080/`);
  assert.equal(await page.locator('#site-action-' + host).getByRole('link', { name: '打开路由' }).getAttribute('href'), `http://${hostname}:18080/status`);
  assert.equal(await dialog().getByRole('button', { name: '编辑', exact: true }).count(), 0);
  await close();
  await openSite(hostname);
  await dialog().getByRole('button', { name: '添加该站点路由' }).click();
  assert.equal(await input('host').inputValue(), hostname);
  assert.equal(await input('scheme').inputValue(), 'http');
  await choose(editor().locator('[data-picker=client_id]'), String(client), `review-remark-${client}`);
  await input('target').fill('127.0.0.1:9191');
  await group('请求处理');
  await choose(editor().getByRole('button', { name: '匹配方式' }), 'regex');
  await editor().getByLabel('匹配路径', { exact: true }).fill('^/review$');
  await editor().getByLabel('预览路径', { exact: true }).fill('/review');
  await editor().getByText('先匹配了另一条正则规则', { exact: false }).waitFor();
  const saved = await save('index/addhost');
  await button('前移到冲突规则之前').click();
  await rule(saved.id).waitFor();
  const hit = () => api('index/hostmatch', { host: hostname, scheme: 'http', path: '/review' });
  assert.equal((await hit()).winner.id, saved.id);
  const source = rule(saved.id).getByRole('button', { name: '拖动排序' });
  const target = rule(regex).getByRole('button', { name: '拖动排序' });
  await page.waitForFunction(([first, second]) => {
    const source = document.getElementById('site-rule-' + first);
    const target = document.getElementById('site-rule-' + second);
    return source && target && !!(source.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, [saved.id, regex]);
  // Bring both adjacent drag handles into view before the pointer starts moving.
  await target.scrollIntoViewIfNeeded();
  await source.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => !document.querySelector('.toast'));
  let moved = page.waitForResponse(response => response.url().endsWith('/api/v1/index/hostmove'));
  await source.dragTo(target);
  await moved;
  assert.equal((await hit()).winner.id, regex);
  moved = page.waitForResponse(response => response.url().endsWith('/api/v1/index/hostmove'));
  await rule(saved.id).getByRole('button', { name: '上移', exact: true }).click();
  await moved;
  assert.equal((await hit()).winner.id, saved.id);

  await close();
  const child = 'child.routes-review.example';
  const { id: parent } = await api('index/addhost', {
    client_id: String(client), host: '*.routes-review.example', scheme: 'http', location: '~ ^/inherited/(.*)$',
    target: '127.0.0.1:9192', path_rewrite: '/upstream/$1', subtree: '1',
  });
  const { id: childRoute } = await api('index/addhost', {
    client_id: String(client), host: child, scheme: 'http', location: '/local/', target: '127.0.0.1:9193',
  });
  await button('刷新').click();
  await openSite(child, '更多操作');
  const childRouting = page.locator('#site-action-' + childRoute).getByRole('button', { name: '路由命中测试', exact: true });
  await childRouting.click();
  await dialog().getByLabel('路径', { exact: true }).fill('/inherited/checked');
  await dialog().getByRole('button', { name: '测试', exact: true }).click();
  await dialog().getByText('/upstream/checked', { exact: true }).waitFor();
  const table = dialog().locator('details').filter({ has: page.locator('summary').filter({ hasText: '生效顺序' }) });
  await table.getByRole('button', { name: '排除继承', exact: true }).click();
  await dialog().locator('summary').filter({ hasText: '排除的条目' }).click();
  await dialog().getByRole('button', { name: '恢复继承', exact: true }).click();
  await dialog().getByText('/upstream/checked', { exact: true }).waitFor();
  await table.getByRole('button', { name: '在本站点覆盖', exact: true }).click();
  assert.equal(await input('host').inputValue(), child);
  await group('请求处理');
  assert.equal(await editor().getByLabel('匹配路径', { exact: true }).inputValue(), '^/inherited/(.*)$');
  await button('取消').click();
  await childRouting.click();
  await table.getByRole('row').filter({ hasText: '*.routes-review.example' }).getByRole('button', { name: '定位规则', exact: true }).click();
  await page.waitForFunction(id => document.activeElement?.id === `site-rule-${id}`, parent);
  await close();

  await api('index/addhost', {
    client_id: String(client), host: child, scheme: 'https', location: '/cert-source/', target: '127.0.0.1:9194',
    cert_file: 'fixture-cert.pem', key_file: 'fixture-key.pem',
  });
  await openSite(child);
  await rule(childRoute).getByRole('button', { name: '编辑', exact: true }).click();
  await choose(editor().locator('[data-picker=scheme]'), 'all');
  await group('TLS');
  await editor().getByRole('button', { name: '复用证书', exact: true }).click();
  assert.equal(await input('cert_mode').inputValue(), 'upload');
  assert.equal(await input('cert_file').inputValue(), 'fixture-cert.pem');
  assert.equal(await input('key_file').inputValue(), 'fixture-key.pem');
  await save('index/edithost');
  assert.equal((await api('index/gethost', { id: childRoute })).CertFile, 'fixture-cert.pem');
  await close();

  await button('退出登录').click();
  await page.locator('#auth-username').waitFor();
  await password('review-user', 'review-password');
  await nav('客户端');
  await row(client).waitFor();
  for (const label of ['停用', '启用', '删除', '测试可见客户端', '全部重置流量']) assert.equal(await button(label).count(), 0, label);
  assert.equal(await row(client).getByRole('checkbox').count(), 0);
  await row(client).getByRole('button', { name: '编辑', exact: true }).click();
  await input('remark').fill('review by owner');
  await save('client/edit');
  assert.equal((await page.request.get(panel + '/api/v1/global/export')).status(), 403);
  await nav('域名代理');
  await siteRow(hostname).waitFor();
  await openSite(hostname);
  await rule(host).waitFor();
  assert.equal(await dialog().getByRole('button', { name: '重置流量', exact: true }).count(), 0);
  await close();
  await page.context().close();
  console.log('passed: expiry and compression round trips; IP link and maximum duration; role and launch controls; clipboard fallback; batch continuation; native inheritance, override and reordering; update restart simulation');
}
