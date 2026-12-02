'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('./helpers/dom.cjs');
const {
  parseLocalCodeLink,
  extractMarkdownLinkAt,
  renderCodeBody,
} = require('../.host-build/modules/codeview.js');

test('parseLocalCodeLink parses file:/// links with and without #L ranges and label ranges', () => {
  const withHash = parseLocalCodeLink(
    'file:///g:/repo/gateway/internal/meter/ledger.go#L210-L216',
    'ledger.go',
  );
  assert.deepEqual(withHash, {
    filePath: 'g:/repo/gateway/internal/meter/ledger.go',
    fileName: 'ledger.go',
    startLine: 210,
    endLine: 216,
    rawHref: 'file:///g:/repo/gateway/internal/meter/ledger.go#L210-L216',
  });

  const withLabel = parseLocalCodeLink(
    'file:///g:/%E6%88%91%E7%9A%84%E4%BA%91%E7%AB%AF%E7%A1%AC%E7%9B%98/AI-PRO/kube-hetero-ai/gateway/internal/meter/ledger_test.go',
    'TestComputeCostUSDConcurrentReads (L99-L126)',
  );
  assert.equal(withLabel.fileName, 'ledger_test.go');
  assert.equal(withLabel.startLine, 99);
  assert.equal(withLabel.endLine, 126);
  assert.ok(withLabel.filePath.includes('我的云端硬盘'));

  const vscode = parseLocalCodeLink('vscode://file/g:/repo/agent/hetero_node_agent.py:42');
  assert.equal(vscode.fileName, 'hetero_node_agent.py');
  assert.equal(vscode.startLine, 42);
  assert.equal(vscode.endLine, 42);
});

test('parseLocalCodeLink ignores HTTP URLs and non-code files', () => {
  assert.equal(parseLocalCodeLink('https://github.com/org/repo/blob/main/a.go#L10'), null);
  assert.equal(parseLocalCodeLink('file:///g:/repo/docs/charts/exp1.png'), null);
});

test('extractMarkdownLinkAt finds link under cursor offset in Live Preview text', () => {
  const doc =
    '- 本轮新增：[TestComputeCostUSDConcurrentReads (L99-L126)](file:///g:/repo/ledger_test.go) 说明';
  const offset = doc.indexOf('Concurrent');
  assert.deepEqual(extractMarkdownLinkAt(doc, offset), {
    label: 'TestComputeCostUSDConcurrentReads (L99-L126)',
    href: 'file:///g:/repo/ledger_test.go',
  });
  assert.equal(extractMarkdownLinkAt(doc, 1), null);
});

test('renderCodeBody renders Prism syntax tokens across lines and falls back to plain text', () => {
  const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
  const doc = dom.window.document;
  const body = doc.createElement('div');
  const target = {
    filePath: 'g:/repo/slotlease_controller_test.go',
    fileName: 'slotlease_controller_test.go',
    startLine: 3,
    endLine: 3,
    rawHref: 'file:///g:/repo/slotlease_controller_test.go#L3',
  };
  const mockPrism = {
    languages: { go: { keyword: /\bfunc\b/ } },
    tokenize: () => [
      { type: 'comment', content: '/* line 1\nline 2 */' },
      '\n',
      { type: 'keyword', content: 'func' },
      ' ',
      { type: 'function', content: 'Test', alias: 'maybe-class-name' },
      '()\n',
    ],
  };

  renderCodeBody(doc, body, '/* line 1\r\nline 2 */\r\nfunc Test()\r\n', target, mockPrism);
  assert.ok(body.querySelector('.flow-codeview-lines.language-go'));
  const rows = body.querySelectorAll('.flow-codeview-line');
  assert.equal(rows.length, 4);
  assert.equal(rows[0].querySelector('.token.comment').textContent, '/* line 1');
  assert.equal(rows[1].querySelector('.token.comment').textContent, 'line 2 */');
  assert.equal(rows[2].classList.contains('is-highlighted'), true);
  assert.equal(rows[2].querySelector('.token.keyword').textContent, 'func');
  assert.equal(rows[2].querySelector('.token.function.maybe-class-name').textContent, 'Test');
  assert.equal(rows[3].querySelector('.flow-codeview-src').textContent, ' ');

  renderCodeBody(doc, body, 'func Test()', target, null);
  assert.equal(body.querySelector('.token'), null);
  assert.equal(body.querySelector('.flow-codeview-src').textContent, 'func Test()');
  dom.window.close();
});
