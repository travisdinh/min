/* global ipc, editingSettings */
// Grammar and spelling check overlay for page text fields.
// Sends field text to the main process (Harper WASM worker) and draws
// wavy underlines in a closed shadow root overlay. Never reads password fields.

(function () {
  var active = null // currently focused text field
  var ignoreSet = new Set() // per-page-session suppressed lints (by kind\x01message)
  var reqId = 0 // monotonic; used to discard stale IPC replies
  var debTimer = null
  var curLints = [] // lints from last successful reply

  // ── Shadow root overlay ──────────────────────────────────────────────────
  var hostEl = document.createElement('div')
  // the preload runs before <html> exists, so the host is attached on first use
  // A modal <dialog> makes everything outside it inert: no popover can open and no click lands,
  // so the overlay has to live inside the dialog the field is in.
  function attachHost (field) {
    var parent = (field && field.closest && field.closest('dialog:modal')) || document.documentElement
    if (parent && hostEl.parentNode !== parent) {
      parent.appendChild(hostEl)
      toTopLayer(hostEl)
    }
  }

  // z-index loses to page dialogs and popovers, which live in the top layer; a later entry draws above an earlier one
  function toTopLayer (el) {
    try {
      el.popover = 'manual'
      if (el.matches(':popover-open')) el.hidePopover()
      el.showPopover()
    } catch (e) {}
  }
  var shadow = hostEl.attachShadow({ mode: 'closed' })

  function squiggle (color) {
    return 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'4\' height=\'3\'%3E%3Cpath d=\'M0 2 Q1 0 2 2 T4 2\' fill=\'none\' stroke=\'' + color + '\' stroke-width=\'1\'/%3E%3C/svg%3E")'
  }

  var styleEl = document.createElement('style')
  styleEl.textContent = ':host{all:initial;display:block;position:fixed;inset:0;pointer-events:none;z-index:2147483647}\n' +
    // `wavy` is only valid for text-decoration, not border-style, so the squiggle is a tiled SVG
    '.u{position:absolute;height:6px;pointer-events:auto;cursor:pointer;background-repeat:repeat-x;background-position:left bottom;background-size:4px 3px}\n' +
    '.sp{background-image:' + squiggle('%23d00') + '}.gr{background-image:' + squiggle('%2306c') + '}.ot{background-image:' + squiggle('%23c80') + '}\n' +
    '.pop{position:absolute;background:#fff;border:1px solid #aaa;border-radius:4px;padding:8px;\n' +
    'font:13px/1.5 sans-serif;color:#222;max-width:300px;pointer-events:auto;\n' +
    'box-shadow:0 2px 8px rgba(0,0,0,.2)}\n' +
    '@media(prefers-color-scheme:dark){.pop{background:#2b2b2b;border-color:#555;color:#eee}}\n' +
    '.pop .m{margin-bottom:6px;font-size:12px}\n' +
    '.pop button{margin:2px;padding:3px 8px;cursor:pointer;font-size:12px;\n' +
    'border:1px solid #aaa;border-radius:3px;background:#f4f4f4}\n' +
    '@media(prefers-color-scheme:dark){.pop button{background:#444;border-color:#666;color:#eee}}\n' +
    '.mir{position:fixed;visibility:hidden;pointer-events:none;overflow:hidden}'
  shadow.appendChild(styleEl)

  var overlay = document.createElement('div')
  shadow.appendChild(overlay)

  var popup = document.createElement('div')
  popup.className = 'pop'
  popup.style.display = 'none'
  shadow.appendChild(popup)

  // Hidden mirror div for measuring text positions in input/textarea
  var mir = document.createElement('div')
  mir.className = 'mir'
  shadow.appendChild(mir)

  // ── Field helpers ────────────────────────────────────────────────────────
  function isTracked (el) {
    if (!el) return false
    if (el.isContentEditable) return true
    if (el.tagName === 'TEXTAREA') return true
    if (el.tagName !== 'INPUT') return false
    var t = (el.type || '').toLowerCase()
    return t === '' || t === 'text' || t === 'search'
  }

  function isSkipped (el) {
    return (el.type || '').toLowerCase() === 'password' ||
      el.getAttribute('spellcheck') === 'false'
  }

  function getFieldText (el) {
    return el.isContentEditable ? flatText(el) : (el.value || '')
  }

  function lintKey (l) { return l.kind + '\x01' + l.message }

  // ── contenteditable: flat text and DOM range mapping ─────────────────────
  var BLOCKS = /^(DIV|P|LI|TR|TD|TH|H[1-6]|ARTICLE|SECTION|HEADER|FOOTER|MAIN|NAV|BLOCKQUOTE)$/

  function flatText (root) {
    var out = []
    function walk (n) {
      if (n.nodeType === 3) { out.push(n.nodeValue); return }
      if (n.nodeName === 'BR') { out.push('\n'); return }
      var bl = BLOCKS.test(n.nodeName) && n !== root
      if (bl && out.length && out[out.length - 1] !== '\n') out.push('\n')
      for (var c = n.firstChild; c; c = c.nextSibling) walk(c)
      if (bl && out.length && out[out.length - 1] !== '\n') out.push('\n')
    }
    walk(root)
    return out.join('')
  }

  // Map flat-text span [s, e) to a DOM Range in a contenteditable element
  function ceRange (root, s, e) {
    var pos = 0
    var sN = null; var sO = 0; var eN = null; var eO = 0
    function walk (n) {
      if (eN) return
      if (n.nodeType === 3) {
        var len = n.nodeValue.length
        if (!sN && s <= pos + len) { sN = n; sO = s - pos }
        if (!eN && e <= pos + len) { eN = n; eO = e - pos }
        pos += len
      } else if (n.nodeName === 'BR') {
        pos++
      } else {
        for (var c = n.firstChild; c; c = c.nextSibling) walk(c)
      }
    }
    walk(root)
    if (!sN || !eN) return null
    var r = document.createRange()
    r.setStart(sN, sO)
    r.setEnd(eN, eO)
    return r
  }

  // ── input/textarea: mirror-div measurement ────────────────────────────────
  var MIR_PROPS = ['font', 'letterSpacing', 'wordSpacing', 'textIndent',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'boxSizing', 'lineHeight']

  function rectsForInput (field, s, e) {
    var fr = field.getBoundingClientRect()
    var cs = window.getComputedStyle(field)
    var isTA = field.tagName === 'TEXTAREA'
    mir.style.left = fr.left + 'px'
    mir.style.top = fr.top + 'px'
    mir.style.width = fr.width + 'px'
    mir.style.height = fr.height + 'px'
    MIR_PROPS.forEach(function (p) { mir.style[p] = cs[p] })
    mir.style.whiteSpace = isTA ? (cs.whiteSpace || 'pre-wrap') : 'pre'
    mir.style.wordBreak = isTA ? (cs.wordBreak || 'break-word') : 'normal'
    mir.style.overflowX = isTA ? 'hidden' : 'scroll'
    mir.style.overflowY = isTA ? 'scroll' : 'hidden'
    var text = field.value || ''
    mir.textContent = text
    mir.scrollLeft = field.scrollLeft || 0
    mir.scrollTop = field.scrollTop || 0
    var tn = mir.firstChild
    if (!tn || s >= text.length) return []
    var r = document.createRange()
    r.setStart(tn, Math.min(s, text.length))
    r.setEnd(tn, Math.min(e, text.length))
    // keep only rects visible within the field's clipping rectangle
    return Array.from(r.getClientRects()).filter(function (rc) {
      return rc.bottom > fr.top && rc.top < fr.bottom &&
        rc.right > fr.left && rc.left < fr.right
    })
  }

  function rectsForField (field, s, e) {
    if (field.isContentEditable) {
      var r = ceRange(field, s, e)
      return r ? Array.from(r.getClientRects()) : []
    }
    return rectsForInput(field, s, e)
  }

  // ── Underline drawing ─────────────────────────────────────────────────────
  function lintClass (kind) {
    if (kind === 'Spelling' || kind === 'Typo') return 'u sp'
    if (/^(Grammar|Agreement|Usage|Miscellaneous)$/.test(kind)) return 'u gr'
    return 'u ot'
  }

  function clearOverlay () {
    overlay.textContent = ''
    hidePopup()
  }

  function drawLints (field, lints) {
    attachHost(field)
    toTopLayer(hostEl)
    clearOverlay()
    if (!field) return
    var fr = field.getBoundingClientRect()
    lints.forEach(function (lint, idx) {
      if (ignoreSet.has(lintKey(lint))) return
      rectsForField(field, lint.start, lint.end).forEach(function (rc) {
        var l = Math.max(rc.left, fr.left)
        var r = Math.min(rc.right, fr.right)
        if (l >= r) return
        var span = document.createElement('span')
        span.className = lintClass(lint.kind)
        span.style.left = l + 'px'
        span.style.top = (Math.min(rc.bottom, fr.bottom) - 6) + 'px'
        span.style.width = (r - l) + 'px'
        span.dataset.i = String(idx)
        span.dataset.textTop = String(rc.top)
        overlay.appendChild(span)
      })
    })
  }

  // ── Popup ──────────────────────────────────────────────────────────────────
  function hidePopup () { popup.style.display = 'none' }

  function applySug (lint, sug) {
    if (!active) return
    if (active.isContentEditable) {
      var r = ceRange(active, lint.start, lint.end)
      if (!r) return
      var sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      if (sug.kind === 'remove') {
        document.execCommand('delete', false, '')
      } else if (sug.kind === 'insertAfter') {
        r = r.cloneRange()
        r.collapse(false)
        sel.removeAllRanges()
        sel.addRange(r)
        document.execCommand('insertText', false, sug.text)
      } else {
        document.execCommand('insertText', false, sug.text)
      }
    } else {
      active.setSelectionRange(lint.start, lint.end)
      if (sug.kind === 'remove') {
        document.execCommand('delete', false, '')
      } else if (sug.kind === 'insertAfter') {
        active.setSelectionRange(lint.end, lint.end)
        document.execCommand('insertText', false, sug.text)
      } else {
        document.execCommand('insertText', false, sug.text)
      }
    }
  }

  // The underline is a thin strip under the word; flipping above it would cover the word, so use the text line's top.
  function spanAnchor (spanEl) {
    var r = spanEl.getBoundingClientRect()
    return { left: r.left, bottom: r.bottom, top: Number(spanEl.dataset.textTop) }
  }

  function showPopup (lint, anchor) {
    attachHost(active)
    popup.innerHTML = ''
    var msg = document.createElement('div')
    msg.className = 'm'
    msg.textContent = lint.message
    popup.appendChild(msg)
    lint.suggestions.slice(0, 5).forEach(function (sug) {
      var btn = document.createElement('button')
      btn.textContent = sug.kind === 'remove' ? '(remove)' : ('"' + sug.text + '"')
      btn.addEventListener('click', function () { hidePopup(); applySug(lint, sug) })
      popup.appendChild(btn)
    })
    var ig = document.createElement('button')
    ig.textContent = 'Ignore'
    ig.addEventListener('click', function () {
      ignoreSet.add(lintKey(lint))
      hidePopup()
      drawLints(active, curLints)
    })
    popup.appendChild(ig)
    popup.style.display = 'block'
    toTopLayer(hostEl)
    // flip above the span when there is no room below, otherwise the viewport edge clips it
    var size = popup.getBoundingClientRect()
    var top = anchor.bottom + 2
    if (top + size.height > window.innerHeight) top = Math.max(0, Math.min(anchor.top - size.height - 2, window.innerHeight - size.height))
    popup.style.left = Math.max(0, Math.min(anchor.left, window.innerWidth - size.width - 4)) + 'px'
    popup.style.top = top + 'px'
  }

  // ── Lint request & debounce ────────────────────────────────────────────────
  function requestLint (field) {
    var id = ++reqId
    var text = getFieldText(field)
    if (!text) { clearOverlay(); return }
    ipc.invoke('grammar-lint', text).then(function (res) {
      // discard if superseded by a newer request or the field changed
      if (reqId !== id || active !== field || getFieldText(field) !== text) return
      curLints = Array.isArray(res) ? res : []
      drawLints(field, curLints)
    })
  }

  function debounceLint () {
    clearTimeout(debTimer)
    debTimer = setTimeout(function () {
      if (active && editingSettings.get().grammarCheck) requestLint(active)
    }, 600)
  }

  // ── Repositioning on scroll/resize ────────────────────────────────────────
  var rafPending = false
  function schedRedraw () {
    if (rafPending) return
    rafPending = true
    requestAnimationFrame(function () {
      rafPending = false
      if (active) drawLints(active, curLints)
    })
  }

  // ── Caret position in contenteditable (for Alt+Enter) ─────────────────────
  function ceCaretOffset (el) {
    var sel = window.getSelection()
    if (!sel || !sel.rangeCount) return 0
    var r = sel.getRangeAt(0).cloneRange()
    r.collapse(true)
    var pos = 0; var found = false
    function walk (n) {
      if (found) return
      if (n.nodeType === 3) {
        if (n === r.startContainer) { pos += r.startOffset; found = true; return }
        pos += n.nodeValue.length
      } else if (n.nodeName === 'BR') {
        pos++
      } else {
        for (var c = n.firstChild; c; c = c.nextSibling) walk(c)
      }
    }
    walk(el)
    return pos
  }

  // ── Events ────────────────────────────────────────────────────────────────
  document.addEventListener('focusin', function (e) {
    if (!editingSettings.get().grammarCheck) return
    if (!isTracked(e.target) || isSkipped(e.target)) return
    if (active !== e.target) { clearOverlay(); curLints = []; active = e.target }
    debounceLint()
  }, true)

  document.addEventListener('focusout', function (e) {
    if (e.target === active) { clearOverlay(); active = null }
  }, true)

  document.addEventListener('input', function (e) {
    if (e.target === active) debounceLint()
  }, true)

  document.addEventListener('scroll', schedRedraw, true)
  window.addEventListener('resize', schedRedraw)

  // Click on underline span → show popup
  overlay.addEventListener('mousedown', function (e) {
    if (!e.isTrusted) return
    var t = e.target
    while (t && !t.dataset.i) t = t.parentElement
    if (!t) return
    e.preventDefault()
    var lint = curLints[+t.dataset.i]
    if (lint) showPopup(lint, spanAnchor(t))
  })

  // Clicks inside the overlay must not move focus away from the field
  hostEl.addEventListener('mousedown', function (e) {
    if (!e.isTrusted) return
    // without this the popup buttons take focus, the field blurs and the fix has no field to apply to
    e.preventDefault()
  })

  // Click outside shadow root → close popup
  document.addEventListener('mousedown', function (e) {
    // this capture listener runs before the host's own, so a click inside the shadow root is told apart by its retargeted target
    if (!e.isTrusted || e.target === hostEl) return
    hidePopup()
  }, true)

  // Alt+Enter → show popup for lint at current caret position
  document.addEventListener('keydown', function (e) {
    if (!e.isTrusted || !e.altKey || e.key !== 'Enter') return
    if (!active || !curLints.length) return
    var caret = active.isContentEditable
      ? ceCaretOffset(active)
      : (active.selectionStart || 0)
    var lint = null
    for (var i = 0; i < curLints.length; i++) {
      if (caret >= curLints[i].start && caret <= curLints[i].end) { lint = curLints[i]; break }
    }
    if (!lint) return
    var idx = curLints.indexOf(lint)
    var spanEl = overlay.querySelector('[data-i="' + idx + '"]')
    showPopup(lint, spanEl ? spanAnchor(spanEl) : active.getBoundingClientRect())
  }, true)

  editingSettings.listen(function (s) {
    if (!s.grammarCheck) { clearOverlay(); active = null; curLints = [] }
  })
})()
