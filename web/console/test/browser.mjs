import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { verifyPasskeys } from './passkey.mjs';
import { verifyLegacy, verifyTunnelModes, verifyResources } from './resources.mjs';
import { verifyModernReview } from './review.mjs';
import { verifyLocalProxy } from './local-proxy.mjs';
import { verifyKeyboardFocus } from './focus.mjs';
import { verifyLanguage } from './language.mjs';
import { verifyFormDisclosure } from './disclosure.mjs';
import { verifyUIDetails } from './ui-details.mjs';

const binary = process.argv[2];
const suite = process.argv[3];
if (!binary) throw new Error('Usage: npm run test:browser -- /path/to/nps [--local-proxy | --disclosure | --ui-details]');

async function freePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

const fixture = await mkdtemp(join(tmpdir(), 'nps-console-'));
const webPort = await freePort();
let bridgePort = await freePort();
while (bridgePort === webPort) bridgePort = await freePort();
let registrationPort = await freePort();
while (registrationPort === webPort || registrationPort === bridgePort) registrationPort = await freePort();
const panel = 'http://localhost:' + webPort + '/manage';
const registration = 'http://localhost:' + registrationPort;
const config = join(fixture, 'conf', 'nps.conf');
const settings = (mode, password = 'console-fixture') => [
  'web_ip=127.0.0.1', 'web_port=' + webPort, 'web_base_url=/manage',
  'web_username=admin', 'web_password=' + password,
  'allow_user_login=true', 'allow_user_register=true', 'allow_user_vkey_login=true',
  'allow_local_proxy=true', 'allow_multi_ip=true', 'public_vkey=console-fixture-public', 'visitor_vkey=console-fixture-visitor',
  'open_captcha=false', 'allow_rate_limit=true', 'force_pow=true', 'pow_bits=4', 'bridge_ip=127.0.0.1', 'bridge_port=' + bridgePort,
  'system_info_display=true',
  'http_proxy_port=0', 'https_proxy_port=0', 'http_proxy_access_port=18080', 'login_ban_time=0', 'allow_time_limit=true',
  'ip_register_ip=127.0.0.1', 'ip_register_port=' + registrationPort,
  'web_ui=' + mode, '',
].join('\n');

async function start(mode) {
  await writeFile(config, settings(mode), { mode: 0o600 });
  const server = spawn(resolve(binary), ['-c', config, '-disable_remote_update'], { env: { ...process.env, GIN_MODE: 'test', TZ: 'Asia/Shanghai' }, stdio: ['ignore', 'ignore', 'inherit'] });
  const done = once(server, 'exit');
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) throw new Error('The fixture server stopped before serving HTTP');
      const response = await fetch(panel + '/api/v1/auth/bootstrap').catch(() => null);
      if (response?.ok) {
        await response.body.cancel();
        return async () => {
          server.kill('SIGTERM');
          await done;
        };
      }
      await delay(100);
    }
    throw new Error('The fixture server did not start');
  } catch (error) {
    server.kill('SIGTERM');
    await done;
    throw error;
  }
}

async function verifyConsoles(browser, switchMode) {
  const visitor = await browser.newPage();
  await visitor.goto(registration + '/');
  await visitor.locator('input[name=key]').waitFor();
  assert.equal((await visitor.request.get(registration + '/static/js/language.js')).status(), 404);
  await visitor.context().close();
  const resources = await verifyResources(browser, panel);
  await verifyLanguage(browser, panel);
  await verifyTunnelModes(browser, panel, resources.clientID);
  await verifyModernReview(browser, panel);
  await verifyKeyboardFocus(browser, panel);
  await verifyPasskeys(browser, panel, switchMode, async (request, password) => {
    await writeFile(config, settings('modern', password), { mode: 0o600 });
    const response = await request.post(panel + '/api/v1/global/reload');
    const result = await response.json();
    assert.equal(result.status, 1, JSON.stringify(result));
    assert(result.report.applied.includes('web_password'), JSON.stringify(result));
  });
  await switchMode('legacy');
  const response = await fetch(panel + '/', { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/manage/login/index');
  await verifyLegacy(browser, panel, resources);
  const standalone = await fetch(registration + '/');
  assert.match(await standalone.text(), /static\/js\/language\.js/);
}

let browser;
let stop;
try {
  await mkdir(join(fixture, 'conf'));
  await symlink(fileURLToPath(new URL('../../', import.meta.url)), join(fixture, 'web'), 'dir');
  stop = await start('modern');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  if (suite === '--ui-details') {
    await verifyUIDetails(browser, panel);
  } else if (suite === '--disclosure') {
    await verifyFormDisclosure(browser, panel);
  } else {
    await verifyLocalProxy(browser, panel);
    if (suite !== '--local-proxy') await verifyConsoles(browser, async mode => {
      await stop();
      stop = undefined;
      stop = await start(mode);
    });
  }
} finally {
  await browser?.close();
  await stop?.();
  await rm(fixture, { recursive: true, force: true });
}
