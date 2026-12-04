import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '@/lib/crypto';

const mocks = vi.hoisted(() => ({
  getProjectById: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('@/lib/services/project', () => ({
  getProjectById: mocks.getProjectById,
}));

vi.mock('@/lib/db/client', () => ({
  prisma: {
    envVar: {
      findMany: mocks.findMany,
    },
  },
}));

import { detectEnvConflicts, syncDbToEnvFile } from './env';

describe('env service secret masking and safe .env serialization', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'qp-env-service-'));
    mocks.getProjectById.mockResolvedValue({
      id: 'project-1',
      repoPath: workspace,
    });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('masks secret and file_only conflict values while keeping non-secret values readable', async () => {
    await fs.writeFile(
      path.join(workspace, '.env'),
      [
        'SECRET_KEY=file-super-secret-value',
        'PUBLIC_URL=https://file.example.com',
        'FILE_ONLY_TOKEN=raw-file-only-secret-999',
      ].join('\n'),
      'utf8',
    );

    mocks.findMany.mockResolvedValue([
      {
        id: '1',
        projectId: 'project-1',
        key: 'SECRET_KEY',
        valueEncrypted: encrypt('db-super-secret-value'),
        scope: 'runtime',
        varType: 'string',
        isSecret: true,
        description: null,
      },
      {
        id: '2',
        projectId: 'project-1',
        key: 'PUBLIC_URL',
        valueEncrypted: encrypt('https://db.example.com'),
        scope: 'runtime',
        varType: 'string',
        isSecret: false,
        description: null,
      },
      {
        id: '3',
        projectId: 'project-1',
        key: 'DB_ONLY_SECRET',
        valueEncrypted: encrypt('short'),
        scope: 'runtime',
        varType: 'string',
        isSecret: true,
        description: null,
      },
    ]);

    const result = await detectEnvConflicts('project-1');
    expect(result.has_conflicts).toBe(true);
    const byKey = new Map(result.conflicts.map((item) => [item.key, item]));

    expect(byKey.get('SECRET_KEY')).toEqual({
      key: 'SECRET_KEY',
      file_value: 'fi••••ue',
      db_value: 'db••••ue',
      conflict_type: 'value_mismatch',
    });
    expect(byKey.get('FILE_ONLY_TOKEN')).toEqual({
      key: 'FILE_ONLY_TOKEN',
      file_value: 'ra••••99',
      db_value: undefined,
      conflict_type: 'file_only',
    });
    expect(byKey.get('DB_ONLY_SECRET')).toEqual({
      key: 'DB_ONLY_SECRET',
      file_value: undefined,
      db_value: '••••',
      conflict_type: 'db_only',
    });
    expect(byKey.get('PUBLIC_URL')).toEqual({
      key: 'PUBLIC_URL',
      file_value: 'https://file.example.com',
      db_value: 'https://db.example.com',
      conflict_type: 'value_mismatch',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('file-super-secret-value');
    expect(serialized).not.toContain('db-super-secret-value');
    expect(serialized).not.toContain('raw-file-only-secret-999');
  });

  it('escapes backslashes, quotes, and newlines inside double quotes when syncing to .env', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: '1',
        projectId: 'project-1',
        key: 'COMPLEX_VAL',
        valueEncrypted: encrypt('line1\nINJECTED=1\r"quoted"\\slash'),
        scope: 'runtime',
        varType: 'string',
        isSecret: true,
        description: null,
      },
    ]);

    const count = await syncDbToEnvFile('project-1');
    expect(count).toBe(1);

    const content = await fs.readFile(path.join(workspace, '.env'), 'utf8');
    const dataLines = content
      .split('\n')
      .filter((line) => line.trim() && !line.trim().startsWith('#'));
    expect(dataLines).toEqual([
      'COMPLEX_VAL="line1\\nINJECTED=1\\r\\"quoted\\"\\\\slash"',
    ]);

    // Round-trip conflict check sees no false mismatch.
    const conflictCheck = await detectEnvConflicts('project-1');
    expect(conflictCheck.has_conflicts).toBe(false);
  });
});
