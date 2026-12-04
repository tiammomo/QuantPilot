import { isIP } from 'node:net';
import { Prisma } from '@prisma/client';

type JsonRecord = Record<string, unknown>;

export type NotificationDeliveryStatus = 'dry_run' | 'delivered' | 'failed' | 'skipped';

export interface ResearchNotificationChannelInput {
  id: string;
  name: string;
  channelType: string;
  target: string | null;
  config: Prisma.JsonValue;
  isDryRun: boolean;
}

export interface ResearchNotificationReportInput {
  id: string;
  title: string;
  summary: string;
  score: number;
  recommendation: string;
  riskLevel: string;
  contentMarkdown: string;
}

export interface ResearchNotificationResult {
  status: NotificationDeliveryStatus;
  channelType: string;
  title: string;
  payload: Prisma.InputJsonValue;
  error: string | null;
  deliveredAt: Date | null;
}

interface WebhookPayload {
  body: JsonRecord;
  preview: string;
}

const DEFAULT_WEBHOOK_ENV: Record<string, string> = {
  wxwork: 'QUANTPILOT_WXWORK_RESEARCH_WEBHOOK',
  feishu: 'QUANTPILOT_FEISHU_RESEARCH_WEBHOOK',
  dingtalk: 'QUANTPILOT_DINGTALK_RESEARCH_WEBHOOK',
  discord: 'QUANTPILOT_DISCORD_RESEARCH_WEBHOOK',
};

const ALLOWED_WEBHOOK_ENV_NAMES = new Set(Object.values(DEFAULT_WEBHOOK_ENV));
const ALLOWED_WEBHOOK_ENV_PATTERN = /^QUANTPILOT_[A-Z0-9_]+_WEBHOOK$/;

const CHANNEL_ALLOWED_HOSTS: Record<string, ReadonlySet<string>> = {
  wxwork: new Set(['qyapi.weixin.qq.com']),
  wecom: new Set(['qyapi.weixin.qq.com']),
  feishu: new Set(['open.feishu.cn', 'open.larksuite.com']),
  dingtalk: new Set(['oapi.dingtalk.com']),
  discord: new Set(['discord.com', 'discordapp.com']),
};

export function isAllowedWebhookEnvName(envName: string): boolean {
  return ALLOWED_WEBHOOK_ENV_NAMES.has(envName) || ALLOWED_WEBHOOK_ENV_PATTERN.test(envName);
}

function isRestrictedIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isRestrictedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  return isRestrictedIpv4Octets(parts[0], parts[1], parts[2]);
}

function parseIpv6Groups(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const zoneIndex = normalized.indexOf('%');
  if (zoneIndex !== -1) {
    normalized = normalized.slice(0, zoneIndex);
  }
  const lastColon = normalized.lastIndexOf(':');
  if (normalized.includes('.') && lastColon !== -1) {
    const ipv4Part = normalized.slice(lastColon + 1);
    const octets = ipv4Part.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;

  const rawGroups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (rawGroups.length !== 8) return null;

  const groups: number[] = [];
  for (const group of rawGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    groups.push(Number.parseInt(group, 16));
  }
  return groups;
}

function isRestrictedIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) return true;
  const isZeroPrefix = groups.slice(0, 6).every((group) => group === 0);
  if (isZeroPrefix && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return true; // :: or ::1
  }
  // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
  const isIpv4Mapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isIpv4Mapped || isZeroPrefix) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    return isRestrictedIpv4Octets(a, b, c);
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

function isRestrictedGenericHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname === 'localhost.localdomain' ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localdomain')
  ) {
    return true;
  }

  const ipVersion = isIP(hostname);
  if (ipVersion === 4) {
    return isRestrictedIpv4(hostname);
  }
  if (ipVersion === 6) {
    return isRestrictedIpv6(hostname);
  }
  // Reject single-label internal hostnames (e.g. "redis", "metadata")
  if (!hostname.includes('.')) {
    return true;
  }
  return false;
}

export function validateWebhookUrl(
  channelType: string,
  rawUrl: string,
): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Invalid webhook URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Webhook URL must use https protocol' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not contain embedded credentials' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const allowedHosts = CHANNEL_ALLOWED_HOSTS[channelType];
  if (allowedHosts) {
    if (!allowedHosts.has(hostname) || (parsed.port !== '' && parsed.port !== '443')) {
      return { ok: false, error: `Webhook host is not allowed for channel ${channelType}` };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (isRestrictedGenericHostname(hostname)) {
    return { ok: false, error: 'Webhook target host is not allowed' };
  }

  return { ok: true, url: parsed.toString() };
}

function asRecord(value: unknown): JsonRecord {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonRecord;
  return {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function inputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function compactText(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function resolveWebhookUrl(channel: ResearchNotificationChannelInput): {
  url: string;
  source: string;
  rejectedError?: string;
} {
  const config = asRecord(channel.config);
  const explicit = asString(config.webhookUrl) || asString(config.webhook_url);
  if (explicit) return { url: explicit, source: 'channel.config.webhookUrl' };

  const configuredEnv = asString(config.webhookEnv) || asString(config.webhook_env);
  if (configuredEnv) {
    if (!isAllowedWebhookEnvName(configuredEnv)) {
      return {
        url: '',
        source: 'rejected_env',
        rejectedError: 'Unsupported webhookEnv configuration',
      };
    }
    return { url: process.env[configuredEnv]?.trim() ?? '', source: configuredEnv };
  }

  const envName = DEFAULT_WEBHOOK_ENV[channel.channelType];
  if (!envName) return { url: '', source: 'unsupported' };
  return { url: process.env[envName]?.trim() ?? '', source: envName };
}

function renderPlainText(report: ResearchNotificationReportInput) {
  return [
    report.title,
    '',
    report.summary,
    '',
    `评分：${report.score}/100`,
    `风险：${report.riskLevel}`,
    `建议：${report.recommendation}`,
  ].join('\n');
}

function renderMarkdown(report: ResearchNotificationReportInput) {
  return compactText(report.contentMarkdown, 3600);
}

function buildWebhookPayload(channel: ResearchNotificationChannelInput, report: ResearchNotificationReportInput): WebhookPayload | null {
  const markdown = renderMarkdown(report);
  const text = compactText(renderPlainText(report), 1800);

  if (channel.channelType === 'wxwork') {
    return {
      body: {
        msgtype: 'markdown',
        markdown: { content: markdown },
      },
      preview: markdown,
    };
  }

  if (channel.channelType === 'feishu') {
    return {
      body: {
        msg_type: 'text',
        content: { text },
      },
      preview: text,
    };
  }

  if (channel.channelType === 'dingtalk') {
    return {
      body: {
        msgtype: 'markdown',
        markdown: {
          title: report.title,
          text: markdown,
        },
      },
      preview: markdown,
    };
  }

  if (channel.channelType === 'discord') {
    return {
      body: {
        content: compactText(text, 1900),
      },
      preview: text,
    };
  }

  return null;
}

function parseWebhookFailure(channelType: string, body: unknown): { error: string; code: number } | null {
  const record = asRecord(body);
  const errcode = record.errcode;
  const code = record.code ?? record.StatusCode;

  if (channelType === 'wxwork' || channelType === 'wecom' || channelType === 'dingtalk') {
    if (typeof errcode === 'number' && errcode !== 0) {
      return { error: `webhook errcode=${errcode}`, code: errcode };
    }
  }

  if (channelType === 'feishu') {
    if (typeof code === 'number' && code !== 0) {
      return { error: `webhook code=${code}`, code };
    }
  }

  return null;
}

async function postWebhook(
  channel: ResearchNotificationChannelInput,
  webhookUrl: string,
  payload: WebhookPayload
): Promise<{
  ok: boolean;
  error: string | null;
  responseSummary: JsonRecord | null;
}> {
  const validation = validateWebhookUrl(channel.channelType, webhookUrl);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error,
      responseSummary: { rejected: true },
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(validation.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload.body),
      signal: controller.signal,
      redirect: 'error',
    });
    const responseText = await response.text().catch(() => '');
    let responseJson: unknown = null;
    if (responseText.trim()) {
      try {
        responseJson = JSON.parse(responseText);
      } catch {
        responseJson = null;
      }
    }

    if (!response.ok) {
      return {
        ok: false,
        error: `HTTP ${response.status}`,
        responseSummary: { status: response.status, ok: false },
      };
    }

    const protocolError = parseWebhookFailure(channel.channelType, responseJson);
    if (protocolError) {
      return {
        ok: false,
        error: protocolError.error,
        responseSummary: {
          status: response.status,
          ok: false,
          code: protocolError.code,
        },
      };
    }

    return {
      ok: true,
      error: null,
      responseSummary: { status: response.status, ok: true },
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      error: isAbort ? 'webhook_timeout' : 'webhook_request_failed',
      responseSummary: { ok: false, errorCode: isAbort ? 'timeout' : 'request_failed' },
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function deliverResearchReportNotification(params: {
  channel: ResearchNotificationChannelInput;
  report: ResearchNotificationReportInput;
  forceDryRun?: boolean;
}): Promise<ResearchNotificationResult> {
  const { channel, report } = params;
  const webhookPayload = buildWebhookPayload(channel, report);
  const webhook = resolveWebhookUrl(channel);
  const forceDryRun = params.forceDryRun ?? false;
  const title = report.title;

  if (!webhookPayload) {
    return {
      status: 'skipped',
      channelType: channel.channelType,
      title,
      payload: inputJson({
        adapter: 'unsupported',
        channelId: channel.id,
        channelName: channel.name,
      }),
      error: `暂不支持 ${channel.channelType} 推送 adapter`,
      deliveredAt: null,
    };
  }

  if (webhook.rejectedError) {
    return {
      status: 'failed',
      channelType: channel.channelType,
      title,
      payload: inputJson({
        adapter: `${channel.channelType}-webhook`,
        mode: forceDryRun || channel.isDryRun ? 'dry_run' : 'real',
        channelId: channel.id,
        channelName: channel.name,
        target: channel.target,
        webhookSource: webhook.source,
        webhookConfigured: false,
        reportId: report.id,
      }),
      error: webhook.rejectedError,
      deliveredAt: null,
    };
  }

  if (forceDryRun || channel.isDryRun) {
    return {
      status: 'dry_run',
      channelType: channel.channelType,
      title,
      payload: inputJson({
        adapter: `${channel.channelType}-webhook`,
        mode: 'dry_run',
        channelId: channel.id,
        channelName: channel.name,
        target: channel.target,
        webhookSource: webhook.source,
        webhookConfigured: Boolean(webhook.url),
        preview: compactText(webhookPayload.preview, 1200),
        reportId: report.id,
        score: report.score,
        riskLevel: report.riskLevel,
      }),
      error: null,
      deliveredAt: new Date(),
    };
  }

  if (!webhook.url) {
    return {
      status: 'failed',
      channelType: channel.channelType,
      title,
      payload: inputJson({
        adapter: `${channel.channelType}-webhook`,
        mode: 'real',
        channelId: channel.id,
        channelName: channel.name,
        target: channel.target,
        webhookSource: webhook.source,
        webhookConfigured: false,
        reportId: report.id,
      }),
      error: `缺少 ${channel.channelType} webhook，配置 ${webhook.source} 后再发送`,
      deliveredAt: null,
    };
  }

  const result = await postWebhook(channel, webhook.url, webhookPayload);

  return {
    status: result.ok ? 'delivered' : 'failed',
    channelType: channel.channelType,
    title,
    payload: inputJson({
      adapter: `${channel.channelType}-webhook`,
      mode: 'real',
      channelId: channel.id,
      channelName: channel.name,
      target: channel.target,
      webhookSource: webhook.source,
      webhookConfigured: true,
      reportId: report.id,
      score: report.score,
      riskLevel: report.riskLevel,
      response: result.responseSummary ?? null,
    }),
    error: result.error,
    deliveredAt: result.ok ? new Date() : null,
  };
}
