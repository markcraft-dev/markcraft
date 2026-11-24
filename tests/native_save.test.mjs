/**
 * Unit tests for fileUrlToNativePath (Unix, localhost, Windows drive paths, non-file rejection).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { fileUrlToNativePath } = await import('./.tmp/native-save.js')

test('1. Unix absolute file:// URL decodes cleanly', () => {
  assert.equal(fileUrlToNativePath('file:///Users/alice/docs/hello%20world.md'), '/Users/alice/docs/hello world.md')
  assert.equal(fileUrlToNativePath('file:///docs/%E4%B8%AD%E6%96%87.md#h1?q=1'), '/docs/中文.md')
})

test('2. file://localhost/... strips localhost host without swallowing leading slash', () => {
  assert.equal(fileUrlToNativePath('file://localhost/Users/alice/test.md'), '/Users/alice/test.md')
  assert.equal(fileUrlToNativePath('file://LOCALHOST/tmp/a.md'), '/tmp/a.md')
})

test('3. Windows drive-letter file:///C:/... strips leading slash', () => {
  assert.equal(fileUrlToNativePath('file:///C:/Users/alice/doc.md'), 'C:/Users/alice/doc.md')
  assert.equal(fileUrlToNativePath('file://localhost/D:/work/notes.md'), 'D:/work/notes.md')
})

test('4. Non-file URLs and remote UNC hosts are rejected', () => {
  assert.equal(fileUrlToNativePath('https://example.com/a.md'), null)
  assert.equal(fileUrlToNativePath('file://evil-host/share/a.md'), null)
  assert.equal(fileUrlToNativePath(''), null)
})
