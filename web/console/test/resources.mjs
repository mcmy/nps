import assert from 'node:assert/strict';
import { choose } from './pickers.mjs';

export async function verifyResources(browser, panel) {
  const page = await browser.newPage({ acceptDownloads: true });
  const forbidden = [];
  page.on('request', request => {
    if (request.url().startsWith(panel) && /\/static\/(css|js|page|img|webfonts)\//.test(request.url())) forbidden.push(request.url());
  });
  page.setDefaultTimeout(12_000);
  await page.goto(panel + '/');
  const modernHTML = await page.content();
  const asset = modernHTML.match(/src="([^"]*\/static\/console\/assets\/[^"]+\.js)"/)?.[1];
  assert(asset);
  await page.getByRole('button', { name: '登记访问 IP' }).click();
  await page.locator('input[name=key]').waitFor();
  await page.getByRole('button', { name: '返回控制台' }).click();
  await page.locator('#auth-username').fill('admin');
  await page.locator('#auth-password').fill('console-fixture');
  await page.locator('button[type=submit]').click();
  await page.getByRole('button', { name: '帮助' }).click();
  const nps = page.locator('#server-docker-command');
  await nps.filter({ hasText: 'ghcr.io/mcmy/nps-server' }).waitFor();
  assert.match(await nps.textContent(), /ghcr\.io\/mcmy\/nps-server$/);
  await page.locator('#server-docker-image').fill('registry.example:5000/team/server:stable');
  assert.match(await nps.textContent(), /registry\.example:5000\/team\/server:stable$/);
  await page.getByRole('button', { name: '返回控制台' }).click();

  await page.getByRole('button', { name: '全局设置', exact: true }).click();
  await page.locator('textarea[name=globalWhiteIpList]').waitFor();
  let saved = page.waitForResponse(response => response.url().endsWith('/global/save'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await (await saved).json()).status, 1);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: '导出配置' }).click();
  assert.match((await downloaded).suggestedFilename(), /^nps-config.*\.json$/);

  const remark = 'browser-client';
  await page.getByRole('button', { name: '客户端', exact: true }).click();
  const listURL = page.url();
  const newButton = page.getByRole('button', { name: '新增', exact: true });
  const drawer = page.getByRole('dialog', { name: '新建客户端' });
  await newButton.click();
  await drawer.waitFor();
  assert.equal(page.url(), listURL);
  assert(await page.locator('.resource-clients table').isVisible());
  assert.equal(await page.locator('main > nav, main [role=tablist]').count(), 0);
  assert.equal(await page.locator('#root').evaluate(root => root.inert), true);
  await page.waitForFunction(() => Math.abs(document.querySelector('.drawer').getBoundingClientRect().right - innerWidth) < 2);
  const box = await drawer.boundingBox();
  assert(box.x > 0);
  assert(Math.abs(box.x + box.width - (await page.evaluate(() => innerWidth))) < 2);
  const closeButton = drawer.locator('.drawer-head button');
  await closeButton.focus();
  await page.keyboard.press('Shift+Tab');
  assert(await drawer.getByRole('button', { name: '保存', exact: true }).evaluate(button => button === document.activeElement));
  await page.keyboard.press('Tab');
  assert(await closeButton.evaluate(button => button === document.activeElement));
  await drawer.locator('input[name=remark]').fill(remark);
  await drawer.getByRole('tab', { name: '安全', exact: true }).click();
  await drawer.getByRole('tab', { name: '安全', exact: true }).press('Home');
  assert.equal(await drawer.getByRole('tab', { name: '基础', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(await drawer.locator('input[name=remark]').inputValue(), remark);
  saved = page.waitForResponse(response => response.url().endsWith('/client/add'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const client = await (await saved).json();
  assert.equal(client.status, 1, JSON.stringify(client));
  await drawer.waitFor({ state: 'detached' });
  assert(await newButton.evaluate(button => button === document.activeElement));
  await page.locator(`#resource-${client.id}`).getByRole('button', { name: '连接命令' }).click();
  await choose(page.locator('[data-picker=run]'), 'docker');
  const npc = page.locator('[data-output=one]');
  assert.match(await npc.textContent(), /ghcr\.io\/mcmy\/nps-client /);
  await page.locator('input[name=dockerImage]').fill('registry.example:5000/team/npc:stable');
  assert.match(await npc.textContent(), /registry\.example:5000\/team\/npc:stable /);
  saved = page.waitForResponse(response => response.url().endsWith('/client/savelaunch'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await (await saved).json()).status, 1);
  await page.getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('row').filter({ hasText: remark }).getByRole('button', { name: '连接命令' }).click();
  assert.equal(await page.locator('input[name=dockerImage]').inputValue(), 'registry.example:5000/team/npc:stable');
  await page.getByRole('button', { name: '关闭', exact: true }).last().click();

  await page.getByRole('row').filter({ hasText: remark }).getByRole('button', { name: '编辑' }).click();
  const editingRemark = page.locator('input[name=remark]');
  await editingRemark.fill(remark + '-edited');
  const editURL = panel + '/api/v1/client/edit';
  let releaseEdit;
  const editHeld = new Promise(resolve => { releaseEdit = resolve; });
  await page.route(editURL, async route => {
    const response = await route.fetch();
    await editHeld;
    await route.fulfill({ response });
  }, { times: 1 });
  saved = page.waitForResponse(response => response.url().endsWith('/client/edit'));
  try {
    await editingRemark.press('Control+Enter');
    await page.waitForFunction(() => document.querySelector('.drawer input[name=remark]')?.matches(':disabled'));
    await page.keyboard.type('typing while saving');
    assert.equal(await editingRemark.inputValue(), remark + '-edited');
  } finally { releaseEdit(); }
  assert.equal((await (await saved).json()).status, 1);
  const clientRow = page.locator(`#resource-${client.id}`).filter({ hasText: remark + '-edited' });
  await clientRow.waitFor();
  const expand = clientRow.getByRole('button', { name: '展开客户端信息' });
  await expand.click();
  assert.equal(await clientRow.getByRole('button', { name: '收起客户端信息' }).getAttribute('aria-expanded'), 'true');
  await clientRow.getByRole('button', { name: '查看详情' }).click();
  const details = page.getByRole('dialog', { name: '配置详情' });
  await details.getByText(remark + '-edited', { exact: true }).waitFor();
  await details.getByRole('button', { name: '关闭', exact: true }).last().click();
  await details.waitFor({ state: 'detached' });
  await clientRow.getByRole('button', { name: '编辑' }).click();
  const editor = page.getByRole('dialog', { name: '编辑客户端' });
  await editor.locator('input[name=remark]').fill('discarded-draft');
  const cancel = editor.getByRole('button', { name: '取消', exact: true });
  const prompts = [];
  page.once('dialog', async dialog => { prompts.push(dialog.type()); await dialog.dismiss(); });
  await cancel.click();
  assert.deepEqual(prompts, ['confirm']);
  assert.equal(await editor.locator('input[name=remark]').inputValue(), 'discarded-draft');
  page.once('dialog', dialog => dialog.accept());
  await cancel.click();
  await editor.waitFor({ state: 'detached' });
  await clientRow.waitFor();
  assert(await clientRow.getByRole('button', { name: '编辑' }).evaluate(button => button === document.activeElement));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await drawer.waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector('.drawer').getBoundingClientRect().right - innerWidth) < 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert(Math.abs((await drawer.boundingBox()).width - 390) < 2);
  await drawer.getByRole('tab', { name: '安全', exact: true }).click();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  assert(await newButton.evaluate(button => button === document.activeElement));
  await page.setViewportSize({ width: 1280, height: 720 });

  // The list stays mounted while its editor is open, including the current
  // search, page size, page number and native scroll positions.
  for (let i = 0; i < 12; i++) {
    const response = await page.request.post(panel + '/api/v1/client/add', { form: { remark: 'drawer-page-' + i } });
    assert.equal((await response.json()).status, 1);
  }
  const search = page.getByRole('textbox', { name: '搜索客户端', exact: true });
  await search.fill('drawer-page-');
  await choose(page.getByRole('button', { name: '每页' }), '10');
  await page.getByRole('button', { name: 'ID', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.resource-clients tbody tr[id^=resource-]').length === 10);
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.locator('.pagination strong').filter({ hasText: '2 / 2' }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.resource-clients tbody tr[id^=resource-]').length === 2);
  const editRow = page.locator('.resource-clients tbody tr[id^=resource-]').first();
  const editButton = editRow.getByRole('button', { name: '编辑' });
  await editButton.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => ({
    y: scrollY, left: document.querySelector('.resource-clients .table-wrap').scrollLeft,
    search: document.querySelector('.resource-clients .search input').value,
    url: location.href,
  }));
  await editButton.click();
  const field = editor.locator('input[name=remark]');
  const original = await field.inputValue();
  await field.fill(original + '-saved');
  const updated = page.waitForResponse(response => response.url().endsWith('/client/edit'));
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await (await updated).json()).status, 1);
  await editor.waitFor({ state: 'detached' });
  await editRow.getByText(original + '-saved', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => ({
    y: scrollY, left: document.querySelector('.resource-clients .table-wrap').scrollLeft,
    search: document.querySelector('.resource-clients .search input').value,
    url: location.href,
  })), before);
  assert.equal(await page.locator('.pagination strong').textContent(), '2 / 2');
  assert.equal(await page.getByRole('button', { name: '每页' }).textContent(), '10');

  await page.getByRole('button', { name: '隧道', exact: true }).click();
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await choose(page.locator('[data-picker=client_id]'), String(client.id));
  await page.locator('input[name=remark]').fill('browser-tunnel');
  await page.locator('input[name=port]').fill('0');
  await page.getByRole('tab', { name: '路由', exact: true }).click();
  await page.locator('textarea[name=target]').fill('127.0.0.1:80');
  saved = page.waitForResponse(response => response.url().endsWith('/index/add'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const tunnel = await (await saved).json();
  assert.equal(tunnel.status, 1, JSON.stringify(tunnel));
  await page.getByText('browser-tunnel', { exact: true }).waitFor();

  const host = 'console-fixture.example';
  await page.getByRole('button', { name: '域名代理', exact: true }).click();
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await choose(page.locator('[data-picker=client_id]'), String(client.id));
  await page.locator('input[name=host]').fill(host);
  await page.locator('textarea[name=target]').fill('127.0.0.1:80');
  await page.getByRole('tab', { name: '请求处理', exact: true }).click();
  await choose(page.getByRole('dialog').getByRole('button', { name: '匹配方式' }), 'exact');
  await page.getByRole('dialog').getByLabel('匹配路径', { exact: true }).fill('/');
  const preview = page.waitForResponse(response => response.url().endsWith('/index/hostpreview'));
  await page.getByRole('button', { name: '预览路由', exact: true }).click();
  assert.equal((await (await preview).json()).data.location, '= /');
  saved = page.waitForResponse(response => response.url().endsWith('/index/addhost'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const created = await (await saved).json();
  assert.equal(created.status, 1, JSON.stringify(created));
  await page.locator(`#resource-${created.id}`).getByText(host, { exact: true }).waitFor();
  await page.getByRole('button', { name: '路由命中测试' }).click();
  await page.locator('input[name=host]').fill(host);
  const match = page.waitForResponse(response => response.url().endsWith('/index/hostmatch'));
  await page.getByRole('button', { name: '测试', exact: true }).click();
  assert.equal((await (await match).json()).code, 1);
  assert.equal(await page.locator('iframe').count(), 0);
  assert.deepEqual(forbidden, []);
  await page.context().close();
  console.log('passed: native modern IP form, global save/export, client add/edit, two Docker generators, TCP tunnel add, host add and route tester');
  return { clientID: client.id, asset };
}

export async function verifyLegacy(browser, panel, { clientID, asset }) {
  const page = await browser.newPage();
  const forbidden = [];
  page.on('request', request => {
    if (request.url().startsWith(panel) && /\/static\/console\//.test(request.url())) forbidden.push(request.url());
  });
  await page.route('https://ghbtns.com/**', route => route.abort());
  await page.goto(panel + '/');
  await page.locator('input[name=username]').fill('admin');
  await page.locator('input[name=password]').fill('console-fixture');
  await page.locator('#loginBtn').click();
  await page.waitForURL('**/index/index');
  await page.goto(panel + '/index/help');
  const nps = page.locator('#server-docker-command');
  await nps.filter({ hasText: 'ghcr.io/mcmy/nps-server' }).waitFor();
  assert.match(await nps.textContent(), /ghcr\.io\/mcmy\/nps-server$/);
  await page.locator('#server-docker-image').fill('registry.example:5000/team/server:stable');
  assert.match(await nps.textContent(), /registry\.example:5000\/team\/server:stable$/);
  await page.goto(panel + '/client/launch?id=' + clientID);
  assert.equal(await page.locator('input[data-bind=dockerImage]').inputValue(), 'registry.example:5000/team/npc:stable');
  await page.locator('input[data-bind=dockerImage]').fill('');
  await page.locator('select[data-bind=run]').selectOption('docker');
  const npc = page.locator('#lg-out');
  assert.match(await npc.textContent(), /ghcr\.io\/mcmy\/nps-client /);
  await page.locator('input[data-bind=dockerImage]').fill('registry.example:5000/team/npc:stable');
  assert.match(await npc.textContent(), /registry\.example:5000\/team\/npc:stable /);
  const { rows } = await (await page.request.post(panel + '/api/v1/index/gettunnel', { form: {
    type: 'clientlink', limit: '0', offset: '0', search: 'mode-clientlink',
  } })).json();
  const link = rows.find(row => row.Mode === 'clientlink' && row.Remark === 'mode-clientlink');
  assert(link);
  await page.goto(panel + '/index/clientlink');
  await page.getByText('mode-clientlink', { exact: true }).waitFor();
  await page.goto(panel + '/index/edit?id=' + link.Id);
  const linkForm = page.locator('form.resource-form');
  assert.equal(await linkForm.locator('select[name=type]').inputValue(), 'clientlink');
  await linkForm.locator('button:has([langtag=word-expandadvanced])').click();
  const limitLabel = linkForm.locator('[langtag=word-clientlink-rate]');
  for (const [lang, label] of [
    ['en-US', 'Combined relay rate limit (KiB/s)'], ['zh-CN', '中转双向合计上限（KiB/s）'],
  ]) {
    await page.locator('#languagemenu').click();
    await page.locator(`#languagemenu + ul li[lang=${lang}] a`).click();
    await limitLabel.filter({ hasText: label }).waitFor();
  }
  await linkForm.locator('input[name=link_rate_limit]').fill('384');
  const linkEdit = page.waitForResponse(response => response.url().endsWith('/index/edit') && response.request().method() === 'POST');
  await linkForm.locator('button.btn-success').click();
  assert.equal((await linkEdit).status(), 200);
  const linkSaved = await (await page.request.post(panel + '/api/v1/index/getonetunnel', { form: { id: link.Id } })).json();
  assert.equal(linkSaved.data.LinkRateLimit, 384);
  assert.equal((await page.request.get(new URL(asset, panel).href)).status(), 404);
  assert.deepEqual(forbidden, []);
  await page.context().close();
  console.log('passed: classic landing, login, both Docker generators, client link list and quota edit, modern asset denied');
}

export async function verifyTunnelModes(browser, panel, clientID) {
  const page = await browser.newPage();
  try {
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill('admin');
    await page.locator('#auth-password').fill('console-fixture');
    await page.locator('button[type=submit]').click();
    await page.getByRole('button', { name: '隧道', exact: true }).click();
    const panelBody = () => page.getByRole('dialog');
    const input = name => panelBody().locator(`[name=${name}]`);
    const button = name => panelBody().getByRole('button', { name, exact: true });
    const group = name => panelBody().getByRole('tab', { name, exact: true }).click();
    const save = async action => {
      const pending = page.waitForResponse(response => response.url().endsWith('/index/' + action));
      await button('保存').click();
      const json = await (await pending).json();
      assert.equal(json.status, 1, JSON.stringify(json));
      await panelBody().waitFor({ state: 'detached' });
      return json.id;
    };
    const read = async id => {
      const response = await page.request.post(panel + '/api/v1/index/getonetunnel', { form: { id } });
      assert.equal(response.status(), 200);
      const body = await response.json();
      return body.data ?? body;
    };
    const bootstrap = await (await page.request.get(panel + '/api/v1/auth/bootstrap')).json();
    const expected = ['tcp', 'udp', 'mixProxy', 'secret', 'clientlink', 'httpProxy', 'socks5'];
    if (bootstrap.features.transparent_tcp) expected.push('tcpTrans');
    const target = await (await page.request.post(panel + '/api/v1/client/add', { form: { remark: 'link-target-fixture' } })).json();
    assert.equal(target.status, 1);

    for (const mode of expected) {
      await page.getByRole('button', { name: '新增', exact: true }).click();
      await input('type').first().waitFor();
      const options = await input('type').evaluateAll(items => items.map(item => [item.value, item.labels[0].textContent.trim()]));
      assert.deepEqual(options.map(([value]) => value), expected);
      assert(options.filter(([value, label]) => label === value).length === 0);
      await panelBody().locator(`input[name=type][value=${mode}]`).check();
      await choose(panelBody().locator('[data-picker=client_id]'), String(clientID));
      await input('remark').fill('mode-' + mode);
      if (mode === 'secret') {
        assert.equal(await input('port').count(), 0);
        await group('安全');
        await input('password').fill('fixture-secret-mode');
        await group('路由');
        await choose(panelBody().locator('[data-picker=target_type]'), 'udp');
        await choose(panelBody().locator('[data-picker=no_relay]'), '1');
      } else if (mode === 'clientlink') {
        await input('link_port').fill('19000');
        await input('link_target_port').fill('19001');
        await choose(panelBody().locator('[data-picker=link_client_id]'), String(target.id));
        await choose(panelBody().locator('[data-picker=link_protocol]'), 'all');
        await choose(panelBody().locator('[data-picker=link_mode]'), 'relay');
        await group('配额');
        await input('link_rate_limit').fill('256');
        const id = await save('add');
        const record = await read(id);
        assert.equal(record.LinkClientID, target.id);
        assert.equal(record.LinkMode, 'relay');
        assert.equal(record.LinkProtocol, 'all');
        assert.equal(record.LinkRateLimit, 256);
        await choose(page.getByRole('button', { name: '模式筛选' }), mode);
        const row = page.locator('#resource-' + id);
        await row.getByRole('button', { name: '编辑', exact: true }).click();
        await choose(panelBody().locator('[data-picker=link_mode]'), 'direct');
        await group('配额');
        await input('link_rate_limit').fill('0');
        await save('edit');
        const edited = await read(id);
        assert.equal(edited.LinkMode, 'direct');
        assert.equal(edited.LinkRateLimit ?? 0, 0);
        await choose(page.getByRole('button', { name: '模式筛选' }), '');
        continue;
      } else {
        await input('port').fill('0');
        await input('server_ip').fill('127.0.0.1');
      }
      await group('路由');
      if (['tcp', 'udp', 'secret'].includes(mode)) await input('target').fill('127.0.0.1:9000');
      else assert.equal(await input('target').count(), 0);
      const proxy = ['mixProxy', 'httpProxy', 'socks5'].includes(mode);
      if (proxy || mode === 'secret') {
        await group('安全');
        const aclPicker = panelBody().locator('[data-picker=dest_acl_mode]');
        await aclPicker.click();
        const acl = await aclPicker.locator('..').getByRole('option').allTextContents();
        assert.deepEqual(acl, ['禁用', '白名单', '黑名单']);
        await choose(panelBody().locator('[data-picker=dest_acl_mode]'), '1');
        await input('dest_acl_rules').fill('127.0.0.1');
      }
      if (mode === 'mixProxy') {
        await group('路由');
        await choose(panelBody().locator('[data-picker=enable_socks5]'), '0');
      }
      if (proxy) {
        await group('安全');
        await input('auth').fill('fixture-user:fixture-password');
      }
      await group('路由');
      const compressionPicker = panelBody().locator('[data-picker=compress]');
      await compressionPicker.click();
      const compression = await compressionPicker.locator('..').getByRole('option').allTextContents();
      assert.deepEqual(compression, ['继承客户端设置', 'Snappy', 'Zstandard', '禁用']);
      await page.keyboard.press('Escape');
      assert.equal(await compressionPicker.getAttribute('aria-expanded'), 'false');
      if (mode === 'udp' || mode === 'tcpTrans') {
        await choose(panelBody().locator('[data-picker=proxy_protocol]'), '2');
        if (mode === 'udp') await choose(panelBody().locator('[data-picker=proxy_protocol_each]'), '1');
      }
      if (mode === 'tcp') {
        await group('健康检查');
        await choose(panelBody().locator('[data-picker=health_check]'), '1');
        await choose(panelBody().locator('[data-picker=health_check_type]'), 'https');
        await input('health_check_path').fill('/live');
      }
      const id = await save('add');
      const record = await read(id);
      assert.equal(record.Mode, proxy ? 'mixProxy' : mode);
      assert.equal(record.Compress ?? '', '');
      if (mode === 'tcp') assert.equal(record.HealthConfig.Type, 'https');
      if (mode === 'udp') assert.equal(record.Target.ProxyProtocolEach, true);
      if (mode === 'secret') assert.equal(record.NoRelay, true);
      if (proxy) assert.equal(record.UserAuth.Content, 'fixture-user:fixture-password');
      if (proxy || mode === 'secret') assert.equal(record.DestAclMode, 1);

      const row = page.locator('#resource-' + id);
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      assert.equal(await panelBody().locator('input[name=type]:checked').inputValue(), mode === 'mixProxy' ? 'httpProxy' : mode);
      if (mode === 'secret') {
        await group('路由');
        await choose(panelBody().locator('[data-picker=no_relay]'), '0');
      }
      if (mode === 'mixProxy') {
        await panelBody().locator('input[name=type][value=mixProxy]').check();
        await group('路由');
        assert.equal(await input('enable_socks5').inputValue(), '0');
        await choose(panelBody().locator('[data-picker=enable_http]'), '0');
        await choose(panelBody().locator('[data-picker=enable_socks5]'), '1');
      }
      if (proxy || mode === 'secret') {
        await group('安全');
        await choose(panelBody().locator('[data-picker=dest_acl_mode]'), '2');
      }
      await group('路由');
      assert.equal(await input('compress').inputValue(), '');
      await choose(panelBody().locator('[data-picker=compress]'), 'off');
      await save('edit');
      const edited = await read(id);
      assert.equal(edited.Mode, proxy ? 'mixProxy' : mode);
      assert.equal(edited.Compress, 'off');
      if (mode === 'secret') assert.equal(edited.NoRelay ?? false, false);
      if (mode === 'mixProxy') assert(edited.Socks5Proxy && !edited.HttpProxy);
      if (proxy || mode === 'secret') assert.equal(edited.DestAclMode, 2);
      await choose(page.getByRole('button', { name: '模式筛选' }), mode);
      await row.waitFor();
      await choose(page.getByRole('button', { name: '模式筛选' }), '');
    }
    console.log('passed: create, edit and filter every available tunnel mode, configuration labels and saved wire values');
  } finally {
    await page.context().close();
  }
}
