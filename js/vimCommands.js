/* global ipc, tabs, tasks */
/* UI-renderer handler for 'vim-command' IPC messages from the page preload.
   Each command is wired to the same Min functions used by default keybindings. */

var webviews = require('webviews.js')
var browserUI = require('browserUI.js')
var tabEditor = require('navbar/tabEditor.js')
var findinpage = require('findinpage.js')
var urlParser = require('util/urlParser.js')
var settings = require('util/settings/settings.js')
var focusMode = require('focusMode.js')

webviews.bindIPC('vim-command', function (tabId, args) {
  /* defence in depth: ignore if the feature is disabled */
  if (!settings.get('vimNavigation')) return

  /* only honour messages from the currently selected tab */
  if (tabId !== tabs.getSelected()) return

  var cmd = args[0]
  if (!cmd || !cmd.name) return

  switch (cmd.name) {
    case 'goBack':
      webviews.goBackIgnoringRedirects(tabs.getSelected())
      break

    case 'goForward':
      webviews.callAsync(tabs.getSelected(), 'goForward')
      break

    case 'reload':
      /* mirror defaultKeybindings 'reload': re-navigate error pages to their source */
      if (tabs.get(tabs.getSelected()).url.startsWith(webviews.internalPages.error)) {
        webviews.update(tabs.getSelected(),
          new URL(tabs.get(tabs.getSelected()).url).searchParams.get('url'))
      } else {
        webviews.callAsync(tabs.getSelected(), 'reload')
      }
      break

    case 'reloadIgnoringCache':
      webviews.callAsync(tabs.getSelected(), 'reloadIgnoringCache')
      break

    case 'closeTab':
      browserUI.closeTab(tabs.getSelected())
      break

    case 'restoreTab': {
      if (focusMode.enabled()) return
      var restoredTab = tasks.getSelected().tabHistory.pop()
      if (restoredTab) {
        browserUI.addTab(tabs.add(restoredTab), { enterEditMode: false })
      }
      break
    }

    case 'newTab':
      if (focusMode.enabled()) return
      browserUI.addTab()
      break

    case 'openSearch':
      tabEditor.show(tabs.getSelected())
      break

    case 'openSearchWithURL':
      /* Min's tabEditor already pre-fills the current URL by default */
      tabEditor.show(tabs.getSelected())
      break

    case 'prevTab': {
      var idx = tabs.getIndex(tabs.getSelected())
      var prev = tabs.getAtIndex(idx - 1) || tabs.getAtIndex(tabs.count() - 1)
      browserUI.switchToTab(prev.id)
      break
    }

    case 'nextTab': {
      var idx2 = tabs.getIndex(tabs.getSelected())
      var next = tabs.getAtIndex(idx2 + 1) || tabs.getAtIndex(0)
      browserUI.switchToTab(next.id)
      break
    }

    case 'firstTab':
      browserUI.switchToTab(tabs.getAtIndex(0).id)
      break

    case 'lastTab':
      browserUI.switchToTab(tabs.getAtIndex(tabs.count() - 1).id)
      break

    case 'startFind':
      findinpage.start()
      break

    case 'findNext':
      if (findinpage.activeTab && findinpage.input.value) {
        webviews.callAsync(findinpage.activeTab, 'findInPage',
          [findinpage.input.value, { forward: true, findNext: false }])
      }
      break

    case 'findPrev':
      if (findinpage.activeTab && findinpage.input.value) {
        webviews.callAsync(findinpage.activeTab, 'findInPage',
          [findinpage.input.value, { forward: false, findNext: false }])
      }
      break

    case 'copyURL': {
      var tab = tabs.get(tabs.getSelected())
      var pageURL = urlParser.getSourceURL(tab.url)
      if (pageURL) {
        ipc.send('clipboardWriteItem', { 'text/plain': pageURL })
      }
      break
    }

    case 'yankURL': {
      /* yank a link URL collected by the yf hint */
      var linkURL = cmd.url || ''
      if (linkURL && /^https?:\/\//i.test(linkURL)) {
        ipc.send('clipboardWriteItem', { 'text/plain': linkURL })
      }
      break
    }

    case 'openClipboard':
      ipc.invoke('clipboardReadText').then(function (text) {
        if (!text) return
        var url = urlParser.parse(text.trim())
        if (cmd.newTab) {
          browserUI.addTab(tabs.add({ url: url }), { enterEditMode: false })
        } else {
          webviews.update(tabs.getSelected(), url)
        }
      })
      break

    case 'openInNewTab': {
      /* only http/https to prevent page from opening privileged URLs */
      var newURL = cmd.url || ''
      if (!/^https?:\/\//i.test(newURL)) break
      browserUI.addTab(tabs.add({ url: newURL }), {
        enterEditMode: false,
        openInBackground: true
      })
      break
    }
  }
})
