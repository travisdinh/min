'use strict'

var test = require('node:test')
var assert = require('node:assert/strict')

var vimNavLogic = require('../js/preload/vimNavLogic.js')

/* ── generateHintLabels ───────────────────────────────────────────────────── */

test.test('generateHintLabels: 0 elements returns empty array', function () {
  assert.deepEqual(vimNavLogic.generateHintLabels(0), [])
})

test.test('generateHintLabels: 1 element returns one single-char label', function () {
  var labels = vimNavLogic.generateHintLabels(1)
  assert.equal(labels.length, 1)
  assert.equal(labels[0].length, 1)
})

test.test('generateHintLabels: 14 elements – all 1-char, all unique', function () {
  var labels = vimNavLogic.generateHintLabels(14)
  assert.equal(labels.length, 14)
  assert.ok(labels.every(function (l) { return l.length === 1 }))
  assert.equal(new Set(labels).size, 14)
})

test.test('generateHintLabels: 15 elements – all 2-char, all unique', function () {
  /* 14^1 = 14 < 15, so minimum length is 2 */
  var labels = vimNavLogic.generateHintLabels(15)
  assert.equal(labels.length, 15)
  assert.ok(labels.every(function (l) { return l.length === 2 }))
  assert.equal(new Set(labels).size, 15)
})

test.test('generateHintLabels: 196 elements – all 2-char (14^2 = 196)', function () {
  var labels = vimNavLogic.generateHintLabels(196)
  assert.equal(labels.length, 196)
  assert.ok(labels.every(function (l) { return l.length === 2 }))
  assert.equal(new Set(labels).size, 196)
})

test.test('generateHintLabels: 197 elements – all 3-char', function () {
  /* 14^2 = 196 < 197, so minimum length is 3 */
  var labels = vimNavLogic.generateHintLabels(197)
  assert.equal(labels.length, 197)
  assert.ok(labels.every(function (l) { return l.length === 3 }))
  assert.equal(new Set(labels).size, 197)
})

test.test('generateHintLabels: 500 elements – all same length, all unique', function () {
  var labels = vimNavLogic.generateHintLabels(500)
  assert.equal(labels.length, 500)
  var len = labels[0].length
  assert.ok(labels.every(function (l) { return l.length === len }))
  assert.equal(new Set(labels).size, 500)
})

test.test('generateHintLabels: prefix-free because all labels same length', function () {
  /* Fixed-length labels over an alphabet are always prefix-free */
  var labels = vimNavLogic.generateHintLabels(50)
  for (var i = 0; i < labels.length; i++) {
    for (var j = 0; j < labels.length; j++) {
      if (i !== j) {
        assert.ok(
          !labels[i].startsWith(labels[j]) || labels[i] === labels[j],
          labels[i] + ' must not be a proper prefix of ' + labels[j]
        )
      }
    }
  }
})

test.test('generateHintLabels: only uses ALPHABET characters', function () {
  var alpha = vimNavLogic.ALPHABET
  var labels = vimNavLogic.generateHintLabels(100)
  labels.forEach(function (l) {
    for (var i = 0; i < l.length; i++) {
      assert.ok(alpha.indexOf(l[i]) !== -1, 'char "' + l[i] + '" not in ALPHABET')
    }
  })
})

/* ── narrowHints ──────────────────────────────────────────────────────────── */

test.test('narrowHints: returns labels starting with typed', function () {
  var labels = ['sa', 'sd', 'sf', 'as', 'ad']
  var result = vimNavLogic.narrowHints(labels, 's')
  assert.deepEqual(result, ['sa', 'sd', 'sf'])
})

test.test('narrowHints: exact match returns that label', function () {
  var labels = ['sa', 'sd', 'sf']
  assert.deepEqual(vimNavLogic.narrowHints(labels, 'sd'), ['sd'])
})

test.test('narrowHints: no match returns empty array', function () {
  assert.deepEqual(vimNavLogic.narrowHints(['sa', 'sd'], 'x'), [])
})

test.test('narrowHints: empty typed returns all labels', function () {
  var labels = ['sa', 'sd', 'sf']
  assert.deepEqual(vimNavLogic.narrowHints(labels, ''), labels)
})

/* ── processKey: single key ───────────────────────────────────────────────── */

test.test('processKey: single key j → done, seq j, count 1', function () {
  var r = vimNavLogic.processKey('', '', 'j')
  assert.equal(r.kind, 'done')
  assert.equal(r.seq, 'j')
  assert.equal(r.count, 1)
})

test.test('processKey: single key Escape → done, seq Escape', function () {
  var r = vimNavLogic.processKey('', '', 'Escape')
  assert.equal(r.kind, 'done')
  assert.equal(r.seq, 'Escape')
})

test.test('processKey: unknown key falls through as done (single key)', function () {
  var r = vimNavLogic.processKey('', '', 'z')
  assert.equal(r.kind, 'done')
  assert.equal(r.seq, 'z')
})

/* ── processKey: count prefix ─────────────────────────────────────────────── */

test.test('processKey: 5j – count 5, seq j', function () {
  var r = vimNavLogic.processKey('', '', '5')
  assert.equal(r.kind, 'digit')
  assert.equal(r.countBuf, '5')

  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'j')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'j')
  assert.equal(r2.count, 5)
})

test.test('processKey: 12k – count 12, seq k', function () {
  var r = vimNavLogic.processKey('', '', '1')
  assert.equal(r.kind, 'digit')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, '2')
  assert.equal(r.kind, 'digit')
  assert.equal(r.countBuf, '12')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'k')
  assert.equal(r.kind, 'done')
  assert.equal(r.count, 12)
})

test.test('processKey: leading 0 not treated as count start', function () {
  /* 0 alone with no prior digits is NOT a count prefix; it goes to dispatch as seq '0' */
  var r = vimNavLogic.processKey('', '', '0')
  assert.equal(r.kind, 'done')
  assert.equal(r.seq, '0')
})

test.test('processKey: 10j – count 10 via trailing zero', function () {
  var r = vimNavLogic.processKey('', '', '1')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, '0')
  assert.equal(r.kind, 'digit')
  assert.equal(r.countBuf, '10')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'j')
  assert.equal(r.kind, 'done')
  assert.equal(r.count, 10)
})

/* ── processKey: multi-key sequences ─────────────────────────────────────── */

test.test('processKey: g alone → pending', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  assert.equal(r.kind, 'pending')
  assert.equal(r.seqBuf, 'g')
})

test.test('processKey: gg → done, seq gg', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'g')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'gg')
  assert.equal(r2.count, 1)
})

test.test('processKey: gt → done, seq gt', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 't')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'gt')
})

test.test('processKey: gT → done, seq gT', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'T')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'gT')
})

test.test('processKey: g$ → done, seq g$', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, '$')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'g$')
})

test.test('processKey: yy → done, seq yy', function () {
  var r = vimNavLogic.processKey('', '', 'y')
  assert.equal(r.kind, 'pending')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'y')
  assert.equal(r2.kind, 'done')
  assert.equal(r2.seq, 'yy')
})

test.test('processKey: unknown g+z → kind unknown (falls through)', function () {
  var r = vimNavLogic.processKey('', '', 'g')
  var r2 = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'z')
  assert.equal(r2.kind, 'unknown')
})

test.test('processKey: count + multi-key: 3gt → count 3, seq gt', function () {
  var r = vimNavLogic.processKey('', '', '3')
  assert.equal(r.kind, 'digit')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, 'g')
  assert.equal(r.kind, 'pending')
  assert.equal(r.countBuf, '3')
  r = vimNavLogic.processKey(r.countBuf, r.seqBuf, 't')
  assert.equal(r.kind, 'done')
  assert.equal(r.seq, 'gt')
  assert.equal(r.count, 3)
})
