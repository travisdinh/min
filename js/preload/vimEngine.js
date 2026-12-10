/*
 * vimEngine — pure text state machine for modal vim editing.
 *
 * API:
 *   createState(text, cursor)  → state (mode: 'insert')
 *   handleKey(state, key)      → result
 *
 * Key format: printable chars ('h','x','5'…), 'Escape', '<C-r>', '<C-[>', '<CR>'
 *
 * Result:
 *   state          same object, updated
 *   edits          [{start,end,insert}] descending by start — apply right→left
 *   cursor         new cursor position (code-unit index after edits)
 *   selection      {start,end}|null — for visual display
 *   selectionLine  true in V-line mode
 *   yankedText     string|null
 *   preventDefault bool
 *   blur           bool
 *
 * Supported:
 *   Navigation: h j k l  w W b B e E  0 ^ $  gg G  f F t T ; ,  % { }  <CR>
 *   Operators:  d c y  with motions and text objects; >> <<
 *   Text objects: iw aw iW aW i" a" i' a' i` a` i( a( ib i[ a[ i{ a{ ip
 *   Actions: x X D C s S Y  p P  u <C-r> U (redo)  .  r  ~  J  i a I A o O  v V
 *   Visual: d c y > < o  motions  text-objects  Esc
 *   Insert: Esc / <C-[> returns to normal; all other keys pass through
 *
 * Known limits:
 *   · Dot-repeat of c-commands does not replay the typed insert-mode text
 *   · p reads the engine register, not the OS clipboard
 *   · Only the unnamed register; no marks, search, macros, or visual-block
 */
var vimEngine = (function () {
  // ── code-point navigation ─────────────────────────────────────────────────

  function cpSize (str, i) {
    var c = str.charCodeAt(i)
    return (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) ? 2 : 1
  }

  function nextCp (str, i) {
    return i < str.length ? i + cpSize(str, i) : i
  }

  function prevCp (str, i) {
    if (i <= 0) return 0
    var p = i - 1
    if (p > 0 && (str.charCodeAt(p) & 0xFC00) === 0xDC00) p--
    return p
  }

  function cpLen (str) {
    var n = 0; var i = 0
    while (i < str.length) { i = nextCp(str, i); n++ }
    return n
  }

  function charAt (str, i) {
    return str.slice(i, i + cpSize(str, i))
  }

  // ── line helpers ──────────────────────────────────────────────────────────

  function lineStart (text, pos) {
    var i = pos
    while (i > 0 && text[i - 1] !== '\n') i--
    return i
  }

  function lineEnd (text, pos) {
    var i = pos
    while (i < text.length && text[i] !== '\n') i++
    return i
  }

  function colOf (text, pos) {
    return cpLen(text.slice(lineStart(text, pos), pos))
  }

  function lineOf (text, pos) {
    var n = 0
    for (var i = 0; i < pos; i++) if (text[i] === '\n') n++
    return n
  }

  function lineCount (text) {
    var n = 1
    for (var i = 0; i < text.length; i++) if (text[i] === '\n') n++
    return n
  }

  function nthLineStart (text, n) {
    if (n <= 0) return 0
    var i = -1; var l = 0
    while (l < n) {
      i = text.indexOf('\n', i + 1)
      if (i < 0) return text.length
      l++
    }
    return i + 1
  }

  function colToPos (text, ls, col) {
    var i = ls; var c = 0
    while (c < col && i < text.length && text[i] !== '\n') { i = nextCp(text, i); c++ }
    return i
  }

  function firstNonWS (text, pos) {
    var ls = lineStart(text, pos)
    var le = lineEnd(text, pos)
    var i = ls
    while (i < le && (text[i] === ' ' || text[i] === '\t')) i++
    return i
  }

  // clamp to valid normal-mode position (not past the last char of a non-empty line)
  function clampNormal (text, pos) {
    if (text.length === 0) return 0
    var le = lineEnd(text, pos)
    var ls = lineStart(text, pos)
    if (pos >= le && le > ls) pos = prevCp(text, le)
    if (pos < 0) pos = 0
    if (pos > text.length) pos = text.length
    return pos
  }

  // ── character classification ──────────────────────────────────────────────

  function isWS (ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
  }

  function isWordCh (ch) {
    return /^[A-Za-z0-9_]$/.test(ch) || ch.length > 1
  }

  function charCls (ch) {
    return isWS(ch) ? 0 : isWordCh(ch) ? 1 : 2
  }

  // ── word motions ──────────────────────────────────────────────────────────

  function motionW (text, pos, big) {
    if (pos >= text.length) return pos
    var ch = charAt(text, pos)
    if (!isWS(ch)) {
      var cls = big ? 1 : charCls(ch)
      while (pos < text.length) {
        var cc = charAt(text, pos)
        if (isWS(cc) || (!big && charCls(cc) !== cls)) break
        pos = nextCp(text, pos)
      }
    }
    while (pos < text.length && isWS(charAt(text, pos))) pos = nextCp(text, pos)
    return pos
  }

  function motionB (text, pos, big) {
    if (pos === 0) return 0
    pos = prevCp(text, pos)
    while (pos > 0 && isWS(charAt(text, pos))) pos = prevCp(text, pos)
    if (isWS(charAt(text, pos))) return 0
    var cls = big ? 1 : charCls(charAt(text, pos))
    while (pos > 0) {
      var prev = prevCp(text, pos)
      var pch = charAt(text, prev)
      if (isWS(pch) || (!big && charCls(pch) !== cls)) break
      pos = prev
    }
    return pos
  }

  function motionE (text, pos, big) {
    var nx = nextCp(text, pos)
    while (nx < text.length && isWS(charAt(text, nx))) nx = nextCp(text, nx)
    if (nx >= text.length) return pos
    var cls = big ? 1 : charCls(charAt(text, nx))
    pos = nx
    for (;;) {
      var nx2 = nextCp(text, pos)
      if (nx2 >= text.length) break
      var nc = charAt(text, nx2)
      if (isWS(nc) || (!big && charCls(nc) !== cls)) break
      pos = nx2
    }
    return pos
  }

  // ── f/t single-find (from pos, exclusive) ────────────────────────────────

  function findOnLine (text, pos, ch, forward) {
    var le = lineEnd(text, pos)
    var ls = lineStart(text, pos)
    if (forward) {
      var i = nextCp(text, pos)
      while (i < le) {
        if (charAt(text, i) === ch) return i
        i = nextCp(text, i)
      }
    } else {
      var j = pos > ls ? prevCp(text, pos) : -1
      while (j >= ls) {
        if (charAt(text, j) === ch) return j
        if (j === ls) break
        j = prevCp(text, j)
      }
    }
    return -1
  }

  // ── percent / bracket matching ────────────────────────────────────────────

  var OPEN_CLOSE = { '(': ')', '[': ']', '{': '}' }
  var CLOSE_OPEN = { ')': '(', ']': '[', '}': '{' }

  function motionPercent (text, pos) {
    var ch = charAt(text, pos)
    var depth, i, j
    if (OPEN_CLOSE[ch]) {
      var close = OPEN_CLOSE[ch]
      depth = 1; i = nextCp(text, pos)
      while (i < text.length && depth > 0) {
        var c = charAt(text, i)
        if (c === ch) depth++
        else if (c === close && --depth === 0) return i
        i = nextCp(text, i)
      }
    } else if (CLOSE_OPEN[ch]) {
      var open = CLOSE_OPEN[ch]
      depth = 1; j = pos > 0 ? prevCp(text, pos) : -1
      while (j >= 0 && depth > 0) {
        var c2 = charAt(text, j)
        if (c2 === ch) depth++
        else if (c2 === open && --depth === 0) return j
        if (j === 0) break
        j = prevCp(text, j)
      }
    } else {
      // scan forward on this line for a bracket to jump from
      var le = lineEnd(text, pos)
      var k = pos
      while (k < le) {
        if (OPEN_CLOSE[charAt(text, k)] || CLOSE_OPEN[charAt(text, k)]) return motionPercent(text, k)
        k = nextCp(text, k)
      }
    }
    return pos
  }

  // ── paragraph motions ─────────────────────────────────────────────────────

  function motionParaNext (text, pos) {
    var lines = text.split('\n')
    var ln = lineOf(text, pos)
    var i = ln
    while (i < lines.length - 1 && lines[i].length > 0) i++
    while (i < lines.length - 1 && lines[i].length === 0) i++
    return nthLineStart(text, i)
  }

  function motionParaPrev (text, pos) {
    var lines = text.split('\n')
    var ln = lineOf(text, pos)
    if (ln === 0) return 0
    var i = ln
    // if on a non-blank line, step up once to leave the current paragraph
    if (lines[i].length > 0) i--
    // skip blank lines going up
    while (i > 0 && lines[i].length === 0) i--
    // skip non-blank lines going up to reach the start of the previous paragraph
    while (i > 0 && lines[i - 1].length > 0) i--
    return nthLineStart(text, i)
  }

  // ── text objects ──────────────────────────────────────────────────────────

  function textObjWord (text, pos, around, big) {
    if (text.length === 0) return { start: 0, end: 0 }
    var cp = Math.min(pos, text.length - 1)
    var ch = charAt(text, cp)
    var cls = big ? (isWS(ch) ? 0 : 1) : charCls(ch)
    var start = pos; var end = pos
    if (cls === 0 && !around) {
      while (start < text.length && isWS(charAt(text, start))) start = nextCp(text, start)
      end = start
      if (start >= text.length) return { start: start, end: start }
      cls = big ? 1 : charCls(charAt(text, start))
    }
    while (start > 0) {
      var prev = prevCp(text, start)
      var pch = charAt(text, prev)
      if (big ? isWS(pch) : charCls(pch) !== cls) break
      start = prev
    }
    while (end < text.length) {
      var ech = charAt(text, end)
      if (big ? isWS(ech) : charCls(ech) !== cls) break
      end = nextCp(text, end)
    }
    if (around) {
      var origEnd = end
      while (end < text.length && isWS(charAt(text, end)) && charAt(text, end) !== '\n') end = nextCp(text, end)
      if (end === origEnd && start > 0) {
        while (start > 0) {
          var p2 = prevCp(text, start)
          var c2 = charAt(text, p2)
          if (!isWS(c2) || c2 === '\n') break
          start = p2
        }
      }
    }
    return { start: start, end: end }
  }

  function textObjQuote (text, pos, around, quote) {
    var ls = lineStart(text, pos)
    var le = lineEnd(text, pos)
    var pairs = []; var openPos = -1
    var i = ls
    while (i < le) {
      if (charAt(text, i) === quote) {
        if (openPos < 0) { openPos = i } else { pairs.push({ open: openPos, close: i }); openPos = -1 }
      }
      i = nextCp(text, i)
    }
    for (var pi = 0; pi < pairs.length; pi++) {
      var p = pairs[pi]
      if (p.open <= pos && pos <= p.close) {
        return around
          ? { start: p.open, end: nextCp(text, p.close) }
          : { start: nextCp(text, p.open), end: p.close }
      }
    }
    for (var pi2 = 0; pi2 < pairs.length; pi2++) {
      var p2 = pairs[pi2]
      if (p2.open > pos) {
        return around
          ? { start: p2.open, end: nextCp(text, p2.close) }
          : { start: nextCp(text, p2.open), end: p2.close }
      }
    }
    return null
  }

  function textObjBracket (text, pos, around, open) {
    var CLOSE_BR = { '(': ')', '[': ']', '{': '}' }
    var close = CLOSE_BR[open]
    var chAtPos = charAt(text, pos)
    var start, i, sc, depth
    if (chAtPos === open) {
      start = pos
    } else {
      depth = 0
      i = chAtPos === close ? (pos > 0 ? prevCp(text, pos) : -1) : pos
      start = -1
      while (i >= 0) {
        sc = charAt(text, i)
        if (sc === close) {
          depth++
        } else if (sc === open) {
          if (depth === 0) { start = i; break }
          depth--
        }
        if (i === 0) break
        i = prevCp(text, i)
      }
      if (start < 0) return null
    }
    var j = nextCp(text, start)
    var depth2 = 1
    while (j < text.length && depth2 > 0) {
      var ec = charAt(text, j)
      if (ec === open) depth2++
      else if (ec === close) depth2--
      if (depth2 > 0) j = nextCp(text, j)
    }
    if (depth2 !== 0) return null
    return around
      ? { start: start, end: nextCp(text, j) }
      : { start: nextCp(text, start), end: j }
  }

  function textObjParagraph (text, pos) {
    var lines = text.split('\n')
    var ln = lineOf(text, pos)
    var onBlank = lines[ln].length === 0
    var start = ln; var end = ln
    if (!onBlank) {
      while (start > 0 && lines[start - 1].length > 0) start--
      while (end < lines.length - 1 && lines[end + 1].length > 0) end++
    } else {
      while (start > 0 && lines[start - 1].length === 0) start--
      while (end < lines.length - 1 && lines[end + 1].length === 0) end++
    }
    var from = nthLineStart(text, start)
    var toLe = lineEnd(text, nthLineStart(text, end))
    return { start: from, end: toLe < text.length ? toLe + 1 : toLe }
  }

  function resolveTextObj (text, pos, inner, key) {
    switch (key) {
      case 'w': return textObjWord(text, pos, !inner, false)
      case 'W': return textObjWord(text, pos, !inner, true)
      case '"': return textObjQuote(text, pos, !inner, '"')
      case "'": return textObjQuote(text, pos, !inner, "'")
      case '`': return textObjQuote(text, pos, !inner, '`')
      case '(': case ')': case 'b': return textObjBracket(text, pos, !inner, '(')
      case '[': case ']': return textObjBracket(text, pos, !inner, '[')
      case '{': case '}': case 'B': return textObjBracket(text, pos, !inner, '{')
      case 'p': return textObjParagraph(text, pos)
    }
    return null
  }

  // ── operator application ──────────────────────────────────────────────────

  // Core: apply op over already-normalised [from, to) range
  function doOp (text, op, from, to, linewise) {
    var yanked = text.slice(from, to)
    if (op === 'y') {
      return { edits: [], cursor: from, yanked: yanked, linewise: linewise, enterInsert: false }
    }
    var newText = text.slice(0, from) + text.slice(to)
    var cursor = from > newText.length ? newText.length : from
    if (op !== 'c') cursor = clampNormal(newText, cursor)
    if (linewise && op === 'd') cursor = firstNonWS(newText, cursor)
    return {
      edits: [{ start: from, end: to, insert: '' }],
      cursor: cursor,
      yanked: yanked,
      linewise: linewise,
      enterInsert: op === 'c'
    }
  }

  // Apply op from cursor to motionPos (inclusive/exclusive, possibly linewise)
  function applyOpMotion (text, cursorPos, op, motionPos, inclusive, linewise) {
    var from = cursorPos; var to = motionPos
    if (from > to) { var tmp = from; from = to; to = tmp }
    if (linewise) {
      from = lineStart(text, from)
      var le = lineEnd(text, to)
      if (le < text.length) {
        to = le + 1
      } else if (from > 0) {
        from = from - 1 // include preceding '\n' when range reaches end of file
        to = le
      } else {
        to = le
      }
    } else if (inclusive) {
      to = nextCp(text, to)
    }
    return doOp(text, op, from, to, linewise)
  }

  // ── indent helpers ────────────────────────────────────────────────────────

  function indentLines (text, fromLn, toLn, unindent) {
    var lines = text.split('\n')
    var edits = []
    for (var ln = fromLn; ln <= toLn && ln < lines.length; ln++) {
      var ls = nthLineStart(text, ln)
      if (unindent) {
        if (lines[ln].slice(0, 2) === '  ') edits.push({ start: ls, end: ls + 2, insert: '' })
        else if (lines[ln][0] === '\t') edits.push({ start: ls, end: ls + 1, insert: '' })
      } else {
        edits.push({ start: ls, end: ls, insert: '  ' })
      }
    }
    return edits
  }

  // ── apply edits to text ───────────────────────────────────────────────────

  function applyEdits (text, edits) {
    if (!edits || edits.length === 0) return text
    var sorted = edits.slice().sort(function (a, b) { return b.start - a.start })
    var result = text
    for (var i = 0; i < sorted.length; i++) {
      var e = sorted[i]
      result = result.slice(0, e.start) + e.insert + result.slice(e.end)
    }
    return result
  }

  // ── history ───────────────────────────────────────────────────────────────

  var MAX_HIST = 100

  function saveToHistory (st) {
    st.history.push({ text: st.text, cursor: st.cursor })
    if (st.history.length > MAX_HIST) st.history.shift()
    st.future = []
  }

  // ── state ─────────────────────────────────────────────────────────────────

  function createState (text, cursor) {
    var t = typeof text === 'string' ? text : ''
    var c = typeof cursor === 'number' ? cursor : 0
    return {
      text: t,
      cursor: c,
      anchor: c,
      mode: 'insert',
      countStr: '',
      operator: null,
      pending: '',
      register: '',
      registerLinewise: false,
      lastFT: null,
      lastChange: null,
      history: [],
      future: [],
      desiredCol: -1
    }
  }

  function getCount (st) {
    var n = parseInt(st.countStr, 10)
    return n > 0 ? n : 1
  }

  function resetCmd (st) {
    st.countStr = ''; st.operator = null; st.pending = ''
  }

  function mkResult (st, edits, cursor, opts) {
    opts = opts || {}
    return {
      state: st,
      edits: edits || [],
      cursor: cursor,
      selection: opts.sel || null,
      selectionLine: opts.selLine || false,
      yankedText: opts.yanked || null,
      preventDefault: opts.pdp !== false,
      blur: opts.blur || false
    }
  }

  function commitOp (st, r, op) {
    // shared post-operator bookkeeping
    saveToHistory(st)
    st.register = r.yanked; st.registerLinewise = r.linewise
    if (op !== 'y') st.text = applyEdits(st.text, r.edits)
    st.cursor = r.cursor
    if (r.enterInsert) st.mode = 'insert'
  }

  // ── paste ─────────────────────────────────────────────────────────────────

  function doPaste (st, after) {
    var text = st.text; var reg = st.register; var pos = st.cursor
    if (!reg) return null
    var insertAt, pasteStr, newText, newCursor
    if (st.registerLinewise) {
      var le = lineEnd(text, pos)
      if (after) {
        if (le >= text.length) {
          // last line without trailing newline
          var regContent = reg.endsWith('\n') ? reg.slice(0, -1) : reg
          pasteStr = '\n' + regContent
          insertAt = le
          newText = text + pasteStr
          newCursor = firstNonWS(newText, insertAt + 1)
        } else {
          insertAt = le + 1
          pasteStr = reg.endsWith('\n') ? reg : reg + '\n'
          newText = text.slice(0, insertAt) + pasteStr + text.slice(insertAt)
          newCursor = firstNonWS(newText, insertAt)
        }
      } else {
        insertAt = lineStart(text, pos)
        pasteStr = reg.endsWith('\n') ? reg : reg + '\n'
        newText = text.slice(0, insertAt) + pasteStr + text.slice(insertAt)
        newCursor = firstNonWS(newText, insertAt)
      }
      return { edits: [{ start: insertAt, end: insertAt, insert: pasteStr }], cursor: newCursor }
    }
    // charwise
    insertAt = (after && pos < text.length) ? nextCp(text, pos) : pos
    newText = text.slice(0, insertAt) + reg + text.slice(insertAt)
    // cursor lands on last code point of pasted text
    newCursor = reg.length > 0 ? prevCp(newText, insertAt + reg.length) : insertAt
    newCursor = clampNormal(newText, newCursor)
    return { edits: [{ start: insertAt, end: insertAt, insert: reg }], cursor: newCursor }
  }

  // ── dot-repeat ────────────────────────────────────────────────────────────

  function saveChange (st, type, extra) {
    st.lastChange = Object.assign({ type: type }, extra || {})
  }

  // ── j/k with desired column ───────────────────────────────────────────────

  function doJK (text, pos, n, desiredCol, down) {
    var col = desiredCol >= 0 ? desiredCol : colOf(text, pos)
    for (var i = 0; i < n; i++) {
      if (down) {
        var le = lineEnd(text, pos)
        if (le >= text.length) break
        pos = le + 1
      } else {
        var ls = lineStart(text, pos)
        if (ls === 0) break
        pos = ls - 1
      }
    }
    var ls2 = lineStart(text, pos)
    var le2 = lineEnd(text, pos)
    var t = colToPos(text, ls2, col)
    if (t >= le2 && le2 > ls2) t = prevCp(text, le2)
    return { pos: t, col: col }
  }

  // ── visual selection range ────────────────────────────────────────────────

  function visualSel (st) {
    var lo = Math.min(st.anchor, st.cursor)
    var hi = Math.max(st.anchor, st.cursor)
    if (st.mode === 'visualLine') {
      var le = lineEnd(st.text, hi)
      return { from: lineStart(st.text, lo), to: le < st.text.length ? le + 1 : le, linewise: true }
    }
    return { from: lo, to: nextCp(st.text, hi), linewise: false }
  }

  // ── pure motion dispatch (normal + visual share these) ────────────────────

  function doMotion (text, pos, key, n, st) {
    // Returns {pos, inclusive, linewise, col?} or null
    var p, i, r
    switch (key) {
      case 'h':
        p = pos
        for (i = 0; i < n; i++) { if (p <= lineStart(text, p)) break; p = prevCp(text, p) }
        return { pos: p, inclusive: false, linewise: false }

      case 'l':
        p = pos
        for (i = 0; i < n; i++) {
          var nx = nextCp(text, p)
          if (nx >= lineEnd(text, p)) break
          p = nx
        }
        return { pos: p, inclusive: false, linewise: false }

      case 'j':
        r = doJK(text, pos, n, st.desiredCol, true)
        return { pos: r.pos, col: r.col, inclusive: false, linewise: true }

      case 'k':
        r = doJK(text, pos, n, st.desiredCol, false)
        return { pos: r.pos, col: r.col, inclusive: false, linewise: true }

      case 'w':
        p = pos; for (i = 0; i < n; i++) p = motionW(text, p, false)
        return { pos: p, inclusive: false, linewise: false }

      case 'W':
        p = pos; for (i = 0; i < n; i++) p = motionW(text, p, true)
        return { pos: p, inclusive: false, linewise: false }

      case 'b':
        p = pos; for (i = 0; i < n; i++) p = motionB(text, p, false)
        return { pos: p, inclusive: false, linewise: false }

      case 'B':
        p = pos; for (i = 0; i < n; i++) p = motionB(text, p, true)
        return { pos: p, inclusive: false, linewise: false }

      case 'e':
        p = pos; for (i = 0; i < n; i++) p = motionE(text, p, false)
        return { pos: p, inclusive: true, linewise: false }

      case 'E':
        p = pos; for (i = 0; i < n; i++) p = motionE(text, p, true)
        return { pos: p, inclusive: true, linewise: false }

      case '0':
        return { pos: lineStart(text, pos), inclusive: false, linewise: false }

      case '^':
        return { pos: firstNonWS(text, pos), inclusive: false, linewise: false }

      case '$':
        p = pos
        for (i = 1; i < n; i++) { var le3 = lineEnd(text, p); if (le3 < text.length) p = le3 + 1 }
        var le4 = lineEnd(text, p)
        var ls4 = lineStart(text, p)
        return { pos: le4 > ls4 ? prevCp(text, le4) : le4, inclusive: true, linewise: false }

      case 'G':
        var gN = st.countStr !== '' ? n : lineCount(text)
        var gLine = Math.max(0, Math.min(gN - 1, lineCount(text) - 1))
        return { pos: firstNonWS(text, nthLineStart(text, gLine)), inclusive: false, linewise: true }

      case '%':
        return { pos: motionPercent(text, pos), inclusive: true, linewise: false }

      case '{':
        p = pos; for (i = 0; i < n; i++) p = motionParaPrev(text, p)
        return { pos: p, inclusive: false, linewise: false }

      case '}':
        p = pos; for (i = 0; i < n; i++) p = motionParaNext(text, p)
        return { pos: p, inclusive: false, linewise: false }

      case '<CR>':
        p = pos
        for (i = 0; i < n; i++) { var le5 = lineEnd(text, p); if (le5 >= text.length) break; p = le5 + 1 }
        return { pos: firstNonWS(text, p), inclusive: false, linewise: true }
    }
    return null
  }

  // ── insert mode ───────────────────────────────────────────────────────────

  function handleInsert (st, key) {
    if (key === 'Escape' || key === '<C-[>') {
      st.mode = 'normal'
      var back = prevCp(st.text, st.cursor)
      st.cursor = clampNormal(st.text, back < st.cursor ? back : st.cursor)
      st.anchor = st.cursor
      return mkResult(st, [], st.cursor)
    }
    return mkResult(st, [], st.cursor, { pdp: false })
  }

  // ── visual mode ───────────────────────────────────────────────────────────

  function handleVisual (st, key) {
    var text = st.text; var pos = st.cursor; var n = getCount(st)
    var vSel

    // pending: 'g' prefix
    if (st.pending === 'g') {
      var gCount = getCount(st)
      var gHad = st.countStr !== ''
      resetCmd(st)
      if (key === 'g') {
        var gLine = gHad ? gCount - 1 : 0
        gLine = Math.max(0, Math.min(gLine, lineCount(text) - 1))
        st.cursor = firstNonWS(text, nthLineStart(text, gLine))
        vSel = visualSel(st)
        return mkResult(st, [], st.cursor, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
      }
      return mkResult(st, [], pos)
    }

    // pending: f/t/F/T
    if (st.pending === 'f' || st.pending === 'F' || st.pending === 't' || st.pending === 'T') {
      var ftKey2 = st.pending; var ftN2 = getCount(st)
      resetCmd(st)
      var ftFwd2 = ftKey2 === 'f' || ftKey2 === 't'
      var ftTill2 = ftKey2 === 't' || ftKey2 === 'T'
      var ftCur2 = pos
      for (var ftI2 = 0; ftI2 < ftN2; ftI2++) {
        var ftR2 = findOnLine(text, ftCur2, key, ftFwd2)
        if (ftR2 < 0) break
        ftCur2 = ftR2
      }
      if (ftTill2 && ftCur2 !== pos) ftCur2 = ftFwd2 ? prevCp(text, ftCur2) : nextCp(text, ftCur2)
      st.lastFT = { key: ftKey2, ch: key }
      st.cursor = ftCur2
      vSel = visualSel(st)
      return mkResult(st, [], ftCur2, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    // pending: visual text-object (vti/vta)
    if (st.pending === 'vti' || st.pending === 'vta') {
      var vtoInner = st.pending === 'vti'
      st.pending = ''
      var vtoRange = resolveTextObj(text, pos, vtoInner, key)
      if (vtoRange && vtoRange.end > vtoRange.start) {
        st.anchor = vtoRange.start
        st.cursor = prevCp(text, vtoRange.end)
        if (st.cursor < vtoRange.start) st.cursor = vtoRange.start
      }
      vSel = visualSel(st)
      return mkResult(st, [], st.cursor, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    if (key === 'Escape' || key === '<C-[>') {
      st.mode = 'normal'; st.cursor = clampNormal(text, pos)
      resetCmd(st)
      return mkResult(st, [], st.cursor)
    }

    if (key === 'o') {
      var tmp = st.anchor; st.anchor = pos; st.cursor = tmp
      vSel = visualSel(st)
      return mkResult(st, [], st.cursor, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    // text-object prefix
    if (key === 'i') { st.pending = 'vti'; return mkResult(st, [], pos) }
    if (key === 'a') { st.pending = 'vta'; return mkResult(st, [], pos) }

    // digits
    if (key >= '1' && key <= '9') {
      st.countStr += key
      vSel = visualSel(st)
      return mkResult(st, [], pos, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }
    if (key === '0' && st.countStr) {
      st.countStr += '0'
      vSel = visualSel(st)
      return mkResult(st, [], pos, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    // g prefix
    if (key === 'g') { st.pending = 'g'; return mkResult(st, [], pos) }

    // f/t/F/T
    if (key === 'f' || key === 'F' || key === 't' || key === 'T') {
      st.pending = key; return mkResult(st, [], pos)
    }

    // operators on selection
    if (key === 'd' || key === 'c' || key === 'y') {
      var vSel2 = visualSel(st)
      var vr = doOp(text, key, vSel2.from, vSel2.to, vSel2.linewise)
      if (vr) {
        commitOp(st, vr, key)
        st.mode = key === 'c' ? 'insert' : 'normal'
        st.anchor = st.cursor
        resetCmd(st)
        return mkResult(st, vr.edits, vr.cursor, { yanked: vr.yanked })
      }
    }

    if (key === '>' || key === '<') {
      var vSel3 = visualSel(st)
      var fromLn = lineOf(text, vSel3.from)
      var toLn = lineOf(text, vSel3.to > 0 ? vSel3.to - 1 : vSel3.to)
      var indEdits = indentLines(text, fromLn, toLn, key === '<')
      saveToHistory(st)
      var indNew = applyEdits(text, indEdits)
      st.text = indNew
      st.cursor = firstNonWS(indNew, nthLineStart(indNew, fromLn))
      st.mode = 'normal'
      resetCmd(st)
      return mkResult(st, indEdits, st.cursor)
    }

    // ';' and ',' in visual
    if (key === ';' || key === ',') {
      resetCmd(st)
      if (st.lastFT) {
        var ftRep = st.lastFT
        var ftFwdRep = (ftRep.key === 'f' || ftRep.key === 't') === (key === ';')
        var ftTillRep = ftRep.key === 't' || ftRep.key === 'T'
        var ftRes3 = findOnLine(text, pos, ftRep.ch, ftFwdRep)
        if (ftRes3 >= 0) {
          if (ftTillRep) ftRes3 = ftFwdRep ? prevCp(text, ftRes3) : nextCp(text, ftRes3)
          st.cursor = ftRes3
        }
      }
      vSel = visualSel(st)
      return mkResult(st, [], st.cursor, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    // motions (move cursor, extend selection)
    var vm = doMotion(text, pos, key, n, st)
    if (vm) {
      resetCmd(st)
      st.cursor = vm.pos
      if (vm.col !== undefined) st.desiredCol = vm.col
      else st.desiredCol = -1
      vSel = visualSel(st)
      return mkResult(st, [], st.cursor, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine' })
    }

    vSel = visualSel(st)
    return mkResult(st, [], pos, { sel: { start: vSel.from, end: vSel.to }, selLine: st.mode === 'visualLine', pdp: false })
  }

  // ── normal mode ───────────────────────────────────────────────────────────

  function handleNormal (st, key) {
    var text = st.text; var pos = st.cursor; var op = st.operator; var n = getCount(st)
    var r, edits, newText

    // === pending: 'g' prefix ===
    if (st.pending === 'g') {
      var gCount = n; var gHad = st.countStr !== ''
      resetCmd(st)
      if (key === 'g') {
        var gLine = gHad ? gCount - 1 : 0
        gLine = Math.max(0, Math.min(gLine, lineCount(text) - 1))
        var gTarget = firstNonWS(text, nthLineStart(text, gLine))
        if (op) {
          r = applyOpMotion(text, pos, op, gTarget, false, true)
          if (r) { commitOp(st, r, op); saveChange(st, op, { motion: 'gg', motionCount: gCount }); return mkResult(st, r.edits, r.cursor, { yanked: r.yanked }) }
        }
        st.cursor = gTarget; st.desiredCol = -1
        return mkResult(st, [], gTarget)
      }
      return mkResult(st, [], pos)
    }

    // === pending: f/t/F/T ===
    if (st.pending === 'f' || st.pending === 'F' || st.pending === 't' || st.pending === 'T') {
      var ftKey = st.pending; var ftN = n
      resetCmd(st)
      var ftFwd = ftKey === 'f' || ftKey === 't'
      var ftTill = ftKey === 't' || ftKey === 'T'
      var ftInclusive = ftKey === 'f' || ftKey === 'F'
      var ftCur = pos; var ftFound = -1; var ftActual = 0
      for (var ftI = 0; ftI < ftN; ftI++) {
        var ftR = findOnLine(text, ftCur, key, ftFwd)
        if (ftR < 0) break
        ftCur = ftR; ftFound = ftR; ftActual++
      }
      // only move if all n occurrences were found
      if (ftFound < 0 || ftActual < ftN) return mkResult(st, [], pos)
      var ftFinal = ftTill ? (ftFwd ? prevCp(text, ftFound) : nextCp(text, ftFound)) : ftFound
      st.lastFT = { key: ftKey, ch: key }
      if (op) {
        r = applyOpMotion(text, pos, op, ftFinal, ftInclusive, false)
        if (r) { commitOp(st, r, op); saveChange(st, op, { motion: ftKey, motionCh: key, motionCount: ftN }); return mkResult(st, r.edits, r.cursor, { yanked: r.yanked }) }
      }
      st.cursor = ftFinal; st.desiredCol = -1
      return mkResult(st, [], ftFinal)
    }

    // === pending: 'r' (replace char) ===
    if (st.pending === 'r') {
      resetCmd(st)
      if (pos < text.length && charAt(text, pos) !== '\n') {
        var rEnd = nextCp(text, pos)
        edits = [{ start: pos, end: rEnd, insert: key }]
        saveToHistory(st)
        st.text = text.slice(0, pos) + key + text.slice(rEnd)
        st.cursor = pos
        saveChange(st, 'r', { ch: key })
        return mkResult(st, edits, pos)
      }
      return mkResult(st, [], pos)
    }

    // === pending: text-object (ti/ta after operator) ===
    if (st.pending === 'ti' || st.pending === 'ta') {
      var toInner = st.pending === 'ti'; var toOp = op
      resetCmd(st)
      var toRange = resolveTextObj(text, pos, toInner, key)
      if (toRange && toOp && toRange.end > toRange.start) {
        r = doOp(text, toOp, toRange.start, toRange.end, false)
        if (r) {
          commitOp(st, r, toOp)
          saveChange(st, toOp, { motion: (toInner ? 'i' : 'a') + key })
          return mkResult(st, r.edits, r.cursor, { yanked: r.yanked })
        }
      }
      return mkResult(st, [], pos)
    }

    // === digit accumulation ===
    if (key >= '1' && key <= '9') { st.countStr += key; return mkResult(st, [], pos) }
    if (key === '0' && st.countStr !== '') { st.countStr += '0'; return mkResult(st, [], pos) }

    // === set operator ===
    if (!op && (key === 'd' || key === 'c' || key === 'y' || key === '>' || key === '<')) {
      st.operator = key; return mkResult(st, [], pos)
    }

    // === doubled operators (dd, cc, yy, >>, <<) ===
    if (op && op === key && (key === 'd' || key === 'c' || key === 'y')) {
      var dblN = n; resetCmd(st)
      var dblLs = lineStart(text, pos)
      var dblTo = pos
      for (var dblI = 0; dblI < dblN - 1; dblI++) {
        var dblLe = lineEnd(text, dblTo)
        if (dblLe < text.length) dblTo = dblLe + 1
      }
      var dblFrom = lineStart(text, dblLs)
      var dblToFinal = lineEnd(text, dblTo)
      if (dblToFinal < text.length) {
        dblToFinal = dblToFinal + 1
      } else if (dblFrom > 0) {
        dblFrom = dblFrom - 1 // include preceding '\n' when at end of file
      }

      if (key === 'c') {
        // change line: delete line content (not newline), enter insert
        var clsPos = lineStart(text, pos); var clePos = lineEnd(text, pos)
        var clYanked = text.slice(clsPos, clePos)
        edits = [{ start: clsPos, end: clePos, insert: '' }]
        saveToHistory(st)
        st.text = text.slice(0, clsPos) + text.slice(clePos)
        st.register = clYanked; st.registerLinewise = false
        st.cursor = clsPos; st.mode = 'insert'
        saveChange(st, 'cc', { count: dblN })
        return mkResult(st, edits, clsPos, { yanked: clYanked })
      }

      var dblYanked = text.slice(dblFrom, dblToFinal)
      var dblCursor = pos
      if (key === 'd') {
        edits = [{ start: dblFrom, end: dblToFinal, insert: '' }]
        newText = text.slice(0, dblFrom) + text.slice(dblToFinal)
        dblCursor = firstNonWS(newText, clampNormal(newText, dblFrom))
        saveToHistory(st); st.text = newText
      }
      st.register = dblYanked; st.registerLinewise = true
      st.cursor = dblCursor
      saveChange(st, key === 'd' ? 'dd' : 'yy', { count: dblN })
      return mkResult(st, key === 'd' ? edits : [], dblCursor, { yanked: dblYanked })
    }

    if (op === '>' && key === '>') {
      var indN = n; resetCmd(st)
      var indLn = lineOf(text, pos)
      var indEdits2 = indentLines(text, indLn, indLn + indN - 1, false)
      saveToHistory(st)
      var indNew2 = applyEdits(text, indEdits2)
      st.text = indNew2; st.cursor = firstNonWS(indNew2, nthLineStart(indNew2, indLn))
      return mkResult(st, indEdits2, st.cursor)
    }

    if (op === '<' && key === '<') {
      var undN = n; resetCmd(st)
      var undLn = lineOf(text, pos)
      var undEdits = indentLines(text, undLn, undLn + undN - 1, true)
      saveToHistory(st)
      var undNew = applyEdits(text, undEdits)
      st.text = undNew; st.cursor = firstNonWS(undNew, nthLineStart(undNew, undLn))
      return mkResult(st, undEdits, st.cursor)
    }

    // === text-object prefix after operator ===
    if (op && key === 'i') { st.pending = 'ti'; return mkResult(st, [], pos) }
    if (op && key === 'a') { st.pending = 'ta'; return mkResult(st, [], pos) }

    // === g prefix ===
    if (key === 'g') { st.pending = 'g'; return mkResult(st, [], pos) }

    // === f/t/F/T ===
    if (key === 'f' || key === 'F' || key === 't' || key === 'T') {
      st.pending = key; return mkResult(st, [], pos)
    }

    // === r (replace) ===
    if (key === 'r' && !op) { st.pending = 'r'; return mkResult(st, [], pos) }

    // === ; and , (repeat f/t) ===
    if (key === ';' || key === ',') {
      resetCmd(st)
      if (!st.lastFT) return mkResult(st, [], pos)
      var ftRep = st.lastFT
      var ftFwdRep = (ftRep.key === 'f' || ftRep.key === 't') === (key === ';')
      var ftTillRep = ftRep.key === 't' || ftRep.key === 'T'
      var ftRepPos = pos
      for (var ftRi = 0; ftRi < n; ftRi++) {
        var ftRepR = findOnLine(text, ftRepPos, ftRep.ch, ftFwdRep)
        if (ftRepR < 0) break
        ftRepPos = ftRepR
      }
      if (ftRepPos === pos && n > 0) return mkResult(st, [], pos)
      if (ftTillRep) ftRepPos = ftFwdRep ? prevCp(text, ftRepPos) : nextCp(text, ftRepPos)
      if (op) {
        r = applyOpMotion(text, pos, op, ftRepPos, ftRep.key === 'f' || ftRep.key === 'F', false)
        if (r) { commitOp(st, r, op); return mkResult(st, r.edits, r.cursor, { yanked: r.yanked }) }
      }
      st.cursor = ftRepPos; st.desiredCol = -1
      return mkResult(st, [], ftRepPos)
    }

    // === Escape / <C-[> in normal mode ===
    if (key === 'Escape' || key === '<C-[>') {
      var hadPending = st.countStr !== '' || op !== null || st.pending !== ''
      resetCmd(st)
      st.cursor = clampNormal(text, pos)
      return mkResult(st, [], st.cursor, { blur: !hadPending })
    }

    // === pure motions ===
    var mv = doMotion(text, pos, key, n, st)
    if (mv) {
      if (op) {
        r = applyOpMotion(text, pos, op, mv.pos, mv.inclusive, mv.linewise)
        if (r) {
          resetCmd(st)
          commitOp(st, r, op)
          saveChange(st, op, { motion: key, motionCount: n })
          return mkResult(st, r.edits, r.cursor, { yanked: r.yanked })
        }
      }
      resetCmd(st)
      st.cursor = mv.pos
      if (mv.col !== undefined) st.desiredCol = mv.col
      else st.desiredCol = -1
      return mkResult(st, [], mv.pos)
    }

    // === actions ===
    return doAction(st, key, n)
  }

  // ── action handlers (non-motion, non-operator-prefix) ────────────────────

  function doAction (st, key, n) {
    var text = st.text; var pos = st.cursor
    resetCmd(st)
    var edits, newText, newCursor, gr

    switch (key) {
      case 'x': {
        if (pos >= text.length || charAt(text, pos) === '\n') return mkResult(st, [], pos)
        var xEnd = nextCp(text, pos)
        edits = [{ start: pos, end: xEnd, insert: '' }]
        newText = text.slice(0, pos) + text.slice(xEnd)
        newCursor = clampNormal(newText, pos)
        saveToHistory(st); st.text = newText; st.register = text.slice(pos, xEnd); st.registerLinewise = false; st.cursor = newCursor
        saveChange(st, 'x', {})
        return mkResult(st, edits, newCursor)
      }

      case 'X': {
        if (pos <= lineStart(text, pos)) return mkResult(st, [], pos)
        var xbStart = prevCp(text, pos)
        edits = [{ start: xbStart, end: pos, insert: '' }]
        newText = text.slice(0, xbStart) + text.slice(pos)
        newCursor = clampNormal(newText, xbStart)
        saveToHistory(st); st.text = newText; st.register = charAt(text, xbStart); st.registerLinewise = false; st.cursor = newCursor
        saveChange(st, 'X', {})
        return mkResult(st, edits, newCursor)
      }

      case 'D': {
        var dls = pos; var dle = lineEnd(text, pos)
        if (dls >= dle) return mkResult(st, [], pos)
        edits = [{ start: dls, end: dle, insert: '' }]
        newText = text.slice(0, dls) + text.slice(dle)
        newCursor = clampNormal(newText, dls)
        saveToHistory(st); st.text = newText; st.register = text.slice(dls, dle); st.registerLinewise = false; st.cursor = newCursor
        saveChange(st, 'D', {})
        return mkResult(st, edits, newCursor)
      }

      case 'C': {
        var cls2 = pos; var cle = lineEnd(text, pos)
        edits = [{ start: cls2, end: cle, insert: '' }]
        newText = text.slice(0, cls2) + text.slice(cle)
        saveToHistory(st); st.text = newText; st.register = text.slice(cls2, cle); st.registerLinewise = false; st.cursor = cls2; st.mode = 'insert'
        saveChange(st, 'C', {})
        return mkResult(st, edits, cls2)
      }

      case 's': {
        if (pos >= text.length || charAt(text, pos) === '\n') { st.mode = 'insert'; return mkResult(st, [], pos) }
        var sEnd = nextCp(text, pos)
        edits = [{ start: pos, end: sEnd, insert: '' }]
        newText = text.slice(0, pos) + text.slice(sEnd)
        newCursor = pos
        saveToHistory(st); st.text = newText; st.register = text.slice(pos, sEnd); st.registerLinewise = false; st.cursor = newCursor; st.mode = 'insert'
        saveChange(st, 's', {})
        return mkResult(st, edits, newCursor)
      }

      case 'S': {
        var sls = lineStart(text, pos); var sle = lineEnd(text, pos)
        edits = [{ start: sls, end: sle, insert: '' }]
        newText = text.slice(0, sls) + text.slice(sle)
        saveToHistory(st); st.text = newText; st.register = text.slice(sls, sle); st.registerLinewise = false; st.cursor = sls; st.mode = 'insert'
        return mkResult(st, edits, sls)
      }

      case 'Y': {
        var yls = lineStart(text, pos); var yle = lineEnd(text, pos)
        st.register = text.slice(yls, yle < text.length ? yle + 1 : yle)
        st.registerLinewise = true
        return mkResult(st, [], pos, { yanked: st.register })
      }

      case 'p': {
        gr = doPaste(st, true)
        if (!gr) return mkResult(st, [], pos)
        saveToHistory(st); st.text = applyEdits(text, gr.edits); st.cursor = gr.cursor
        return mkResult(st, gr.edits, gr.cursor)
      }

      case 'P': {
        gr = doPaste(st, false)
        if (!gr) return mkResult(st, [], pos)
        saveToHistory(st); st.text = applyEdits(text, gr.edits); st.cursor = gr.cursor
        return mkResult(st, gr.edits, gr.cursor)
      }

      case 'u': {
        if (st.history.length === 0) return mkResult(st, [], pos)
        var prev = st.history.pop()
        st.future.push({ text: text, cursor: pos })
        edits = [{ start: 0, end: text.length, insert: prev.text }]
        st.text = prev.text; st.cursor = clampNormal(prev.text, prev.cursor)
        return mkResult(st, edits, st.cursor)
      }

      // Ctrl-r is Min's reload shortcut and fires even when the page consumes the key, so redo has an alias
      case 'U':
      case '<C-r>': {
        if (st.future.length === 0) return mkResult(st, [], pos)
        var next = st.future.pop()
        st.history.push({ text: text, cursor: pos })
        edits = [{ start: 0, end: text.length, insert: next.text }]
        st.text = next.text; st.cursor = clampNormal(next.text, next.cursor)
        return mkResult(st, edits, st.cursor)
      }

      case '.': {
        if (!st.lastChange) return mkResult(st, [], pos)
        return replayChange(st)
      }

      case '~': {
        if (pos >= text.length || charAt(text, pos) === '\n') return mkResult(st, [], pos)
        var tch = charAt(text, pos)
        var toggled = /[a-z]/.test(tch) ? tch.toUpperCase() : /[A-Z]/.test(tch) ? tch.toLowerCase() : tch
        var tend = nextCp(text, pos)
        edits = [{ start: pos, end: tend, insert: toggled }]
        newText = text.slice(0, pos) + toggled + text.slice(tend)
        newCursor = clampNormal(newText, nextCp(newText, pos) < lineEnd(newText, pos) ? pos + toggled.length : pos)
        saveToHistory(st); st.text = newText; st.cursor = clampNormal(newText, pos)
        saveChange(st, '~', {})
        return mkResult(st, edits, st.cursor)
      }

      case 'J': {
        var jle = lineEnd(text, pos)
        if (jle >= text.length) return mkResult(st, [], pos)
        edits = [{ start: jle, end: jle + 1, insert: ' ' }]
        saveToHistory(st); st.text = text.slice(0, jle) + ' ' + text.slice(jle + 1); st.cursor = jle
        saveChange(st, 'J', {})
        return mkResult(st, edits, jle)
      }

      case 'i': { st.mode = 'insert'; return mkResult(st, [], pos) }
      case 'a': { st.mode = 'insert'; st.cursor = pos < text.length && charAt(text, pos) !== '\n' ? nextCp(text, pos) : pos; return mkResult(st, [], st.cursor) }
      case 'I': { st.mode = 'insert'; st.cursor = firstNonWS(text, pos); return mkResult(st, [], st.cursor) }
      case 'A': { st.mode = 'insert'; st.cursor = lineEnd(text, pos); return mkResult(st, [], st.cursor) }

      case 'o': {
        var ole = lineEnd(text, pos)
        edits = [{ start: ole, end: ole, insert: '\n' }]
        saveToHistory(st); st.text = text.slice(0, ole) + '\n' + text.slice(ole); st.cursor = ole + 1; st.mode = 'insert'
        return mkResult(st, edits, ole + 1)
      }

      case 'O': {
        var ols = lineStart(text, pos)
        edits = [{ start: ols, end: ols, insert: '\n' }]
        saveToHistory(st); st.text = '\n'.slice(0, 0) + text.slice(0, ols) + '\n' + text.slice(ols); st.cursor = ols; st.mode = 'insert'
        return mkResult(st, edits, ols)
      }

      case 'v': {
        st.mode = 'visual'; st.anchor = pos
        var vSel4 = visualSel(st)
        return mkResult(st, [], pos, { sel: { start: vSel4.from, end: vSel4.to } })
      }

      case 'V': {
        st.mode = 'visualLine'; st.anchor = pos
        var vSel5 = visualSel(st)
        return mkResult(st, [], pos, { sel: { start: vSel5.from, end: vSel5.to }, selLine: true })
      }

      case 'Escape': case '<C-[>': {
        var hadPending = st.countStr !== '' || st.operator !== null || st.pending !== ''
        st.cursor = clampNormal(text, pos)
        return mkResult(st, [], st.cursor, { blur: !hadPending })
      }
    }

    // unknown key in normal mode: swallow to prevent typing into field
    return mkResult(st, [], pos)
  }

  // ── dot-repeat replay ─────────────────────────────────────────────────────

  function replayChange (st) {
    var lc = st.lastChange
    if (!lc) return mkResult(st, [], st.cursor)
    var savedCount = st.countStr
    if (lc.motionCount) st.countStr = String(lc.motionCount)
    var result
    if (lc.type === 'x') { result = doAction(st, 'x', 1) } else if (lc.type === 'X') { result = doAction(st, 'X', 1) } else if (lc.type === 'D') { result = doAction(st, 'D', 1) } else if (lc.type === 'C') { result = doAction(st, 'C', 1) } else if (lc.type === 's') { result = doAction(st, 's', 1) } else if (lc.type === 'J') { result = doAction(st, 'J', 1) } else if (lc.type === '~') { result = doAction(st, '~', 1) } else if (lc.type === 'r') { st.pending = 'r'; result = handleNormal(st, lc.ch) } else if (lc.type === 'dd' || lc.type === 'cc' || lc.type === 'yy') {
      st.operator = lc.type[0]; st.countStr = String(lc.count || 1)
      result = handleNormal(st, lc.type[0])
    } else if (lc.motion) {
      st.operator = lc.type.length === 1 ? lc.type : lc.type[0]
      if (lc.motionCh) {
        st.pending = lc.motion
        result = handleNormal(st, lc.motionCh)
      } else if (lc.motion.length === 2) {
        // text-object like 'iw' or 'a"'
        st.pending = lc.motion[0] === 'i' ? 'ti' : 'ta'
        result = handleNormal(st, lc.motion[1])
      } else {
        result = handleNormal(st, lc.motion)
      }
    } else {
      st.countStr = savedCount
      result = mkResult(st, [], st.cursor)
    }
    if (result) result.state.lastChange = lc // preserve lastChange through replay
    return result
  }

  // ── main entry point ──────────────────────────────────────────────────────

  function handleKey (state, key) {
    if (state.mode === 'insert') return handleInsert(state, key)
    if (state.mode === 'visual' || state.mode === 'visualLine') return handleVisual(state, key)
    return handleNormal(state, key)
  }

  return { createState: createState, handleKey: handleKey }
})()

if (typeof module !== 'undefined' && typeof window === 'undefined') module.exports = vimEngine
