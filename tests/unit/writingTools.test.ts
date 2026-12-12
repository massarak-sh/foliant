import { describe, expect, it } from 'vitest'
import { findWritingTools, parseTasklist } from '../../src/shared/writingTools'
import { DEFAULT_APP_PREFS, normalizeAppPrefs } from '../../src/shared/types'

describe('grammar tool detection', () => {
  it('reads image names from tasklist CSV', () => {
    const csv = '"System Idle Process","0","Services","0","8 K"\r\n"GrammarlyForWindows.exe","4120","Console","1","95,212 K"\r\n"Foliant.exe","77","Console","1","1 K"\r\n'
    expect(parseTasklist(csv)).toEqual(['System Idle Process', 'GrammarlyForWindows', 'Foliant'])
  })
  it('recognises Grammarly and ProWritingAid by name, once each', () => {
    expect(findWritingTools(['explorer', 'Grammarly.Desktop', 'GrammarlyForWindows', 'ProWritingAid.Everywhere'])).toEqual(['Grammarly', 'ProWritingAid'])
    expect(findWritingTools(['explorer', 'WINWORD'])).toEqual([])
  })
})

describe('app preferences', () => {
  it('fills in defaults and ignores nonsense', () => {
    expect(normalizeAppPrefs(undefined)).toEqual(DEFAULT_APP_PREFS)
    expect(normalizeAppPrefs({ grammarTools: 'maybe' as never, spellcheck: 'no' as never })).toEqual(DEFAULT_APP_PREFS)
    expect(normalizeAppPrefs({ grammarTools: 'on', spellcheck: false })).toEqual({ grammarTools: 'on', spellcheck: false })
  })
})
