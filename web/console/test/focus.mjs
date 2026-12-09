import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const navButton = (page, name) => button(page.getByRole('navigation'), name);
const focused = locator => locator.evaluate(element => element === document.activeElement && !element.closest('[inert]'));

async function login(browser, panel, options, password) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(10_000);
  await page.goto(panel + '/');
  await page.locator('#auth-username').fill('admin');
  await page.locator('#auth-password').fill(password);
  await page.locator('button[type=submit]').press('Enter');
  await button(page, '退出登录').waitFor();
  return page;
}

async function verifyImportFocus(browser, panel, password) {
  const page = await login(browser, panel, { viewport: { width: 1440, height: 950 } }, password);
  try {
    await navButton(page, '全局设置').click();
    const picker = page.getByLabel('配置文件', { exact: true });
    const submit = button(page, '导入配置');
    const exportLink = page.getByRole('link', { name: '导出配置', exact: true });
    const dialog = page.getByRole('alertdialog');
    const feedback = page.locator('.transfer-feedback');
    const endpoint = panel + '/api/v1/global/import';
    const response = await page.request.get(panel + '/api/v1/global/export');
    assert.equal(response.status(), 200);
    const { version } = await response.json();
    let importRequests = 0;
    page.on('request', request => { if (request.url() === endpoint) importRequests++; });
    const choose = data => picker.setInputFiles({ name: 'keyboard-focus.json', mimeType: 'application/json', buffer: Buffer.from(data) });

    async function confirmImport() {
      assert(await focused(button(dialog, '取消')));
      await page.keyboard.press('Tab');
      assert(await focused(button(dialog, '确认')));
      const pending = page.waitForResponse(reply => reply.url() === endpoint);
      await page.keyboard.press('Enter');
      const result = await (await pending).json();
      await dialog.waitFor({ state: 'detached' });
      return result;
    }

    for (const viewport of [{ width: 1440, height: 950 }, { width: 375, height: 812 }]) {
      await page.setViewportSize(viewport);
      const key = `focus-test-${viewport.width}-${Date.now()}`;
      await choose(JSON.stringify({ version, clients: [{ Id: 1, Remark: key, VerifyKey: key }], tunnels: [], hosts: [] }));
      await submit.scrollIntoViewIfNeeded();
      await submit.focus();
      const before = await page.evaluate(() => scrollY);
      assert(before > 0, `${viewport.width}px: test should start below the page header`);
      await page.keyboard.press('Enter');
      await dialog.waitFor();
      const result = await confirmImport();
      assert.equal(result.status, 1, JSON.stringify(result));
      assert.match(await feedback.textContent(), /imported 1 clients/);
      assert.equal(await picker.evaluate(element => element.files.length), 0);
      assert.equal(await picker.isEnabled(), true);
      assert(await focused(picker), `${viewport.width}px: focus should return to the native file input`);
      assert(await page.evaluate(() => scrollY) > 0, `${viewport.width}px: focus return should keep the import area in view`);
      await page.keyboard.press('Tab');
      assert(await focused(exportLink), `${viewport.width}px: Tab should move to export`);
      assert(await page.evaluate(() => scrollY) > 0, `${viewport.width}px: Tab should stay in the import area`);
    }

    await choose('invalid fixture JSON');
    await submit.press('Enter');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(importRequests, 2);
    assert(await focused(submit));
    assert.equal(await picker.evaluate(element => element.files[0]?.name), 'keyboard-focus.json');

    await page.keyboard.press('Enter');
    await dialog.waitFor();
    assert.equal((await confirmImport()).status, 0);
    assert(await feedback.evaluate(element => element.classList.contains('error')));
    assert.equal(await picker.evaluate(element => element.files[0]?.name), 'keyboard-focus.json');
    assert(await focused(submit));
    await page.keyboard.press('Tab');
    assert(await focused(exportLink));

    await page.setViewportSize({ width: 1440, height: 950 });
    await navButton(page, '客户端').click();
    const row = page.getByRole('row').filter({ hasText: 'focus-test-375-' }).first();
    const details = button(row, '查看详情');
    await details.press('Enter');
    const drawer = page.getByRole('dialog');
    await drawer.waitFor();
    const reset = button(drawer, '重置流量');
    await reset.press('Enter');
    await dialog.waitFor();
    assert(await page.locator('.drawer-backdrop').evaluate(element => element.inert));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert(await focused(reset));
    await page.keyboard.press('Tab');
    assert(await focused(button(drawer, '清除流量上限')));
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    assert(await focused(details));
  } finally {
    await page.context().close();
  }
}

async function verifyMobileMenuFocus(browser, panel, password, reducedMotion) {
  const page = await login(browser, panel, { viewport: { width: 375, height: 812 }, reducedMotion }, password);
  try {
    const menu = button(page, '打开菜单');
    const overview = navButton(page, '运行概览');
    const clients = navButton(page, '客户端');
    const tunnels = navButton(page, '隧道');
    const main = page.locator('main');

    async function open(active, next) {
      await menu.press('Enter');
      await active.waitFor();
      await page.waitForFunction(() => document.activeElement.matches('.nav-item.active'));
      assert.equal(await menu.getAttribute('aria-expanded'), 'true');
      assert(await main.evaluate(element => element.inert));
      assert(await focused(active));
      await page.keyboard.press('Tab');
      assert(await focused(next));
    }

    async function closed() {
      await page.waitForFunction(() => document.activeElement.matches('.mobile-menu'));
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      assert.equal(await main.evaluate(element => element.inert), false);
      assert(await focused(menu));
      await page.keyboard.press('Tab');
      assert(await focused(button(page, '帮助')));
    }

    await open(overview, clients);
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: '客户端', exact: true }).waitFor();
    await closed();
    await open(clients, tunnels);
    await page.keyboard.press('Escape');
    await closed();
  } finally {
    await page.context().close();
  }
}

export async function verifyKeyboardFocus(browser, panel, password = 'console-fixture') {
  await verifyImportFocus(browser, panel, password);
  for (const motion of ['no-preference', 'reduce']) await verifyMobileMenuFocus(browser, panel, password, motion);
  console.log('passed: desktop and narrow import focus and scroll; retry, cancellation and nested dialogs; mobile navigation focus with normal and reduced motion');
}
