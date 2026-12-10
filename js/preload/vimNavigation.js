/* global ipc, editingSettings, vimNavLogic, ShadowRoot, getComputedStyle */
;(function () {
  /* Vimium-style browsing keys; active only when vimNavigation setting is on */

  /* ── Editable-field detection ─────────────────────────────────────────── */
  var EDITABLE_INPUT = {
    text: 1,
    search: 1,
    email: 1,
    url: 1,
    password: 1,
    number: 1,
    tel: 1,
    date: 1,
    time: 1,
    'datetime-local': 1,
    month: 1,
    week: 1,
    color: 1
  }

  function isEditable (el) {
    if (!el || el === document.body || el === document.documentElement) return false
    var tag = el.tagName
    if (tag === 'INPUT') return !!EDITABLE_INPUT[(el.type || 'text').toLowerCase()]
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (el.isContentEditable) return true
    var root = el.getRootNode()
    if (root instanceof ShadowRoot) return isEditable(root.host)
    return false
  }

  /* ── Closed shadow-root overlay ───────────────────────────────────────── */
  var host = null
  var shadow = null
  var pendingEl = null
  var hintsLayer = null
  var helpEl = null

  var OVERLAY_CSS = [
    ':host{all:initial;display:block;position:fixed;top:0;left:0;',
    'width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none}',
    '#pk{position:fixed;bottom:8px;right:8px;background:rgba(0,0,0,.82);',
    'color:#fff;font:bold 12px/1.5 monospace;padding:1px 7px;border-radius:3px;',
    'z-index:2147483647;display:none;pointer-events:none}',
    '#hl{position:fixed;top:0;left:0;width:100%;height:100%;',
    'pointer-events:none;z-index:2147483646}',
    '.hl{position:absolute;background:#ff0;color:#000;',
    'font:bold 11px/1.2 monospace;padding:1px 3px;border-radius:2px;',
    'border:1px solid #c8a500;white-space:nowrap}',
    '.hl .m{color:#999}',
    '#help{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);',
    'background:rgba(10,10,10,.93);color:#ddd;font:12px/1.65 monospace;',
    'padding:16px 24px;border-radius:8px;z-index:2147483647;pointer-events:auto;',
    'max-height:80vh;overflow-y:auto;min-width:390px}',
    '#help h3{margin:0 0 10px;color:#fff;font-size:14px}',
    '#help table{border-collapse:collapse;width:100%}',
    '#help td{padding:1px 10px 1px 0;vertical-align:top}',
    '#help td:first-child{color:#ff0;white-space:nowrap}'
  ].join('')

  function ensureOverlay () {
    if (host) return
    host = document.createElement('div')
    document.documentElement.appendChild(host)
    shadow = host.attachShadow({ mode: 'closed' })
    var s = document.createElement('style')
    s.textContent = OVERLAY_CSS
    shadow.appendChild(s)
    pendingEl = document.createElement('div')
    pendingEl.id = 'pk'
    shadow.appendChild(pendingEl)
  }

  function removeOverlay () {
    if (!host) return
    host.parentNode && host.parentNode.removeChild(host)
    host = null; shadow = null; pendingEl = null; hintsLayer = null; helpEl = null
  }

  /* ── Scrolling ────────────────────────────────────────────────────────── */
  function scrollTarget () {
    // in quirks mode the viewport scrolls through <body>, not <html>
    var root = document.scrollingElement || document.documentElement
    if (root.scrollHeight > root.clientHeight + 1) return root
    var el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
    while (el && el !== root) {
      var ov = getComputedStyle(el).overflowY
      if ((ov === 'auto' || ov === 'scroll') && el.scrollHeight > el.clientHeight) return el
      el = el.parentElement
    }
    return root
  }

  function scroll (dx, dy) {
    scrollTarget().scrollBy({ left: dx, top: dy, behavior: 'auto' })
  }

  /* ── Link-hint mode ──────────────────────────────────────────────────── */
  var hintMode = false
  var hintAction = '' /* 'click' | 'newTab' | 'yank' */
  var hintTyped = ''
  var hintItems = []

  var CLICKABLE = [
    'a[href]', 'button', 'input:not([type=hidden])',
    'select', 'textarea', 'summary',
    '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]',
    '[role=checkbox]', '[role=switch]', '[role=option]',
    '[onclick]', '[tabindex]', 'label[for]', '[contenteditable=""]', '[contenteditable=true]'
  ].join(',')

  function inVP (r) {
    return r.width > 0 && r.height > 0 &&
      r.top < window.innerHeight && r.bottom > 0 &&
      r.left < window.innerWidth && r.right > 0
  }

  function startHints (action) {
    hintAction = action
    hintTyped = ''

    var els = Array.from(document.querySelectorAll(CLICKABLE)).filter(function (el) {
      var r = el.getBoundingClientRect()
      if (!inVP(r)) return false
      var s = getComputedStyle(el)
      if (s.visibility === 'hidden' || s.display === 'none') return false
      if (el.hasAttribute('tabindex') && parseInt(el.getAttribute('tabindex'), 10) < 0) return false
      return true
    })
    if (!els.length) return

    ensureOverlay()
    var labels = vimNavLogic.generateHintLabels(els.length)

    if (!hintsLayer) {
      hintsLayer = document.createElement('div')
      hintsLayer.id = 'hl'
      shadow.appendChild(hintsLayer)
    }
    hintsLayer.innerHTML = ''

    hintItems = els.map(function (el, i) {
      var r = el.getBoundingClientRect()
      var div = document.createElement('div')
      div.className = 'hl'
      div.style.left = Math.max(0, r.left) + 'px'
      div.style.top = Math.max(0, r.top) + 'px'
      div.textContent = labels[i]
      hintsLayer.appendChild(div)
      return { el: el, label: labels[i], div: div }
    })

    hintMode = true
  }

  function clearHints () {
    hintMode = false; hintTyped = ''; hintItems = []
    if (hintsLayer) {
      hintsLayer.innerHTML = ''
      hintsLayer.parentNode && hintsLayer.parentNode.removeChild(hintsLayer)
      hintsLayer = null
    }
  }

  function activateHint (item) {
    var el = item.el
    var action = hintAction
    clearHints()
    if (action === 'yank') {
      var url = el.href || el.src || ''
      ipc.send('vim-command', { name: 'yankURL', url: url })
      return
    }
    if (action === 'newTab' && el.tagName === 'A' && el.href) {
      ipc.send('vim-command', { name: 'openInNewTab', url: el.href })
      return
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      el.focus()
    } else {
      el.focus(); el.click()
    }
  }

  function updateHintDisplay () {
    hintItems.forEach(function (h) {
      if (!h.label.startsWith(hintTyped)) {
        h.div.style.display = 'none'; return
      }
      h.div.style.display = ''
      h.div.innerHTML = '<span class="m">' + hintTyped + '</span>' +
        h.label.slice(hintTyped.length)
    })
  }

  function handleHintKey (key) {
    if (key === 'Escape') { clearHints(); return }
    if (key === 'Backspace') {
      if (hintTyped.length) { hintTyped = hintTyped.slice(0, -1); updateHintDisplay() }
      return
    }
    if (vimNavLogic.ALPHABET.indexOf(key) === -1) return
    hintTyped += key
    var matching = hintItems.filter(function (h) { return h.label.startsWith(hintTyped) })
    if (!matching.length) { clearHints(); return }
    if (matching.length === 1 && matching[0].label === hintTyped) {
      activateHint(matching[0]); return
    }
    updateHintDisplay()
  }

  /* ── Help overlay ─────────────────────────────────────────────────────── */
  var HELP_HTML = '<h3>Vim Navigation &nbsp;<small style="color:#aaa;font-size:11px">Esc / ? to close</small></h3>' +
    '<table>' +
    '<tr><td>j / k</td><td>scroll down / up</td><td>H / L</td><td>back / forward</td></tr>' +
    '<tr><td>h / l</td><td>scroll left / right</td><td>r / R</td><td>reload / hard reload</td></tr>' +
    '<tr><td>d / u</td><td>half page ↓ / ↑</td><td>x / X</td><td>close / restore tab</td></tr>' +
    '<tr><td>Space</td><td>full page ↓ (browser default)</td><td>t</td><td>new tab</td></tr>' +
    '<tr><td>gg / G</td><td>top / bottom</td><td>o / O</td><td>search bar</td></tr>' +
    '<tr><td>f / F</td><td>hints (tab / new)</td><td>J/gT K/gt</td><td>prev/next tab</td></tr>' +
    '<tr><td>/ &nbsp;</td><td>find in page</td><td>g0 / g$</td><td>first/last tab</td></tr>' +
    '<tr><td>n / N</td><td>next / prev match</td><td>gi</td><td>focus input</td></tr>' +
    '<tr><td>yy / yf</td><td>copy URL / copy link</td><td>p / P</td><td>open clipboard</td></tr>' +
    '</table>'

  var helpVisible = false

  function toggleHelp () {
    if (helpVisible) { closeHelp(); return }
    ensureOverlay()
    helpEl = document.createElement('div')
    helpEl.id = 'help'
    helpEl.innerHTML = HELP_HTML
    shadow.appendChild(helpEl)
    helpVisible = true
  }

  function closeHelp () {
    if (helpEl && helpEl.parentNode) helpEl.parentNode.removeChild(helpEl)
    helpEl = null; helpVisible = false
  }

  /* ── gi: focus first visible text input ───────────────────────────────── */
  function focusFirstInput () {
    var sel = 'input:not([type=hidden]):not([type=button]):not([type=submit])' +
              ':not([type=checkbox]):not([type=radio]):not([type=range])' +
              ':not([type=file]):not([disabled]),textarea:not([disabled])'
    var el = Array.from(document.querySelectorAll(sel)).find(function (el) {
      var r = el.getBoundingClientRect()
      var s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
    })
    if (el) el.focus()
  }

  /* ── Key dispatch ─────────────────────────────────────────────────────── */
  var LINE = 60
  var countBuf = ''
  var seqBuf = ''
  var seqTimer = null

  function clearSeq () {
    countBuf = ''; seqBuf = ''
    clearTimeout(seqTimer); seqTimer = null
    if (pendingEl) pendingEl.style.display = 'none'
  }

  function resetTimer () {
    clearTimeout(seqTimer)
    seqTimer = setTimeout(clearSeq, 1000)
  }

  /* Returns true if the key sequence was handled, false to let it through */
  function dispatch (seq, count) {
    var ph = window.innerHeight
    var rep = function (fn) { for (var i = 0; i < count; i++) fn() }
    switch (seq) {
      case 'j': rep(function () { scroll(0, LINE) }); return true
      case 'k': rep(function () { scroll(0, -LINE) }); return true
      case 'h': rep(function () { scroll(-LINE, 0) }); return true
      case 'l': rep(function () { scroll(LINE, 0) }); return true
      case 'd': rep(function () { scroll(0, ph / 2) }); return true
      case 'u': rep(function () { scroll(0, -ph / 2) }); return true
      case 'gg': window.scrollTo({ top: 0, behavior: 'auto' }); return true
      case 'G': window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }); return true
      case 'f': startHints('click'); return true
      case 'F': startHints('newTab'); return true
      case 'yf': startHints('yank'); return true
      case 'H': ipc.send('vim-command', { name: 'goBack' }); return true
      case 'L': ipc.send('vim-command', { name: 'goForward' }); return true
      case 'r': ipc.send('vim-command', { name: 'reload' }); return true
      case 'R': ipc.send('vim-command', { name: 'reloadIgnoringCache' }); return true
      case 'x': ipc.send('vim-command', { name: 'closeTab' }); return true
      case 'X': ipc.send('vim-command', { name: 'restoreTab' }); return true
      case 't': ipc.send('vim-command', { name: 'newTab' }); return true
      case 'o': ipc.send('vim-command', { name: 'openSearch' }); return true
      case 'O': ipc.send('vim-command', { name: 'openSearchWithURL' }); return true
      case 'J': case 'gT': rep(function () { ipc.send('vim-command', { name: 'prevTab' }) }); return true
      case 'K': case 'gt': rep(function () { ipc.send('vim-command', { name: 'nextTab' }) }); return true
      case 'g0': ipc.send('vim-command', { name: 'firstTab' }); return true
      case 'g$': ipc.send('vim-command', { name: 'lastTab' }); return true
      case '/': ipc.send('vim-command', { name: 'startFind' }); return true
      case 'n': rep(function () { ipc.send('vim-command', { name: 'findNext' }) }); return true
      case 'N': rep(function () { ipc.send('vim-command', { name: 'findPrev' }) }); return true
      case 'yy': ipc.send('vim-command', { name: 'copyURL' }); return true
      case 'p': ipc.send('vim-command', { name: 'openClipboard', newTab: false }); return true
      case 'P': ipc.send('vim-command', { name: 'openClipboard', newTab: true }); return true
      case 'gi': focusFirstInput(); return true
      case '?': toggleHelp(); return true
      case 'Escape':
        if (helpVisible) { closeHelp(); return true }
        clearHints()
        var ae = document.activeElement
        if (ae && !isEditable(ae) && ae !== document.body) ae.blur()
        return true
      default: return false
    }
  }

  function onKey (e) {
    if (!e.isTrusted || e.isComposing) return

    /* Hint mode swallows all keys */
    if (hintMode) {
      e.preventDefault(); e.stopImmediatePropagation()
      handleHintKey(e.key)
      return
    }

    /* Ctrl-d/f/u/b are Min shortcuts (bookmark, find, ...) that also fire, so no Ctrl combos here */
    if (e.altKey || e.metaKey || e.ctrlKey) return

    /* Pass through when typing in an editable field */
    if (isEditable(document.activeElement)) return

    var key = e.key
    var r = vimNavLogic.processKey(countBuf, seqBuf, key)

    if (r.kind === 'digit') {
      e.preventDefault(); e.stopImmediatePropagation()
      countBuf = r.countBuf
      ensureOverlay()
      pendingEl.textContent = countBuf
      pendingEl.style.display = 'block'
      resetTimer(); return
    }

    if (r.kind === 'pending') {
      e.preventDefault(); e.stopImmediatePropagation()
      countBuf = r.countBuf; seqBuf = r.seqBuf
      ensureOverlay()
      pendingEl.textContent = (countBuf || '') + seqBuf
      pendingEl.style.display = 'block'
      resetTimer(); return
    }

    if (r.kind === 'done') {
      var handled = dispatch(r.seq, r.count)
      clearSeq()
      if (handled) { e.preventDefault(); e.stopImmediatePropagation() }
      return
    }

    /* unknown: discard buffered sequence, let this key through */
    clearSeq()
  }

  /* ── Enable / disable ─────────────────────────────────────────────────── */
  var active = false

  function enable () {
    if (active) return
    active = true
    window.addEventListener('keydown', onKey, true)
  }

  function disable () {
    if (!active) return
    active = false
    window.removeEventListener('keydown', onKey, true)
    clearSeq()
    clearHints()
    closeHelp()
    removeOverlay()
  }

  function applySettings (s) {
    if (s.vimNavigation) enable()
    else disable()
  }

  editingSettings.listen(applySettings)
  applySettings(editingSettings.get())
}())
