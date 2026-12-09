/* global MutationObserver */

var webviews = require('webviews.js')
var settings = require('util/settings/settings.js')

// leaving the toolbar for a moment (e.g. to reach a menu) shouldn't make it vanish under the pointer
const HIDE_DELAY = 400
// a flick to the top edge can stop in the window's resize border, which never enters the toolbar
const FIRST_HIDE_DELAY = 1000
// keep in sync with the distance used for page mouse events in viewManager.js
const EDGE_DISTANCE = 8
// keep in sync with the toolbar transition in tabBar.css
const ANIMATION_MS = 150

var navbar = document.getElementById('navbar')
var findBar = document.getElementById('findinpage-bar')
var passwordBar = document.getElementById('password-capture-bar')

var enabled = false
var hovering = false
var hideTimer = null
var pageOffsetTimer = null
var animated = false

// UI that is drawn inside or directly below the toolbar needs it laid out normally
function isPinned () {
  const classes = document.body.classList
  return classes.contains('is-edit-mode') || classes.contains('task-overlay-is-shown') || !findBar.hidden || !passwordBar.hidden
}

function update () {
  var mode = 'normal'
  if (enabled && !isPinned()) {
    mode = hovering ? 'overlay' : 'hidden'
  }
  document.body.classList.toggle('toolbar-hidden', mode === 'hidden')

  clearTimeout(pageOffsetTimer)
  if (animated && mode === 'hidden' && webviews.toolbarMode !== 'hidden') {
    // the page view covers the toolbar, so it can only move up once the toolbar has slid away
    pageOffsetTimer = setTimeout(function () {
      webviews.setToolbarMode('hidden')
    }, ANIMATION_MS)
  } else {
    webviews.setToolbarMode(mode)
  }
}

function scheduleHide (delay) {
  clearTimeout(hideTimer)
  hideTimer = setTimeout(function () {
    hovering = false
    update()
  }, delay)
}

function onEdgeHover () {
  if (enabled && !hovering) {
    hovering = true
    scheduleHide(FIRST_HIDE_DELAY)
    update()
  }
}

function initialize () {
  // page views receive the pointer themselves, so this only covers UI shown without one (new tab page)
  document.addEventListener('mousemove', function (e) {
    if (e.clientY <= EDGE_DISTANCE) {
      onEdgeHover()
    }
  })

  ipc.on('toolbar-edge-hover', onEdgeHover)

  navbar.addEventListener('mouseenter', function () {
    clearTimeout(hideTimer)
  })

  navbar.addEventListener('mouseleave', function () {
    if (!enabled) {
      return
    }
    scheduleHide(HIDE_DELAY)
  })

  var observer = new MutationObserver(update)
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  observer.observe(findBar, { attributes: true, attributeFilter: ['hidden'] })
  observer.observe(passwordBar, { attributes: true, attributeFilter: ['hidden'] })

  settings.listen('autoHideToolbar', function (value) {
    enabled = value === true
    hovering = false
    clearTimeout(hideTimer)
    update()
  })

  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // wait until the initial state has been rendered, otherwise the toolbar slides out on launch
    setTimeout(function () {
      animated = true
      document.body.classList.add('toolbar-animated')
    }, 500)
  }
}

module.exports = { initialize }
