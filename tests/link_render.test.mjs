/**
 * Unit tests for local file path & URL rendering helpers (`link_render.ts`)
 * and end-to-end markdown-it integration contract.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'

const { isSafeUrl } = await import('./.tmp/sanitize.js')
const {
  localPathToFileUrl,
  decodeFileUrlPath,
  classifyLinkHref,
  parseInlineCodeLink,
  validateFileLinkify,
  splitTrailingCjkLinkPunctuation,
  splitTextWithLocalPaths
} = await import('./.tmp/link_render.js')

test('1. localPathToFileUrl converts Unix OS-root and Windows drive paths cleanly', () => {
  assert.equal(
    localPathToFileUrl('/Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'),
    'file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'
  )
  assert.equal(
    localPathToFileUrl('/Users/zfj/work/main.rs:42:8'),
    'file:///Users/zfj/work/main.rs#L42'
  )
  assert.equal(
    localPathToFileUrl('/Users/zfj/work/main.rs#L10-L20'),
    'file:///Users/zfj/work/main.rs#L10-L20'
  )
  assert.equal(
    localPathToFileUrl('/Applications/Google Chrome.app'),
    'file:///Applications/Google%20Chrome.app'
  )
  assert.equal(
    localPathToFileUrl('/Users/zfj/文档/笔记.md'),
    'file:///Users/zfj/%E6%96%87%E6%A1%A3/%E7%AC%94%E8%AE%B0.md'
  )
  assert.equal(
    localPathToFileUrl('C:\\Users\\alice\\docs\\notes.md'),
    'file:///C:/Users/alice/docs/notes.md'
  )
  assert.equal(
    localPathToFileUrl('D:/work/src/lib.rs:15'),
    'file:///D:/work/src/lib.rs#L15'
  )
})

test('2. localPathToFileUrl rejects web routes, relative paths, and regexes (zero false positives)', () => {
  for (const nonLocal of [
    '/api/v1/users',
    '/users/123',
    '/assets/logo.svg',
    '/foo/bar/g',
    'reference/rust-cuda',
    './notes.md',
    'kernel-rs',
    '.exe',
    ''
  ]) {
    assert.equal(localPathToFileUrl(nonLocal), null, `must reject ${nonLocal}`)
  }
})

test('3. decodeFileUrlPath decodes Unix, localhost, Windows drive, and preserves #L anchors', () => {
  assert.equal(
    decodeFileUrlPath('file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'),
    '/Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'
  )
  assert.equal(
    decodeFileUrlPath('file://localhost/Users/zfj/my%20doc.md#L12'),
    '/Users/zfj/my doc.md#L12'
  )
  assert.equal(
    decodeFileUrlPath('file:///C:/Users/alice/notes.md'),
    'C:/Users/alice/notes.md'
  )
})

test('4. parseInlineCodeLink recognizes URLs and local paths in backticks while rejecting commands and unsafe schemes', () => {
  assert.deepEqual(parseInlineCodeLink('https://github.com/Rust-GPU/rust-cuda'), {
    href: 'https://github.com/Rust-GPU/rust-cuda',
    kind: 'external'
  })
  assert.deepEqual(parseInlineCodeLink('http://127.0.0.1:8080/health'), {
    href: 'http://127.0.0.1:8080/health',
    kind: 'external'
  })
  assert.deepEqual(
    parseInlineCodeLink('file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'),
    {
      href: 'file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda',
      kind: 'local',
      displayPath: '/Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda'
    }
  )
  assert.deepEqual(parseInlineCodeLink('/Users/zfj/work/foo.rs:12'), {
    href: 'file:///Users/zfj/work/foo.rs#L12',
    kind: 'local',
    displayPath: '/Users/zfj/work/foo.rs:12'
  })
  assert.deepEqual(parseInlineCodeLink('mailto:dev@example.com'), {
    href: 'mailto:dev@example.com',
    kind: 'external'
  })

  for (const rejected of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'https://',
    'https://example.com foo',
    'reference/rust-cuda',
    '/api/v1/users',
    '/opt/homebrew/bin/rg -n foo',
    '/tmp/a && rm -rf /',
    '3a82c35',
    '2026-09-28',
    'file:///'
  ]) {
    assert.equal(parseInlineCodeLink(rejected), null, `must ignore ${rejected}`)
  }
})

test('5. validateFileLinkify matches bare file:// URLs and stops before CJK / closing punctuation', () => {
  const s1 = '详见 file:///Users/zfj/work/doc.md，以及后续'
  const pos1 = s1.indexOf('file:') + 5
  const len1 = validateFileLinkify(s1, pos1)
  assert.equal(s1.slice(pos1 - 5, pos1 + len1), 'file:///Users/zfj/work/doc.md')

  const s2 = '(file://localhost/tmp/a.md).'
  const pos2 = s2.indexOf('file:') + 5
  const len2 = validateFileLinkify(s2, pos2)
  assert.equal(s2.slice(pos2 - 5, pos2 + len2), 'file://localhost/tmp/a.md')

  assert.equal(validateFileLinkify('file:/// ', 5), 0)
  assert.equal(validateFileLinkify('file://evil-host/a', 5), 0)
})

test('6. splitTextWithLocalPaths extracts bare Unix/Windows paths cleanly without corrupting URLs', () => {
  const segs = splitTextWithLocalPaths(
    '分析目录（/Users/zfj/work/rust-cuda），日志在 /var/log/app.log。Windows: C:\\Users\\alice\\a.md!'
  )
  assert.ok(segs)
  const paths = segs.filter((s) => s.type === 'path')
  assert.deepEqual(
    paths.map((p) => [p.text, p.href]),
    [
      ['/Users/zfj/work/rust-cuda', 'file:///Users/zfj/work/rust-cuda'],
      ['/var/log/app.log', 'file:///var/log/app.log'],
      ['C:\\Users\\alice\\a.md', 'file:///C:/Users/alice/a.md']
    ]
  )

  // Must not trigger on URL path segments or non-OS relative prefixes
  assert.equal(splitTextWithLocalPaths('https://example.com/Users/zfj/work'), null)
  assert.equal(splitTextWithLocalPaths('prefix/Users/zfj/work'), null)
  assert.equal(splitTextWithLocalPaths('REST endpoint /api/v1/users'), null)
})

test('7. classifyLinkHref distinguishes local vs external vs relative', () => {
  assert.equal(classifyLinkHref('file:///Users/zfj/a.md'), 'local')
  assert.equal(classifyLinkHref('https://github.com/Rust-GPU/rust-cuda'), 'external')
  assert.equal(classifyLinkHref('mailto:a@b.com'), 'external')
  assert.equal(classifyLinkHref('./relative.md'), null)
  assert.equal(classifyLinkHref('#section'), null)
})

test('8. markdown-it with validateLink=isSafeUrl & file: linkify renders screenshot syntax and blocks XSS', () => {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true })
  md.validateLink = (url) => isSafeUrl(url)
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: true, fuzzyIP: false })
  md.linkify.add('file:', {
    validate: validateFileLinkify,
    normalize(match) {
      match.url = match.raw
    }
  })

  const out1 = md.renderInline(
    '分析对象：[`reference/rust-cuda`](file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda)'
  )
  assert.ok(
    out1.includes('<a href="file:///Users/zfj/work/job/ve/sketchup_app/reference/rust-cuda"><code>reference/rust-cuda</code></a>'),
    out1
  )

  // Bare filename with .rs / .md TLD is NOT turned into bogus http:// link
  const out2 = md.renderInline('源码文件 main.rs 与 README.md')
  assert.equal(out2.includes('<a '), false, out2)

  // Bare file:// URL is auto-linked
  const out3 = md.renderInline('见 file:///Users/zfj/work/doc.md。')
  assert.ok(out3.includes('<a href="file:///Users/zfj/work/doc.md">file:///Users/zfj/work/doc.md</a>。'), out3)

  // Dangerous schemes remain blocked
  assert.equal(md.renderInline('[x](javascript:alert(1))').includes('<a '), false)
  assert.equal(md.renderInline('[x](data:text/html,<script>)').includes('<a '), false)
})

test('9. splitTrailingCjkLinkPunctuation strips fullwidth CJK punctuation eaten by linkify', () => {
  assert.deepEqual(splitTrailingCjkLinkPunctuation('https://github.com/Rust-GPU/rust-cuda。'), {
    url: 'https://github.com/Rust-GPU/rust-cuda',
    trailing: '。'
  })
  assert.deepEqual(splitTrailingCjkLinkPunctuation('https://example.com/path），'), {
    url: 'https://example.com/path',
    trailing: '），'
  })
  assert.equal(splitTrailingCjkLinkPunctuation('https://github.com/Rust-GPU/rust-cuda'), null)
  assert.equal(splitTrailingCjkLinkPunctuation('。'), null)
})
