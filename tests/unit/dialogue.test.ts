import { describe, expect, it } from 'vitest'
import { findDialogue } from '../../src/shared/dialogue'

const spoken = (t: string): string[] => findDialogue(t).map(([a, b]) => t.slice(a, b))

describe('finding dialogue', () => {
  it('finds speech in every kind of double quote', () => {
    expect(spoken('“If anyone asks,” she said, “I went out.” He left.')).toEqual(['“If anyone asks,”', '“I went out.”'])
    expect(spoken('"Go," he said. "Now."')).toEqual(['"Go,"', '"Now."'])
    expect(spoken('„Idź”, powiedział. „Geh“, sagte er. «Ідзі», сказаў ён.')).toEqual(['„Idź”', '„Geh“', '«Ідзі»'])
  })

  it('marks speech that goes on in the next paragraph up to the end of this one', () => {
    expect(spoken('He sighed. “It was long ago')).toEqual(['“It was long ago'])
  })

  it('finds British single quotes, but never apostrophes or a word in quotes', () => {
    expect(spoken('‘Don’t go,’ she said. ‘It’s late.’')).toEqual(['‘Don’t go,’', '‘It’s late.’'])
    expect(spoken("'Don't go,' she said.")).toEqual(["'Don't go,'"])
    expect(spoken('The boys’ coats weren’t dry, and the ‘doctor’ knew it.')).toEqual([])
    expect(spoken("The boys' coats weren't dry.")).toEqual([])
  })

  it('leaves quotes inside speech to the speech around them', () => {
    expect(spoken('“He said ‘wait,’ and left,” she said.')).toEqual(['“He said ‘wait,’ and left,”'])
  })

  it('follows dialogue written with dashes', () => {
    expect(spoken('— Ідзі, — сказаў ён. — Ужо позна.')).toEqual(['— Ідзі,', '— Ужо позна.'])
    expect(spoken('– Chodź tu!')).toEqual(['– Chodź tu!'])
    expect(spoken('She waited — for what? — and then left.')).toEqual([])
  })

  it('copes with empty paragraphs and lone marks', () => {
    for (const t of ['', '—', '“', "'", '— ']) expect(() => findDialogue(t)).not.toThrow()
    expect(spoken('')).toEqual([])
  })
})
