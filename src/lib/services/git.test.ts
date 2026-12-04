import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawnSync: vi.fn(),
}));

vi.mock('child_process', () => ({
  spawnSync: mocks.spawnSync,
}));

import { GitError, pushToRemote, redactGitSecrets } from './git';

describe('git service secret handling and push safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redacts embedded URL credentials and basic authorization headers from GitError', () => {
    expect(
      redactGitSecrets(
        'fatal: unable to access https://octocat:ghp_secret123@github.com/org/repo.git/ with AUTHORIZATION: basic dG9rZW4=',
      ),
    ).toBe(
      'fatal: unable to access https://***@github.com/org/repo.git/ with AUTHORIZATION: [REDACTED]',
    );

    const err = new GitError(
      'Git command failed: https://user:secret@github.com/a/b.git',
      'AUTHORIZATION: basic YWJjZGVm',
    );
    expect(err.message).not.toContain('secret');
    expect(err.output).not.toContain('YWJjZGVm');
    expect(err.output).toContain('AUTHORIZATION: [REDACTED]');
  });

  it('passes GitHub PAT via GIT_CONFIG env vars without embedding it in CLI args and never falls back to --force', () => {
    mocks.spawnSync.mockReturnValue({
      status: 0,
      stdout: '',
      stderr: '',
      error: undefined,
    });

    pushToRemote('/tmp/repo', 'origin', 'main', 'https://github.com/org/repo.git', {
      token: 'ghp_super_secret_token',
    });

    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
    const [command, args, opts] = mocks.spawnSync.mock.calls[0];
    expect(command).toBe('git');
    expect(args).toEqual(['push', '-u', 'https://github.com/org/repo.git', 'main']);
    expect(args.join(' ')).not.toContain('ghp_super_secret_token');
    expect(opts.env).toMatchObject({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from('x-access-token:ghp_super_secret_token', 'utf8').toString('base64')}`,
    });

    // Failure must NOT trigger a blind --force retry.
    mocks.spawnSync.mockReset();
    mocks.spawnSync.mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'rejected non-fast-forward',
      error: undefined,
    });

    expect(() =>
      pushToRemote('/tmp/repo', 'origin', 'main', 'https://github.com/org/repo.git', {
        token: 'ghp_super_secret_token',
      }),
    ).toThrow(GitError);
    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
  });

  it('uses --force-with-lease only when force option is explicitly requested', () => {
    mocks.spawnSync.mockReturnValue({
      status: 0,
      stdout: '',
      stderr: '',
      error: undefined,
    });

    pushToRemote('/tmp/repo', 'origin', 'main', 'https://github.com/org/repo.git', {
      token: 'ghp_token',
      force: true,
    });

    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
    const [, args] = mocks.spawnSync.mock.calls[0];
    expect(args).toEqual([
      'push',
      '-u',
      '--force-with-lease',
      'https://github.com/org/repo.git',
      'main',
    ]);
  });
});
