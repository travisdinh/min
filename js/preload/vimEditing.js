/* global editingSettings, vimEngine, NodeFilter */
/* Vim editing mode for page text fields. Active only when editingSettings.vimEditing is true. */

;(function () {
  if (typeof editingSettings === 'undefined' || typeof vimEngine === 'undefined') return

  // ── element type detection ────────────────────────────────────────────────

  var TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'number'])

  function isHandledEl (el) {
    if (!el) return false
    if (el.isContentEditable) return true
    var tag = el.tagName
    if (tag === 'TEXTAREA') return true
    if (tag === 'INPUT' && TEXT_INPUT_TYPES.has((el.type || 'text').toLowerCase())) return true
    return false
  }

  // ── adapter for input / textarea ──────────────────────────────────────────

  function makeInputAdapter (el) {
    return {
      getText: function () { return el.value || '' },
      getSelection: function () { return { start: el.selectionStart || 0, end: el.selectionEnd || 0 } },
      setSelection: function (a, b) {
        try { el.setSelectionRange(a, b) } catch (e) {}
      },
      replace: function (start, end, str) {
        el.focus()
        try { el.setSelectionRange(start, end) } catch (e) {}
        // execCommand keeps browser undo stack alive
        if (!document.execCommand('insertText', false, str)) {
          // fallback for environments where execCommand is unavailable
          var v = el.value
          el.value = v.slice(0, start) + str + v.slice(end)
        }
      }
    }
  }

  // ── adapter for contenteditable ───────────────────────────────────────────
  // Flat-text view: concatenate text nodes, '\n' for <br> and block boundaries.
  // Limit: nested inlines, tables, and complex layouts may map offsets incorrectly.

  function ceTextAndMap (el) {
    var text = ''; var map = [] // map[codeUnitIndex] = {node, offset}
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_ALL, null)
    var prev = null
    var node = walker.nextNode()
    while (node) {
      if (node.nodeType === Node.TEXT_NODE) {
        var v = node.nodeValue || ''
        for (var i = 0; i < v.length; i++) {
          map.push({ node: node, offset: i })
          text += v[i]
        }
        map.push({ node: node, offset: v.length }) // sentinel
        prev = node
      } else if (node.nodeName === 'BR') {
        map.push({ node: node, offset: 0 })
        text += '\n'
        prev = node
      } else {
        // block boundary: insert newline between block siblings
        var display = window.getComputedStyle(node).display
        if (prev && /^(block|flex|grid|table)/.test(display)) {
          map.push({ node: node, offset: 0 })
          text += '\n'
        }
        prev = node
      }
      node = walker.nextNode()
    }
    return { text: text, map: map }
  }

  function ceOffsetToRange (map, offset) {
    var entry = map[Math.min(offset, map.length - 1)]
    if (!entry) return null
    return { node: entry.node, offset: entry.offset }
  }

  function makeCEAdapter (el) {
    return {
      getText: function () { return ceTextAndMap(el).text },
      getSelection: function () {
        var sel = window.getSelection()
        if (!sel || sel.rangeCount === 0) return { start: 0, end: 0 }
        var range = sel.getRangeAt(0)
        var info = ceTextAndMap(el)
        var start = 0; var end = 0
        for (var i = 0; i < info.map.length; i++) {
          var m = info.map[i]
          if (m.node === range.startContainer && m.offset === range.startOffset) start = i
          if (m.node === range.endContainer && m.offset === range.endOffset) end = i
        }
        return { start: start, end: end }
      },
      setSelection: function (a, b) {
        var info = ceTextAndMap(el)
        var ra = ceOffsetToRange(info.map, a)
        var rb = ceOffsetToRange(info.map, b)
        if (!ra || !rb) return
        var sel = window.getSelection()
        var range = document.createRange()
        try {
          range.setStart(ra.node, ra.offset)
          range.setEnd(rb.node, rb.offset)
          sel.removeAllRanges()
          sel.addRange(range)
        } catch (e) {}
      },
      replace: function (start, end, str) {
        this.setSelection(start, end)
        try {
          if (!document.execCommand('insertText', false, str)) {
            // fallback
            var info = ceTextAndMap(el)
            var ra = ceOffsetToRange(info.map, start)
            var rb = ceOffsetToRange(info.map, end)
            if (ra && rb) {
              var range = document.createRange()
              range.setStart(ra.node, ra.offset)
              range.setEnd(rb.node, rb.offset)
              range.deleteContents()
              if (str) range.insertNode(document.createTextNode(str))
            }
          }
        } catch (e) {}
      }
    }
  }

  // ── mode badge (closed shadow root) ──────────────────────────────────────

  var badge = (function () {
    var host = document.createElement('div')
    var shadow = host.attachShadow({ mode: 'closed' })
    var inner = document.createElement('div')
    shadow.appendChild(inner)
    Object.assign(host.style, { all: 'initial', position: 'fixed', bottom: '0', left: '0', zIndex: '2147483647', pointerEvents: 'none' })
    Object.assign(inner.style, {
      fontFamily: 'monospace',
      fontSize: '14px',
      padding: '2px 8px',
      background: 'rgba(30,30,30,0.85)',
      color: '#ccc',
      userSelect: 'none',
      display: 'none'
    })
    // The corner is chosen per call so the badge never sits on top of the field being edited.
    var CORNERS = [{ bottom: '0', left: '0' }, { bottom: '0', right: '0' }, { top: '0', left: '0' }, { top: '0', right: '0' }]

    function placeAwayFrom (field) {
      var fr = field && field.getBoundingClientRect()
      for (var i = 0; i < CORNERS.length; i++) {
        Object.assign(host.style, { top: 'auto', bottom: 'auto', left: 'auto', right: 'auto' }, CORNERS[i])
        if (!fr) return
        var br = inner.getBoundingClientRect()
        if (br.right <= fr.left || br.left >= fr.right || br.bottom <= fr.top || br.top >= fr.bottom) return
      }
    }

    function show (text, field) {
      // inside a modal <dialog> everything outside it is inert and cannot enter the top layer
      var parent = (field && field.closest && field.closest('dialog:modal')) || document.documentElement
      if (host.parentNode !== parent) parent.appendChild(host)
      // z-index loses to page dialogs and popovers, which live in the top layer; a later entry draws above an earlier one
      try {
        host.popover = 'manual'
        if (host.matches(':popover-open')) host.hidePopover()
        host.showPopover()
      } catch (e) {}
      inner.textContent = text
      inner.style.display = 'block'
      placeAwayFrom(field)
    }
    function hide () { inner.style.display = 'none' }
    return { show: show, hide: hide }
  }())

  function modeLabel (st) {
    var prefix = st.countStr + (st.operator || '') + (st.pending === 'g' ? 'g' : '')
    var label = {
      normal: '-- NORMAL --',
      insert: '-- INSERT --',
      visual: '-- VISUAL --',
      visualLine: '-- V-LINE --'
    }[st.mode] || ''
    return prefix ? label + ' ' + prefix : label
  }

  // ── sync state text from DOM (called before each keydown) ────────────────

  function syncFromEl (st, adapter) {
    var t = adapter.getText()
    var sel = adapter.getSelection()
    if (t !== st.text) st.text = t
    // only update cursor from DOM when in insert mode or cursor drifted externally
    if (st.mode === 'insert') {
      st.cursor = sel.start
    }
  }

  // ── apply engine result to DOM ────────────────────────────────────────────

  function applyResult (adapter, r, state) {
    var edits = r.edits
    if (edits && edits.length > 0) {
      // apply right-to-left
      var sorted = edits.slice().sort(function (a, b) { return b.start - a.start })
      for (var i = 0; i < sorted.length; i++) {
        var e = sorted[i]
        adapter.replace(e.start, e.end, e.insert)
      }
    }
    // set selection / cursor
    if (r.selection) {
      adapter.setSelection(r.selection.start, r.selection.end)
    } else if (state.mode === 'normal') {
      // block cursor: select the char under cursor
      var text = adapter.getText()
      var nextPos = r.cursor
      if (nextPos < text.length && text[nextPos] !== '\n') {
        var cpSz = (text.charCodeAt(nextPos) >= 0xD800 && text.charCodeAt(nextPos) <= 0xDBFF) ? 2 : 1
        adapter.setSelection(nextPos, nextPos + cpSz)
      } else {
        adapter.setSelection(r.cursor, r.cursor)
      }
    } else {
      adapter.setSelection(r.cursor, r.cursor)
    }
  }

  // ── key normalization ────────────────────────────────────────────────────

  function normalizeKey (event) {
    if (event.altKey || event.metaKey) return null
    if (event.ctrlKey) {
      var k = event.key
      if (k === '[') return '<C-[>'
      return null // pass through all other Ctrl+key
    }
    if (event.key === 'Escape') return 'Escape'
    if (event.key === 'Enter') return '<CR>'
    if (event.key.length === 1) return event.key
    return null
  }

  // ── deep active element (pierce open shadow roots) ────────────────────────

  function deepActiveEl () {
    var el = document.activeElement
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
    return el
  }

  // ── module state ─────────────────────────────────────────────────────────

  var state = null
  var currentEl = null
  var adapter = null
  var weChangedSelection = false
  var enabled = false

  function enable () {
    if (enabled) return
    enabled = true
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('focus', onFocus, true)
    window.addEventListener('blur', onBlur, true)
    window.addEventListener('mouseup', onMouseup)
    document.addEventListener('selectionchange', onSelectionChange)
  }

  function disable () {
    if (!enabled) return
    enabled = false
    window.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('focus', onFocus, true)
    window.removeEventListener('blur', onBlur, true)
    window.removeEventListener('mouseup', onMouseup)
    document.removeEventListener('selectionchange', onSelectionChange)
    detach()
  }

  function attach (el) {
    currentEl = el
    adapter = el.isContentEditable ? makeCEAdapter(el) : makeInputAdapter(el)
    var text = adapter.getText()
    var sel = adapter.getSelection()
    state = vimEngine.createState(text, sel.start)
    badge.show(modeLabel(state), currentEl)
  }

  function detach () {
    currentEl = null; adapter = null; state = null
    badge.hide()
  }

  // ── event handlers ────────────────────────────────────────────────────────

  function onFocus (event) {
    var el = event.target
    if (!isHandledEl(el) || el === currentEl) return
    detach()
    attach(el)
  }

  function onBlur (event) {
    // Min refocuses the page after Esc, which blurs the active element without changing it;
    // detaching then would drop normal mode right after it was entered
    if (event.target === currentEl && deepActiveEl() !== currentEl) detach()
  }

  function onMouseup () {
    if (!state || !adapter) return
    // sync cursor from DOM after mouse click (may have moved it)
    var sel = adapter.getSelection()
    if (state.mode !== 'insert') {
      state.cursor = sel.start
      state.anchor = sel.start
      if (state.mode !== 'normal') state.mode = 'normal'
      state.desiredCol = -1
      // re-draw block cursor
      var text = adapter.getText()
      if (state.cursor < text.length && text[state.cursor] !== '\n') {
        var cpSz = (text.charCodeAt(state.cursor) >= 0xD800 && text.charCodeAt(state.cursor) <= 0xDBFF) ? 2 : 1
        weChangedSelection = true
        adapter.setSelection(state.cursor, state.cursor + cpSz)
      }
      badge.show(modeLabel(state), currentEl)
    }
  }

  function onSelectionChange () {
    // only act when we did not cause this change
    if (weChangedSelection) { weChangedSelection = false; return }
    if (!state || !adapter || state.mode === 'insert') return
    var sel = adapter.getSelection()
    state.cursor = sel.start
    state.anchor = sel.start
  }

  function onKeydown (event) {
    if (!event.isTrusted || event.isComposing) return
    if (!state || !adapter) return
    var el = deepActiveEl()
    if (el !== currentEl) {
      if (isHandledEl(el)) { detach(); attach(el) } else return
    }

    var key = normalizeKey(event)
    if (key === null) return // let browser handle it

    // insert mode: only intercept Escape / Ctrl+[
    if (state.mode === 'insert') {
      if (key !== 'Escape' && key !== '<C-[>') return
    }

    // sync text from DOM before processing (page may have changed it)
    syncFromEl(state, adapter)

    var r = vimEngine.handleKey(state, key)

    if (r.preventDefault) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }

    if (r.blur) {
      detach()
      el.blur()
      return
    }

    // apply edits and update DOM selection
    // a key that leaves normal mode (i, a, A, ...) still has to move the caret and drop the block cursor
    if (r.preventDefault || r.edits.length > 0 || r.selection) {
      weChangedSelection = true
      applyResult(adapter, r, state)
    }

    // yank to clipboard best-effort
    if (r.yankedText && navigator.clipboard) {
      navigator.clipboard.writeText(r.yankedText).catch(function () {})
    }

    badge.show(modeLabel(state), currentEl)
  }

  // ── settings watcher ──────────────────────────────────────────────────────

  function applySettings (s) {
    if (s.vimEditing) enable()
    else disable()
  }

  editingSettings.listen(applySettings)
  applySettings(editingSettings.get())
}())
