import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const focused = element => element.evaluate(node => node === document.activeElement);
const position = element => element.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  const body = node.closest('.drawer-body');
  return { x, y, width, height, scroll: body.scrollTop };
});
const inDrawerView = element => element.evaluate(node => {
  const { left, right, top, bottom } = node.getBoundingClientRect();
  const body = node.closest('.drawer-body');
  const viewport = body.getBoundingClientRect();
  return left >= viewport.left && right <= viewport.right && top >= viewport.top && bottom <= viewport.bottom &&
    body.scrollWidth === body.clientWidth && node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
});

export async function verifyFormDisclosure(browser, panel) {
  const page = await browser.newPage({ locale: 'zh-CN', hasTouch: true, viewport: { width: 1040, height: 840 } });
  page.setDefaultTimeout(10_000);
  page.on('dialog', dialog => dialog.accept());
  const navigation = page.getByRole('navigation');
  const drawer = page.getByRole('dialog');
  const tabs = drawer.getByRole('tablist');
  const groupPanels = drawer.locator('[data-editor-group]');
  const visiblePanels = groupPanels.filter({ visible: true });

  async function create(path, form) {
    const result = await (await page.request.post(panel + '/api/v1/' + path, { form })).json();
    assert.equal(result.status, 1, JSON.stringify(result));
    return result.id;
  }

  try {
    await page.goto(panel + '/');
    await page.locator('#auth-username').fill('admin');
    await page.locator('#auth-password').fill('console-fixture');
    await button(page, '登录').click();
    await button(page, '退出登录').waitFor();

    const client = await create('client/add', { remark: 'disclosure-client' });
    const tunnel = await create('index/add', { client_id: String(client), type: 'tcp', port: '0', target: '127.0.0.1:8080' });
    const host = await create('index/addhost', { client_id: String(client), host: 'disclosure.example', scheme: 'http', target: '127.0.0.1:8080' });

    for (const [pages, add, edit, expand, collapse, cancel, empty, showRow, hideRow] of [
      [['客户端', '隧道', '域名代理'], '新增', '编辑', '展开', '收起', '取消', '没有匹配的数据', '展开客户端信息', '收起客户端信息'],
      [['Clients', 'Tunnels', 'Host proxies'], 'Add', 'Edit', 'Expand', 'Collapse', 'Cancel', 'No matching data', 'Expand client information', 'Collapse client information'],
    ]) {
      for (const [index, id] of [client, tunnel, host].entries()) {
        await button(navigation, pages[index]).click();
        const row = index === 2 ? page.locator('.host-site-row').filter({ hasText: 'disclosure.example' }) : page.locator('#resource-' + id);
        await row.waitFor();
        const toolbar = page.locator('.resource-page > .toolbar');
        const search = toolbar.getByRole('textbox');
        const bounds = await toolbar.evaluate(element => Array.from(element.querySelectorAll(':scope > :is(.search, .single-picker, .toolbar-count)'), child => {
          const { left, right, top } = child.getBoundingClientRect();
          return { left, right, top };
        }));
        for (const [position, { left, right, top }] of bounds.entries()) {
          assert(right <= 1040 && right > left, `${pages[index]} control ${position}: ${left}–${right}`);
          if (position > 0) assert(left >= bounds[position - 1].right && Math.abs(top - bounds[0].top) <= 12);
        }

        if (index === 0) {
          const otherRow = page.locator('#resource--1');
          await button(row, showRow).press('Enter');
          assert.equal(await button(row, hideRow).getAttribute('aria-expanded'), 'true');
          assert.equal(await button(otherRow, showRow).getAttribute('aria-expanded'), 'false');
          await button(row, hideRow).press('Space');
          assert.equal(await button(row, showRow).getAttribute('aria-expanded'), 'false');
        }

        await search.fill('no-disclosure-result');
        await page.getByText(empty, { exact: true }).waitFor();
        assert.equal(await button(page, expand).count(), 0);
        assert.equal(await button(page, collapse).count(), 0);

        const addButton = button(page.locator('.page-actions'), add);
        const editRow = button(row, edit);
        for (const [trigger, width] of [[addButton, 1040], [editRow, 1040], [addButton, 375]]) {
          if (trigger === editRow) await search.fill('');
          await page.setViewportSize({ width, height: width === 375 ? 812 : 840 });
          await trigger.press('Enter');
          if (index === 2 && trigger === editRow) await button(drawer.locator('.site-panel-rule'), edit).click();
          await tabs.waitFor();
          await drawer.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
          const firstTab = tabs.getByRole('tab').first();
          const lastTab = tabs.getByRole('tab').last();
          const expandButton = button(drawer, expand);
          const collapseButton = button(drawer, collapse);
          const cancelButton = button(drawer, cancel);
          assert.equal(await expandButton.getAttribute('aria-expanded'), 'false');
          assert.equal(await visiblePanels.count(), 1);
          const field = drawer.locator(index === 2 ? 'input[name=host]' : 'input[name=remark]');
          await field.fill('disclosure-draft.example');
          await firstTab.press('End');
          assert(await focused(lastTab));
          assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
          assert.equal(await lastTab.getAttribute('aria-controls'), await visiblePanels.getAttribute('id'));
          assert(await expandButton.evaluate(node => node.parentElement.previousElementSibling.getBoundingClientRect().bottom <=
            node.getBoundingClientRect().top));
          await cancelButton.press('Shift+Tab');
          assert(await focused(expandButton));
          await page.waitForFunction(() => document.activeElement === document.elementFromPoint(
            document.activeElement.getBoundingClientRect().left + 4, document.activeElement.getBoundingClientRect().top + 4));
          assert(await inDrawerView(expandButton));
          const anchor = await position(expandButton);
          await page.keyboard.press('Enter');
          assert(await focused(collapseButton));
          assert.deepEqual(await position(collapseButton), anchor);
          assert.equal(await collapseButton.getAttribute('aria-expanded'), 'true');
          assert(await collapseButton.evaluate(node => node.getAttribute('aria-controls').split(' ').every(id => {
            const panel = document.getElementById(id);
            return !panel.hidden && panel.getBoundingClientRect().top >= node.getBoundingClientRect().bottom;
          })));
          assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
          assert.equal(await visiblePanels.first().getAttribute('id'), await lastTab.getAttribute('aria-controls'));
          assert.equal(await visiblePanels.count(), await groupPanels.count());
          assert.equal(await field.inputValue(), 'disclosure-draft.example');
          await page.keyboard.press('Space');
          assert(await focused(expandButton));
          assert(await inDrawerView(expandButton));
          assert.deepEqual(await position(expandButton), anchor);
          assert.equal(await expandButton.getAttribute('aria-expanded'), 'false');
          assert.equal(await visiblePanels.count(), 1);
          assert.equal(await lastTab.getAttribute('aria-controls'), await visiblePanels.getAttribute('id'));
          const clickAtAnchor = () => {
            const x = anchor.x + anchor.width / 2;
            const y = anchor.y + anchor.height / 2;
            return width === 375 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
          };
          await clickAtAnchor();
          await collapseButton.waitFor();
          assert.deepEqual(await position(collapseButton), anchor);
          await clickAtAnchor();
          await expandButton.waitFor();
          assert.deepEqual(await position(expandButton), anchor);
          assert.equal(await expandButton.getAttribute('aria-expanded'), 'false');
          assert.equal(await visiblePanels.count(), 1);
          assert.equal(await field.inputValue(), 'disclosure-draft.example');
          await firstTab.press('Enter');
          assert.equal(await firstTab.getAttribute('aria-selected'), 'true');
          assert.equal(await firstTab.getAttribute('aria-controls'), await visiblePanels.getAttribute('id'));
          assert.equal(await field.inputValue(), 'disclosure-draft.example');
          await expandButton.click();
          await lastTab.click();
          assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
          assert.equal(await visiblePanels.first().getAttribute('id'), await lastTab.getAttribute('aria-controls'));
          await collapseButton.click();
          assert.equal(await lastTab.getAttribute('aria-controls'), await visiblePanels.getAttribute('id'));
          await page.keyboard.press('Escape');
          if (index === 2 && trigger === editRow) {
            await drawer.locator('.site-panel').waitFor();
            await page.keyboard.press('Escape');
          }
          await drawer.waitFor({ state: 'detached' });
          assert(await focused(trigger));
        }
        await page.setViewportSize({ width: 1040, height: 840 });
      }
      await button(navigation, pages[1]).click();
      await button(page.locator('.page-actions'), add).click();
      const managed = add === '新增';
      await drawer.locator('input[type=radio][value=clientlink]').check();
      await drawer.getByText(managed ? '客户端 A（监听端）' : 'Client A (listener)', { exact: true }).waitFor();
      await drawer.getByText(managed ? '客户端 B（目标端）' : 'Client B (destination)', { exact: true }).waitFor();
      await button(drawer, expand).click();
      assert.equal(await drawer.locator('input[name="upload_limit"], input[name="download_limit"], input[name="link_rate_limit"]').count(), 0);
      await button(drawer, collapse).click();
      await button(drawer, cancel).click();
      await drawer.waitFor({ state: 'detached' });
      if (add === '新增') await button(page, '切换语言').click();
    }
    console.log('passed: bilingual client, tunnel and host disclosure, client link controls, draft values, focus and responsive layout');
  } finally {
    await page.context().close();
  }
}
