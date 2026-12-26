import { expect, test } from 'playwright/test';

const qwen = 'local_qwen:qwen3.5-9b-q5km';
const direct = 'deepseek-v4-flash';
function status(models: string[] = []) {
  return { pi: { installed: true, checking: false, configured: models.length > 0, available: models.length > 0, models } };
}

test('unavailable selected model preserves input and makes no project or research writes', async ({ page }, testInfo) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(projects|chat)/.test(request.url())) writes.push(request.url());
  });
  await page.route('**/api/projects', route => route.fulfill({ json: { success: true, data: [] } }));
  // An alternative working model must not enable the default Qwen.
  await page.route('**/api/settings/cli-status', route => route.fulfill({ json: status([direct]) }));
  await page.goto('/');
  await page.getByLabel('量化分析需求').fill('分析贵州茅台的历史趋势');
  await expect(page.getByRole('status').filter({ hasText: '所选模型尚未通过访问检查' })).toBeVisible();
  await page.getByLabel('提交任务').click();
  await expect(page.getByLabel('提交任务')).toBeEnabled();
  await expect(page.getByLabel('量化分析需求')).toHaveValue('分析贵州茅台的历史趋势');
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
  const notice = page.getByRole('status').filter({ hasText: '所选模型尚未通过访问检查' });
  await expect(notice).toBeFocused();
  const bounds = await notice.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(64);
  expect(bounds!.y + bounds!.height).toBeLessThan(page.viewportSize()!.height - 64);
  await page.screenshot({ path: testInfo.outputPath('model-readiness.png') });
  await page.getByLabel('选择分析模型').click();
  await page.getByRole('option', { name: 'DeepSeek V4 Flash (Official Direct)', exact: true }).click();
  await expect(page.getByRole('button', { name: '重新检查模型' })).toHaveCount(0);
  await expect(page.getByLabel('量化分析需求')).toHaveValue('分析贵州茅台的历史趋势');
});

test('status failure clears prior availability and retry recovers without losing the question', async ({ page }) => {
  let healthy = true;
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(projects|chat)/.test(request.url())) writes.push(request.url());
  });
  await page.route('**/api/projects', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route('**/api/settings/cli-status', route => healthy
    ? route.fulfill({ json: status([qwen]) })
    : route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: '重新检查模型' })).toHaveCount(0);
  await page.getByLabel('量化分析需求').fill('比较两只 ETF 的波动');
  healthy = false;
  await page.getByLabel('提交任务').click();
  await expect(page.getByRole('status').filter({ hasText: '模型状态尚未确认' })).toBeVisible();
  expect(writes).toEqual([]);
  healthy = true;
  await page.getByRole('button', { name: '重新检查模型' }).click();
  await expect(page.getByRole('button', { name: '重新检查模型' })).toHaveCount(0);
  await expect(page.getByLabel('量化分析需求')).toHaveValue('比较两只 ETF 的波动');
});

test('workspace keeps the title, controls and long project names within narrow and wide viewports', async ({ page }) => {
  const title = '比较沪深 300 和中证 500 的波动率与最大回撤'.repeat(4);
  await page.route('**/api/projects', route => route.fulfill({
    json: { success: true, data: [{ id: 'layout-example', status: 'draft', name: title }] },
  }));
  await page.route('**/api/settings/cli-status', route => route.fulfill({ json: status([qwen]) }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const question = page.getByLabel('量化分析需求');
  await question.fill('比较两只 ETF 的波动');
  for (const width of [320, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const brand = await page.getByText('QuantPilot', { exact: true }).boundingBox();
    const navigation = await page.getByRole('button', { name: /打开 QuantPilot 产品导航/ }).boundingBox();
    expect(brand!.x + brand!.width).toBeLessThanOrEqual(navigation!.x);
    const form = await question.boundingBox();
    expect(form!.x).toBeGreaterThanOrEqual(16);
    expect(Math.abs(form!.x * 2 + form!.width - width)).toBeLessThan(3);
    await expect(page.getByLabel('提交任务')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await expect(question).toHaveValue('比较两只 ETF 的波动');
});
