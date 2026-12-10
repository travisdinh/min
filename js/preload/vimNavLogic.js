/* Pure logic for vim navigation: label generation and key-sequence parsing.
   Loaded via preload concatenation and directly via require() in unit tests. */

var vimNavLogic = (function () {
  var ALPHABET = 'sadfjklewcmpgh'

  /* Generate N prefix-free hint labels of minimum equal length */
  function generateHintLabels (n) {
    if (n === 0) return []
    var base = ALPHABET.length
    var len = 1
    while (Math.pow(base, len) < n) len++
    var labels = []
    for (var i = 0; i < n; i++) {
      var label = ''
      var idx = i
      for (var j = 0; j < len; j++) {
        label = ALPHABET[idx % base] + label
        idx = Math.floor(idx / base)
      }
      labels.push(label)
    }
    return labels
  }

  /* Keys that begin a two-key sequence */
  var MULTI_PREFIXES = { g: true, y: true }

  /* Complete two-key sequences */
  var MULTI_SEQS = {
    gg: true,
    gt: true,
    gT: true,
    gi: true,
    g0: true,
    g$: true,
    yy: true,
    yf: true
  }

  /**
   * Process one keypress in the sequence state machine.
   *
   * @param {string} countBuf  Digits accumulated as the count prefix
   * @param {string} seqBuf    Non-digit key chars accumulated since last action
   * @param {string} key       New key string (e.g. 'j', 'g', 'C-d', 'Escape')
   * @returns {{ kind: 'digit'|'pending'|'done'|'unknown', seq?, count?, countBuf?, seqBuf? }}
   *   digit   – digit appended to count prefix; new countBuf returned
   *   pending – waiting for the next key; new seqBuf returned
   *   done    – complete action; seq and count returned
   *   unknown – unrecognised multi-key sequence; discard and fall through
   */
  function processKey (countBuf, seqBuf, key) {
    /* Accumulate count prefix while no sequence has started */
    if (seqBuf === '') {
      if (/^[1-9]$/.test(key) || (key === '0' && countBuf !== '')) {
        return { kind: 'digit', countBuf: countBuf + key, seqBuf: '' }
      }
    }

    var newSeq = seqBuf + key
    var count = parseInt(countBuf || '1', 10)

    if (MULTI_SEQS[newSeq]) {
      return { kind: 'done', seq: newSeq, count: count }
    }
    if (seqBuf === '' && MULTI_PREFIXES[key]) {
      return { kind: 'pending', countBuf: countBuf, seqBuf: key }
    }
    if (seqBuf !== '') {
      /* had a prefix; key didn't complete a known sequence */
      return { kind: 'unknown' }
    }
    return { kind: 'done', seq: key, count: count }
  }

  /* Return labels that begin with `typed` */
  function narrowHints (labels, typed) {
    return labels.filter(function (l) { return l.startsWith(typed) })
  }

  var api = {
    ALPHABET: ALPHABET,
    generateHintLabels: generateHintLabels,
    processKey: processKey,
    narrowHints: narrowHints
  }

  return api
}())

if (typeof module !== 'undefined' && typeof window === 'undefined') {
  module.exports = vimNavLogic
}
