'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  isBlockedExecutableExt,
  validateOpenFileTarget,
} = require('../src/downloads');

describe('desktop download openFile hardening (v3.31)', () => {
  it('blocks executable/script extensions and requires recorded session downloads', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxmind-dl-sec-'));
    try {
      const exePath = path.join(tmpDir, 'installer.exe');
      const ps1Path = path.join(tmpDir, 'payload.ps1');
      const docxPath = path.join(tmpDir, 'summary.docx');
      fs.writeFileSync(exePath, 'MZ');
      fs.writeFileSync(ps1Path, 'echo hi');
      fs.writeFileSync(docxPath, 'PK');

      assert.equal(isBlockedExecutableExt(exePath), true);
      assert.equal(isBlockedExecutableExt(ps1Path), true);
      assert.equal(isBlockedExecutableExt(docxPath), false);

      assert.equal(validateOpenFileTarget(exePath).ok, false);
      assert.equal(validateOpenFileTarget(ps1Path).ok, false);

      const recorded = new Set();
      assert.equal(validateOpenFileTarget(docxPath, recorded).ok, false);

      recorded.add(fs.realpathSync(docxPath));
      assert.equal(validateOpenFileTarget(docxPath, recorded).ok, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
