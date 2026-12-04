import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withExtractedSkillArchive } from './archives';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function buildZipBuffer(pythonScript: string): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qp-zip-test-'));
  tempDirs.push(dir);
  const zipPath = path.join(dir, 'test.zip');
  execFileSync('python3', ['-c', pythonScript, zipPath]);
  return fs.readFile(zipPath);
}

describe('skill archive zip extraction hardening', () => {
  it('extracts a valid zip archive via chunked streaming', async () => {
    const buffer = await buildZipBuffer(`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("demo-skill/SKILL.md", "# Demo Skill\\n")
    z.writestr("demo-skill/notes.txt", "hello world")
`);
    const file = new File([new Uint8Array(buffer)], 'demo-skill.zip', { type: 'application/zip' });
    let extractedContent = '';
    await withExtractedSkillArchive({ skillId: 'demo-skill', file }, async (root) => {
      extractedContent = await fs.readFile(path.join(root, 'notes.txt'), 'utf8');
    });
    expect(extractedContent).toBe('hello world');
  });

  it('rejects duplicate normalized zip entries such as foo and foo/', async () => {
    const buffer = await buildZipBuffer(`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("demo-skill/SKILL.md", "# Demo\\n")
    z.writestr("demo-skill/dup", "file-data")
    z.writestr("demo-skill/dup/", "")
`);
    const file = new File([new Uint8Array(buffer)], 'dup.zip', { type: 'application/zip' });
    await expect(
      withExtractedSkillArchive({ skillId: 'demo-skill', file }, async () => undefined),
    ).rejects.toThrow(/duplicate zip entry/i);
  });

  it('rejects a zip bomb whose decompressed payload exceeds 10MB even when compressed < 5MB', async () => {
    const buffer = await buildZipBuffer(`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("demo-skill/SKILL.md", "# Demo\\n")
    z.writestr("demo-skill/bomb.txt", b"0" * (11 * 1024 * 1024))
`);
    expect(buffer.byteLength).toBeLessThan(5 * 1024 * 1024);
    const file = new File([new Uint8Array(buffer)], 'bomb.zip', { type: 'application/zip' });
    await expect(
      withExtractedSkillArchive({ skillId: 'demo-skill', file }, async () => undefined),
    ).rejects.toThrow(/exceeds.*size limit/i);
  });

  it('rejects symlink entries inside zip archives', async () => {
    const buffer = await buildZipBuffer(`
import stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("demo-skill/SKILL.md", "# Demo\\n")
    info = zipfile.ZipInfo("demo-skill/link")
    info.external_attr = (stat.S_IFLNK | 0o777) << 16
    z.writestr(info, "/etc/passwd")
`);
    const file = new File([new Uint8Array(buffer)], 'symlink.zip', { type: 'application/zip' });
    await expect(
      withExtractedSkillArchive({ skillId: 'demo-skill', file }, async () => undefined),
    ).rejects.toThrow(/regular files and directories/i);
  });
});
