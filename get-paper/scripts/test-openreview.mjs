#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'openreview-test-'));
try {
  const fakePackage = join(dir, 'openreview');
  mkdirSync(fakePackage);
  writeFileSync(join(fakePackage, '__init__.py'), `
import os
class OpenReviewException(Exception): pass
class V2:
    def __init__(self, baseurl, username, password):
        assert baseurl == 'https://api2.openreview.net'
        assert (username, password) == ('test-user', 'test-password')
        self.token = 'fake-token'
    def get_pdf(self, note):
        assert note == 'Ab_C-123'
        mode = os.environ.get('FAKE_API_MODE', '')
        if mode == 'old': raise OpenReviewException({'status': 404})
        if mode == 'limited': raise OpenReviewException({'status': 429})
        if mode == 'denied': raise OpenReviewException({'status': 403})
        if mode == 'html': return b'<html>'
        return b'%PDF-1.4\\n'
class api: OpenReviewClient = V2
class Client:
    def __init__(self, baseurl, token):
        assert baseurl == 'https://api.openreview.net' and token == 'fake-token'
        open(os.environ['LEGACY_MARKER'], 'w').close()
    def get_pdf(self, note): return b'%PDF-1.4\\n'
`);
  for (const command of ['security', 'secret-tool']) {
    writeFileSync(join(dir, command), `#!/bin/sh\nprintf '%s' '{"username":"test-user","password":"test-password"}'\n`, { mode: 0o755 });
  }
  const script = join(dirname(fileURLToPath(import.meta.url)), 'fetch-paper.sh');
  const out = join(dir, 'paper.pdf');
  const marker = join(dir, 'legacy');
  const run = (url, mode = '') => spawnSync('bash', [script, url, out, '--no-verify'], {
    encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: dir, PATH: `${dir}:${process.env.PATH}`,
      PYTHONPATH: dir, PYTHONDONTWRITEBYTECODE: '1', FAKE_API_MODE: mode, LEGACY_MARKER: marker }
  });
  for (const url of ['https://openreview.net/forum?noteId=reply&id=Ab_C-123', 'https://openreview.net/pdf?id=Ab_C-123']) {
    const r = run(url);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(out, 'utf8'), /^%PDF-/);
  }
  let r = run('https://openreview.net/forum?id=Ab_C-123', 'old');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(marker, 'utf8'), '');
  rmSync(marker);
  for (const mode of ['limited', 'denied', 'html']) {
    r = run('https://openreview.net/forum?id=Ab_C-123', mode);
    assert.notEqual(r.status, 0, mode);
    assert.doesNotMatch(r.stderr, /test-password|fake-token/);
    assert.throws(() => readFileSync(marker));
  }
  for (const url of ['https://openreview.net/forum', 'https://openreview.net/forum?id=', 'https://openreview.net/forum?id=a&id=b', 'https://openreview.net/forum?id=a%2Fb']) {
    r = run(url);
    assert.notEqual(r.status, 0, url);
  }
  console.log('OpenReview API and downloader tests passed');
} finally { rmSync(dir, { recursive: true, force: true }); }
