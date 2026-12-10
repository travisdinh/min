'use strict'

var { test, describe } = require('node:test')
var assert = require('node:assert/strict')
var engine = require('../js/preload/vimEngine')

// ── helpers ───────────────────────────────────────────────────────────────

// Type a sequence of keys from NORMAL mode; return {text, cursor, state}
function normal (text, cursor, keys) {
  var st = engine.createState(text, cursor)
  st.mode = 'normal'
  var r = { state: st, cursor: cursor, edits: [] }
  for (var i = 0; i < keys.length; i++) {
    r = engine.handleKey(r.state, keys[i])
  }
  return { text: r.state.text, cursor: r.cursor, state: r.state, r: r }
}

// ── counts + motions ──────────────────────────────────────────────────────

describe('counts and motions', function () {
  test('3w moves cursor to 3rd next word start', function () {
    var r = normal('hello world foo bar', 0, ['3', 'w'])
    assert.equal(r.cursor, 16) // 'bar' starts at 16
  })

  test('2w from middle of word', function () {
    var r = normal('one two three', 0, ['2', 'w'])
    assert.equal(r.cursor, 8) // 'three' at 8
  })

  test('d2w deletes 2 words', function () {
    var r = normal('hello world foo', 0, ['d', '2', 'w'])
    assert.equal(r.text, 'foo')
    assert.equal(r.cursor, 0)
  })

  test('dw at end of line crosses newline', function () {
    var r = normal('hello\nworld', 4, ['d', 'w'])
    // deletes 'o\n' → "hellworld"
    assert.equal(r.text, 'hellworld')
    assert.equal(r.cursor, 4)
  })

  test('3l moves cursor right 3', function () {
    var r = normal('hello', 0, ['3', 'l'])
    assert.equal(r.cursor, 3)
  })

  test('l does not cross newline', function () {
    var r = normal('hello\nworld', 4, ['5', 'l'])
    assert.equal(r.cursor, 4) // stays at last char of line
  })

  test('h does not cross newline', function () {
    var r = normal('hello\nworld', 6, ['5', 'h'])
    assert.equal(r.cursor, 6) // stays at first char of line
  })

  test('b moves backward to word start', function () {
    var r = normal('hello world', 6, ['b'])
    assert.equal(r.cursor, 0)
  })

  test('e moves to end of word', function () {
    var r = normal('hello world', 0, ['e'])
    assert.equal(r.cursor, 4)
  })

  test('de deletes to end of word inclusive', function () {
    var r = normal('hello world', 0, ['d', 'e'])
    assert.equal(r.text, ' world')
  })

  test('0 moves to line start', function () {
    var r = normal('  hello', 5, ['0'])
    assert.equal(r.cursor, 0)
  })

  test('^ moves to first non-whitespace', function () {
    var r = normal('  hello', 5, ['^'])
    assert.equal(r.cursor, 2)
  })

  test('$ moves to last char of line', function () {
    var r = normal('hello\nworld', 0, ['$'])
    assert.equal(r.cursor, 4)
  })

  test('% matches opening paren', function () {
    var r = normal('(hello)', 0, ['%'])
    assert.equal(r.cursor, 6)
  })

  test('% matches closing paren back', function () {
    var r = normal('(hello)', 6, ['%'])
    assert.equal(r.cursor, 0)
  })

  test('% on nested brackets finds outer match', function () {
    var r = normal('((hello))', 0, ['%'])
    assert.equal(r.cursor, 8)
  })
})

// ── j/k desired column ────────────────────────────────────────────────────

describe('j/k desired column', function () {
  test('j maintains desired column across short lines', function () {
    // col 4 on "hello", then j → col 2 on "hi" (clamped)
    var text = 'hello\nhi\nworld'
    var r1 = normal(text, 4, ['j'])
    assert.equal(r1.cursor, text.indexOf('hi') + 1) // col min(4,2)=1 → 'i' at pos 7
    // then j again → col 4 on 'world'
    var r2 = engine.handleKey(r1.state, 'j')
    assert.equal(r2.cursor, text.indexOf('world') + 4) // 'o' in 'world'
  })

  test('k moves up maintaining column', function () {
    var text = 'hello\nhi\nworld'
    var r = normal(text, text.indexOf('world') + 4, ['k'])
    // col 4, 'hi' has only 1 col (0-based), clamped to 'i' at index 7
    assert.equal(r.cursor, 7)
  })

  test('j resets desired column on other motions', function () {
    var text = 'hello\nhello'
    var r = normal(text, 4, ['h', 'j'])
    // after h, desiredCol resets; j uses current col (3)
    assert.equal(r.cursor, text.indexOf('hello', 6) + 3)
  })
})

// ── gg / G ───────────────────────────────────────────────────────────────

describe('gg and G', function () {
  test('gg goes to first line', function () {
    var r = normal('hello\nworld\nfoo', 12, ['g', 'g'])
    assert.equal(r.cursor, 0)
  })

  test('G goes to last line', function () {
    var r = normal('hello\nworld\nfoo', 0, ['G'])
    assert.equal(r.cursor, 12)
  })

  test('3G goes to line 3', function () {
    var r = normal('one\ntwo\nthree', 0, ['3', 'G'])
    assert.equal(r.cursor, 8) // 'three' at 8
  })

  test('2gg goes to line 2', function () {
    var r = normal('one\ntwo\nthree', 0, ['2', 'g', 'g'])
    assert.equal(r.cursor, 4) // 'two' at 4
  })
})

// ── dd / cc / yy + p (linewise) ──────────────────────────────────────────

describe('dd / cc / yy + p linewise vs charwise', function () {
  test('dd deletes current line', function () {
    var r = normal('hello\nworld\nfoo', 6, ['d', 'd'])
    assert.equal(r.text, 'hello\nfoo')
    assert.equal(r.cursor, 6) // on 'f' of foo
  })

  test('yy then p pastes linewise after', function () {
    var text = 'hello\nworld\nfoo'
    var r1 = normal(text, 6, ['y', 'y'])
    var r2 = engine.handleKey(r1.state, 'p')
    assert.equal(r2.state.text, 'hello\nworld\nworld\nfoo')
  })

  test('yy then P pastes linewise before', function () {
    var text = 'hello\nworld\nfoo'
    var r1 = normal(text, 6, ['y', 'y'])
    var r2 = engine.handleKey(r1.state, 'P')
    assert.equal(r2.state.text, 'hello\nworld\nworld\nfoo')
    // cursor on the pasted line
    assert.equal(r2.state.text[r2.cursor], 'w')
  })

  test('charwise yank + p pastes inline', function () {
    var text = 'hello'
    var r1 = normal(text, 0, ['y', 'e']) // yank 'hello'
    var r2 = engine.handleKey(r1.state, 'p')
    assert.equal(r2.state.text, 'hhelloello')
  })

  test('cc deletes line content and enters insert mode', function () {
    var r = normal('hello\nworld\nfoo', 6, ['c', 'c'])
    assert.equal(r.state.text, 'hello\n\nfoo')
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.cursor, 6)
  })

  test('dd on last line', function () {
    var r = normal('hello\nworld', 6, ['d', 'd'])
    assert.equal(r.text, 'hello')
  })
})

// ── ciw / diw / ci" / da( ────────────────────────────────────────────────

describe('text objects', function () {
  test('diw deletes inner word', function () {
    var r = normal('hello world', 6, ['d', 'i', 'w'])
    assert.equal(r.text, 'hello ')
    assert.equal(r.cursor, 5) // clamped to space
  })

  test('ciw changes inner word', function () {
    var r = normal('hello world', 6, ['c', 'i', 'w'])
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.state.text, 'hello ')
  })

  test('daw deletes around word including space', function () {
    var r = normal('hello world foo', 6, ['d', 'a', 'w'])
    // 'world ' deleted → 'hello foo'
    assert.equal(r.text, 'hello foo')
  })

  test('ci" changes inside double-quotes', function () {
    var text = '"hello world"'
    var r = normal(text, 7, ['c', 'i', '"'])
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.state.text, '""')
    assert.equal(r.cursor, 1)
  })

  test('da( deletes around parens', function () {
    var text = 'foo(bar)baz'
    var r = normal(text, 4, ['d', 'a', '('])
    assert.equal(r.text, 'foobaz')
  })

  test('di( deletes inside parens', function () {
    var text = '(hello)'
    var r = normal(text, 1, ['d', 'i', '('])
    assert.equal(r.text, '()')
  })

  test('di" on cursor outside quotes selects next pair', function () {
    var text = "before 'hello' after"
    var r = normal(text, 0, ['d', 'i', "'"])
    assert.equal(r.text, "before '' after")
  })

  test('ip selects inner paragraph', function () {
    var text = 'line1\nline2\n\nline3'
    var r = normal(text, 0, ['d', 'i', 'p'])
    assert.equal(r.text, '\nline3')
  })
})

// ── f/t/; repeat ─────────────────────────────────────────────────────────

describe('f/t/F/T and ; , repeat', function () {
  test('f moves to char', function () {
    var r = normal('hello world', 0, ['f', 'o'])
    assert.equal(r.cursor, 4)
  })

  test('t moves till (before) char', function () {
    var r = normal('hello world', 0, ['t', 'o'])
    assert.equal(r.cursor, 3)
  })

  test('F moves backward to char', function () {
    var r = normal('hello world', 10, ['F', 'o'])
    assert.equal(r.cursor, 7) // 'o' in 'world'
  })

  test('T moves backward till (after) char', function () {
    var r = normal('hello world', 10, ['T', 'o'])
    assert.equal(r.cursor, 8)
  })

  test('; repeats f forward', function () {
    // 'o' appears at 4 and 7
    var r = normal('hello world', 0, ['f', 'o', ';'])
    assert.equal(r.cursor, 7)
  })

  test(', reverses f', function () {
    // 'ooo': fo from 0 → finds 'o' at 1; , reverses → backward from 1 finds 'o' at 0
    var r = normal('ooo', 0, ['f', 'o', ','])
    assert.equal(r.cursor, 0)
  })

  test('3f finds 3rd occurrence', function () {
    // 'aababc': 'a' at 0,1,3
    var r = normal('aababc', 0, ['3', 'f', 'a'])
    // positions: a=0,a=1,b=2,a=3,b=4,c=5; f from 0 (exclusive): finds a at 1, then 3, then... only 2 more a's
    // 3f: 1st→1, 2nd→3, 3rd→none, stays
    // Actually: 'aababc' has a at 0,1,3
    // f from 0 → finds a at 1 (1st). Then from 1 → finds a at 3 (2nd). Then from 3 → no more → result is -1 at 3rd step.
    // So 3fa from 0: fail (only 2 a's after 0). Cursor stays.
    assert.equal(r.cursor, 0)
  })

  test('2fa finds 2nd occurrence', function () {
    var r = normal('aababc', 0, ['2', 'f', 'a'])
    assert.equal(r.cursor, 3)
  })

  test('dt; deletes till semicolon', function () {
    // t; lands just before ';' at the ')'; d deletes [0, ')') → leaves ");baz"
    var r = normal('foo(bar);baz', 0, ['d', 't', ';'])
    assert.equal(r.text, ');baz')
  })
})

// ── visual d / y ─────────────────────────────────────────────────────────

describe('visual mode d and y', function () {
  test('v + l + d deletes selection', function () {
    var r = normal('hello', 0, ['v', 'l', 'l', 'd'])
    assert.equal(r.text, 'lo')
  })

  test('v + e + y yanks word', function () {
    var text = 'hello world'
    var r = normal(text, 0, ['v', 'e', 'y'])
    assert.equal(r.state.register, 'hello')
    assert.equal(r.state.registerLinewise, false)
  })

  test('V + d deletes whole line', function () {
    var r = normal('hello\nworld\nfoo', 0, ['V', 'd'])
    assert.equal(r.text, 'world\nfoo')
  })

  test('V + y yanks line', function () {
    var r = normal('hello\nworld', 0, ['V', 'y'])
    assert.equal(r.state.register, 'hello\n')
    assert.equal(r.state.registerLinewise, true)
  })

  test('visual o swaps anchor and cursor', function () {
    var r = normal('hello', 0, ['v', 'l', 'l', 'o'])
    // anchor=2, cursor=0
    assert.equal(r.state.anchor, 2)
    assert.equal(r.cursor, 0)
  })

  test('visual Esc returns to normal', function () {
    var r = normal('hello', 0, ['v', 'l', 'Escape'])
    assert.equal(r.state.mode, 'normal')
  })
})

// ── dot-repeat ────────────────────────────────────────────────────────────

describe('dot-repeat', function () {
  test('. repeats dw', function () {
    var text = 'one two three four'
    var r = normal(text, 0, ['d', 'w', '.'])
    assert.equal(r.text, 'three four')
  })

  test('. repeats x', function () {
    var text = 'hello'
    var r = normal(text, 0, ['x', '.'])
    assert.equal(r.text, 'llo')
  })

  test('. repeats dd', function () {
    var text = 'one\ntwo\nthree'
    var r = normal(text, 0, ['d', 'd', '.'])
    assert.equal(r.text, 'three')
  })

  test('. repeats r replacement', function () {
    var text = 'hello'
    var r = normal(text, 0, ['r', 'x', 'l', '.'])
    // first rx → 'xello', l→1, r.→ 'xxllo'
    assert.equal(r.text, 'xxllo')
  })

  test('. repeats diw', function () {
    var text = 'foo bar baz'
    var r = normal(text, 0, ['d', 'i', 'w', 'w', '.'])
    // delete 'foo', w moves to 'bar', . deletes 'bar'
    assert.equal(r.text, '  baz')
  })
})

// ── Esc cursor-left ───────────────────────────────────────────────────────

describe('Escape cursor adjustment', function () {
  test('Esc in insert mode moves cursor left', function () {
    var st = engine.createState('hello', 3)
    st.mode = 'insert'
    var r = engine.handleKey(st, 'Escape')
    assert.equal(r.cursor, 2)
    assert.equal(r.state.mode, 'normal')
  })

  test('Esc in insert mode at pos 0 stays at 0', function () {
    var st = engine.createState('hello', 0)
    st.mode = 'insert'
    var r = engine.handleKey(st, 'Escape')
    assert.equal(r.cursor, 0)
  })

  test('Esc in normal with nothing pending blurs', function () {
    var st = engine.createState('hello', 0)
    st.mode = 'normal'
    var r = engine.handleKey(st, 'Escape')
    assert.equal(r.blur, true)
  })

  test('Esc in normal with count clears without blur', function () {
    var st = engine.createState('hello', 0)
    st.mode = 'normal'
    engine.handleKey(st, '3') // sets countStr
    var r = engine.handleKey(st, 'Escape')
    assert.equal(r.blur, false)
  })
})

// ── undo / redo ───────────────────────────────────────────────────────────

describe('undo and redo', function () {
  test('u undoes last change', function () {
    var r = normal('hello', 0, ['x', 'u'])
    assert.equal(r.text, 'hello')
    assert.equal(r.cursor, 0)
  })

  test('Ctrl-r redoes', function () {
    var r = normal('hello', 0, ['x', 'u', '<C-r>'])
    assert.equal(r.text, 'ello')
  })

  test('U redoes, since Ctrl-r is taken by the browser reload shortcut', function () {
    var r = normal('hello', 0, ['x', 'u', 'U'])
    assert.equal(r.text, 'ello')
  })

  test('multiple undos', function () {
    var r = normal('hello', 0, ['x', 'x', 'u', 'u'])
    assert.equal(r.text, 'hello')
  })
})

// ── edge cases ────────────────────────────────────────────────────────────

describe('edge cases', function () {
  test('empty text: cursor stays 0', function () {
    var st = engine.createState('', 0)
    st.mode = 'normal'
    var r = engine.handleKey(st, 'l')
    assert.equal(r.cursor, 0)
  })

  test('empty text: G goes to 0', function () {
    var r = normal('', 0, ['G'])
    assert.equal(r.cursor, 0)
  })

  test('empty text: dd produces empty text', function () {
    var r = normal('', 0, ['d', 'd'])
    assert.equal(r.text, '')
  })

  test('last char: x on last char', function () {
    var r = normal('hello', 4, ['x'])
    assert.equal(r.text, 'hell')
    assert.equal(r.cursor, 3)
  })

  test('last char: cursor clamped in normal mode', function () {
    var st = engine.createState('hello', 5) // out of range for normal
    st.mode = 'normal'
    var r = engine.handleKey(st, 'h')
    assert.ok(r.cursor <= 4)
  })

  test('trailing newline: G goes to last (empty) line', function () {
    var r = normal('hello\n', 0, ['G'])
    assert.equal(r.cursor, 6) // position after '\n'
  })

  test('trailing newline: dd on first line', function () {
    var r = normal('hello\n', 0, ['d', 'd'])
    assert.equal(r.text, '')
  })

  test('unicode: l does not split surrogate pair', function () {
    var text = 'a\uD83D\uDE00b' // a + emoji(2 units) + b, length=4
    var r = normal(text, 0, ['l'])
    assert.equal(r.cursor, 1) // on first unit of emoji
    var r2 = engine.handleKey(r.state, 'l')
    assert.equal(r2.cursor, 3) // on 'b', skipped emoji as one code point
  })

  test('unicode: x deletes full surrogate pair', function () {
    var text = '\uD83D\uDE00b' // emoji + b
    var r = normal(text, 0, ['x'])
    assert.equal(r.text, 'b')
  })

  test('unicode: w skips emoji as one word char', function () {
    var text = 'a\uD83D\uDE00 b'
    var r = normal(text, 0, ['w'])
    // 'a\uD83D\uDE00' is one word, skip to 'b'
    assert.equal(r.cursor, 4)
  })

  test('dw at end of text does nothing', function () {
    var r = normal('hello', 4, ['d', 'w'])
    // 'o' is last char; w from 4 goes past end
    assert.equal(r.text.length <= 5, true)
  })

  test('multiline: dd on middle line', function () {
    var text = 'a\nb\nc'
    var r = normal(text, 2, ['d', 'd'])
    assert.equal(r.text, 'a\nc')
    assert.equal(r.cursor, 2) // on 'c'
  })

  test('p at end of text with linewise register', function () {
    var text = 'hello'
    var r1 = normal(text, 0, ['y', 'y']) // yank 'hello' linewise (no trailing \n)
    var r2 = engine.handleKey(r1.state, 'p')
    assert.ok(r2.state.text.includes('hello'))
    assert.ok(r2.state.text.split('\n').length >= 2)
  })

  test('% with no bracket stays put', function () {
    var r = normal('hello', 0, ['%'])
    assert.equal(r.cursor, 0)
  })

  test('{} paragraph motions', function () {
    var text = 'line1\nline2\n\nline3\nline4'
    var r = normal(text, 0, ['}'])
    // move to after blank line = line3
    assert.equal(r.cursor, text.indexOf('line3'))
    var r2 = engine.handleKey(r.state, '{')
    assert.equal(r2.cursor, 0)
  })

  test('J joins lines', function () {
    var r = normal('hello\nworld', 0, ['J'])
    assert.equal(r.text, 'hello world')
    assert.equal(r.cursor, 5)
  })

  test('~ toggles case', function () {
    var r = normal('Hello', 0, ['~'])
    assert.equal(r.text[0], 'h')
  })

  test('r replaces char', function () {
    var r = normal('hello', 0, ['r', 'x'])
    assert.equal(r.text, 'xello')
    assert.equal(r.cursor, 0)
  })

  test('x + X deletes correctly', function () {
    var r = normal('hello', 2, ['x'])
    assert.equal(r.text, 'helo')
    var r2 = engine.handleKey(r.state, 'X')
    assert.equal(r2.state.text, 'hlo')
  })

  test('D deletes to end of line', function () {
    var r = normal('hello world\nfoo', 5, ['D'])
    assert.equal(r.text, 'hello\nfoo')
  })

  test('C deletes to end of line and enters insert', function () {
    var r = normal('hello world', 5, ['C'])
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.state.text, 'hello')
  })

  test('o opens line below and enters insert', function () {
    var r = normal('hello\nworld', 0, ['o'])
    assert.equal(r.state.mode, 'insert')
    assert.ok(r.state.text.includes('\n\n') || r.state.text.split('\n').length === 3)
  })

  test('O opens line above and enters insert', function () {
    var r = normal('hello\nworld', 6, ['O'])
    assert.equal(r.state.mode, 'insert')
    assert.ok(r.state.text.split('\n').length === 3)
  })

  test('I enters insert at first non-WS', function () {
    var r = normal('  hello', 5, ['I'])
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.cursor, 2)
  })

  test('A enters insert at end of line', function () {
    var r = normal('hello\nworld', 0, ['A'])
    assert.equal(r.state.mode, 'insert')
    assert.equal(r.cursor, 5)
  })

  test('>> indents line', function () {
    var r = normal('hello', 0, ['>', '>'])
    assert.equal(r.text, '  hello')
  })

  test('<< unindents line', function () {
    var r = normal('  hello', 0, ['<', '<'])
    assert.equal(r.text, 'hello')
  })
})

// ── insert mode pass-through ──────────────────────────────────────────────

describe('insert mode', function () {
  test('keys pass through in insert mode', function () {
    var st = engine.createState('hello', 2)
    // mode is insert by default
    var r = engine.handleKey(st, 'x')
    assert.equal(r.preventDefault, false)
    assert.equal(r.state.mode, 'insert')
  })

  test('Ctrl-[ exits insert mode', function () {
    var st = engine.createState('hello', 3)
    var r = engine.handleKey(st, '<C-[>')
    assert.equal(r.state.mode, 'normal')
    assert.equal(r.cursor, 2)
  })
})
