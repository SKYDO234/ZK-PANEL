import { test, expect } from '@playwright/test';

test('all principal pages render without runtime exceptions', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  for (const route of [
    '/',
    '/servers',
    '/servers/new',
    '/ziyn',
    '/autopilot',
    '/billing',
    '/nodes',
    '/discord',
    '/activity',
    '/admin',
    '/settings',
    '/servers/survival-smp',
    '/servers/survival-smp/files',
    '/servers/survival-smp/backups',
  ]) {
    await page.goto(route);
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('.error-state')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('mobile navigation fits the viewport and opens accessibly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back, Alex' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.locator('.sidebar.open')).toBeVisible();
  await page.locator('.sidebar.open').getByRole('link', { name: 'ZIYN library' }).click();
  await expect(page.getByRole('heading', { name: 'The ZIYN library' })).toBeVisible();
});

test('wallet, deployment, console, files, backup/restore and deletion work together', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/billing');
  await page.getByRole('button', { name: 'Add funds', exact: true }).click();
  await page.getByRole('button', { name: '₹100', exact: true }).click();
  await page.getByRole('button', { name: 'Add demo funds' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/servers/new');
  await page
    .locator('.ziyn-choice')
    .filter({
      has: page.getByRole('heading', { name: 'Paper POPULAR', exact: true }),
    })
    .click();
  await page.getByLabel('Deployment name').fill('UI test world');
  await page.getByLabel('Accept the Minecraft EULA').selectOption('TRUE');
  await page.getByRole('button', { name: 'Review deployment' }).click();
  await page.getByRole('button', { name: 'Launch deployment' }).click();
  await page.waitForURL(/\/servers\/zk-/);
  const base = new URL(page.url()).pathname;
  await expect(page.locator('.server-detail-title')).toContainText('Running', {
    timeout: 20000,
  });
  await page.getByLabel('Console command').fill('list');
  await page.getByLabel('Console command').press('Enter');
  await expect(page.getByRole('log')).toContainText('0 of a max');
  await page.goto(base + '/files');
  await page.getByRole('button', { name: 'New file', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('ui-test.txt');
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'ui-test.txt', exact: true }).click();
  await page.getByLabel('File content').fill('Saved by the browser test');
  await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto(base + '/settings');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
  await page.goto(base + '/backups');
  await page.getByRole('button', { name: 'Create backup', exact: true }).click();
  await page.getByLabel('Backup name').fill('UI snapshot');
  await page.getByRole('dialog').getByRole('button', { name: 'Create backup' }).click();
  await expect(page.locator('.backup-list')).toContainText('UI snapshot');
  await page.getByRole('button', { name: 'Restore UI snapshot' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore backup' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto(base + '/settings');
  await page.getByRole('button', { name: 'Delete deployment', exact: true }).click();
  await page.getByPlaceholder('Type the deployment name').fill('UI test world');
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await page.waitForURL('**/servers');
  await expect(page.locator('main')).not.toContainText('UI test world');
});

test('signed-out real mode shows the login form instead of a boot error', async ({ page }) => {
  await page.route('**/api/config', (route) =>
    route.fulfill({ json: { mode: 'docker', autoDemo: false, devBootstrap: false, registration: false } }),
  );
  await page.route('**/api/bootstrap', (route) =>
    route.fulfill({ status: 401, json: { error: 'Please sign in to continue.' } }),
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Good to have you back.' })).toBeVisible();
  await expect(page.getByLabel('Username or email')).toBeVisible();
  await expect(page.locator('.error-state')).toHaveCount(0);
});

test('Minecraft properties edit preserves unrelated settings and protects concurrent changes', async ({
  page,
}) => {
  await page.goto('/servers');
  // Wait for the demo session before requesting its bootstrap data.
  await expect(page.getByRole('heading', { name: 'Deployments' })).toBeVisible();
  const bootstrap = await page.request.get('/api/bootstrap');
  const data = await bootstrap.json();
  const mc = data.servers.find(
    (s: { kind: string; software: string }) =>
      s.kind === 'minecraft' && !/bedrock|velocity/i.test(s.software),
  );
  expect(mc).toBeTruthy();
  let content = '# custom comment\npvp=true\ncustom-setting=keep\n';
  let status = 'offline';
  await page.route('**/api/bootstrap', async (route) => {
    const snapshot = structuredClone(data);
    snapshot.servers.find((s: { id: string }) => s.id === mc.id).status = status;
    await route.fulfill({ json: snapshot });
  });
  await page.route(`**/api/servers/${mc.id}/files/read?*`, (route) => route.fulfill({ json: { content } }));
  await page.route(`**/api/servers/${mc.id}/files/write`, async (route) => {
    content = route.request().postDataJSON().content;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(`/servers/${mc.id}/properties`);
  await expect(page.getByText('Minecraft properties', { exact: true })).toBeVisible();
  await page.getByLabel(/Player versus player/).selectOption('false');
  await page.getByRole('button', { name: 'Save properties' }).click();
  await expect(page.getByRole('status')).toContainText('Saved to server.properties');
  expect(content).toContain('pvp=false');
  expect(content).toContain('custom-setting=keep');
  await page.getByLabel(/Player versus player/).selectOption('true');
  content += 'external-change=true\n';
  await page.getByRole('button', { name: 'Save properties' }).click();
  await expect(page.getByRole('alert')).toContainText('changed since you opened it');
  expect(content).toContain('pvp=false');
  status = 'running';
  await page.reload();
  await page.getByLabel(/Player versus player/).selectOption('true');
  await expect(page.getByRole('button', { name: 'Save properties' })).toBeDisabled();
});

test("Minecraft version field offers provider versions and preserves manual input", async ({ page }) => {
  await page.route("**/api/minecraft/versions/paper", route => route.fulfill({ json: { versions: ["1.21.11", "1.21.10"] } }));
  await page.goto("/servers/new");
  await page.locator(".ziyn-choice").filter({ has: page.getByRole("heading", { name: "Paper POPULAR", exact: true }) }).click();
  await expect(page.getByText("2 versions from the paper provider.", { exact: false })).toBeVisible();
  const version = page.getByRole("combobox", { name: "Minecraft version" });
  await version.fill("1.21.11");
  await expect(version).toHaveValue("1.21.11");
  await expect(page.getByText("itzg/minecraft-server:java21", { exact: true })).toBeVisible();
  await version.fill("1.16.5");
  await expect(page.getByText("itzg/minecraft-server:java8", { exact: true })).toBeVisible();
  await expect(page.locator('datalist option[value="1.21.11"]')).toHaveCount(1);
});

test('administrators can update panel settings', async ({ page }) => {
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('Access & deployment limits')).toBeVisible();
  const limit = page.getByLabel('Deployment limit per user');
  const original = await limit.inputValue();
  await limit.fill('23');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Panel settings saved.')).toBeVisible();
  await expect(limit).toHaveValue('23');
  await limit.fill(original);
  await page.getByRole('button', { name: 'Save settings' }).click();
});

test('Playit controls display the local tunnel instructions and claim link', async ({ page }) => {
  await page.goto('/servers');
  await expect(page.getByRole('heading', { name: 'Deployments' })).toBeVisible();
  const data = await (await page.request.get('/api/bootstrap')).json();
  const mc = data.servers.find((s: { kind: string }) => s.kind === 'minecraft');
  expect(mc).toBeTruthy();
  data.mode = 'docker';
  await page.route('**/api/bootstrap', route => route.fulfill({ json: data }));
  let running = false;
  await page.route(`**/api/servers/${mc.id}/playit`, route => route.fulfill({ json: { running, configured: true, localPort: mc.port, protocol: 'tcp', claimUrl: running ? 'https://playit.gg/claim/Test123' : null, events: running ? ['Claim link available. Open it to connect this agent to Playit.'] : [] } }));
  await page.route(`**/api/servers/${mc.id}/playit/start`, route => { running = true; return route.fulfill({ json: { running, configured: true, localPort: mc.port, protocol: 'tcp', claimUrl: 'https://playit.gg/claim/Test123', events: ['Claim link available. Open it to connect this agent to Playit.'] } }); });
  await page.goto(`/servers/${mc.id}/network`);
  await expect(page.getByText('Playit tunnel', { exact: true })).toBeVisible();
  await expect(page.locator(".playit-panel").getByText(`127.0.0.1:${mc.port}`)).toBeVisible();
  await page.getByRole('button', { name: 'Start agent' }).click();
  await expect(page.getByRole('link', { name: 'Claim this agent' })).toHaveAttribute('href', 'https://playit.gg/claim/Test123');
  await expect(page.getByRole('log', { name: 'Playit setup progress' })).toContainText('Claim link available');
});


test('clearing the console view keeps old logs hidden while new output arrives', async ({ page }) => {
  await page.goto('/servers/survival-smp');
  const log = page.getByRole('log');
  await expect(log.locator('.console-line').first()).toBeVisible();
  await page.getByRole('button', { name: 'Clear console view' }).click();
  await expect(log.locator('.console-line')).toHaveCount(0);
  await page.getByLabel('Console command').fill('list');
  await page.getByLabel('Console command').press('Enter');
  await expect(log).toContainText('0 of a max');
  await expect(log).not.toContainText('Environment validated');
});

test('console renders clean Minecraft output from persisted Docker logs', async ({ page }) => {
  const message = '2026-11-09T10:35:49.473123456Z \x1b[0m>\x1b[33;1m[10:35:49 WARN]: Server warning\x1b[0m\r';
  const lines = [{ id: 'ansi-log', time: '2026-11-09T10:35:49Z', level: 'warn', message }];
  await page.route('**/api/servers/survival-smp/console', route => route.fulfill({ json: lines }));
  await page.route('**/api/servers/survival-smp/events', route => route.fulfill({ headers: { 'Content-Type': 'text/event-stream' }, body: `data: ${JSON.stringify({ lines })}\n\n` }));
  await page.goto('/servers/survival-smp');
  const output = page.getByRole('log');
  await expect(output).toContainText('>[10:35:49 WARN]: Server warning');
  await expect(output).not.toContainText('2026-11-09T10:35:49');
  await expect(output).not.toContainText('[33;1m');
});

test('administrator can generate manual subdomain DNS instructions', async ({ page }) => {
  await page.goto('/servers/survival-smp/network');
  await page.getByLabel('Subdomain').fill('play.example.com');
  await page.getByLabel('Public node IP').fill('203.0.113.10');
  await page.getByRole('button', { name: 'Show manual record' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'play.example.com' })).toContainText('203.0.113.10');
});

test('console shows command errors and retains input for review', async ({ page }) => {
  await page.route('**/api/servers/survival-smp/command', route => route.fulfill({ status: 502, json: { error: 'Docker reported a console attach error. Check the console before retrying.' } }));
  await page.goto('/servers/survival-smp');
  const command = page.getByLabel('Console command');
  await command.fill('list');
  await command.press('Enter');
  await expect(page.getByText('Docker reported a console attach error. Check the console before retrying.')).toBeVisible();
  await expect(command).toHaveValue('list');
});

test('Ubuntu deployment explains that it is an unprivileged container, not a VPS', async ({ page }) => {
  await page.goto('/servers/new?ziyn=ubuntu');
  await expect(page.getByText('Ubuntu runs as an unprivileged Docker container, not a VPS or virtual machine.')).toBeVisible();
});
