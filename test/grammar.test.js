'use strict'
// Tests run the REAL Harper worker via worker_threads; no mocks.
// A single worker is shared to amortise the ~5 s WASM startup cost.

var test = require('node:test')
var assert = require('node:assert/strict')
var Worker = require('node:worker_threads').Worker
var path = require('node:path')

var WORKER_PATH = path.join(__dirname, '..', 'js', 'grammar', 'grammarWorker.mjs')

var w = null
var callbacks = new Map()
var nextId = 0

// warm up the worker and resolve ready when the first reply arrives
var ready = new Promise(function (resolve, reject) {
  w = new Worker(WORKER_PATH)
  w.on('error', reject)
  w.on('message', function (msg) {
    var cb = callbacks.get(msg.id)
    if (cb) { callbacks.delete(msg.id); cb(msg.lints) }
  })
  var warmId = ++nextId
  // unref after warmup so the WASM startup doesn't hold the process alive past tests
  callbacks.set(warmId, function () { w.unref(); resolve() })
  w.postMessage({ id: warmId, text: '' })
})

function lint (text) {
  return ready.then(function () {
    return new Promise(function (resolve) {
      var id = ++nextId
      callbacks.set(id, resolve)
      w.postMessage({ id: id, text: text })
    })
  })
}

process.on('exit', function () { if (w) w.terminate() })

// ── Tests ──────────────────────────────────────────────────────────────────

test.test('grammar lint on "an test" suggests "a", spelling lint on "teh" suggests "the"', {
  timeout: 30000
}, async function () {
  var src = 'This is an test of teh grammar.'
  var lints = await lint(src)

  // grammar / miscellaneous lint: problem text "an", suggestion "a"
  var grLint = lints.find(function (l) {
    return l.kind !== 'Spelling' && l.kind !== 'Typo' &&
      l.suggestions.some(function (s) { return s.text === 'a' })
  })
  assert.ok(grLint, 'should find a grammar lint suggesting "a"')
  // confirm offsets point to exactly the problem text in the source string
  assert.equal(src.slice(grLint.start, grLint.end), 'an',
    'grammar lint offsets should identify "an" in the source string')
  assert.ok(
    grLint.suggestions.some(function (s) { return s.text === 'a' }),
    'grammar lint should suggest "a"'
  )

  // spelling / typo lint: "teh" → "the"
  var spLint = lints.find(function (l) {
    return src.slice(l.start, l.end) === 'teh'
  })
  assert.ok(spLint, 'should find a spelling lint on "teh"')
  assert.equal(src.slice(spLint.start, spLint.end), 'teh')
  assert.ok(
    spLint.suggestions.some(function (s) { return s.text === 'the' }),
    'spelling lint should suggest "the"'
  )
})

test.test('UTF-16 offsets are correct when an astral emoji precedes the error', {
  timeout: 30000
}, async function () {
  // U+1F600 GRINNING FACE is a surrogate pair in UTF-16 (length 2).
  // Harper's WASM returns UTF-16 code-unit offsets; text.slice(start, end)
  // must therefore yield the exact problem text.
  //
  // "😀 This is teh grammar."
  //  ^               ^
  //  UTF-16 pos 0-1  pos 11 ("t" of "teh")
  //   (emoji = 2 units)
  var src = '\uD83D\uDE00 This is teh grammar.'
  assert.equal(src[0] + src[1], '😀', 'emoji sanity: 2 UTF-16 units')

  var lints = await lint(src)
  var spLint = lints.find(function (l) { return src.slice(l.start, l.end) === 'teh' })
  assert.ok(spLint, 'should find "teh" lint after emoji with correct UTF-16 offsets')
  // "😀"(2) + " "(1) + "T"(1)+"h"(1)+"i"(1)+"s"(1) + " "(1) + "i"(1)+"s"(1) + " "(1) = 11
  assert.equal(spLint.start, 11,
    'start should be UTF-16 offset 11 (emoji counts as 2 units, not 1 code point)')
  assert.equal(spLint.end, 14, 'end should be UTF-16 offset 14')
  assert.equal(src.slice(spLint.start, spLint.end), 'teh')
})

test.test('empty string yields no lints', { timeout: 30000 }, async function () {
  var lints = await lint('')
  assert.equal(lints.length, 0, 'empty string should produce no lints')
})
