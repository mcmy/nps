import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { choose } from './pickers.mjs';

export async function verifyUIDetails(browser, panel) {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 1440, height: 960 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.setDefaultTimeout(10_000);
  const shots = process.env.NPS_UI_SCREENSHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  try {
    await page.route('**/auth/page/index/index?*', async route => {
      const response = await route.fetch();
      const body = await response.json();
      const runtime = body.data.data;
      for (const key of Object.keys(runtime)) if (/^sys\d+$/.test(key)) delete runtime[key];
      runtime.sys0 = { time: '08:00', cpu: 11 };
      runtime.sys1 = { time: '08:01', cpu: 23 };
      await route.fulfill({ response, json: body });
    });
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill('admin');
    await page.locator('#auth-password').fill('console-fixture');
    await button(page, '登录').click();
    await button(page, '退出登录').waitFor();
    const create = async (path, form) => {
      const result = await (await page.request.post(panel + '/api/v1/' + path, { form })).json();
      assert.equal(result.status, 1, JSON.stringify(result));
      return result.id;
    };
    const client = await create('client/add', { remark: 'UI detail regression' });
    const longPath = '/api/organization/departments/reports/';
    await create('index/addhost', { client_id: String(client), host: 'longer-test-host-for-the-console.example.com', scheme: 'http', target: 'long-backend-name.example.com:8080', location: longPath });
    await page.route('**/api/v1/client/list?*', async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (const row of body.rows) if (row.Id === client) row.IsConnect = true;
      await route.fulfill({ response, json: body });
    });
    let pingRTT = 20;
    let finishPing;
    await page.route('**/api/v1/client/pingclient', async route => {
      await new Promise(resolve => { finishPing = resolve; });
      await route.fulfill({ json: { code: 1, rtt: pingRTT } });
    });
    await create('index/add', { client_id: String(client), type: 'tcp', port: '0', target: '127.0.0.1:8080' });
    const nav = page.getByRole('navigation');
    for (const [language, clients, tunnels, hosts, theme, toggle, launch, program, run, latest] of [
      ['zh', '客户端', '隧道', '域名代理', '切换主题', '切换语言', '连接命令', '程序路径', '运行方式', '最新采样'],
      ['en', 'Clients', 'Tunnels', 'Host proxies', 'Toggle theme', 'Toggle language', 'Connection commands', 'Executable path', 'Run as', 'Latest sample'],
    ]) {
      for (const mode of ['light', 'dark']) {
        for (const width of [1440, 375]) {
          await page.setViewportSize({ width, height: 960 });
          for (const name of [clients, tunnels, hosts]) {
            // Navigation remains available through the mobile menu.
            if (!await nav.isVisible()) await page.locator('.mobile-menu').click();
            await button(nav, name).click();
            const row = page.locator(name === hosts ? '.host-site-row' : '.resource-table tbody tr[id^="resource-"]').first();
            await row.waitFor();
            if (width === 1440) {
              await row.locator('td').nth(1).hover();
              const colors = await row.locator('td').evaluateAll(cells => cells.map(cell => getComputedStyle(cell).backgroundColor));
              assert(colors[0] !== 'rgba(0, 0, 0, 0)' && colors.every(color => color === colors[0]), JSON.stringify(colors));
            }
            if (name === hosts) {
              assert(await page.locator('.resource-table').evaluate(table => table.scrollWidth <= table.clientWidth));
              assert.equal(await row.getByText(longPath, { exact: true }).count(), 0);
              const before = await row.boundingBox();
              const arrow = row.locator('.site-expand');
              const paths = page.locator('[id=' + JSON.stringify(await arrow.getAttribute('aria-controls')) + ']');
              const tapOrClick = target => width === 375 ? target.tap() : target.click();
              const rowStyle = () => row.evaluate(node => {
                const style = getComputedStyle(node);
                return [node.getBoundingClientRect().height, style.outlineStyle, style.borderTopWidth, style.borderBottomWidth];
              });
              const originalStyle = await rowStyle();
              for (const target of [row.locator('.host-target'), row.locator('[data-field=target]')]) {
                await tapOrClick(target);
                assert.equal(await row.evaluate(node => node.matches(':focus')), false);
                assert.deepEqual(await rowStyle(), originalStyle);
              }
              assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
              await row.locator('.select-cell input').focus();
              await page.keyboard.press('Tab');
              assert(await arrow.evaluate(node => node === document.activeElement && node.matches(':focus-visible')));
              await arrow.press('Enter');
              await paths.getByText(longPath, { exact: true }).waitFor();
              assert.equal(await arrow.getAttribute('aria-expanded'), 'true');
              assert.deepEqual(await row.boundingBox(), before);
              await arrow.press('Space');
              await paths.waitFor({ state: 'hidden' });
              const more = button(row, language === 'zh' ? '更多操作' : 'More actions');
              await tapOrClick(more);
              const actions = page.getByRole('dialog', { name: language === 'zh' ? '更多操作' : 'More actions' });
              await actions.waitFor();
              assert.equal(await button(actions, language === 'zh' ? '编辑' : 'Edit').count(), 0);
              assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
              await page.keyboard.press('Escape');
              await actions.waitFor({ state: 'detached' });
              const edit = button(row, language === 'zh' ? '编辑' : 'Edit');
              await edit.press('Enter');
              const site = page.getByRole('dialog', { name: language === 'zh' ? '站点配置' : 'Site configuration' });
              await site.getByText(longPath, { exact: true }).waitFor();
              await page.keyboard.press('Escape');
              await site.waitFor({ state: 'detached' });
              assert.deepEqual(await row.boundingBox(), before);
              assert.deepEqual(await rowStyle(), originalStyle);
              assert(await edit.evaluate(node => document.activeElement === node));
              if (shots) await page.screenshot({ path: `${shots}/hosts-${language}-${mode}-${width}.png` });
            }
            if (name === clients && mode === 'light') {
              const tested = page.locator('#resource-' + client);
              const latency = tested.locator('.client-latency');
              await latency.waitFor();
              const height = () => tested.evaluate(row => row.getBoundingClientRect().height);
              const before = await height();
              assert.equal(before, 51);
              for (const rtt of [20, -1, 0]) {
                pingRTT = rtt;
                const request = page.waitForRequest('**/api/v1/client/pingclient');
                await latency.press('Enter');
                await request;
                assert.equal(await latency.getAttribute('aria-busy'), 'true');
                assert.equal(await height(), before);
                finishPing();
                const result = rtt < 0 ? language === 'zh' ? '失败' : 'Failed' : `${rtt}ms`;
                await latency.getByText(result, { exact: true }).waitFor();
                assert.equal(await height(), before);
              }
              console.log(`passed: ${language} ${width}px client row stays ${before}px through pending, success and failure`);
            }
          }
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (!await nav.isVisible()) await page.locator('.mobile-menu').click();
          await button(nav, clients).click();
          await button(page.locator('#resource-' + client), launch).click();
          const drawer = page.getByRole('dialog');
          await drawer.locator('[data-output=one]').waitFor();
          assert.match(await drawer.locator('[data-output=one]').innerText(), /^npc(?:\.exe)? /);
          const copyOutput = button(drawer, language === 'zh' ? '复制生成结果' : 'Copy generated output');
          assert.match(await copyOutput.getAttribute('class'), /\bcopy-btn\b/);
          await copyOutput.click();
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await drawer.locator('[data-output=one]').innerText());
          await button(drawer, run).click();
          const selected = page.getByRole('option', { selected: true });
          assert.equal(await selected.getAttribute('data-value'), 'temp');
          assert.notEqual(await selected.evaluate(node => getComputedStyle(node).boxShadow), 'none');
          await choose(button(drawer, run), 'service');
          assert.match(await drawer.locator('[data-output=one]').innerText(), /^npc(?:\.exe)? install /);
          await button(drawer, run).click();
          assert.equal(await selected.getAttribute('data-value'), 'service');
          assert.notEqual(await selected.evaluate(node => getComputedStyle(node).boxShadow), 'none');
          if (shots) await page.screenshot({ path: `${shots}/launch-${language}-${mode}-${width}.png` });
          await page.keyboard.press('Escape');
          await choose(button(drawer, run), 'temp');
          await choose(button(drawer, program), 'plain');
          await page.keyboard.press('Escape');
          await drawer.waitFor({ state: 'detached' });
          await page.goto(panel + '/#/');
          const slider = page.locator('.trend-samples').getByRole('slider');
          await slider.waitFor();
          const latestButton = button(page, latest);
          assert.equal(await latestButton.getAttribute('aria-pressed'), 'true');
          await slider.press('Home');
          assert.equal(await latestButton.getAttribute('aria-pressed'), 'false');
          await latestButton.press('Enter');
          assert.equal(await latestButton.getAttribute('aria-pressed'), 'true');
          if (shots) await page.locator('.trend-samples').screenshot({ path: `${shots}/samples-${language}-${mode}-${width}.png` });
        }
        await button(page, theme).click();
      }
      if (language === 'zh') await button(page, toggle).click();
    }
    const install = button(nav, 'Installation commands');
    await page.setViewportSize({ width: 1600, height: 960 });
    await page.goto(panel + '/#/security');
    const security = button(nav, 'Security keys');
    await page.locator('.security-page').waitFor();
    const securityBounds = await page.locator('.security-page').boundingBox();
    await install.click();
    await page.waitForURL('**/#/install');
    assert.equal(await install.getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('nav [aria-current=page]').count(), 1);
    const installBounds = await page.locator('.content .page-enter').boundingBox();
    assert.equal(securityBounds.x, installBounds.x);
    assert.equal(securityBounds.width, installBounds.width);
    await page.goBack();
    await page.waitForURL('**/#/security');
    await page.locator('.security-page').waitFor();
    assert.equal(await security.getAttribute('aria-current'), 'page');
    await page.goForward();
    await page.reload();
    await install.waitFor();
    assert.equal(await install.getAttribute('aria-current'), 'page');
    console.log('passed: bilingual light/dark desktop/mobile row hover, host actions, anchored disclosure, npc defaults and selected command types');
  } finally {
    await page.context().close();
  }
}
