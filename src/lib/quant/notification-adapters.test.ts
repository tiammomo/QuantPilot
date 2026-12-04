import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deliverResearchReportNotification,
  isAllowedWebhookEnvName,
  validateWebhookUrl,
  type ResearchNotificationChannelInput,
  type ResearchNotificationReportInput,
} from './notification-adapters';

const sampleReport: ResearchNotificationReportInput = {
  id: 'report-1',
  title: '每日量化研报',
  summary: '摘要内容',
  score: 85,
  recommendation: '持有观察',
  riskLevel: 'medium',
  contentMarkdown: '# 每日量化研报\n内容',
};

function makeChannel(
  overrides: Partial<ResearchNotificationChannelInput> = {},
): ResearchNotificationChannelInput {
  return {
    id: 'channel-1',
    name: 'Test Channel',
    channelType: 'wxwork',
    target: 'research',
    config: {},
    isDryRun: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.QUANTPILOT_CUSTOM_ALERT_WEBHOOK;
  delete process.env.QUANTPILOT_WXWORK_RESEARCH_WEBHOOK;
});

describe('notification-adapters security hardening', () => {
  it('restricts webhookEnv to allowed QUANTPILOT webhook variable names', () => {
    expect(isAllowedWebhookEnvName('QUANTPILOT_WXWORK_RESEARCH_WEBHOOK')).toBe(true);
    expect(isAllowedWebhookEnvName('QUANTPILOT_CUSTOM_ALERT_WEBHOOK')).toBe(true);
    expect(isAllowedWebhookEnvName('DATABASE_URL')).toBe(false);
    expect(isAllowedWebhookEnvName('DEEPSEEK_API_KEY')).toBe(false);
    expect(isAllowedWebhookEnvName('PATH')).toBe(false);
    expect(isAllowedWebhookEnvName('QUANTPILOT_SECRET_KEY')).toBe(false);
  });

  it('blocks env-oracle probing in both dry-run and real delivery modes', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const dryRunResult = await deliverResearchReportNotification({
      channel: makeChannel({
        isDryRun: true,
        config: { webhookEnv: 'PATH' },
      }),
      report: sampleReport,
    });
    expect(dryRunResult.status).toBe('failed');
    expect(dryRunResult.payload).toMatchObject({
      webhookSource: 'rejected_env',
      webhookConfigured: false,
    });

    const realResult = await deliverResearchReportNotification({
      channel: makeChannel({
        isDryRun: false,
        config: { webhook_env: 'DATABASE_URL' },
      }),
      report: sampleReport,
    });
    expect(realResult.status).toBe('failed');
    expect(realResult.error).toBe('Unsupported webhookEnv configuration');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces https and channel-specific host allowlists', () => {
    expect(validateWebhookUrl('wxwork', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('feishu', 'https://open.feishu.cn/open-apis/bot/v2/hook/1')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('feishu', 'https://open.larksuite.com/open-apis/bot/v2/hook/1')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('dingtalk', 'https://oapi.dingtalk.com/robot/send?access_token=1')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('discord', 'https://discord.com/api/webhooks/1/abc')).toMatchObject({ ok: true });
    expect(validateWebhookUrl('discord', 'https://discordapp.com/api/webhooks/1/abc')).toMatchObject({ ok: true });

    expect(validateWebhookUrl('wxwork', 'http://qyapi.weixin.qq.com/cgi-bin/webhook/send')).toMatchObject({ ok: false });
    expect(validateWebhookUrl('wxwork', 'https://evil.example.com/hook')).toMatchObject({ ok: false });
    expect(validateWebhookUrl('wxwork', 'https://qyapi.weixin.qq.com:8443/hook')).toMatchObject({ ok: false });
    expect(validateWebhookUrl('feishu', 'https://oapi.dingtalk.com/robot/send')).toMatchObject({ ok: false });
    expect(validateWebhookUrl('discord', 'https://user:pass@discord.com/api/webhooks/1/abc')).toMatchObject({ ok: false });
  });

  it.each([
    'http://hooks.example.com/notify',
    'https://localhost/hook',
    'https://api.localhost/hook',
    'https://service.local/hook',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://internal-db.internal/hook',
    'https://127.0.0.1/hook',
    'https://127.0.1.1/hook',
    'https://10.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://192.168.1.10/hook',
    'https://172.16.0.1/hook',
    'https://172.31.255.254/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://[fc00::1]/hook',
    'https://[fd12:3456::1]/hook',
    'https://[fe80::1]/hook',
    'https://redis/hook',
  ])('rejects SSRF target for generic webhook: %s', (url) => {
    expect(validateWebhookUrl('webhook', url)).toMatchObject({ ok: false });
  });

  it('accepts public https URLs for generic webhook', () => {
    expect(validateWebhookUrl('webhook', 'https://hooks.example.com/notify')).toMatchObject({
      ok: true,
    });
  });

  it('rejects disallowed webhookUrl before calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await deliverResearchReportNotification({
      channel: makeChannel({
        channelType: 'wxwork',
        config: { webhookUrl: 'http://169.254.169.254/latest/meta-data/' },
      }),
      report: sampleReport,
    });

    expect(result.status).toBe('failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes redirect:error to fetch and does not persist raw upstream body text in delivery logs', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('SENSITIVE_UPSTREAM_INTERNAL_BODY_SECRET', { status: 502 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    process.env.QUANTPILOT_CUSTOM_ALERT_WEBHOOK = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test';

    const result = await deliverResearchReportNotification({
      channel: makeChannel({
        channelType: 'wxwork',
        config: { webhookEnv: 'QUANTPILOT_CUSTOM_ALERT_WEBHOOK' },
      }),
      report: sampleReport,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
      }),
    );
    expect(result.status).toBe('failed');
    expect(result.error).toBe('HTTP 502');
    expect(JSON.stringify(result)).not.toContain('SENSITIVE_UPSTREAM_INTERNAL_BODY_SECRET');
    expect(result.payload).toMatchObject({
      response: { status: 502, ok: false },
    });
  });
});
