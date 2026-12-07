'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { isAllowedExternalUrl } = require('../src/externalUrl');

describe('isAllowedExternalUrl', () => {
  it('allows http, https, mailto, and tel URLs', () => {
    assert.equal(isAllowedExternalUrl('https://infobooks.org/free-pdf-books/'), true);
    assert.equal(isAllowedExternalUrl('http://example.com'), true);
    assert.equal(isAllowedExternalUrl('mailto:hello@infobooks.org'), true);
    assert.equal(isAllowedExternalUrl('tel:+1-555-0100'), true);
  });

  it('rejects unsafe schemes, control chars, and invalid strings', () => {
    assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
    assert.equal(isAllowedExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
    assert.equal(isAllowedExternalUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isAllowedExternalUrl('https://example.com\nfoo'), false);
    assert.equal(isAllowedExternalUrl(''), false);
    assert.equal(isAllowedExternalUrl(null), false);
  });
});
