import assert from 'node:assert/strict';

export async function verifyWorkspace(browser, panel) {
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
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await page.locator('input[name=remark]').fill(remark);
  saved = page.waitForResponse(response => response.url().endsWith('/client/add'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const client = await (await saved).json();
  assert.equal(client.status, 1, JSON.stringify(client));
  await page.locator('select[name=run]').selectOption('docker');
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
  await page.locator('input[name=remark]').fill(remark + '-edited');
  saved = page.waitForResponse(response => response.url().endsWith('/client/edit'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await (await saved).json()).status, 1);
  await page.getByText(remark + '-edited', { exact: true }).waitFor();

  await page.getByRole('button', { name: '隧道', exact: true }).click();
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await page.locator('select[name=client_id]').selectOption(String(client.id));
  await page.locator('input[name=remark]').fill('browser-tunnel');
  await page.locator('input[name=port]').fill('0');
  await page.locator('textarea[name=target]').fill('127.0.0.1:80');
  saved = page.waitForResponse(response => response.url().endsWith('/index/add'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const tunnel = await (await saved).json();
  assert.equal(tunnel.status, 1, JSON.stringify(tunnel));
  await page.getByText('browser-tunnel', { exact: true }).waitFor();

  const host = 'console-fixture.example';
  await page.getByRole('button', { name: '域名代理', exact: true }).click();
  await page.getByRole('button', { name: '新增', exact: true }).click();
  await page.locator('select[name=client_id]').selectOption(String(client.id));
  await page.locator('input[name=host]').fill(host);
  await page.locator('textarea[name=target]').fill('127.0.0.1:80');
  await page.getByRole('button', { name: '展开高级设置' }).click();
  await page.getByLabel('匹配方式').selectOption('exact');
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
  assert.equal((await page.request.get(new URL(asset, panel).href)).status(), 404);
  assert.deepEqual(forbidden, []);
  await page.context().close();
  console.log('passed: classic landing, login, both Docker generators, modern asset denied');
}
