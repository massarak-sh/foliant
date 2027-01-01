import { describe, expect, it } from 'vitest'
import { findDialogue } from '../../src/shared/dialogue'

const spoken = (t: string): string[] => findDialogue(t).map(([a, b]) => t.slice(a, b))

describe('finding dialogue', () => {
  it('finds speech in every kind of double quote', () => {
    expect(spoken('“If anyone asks,” she said, “I went out.” He left.')).toEqual(['“If anyone asks,”', '“I went out.”'])
    expect(spoken('"Go," he said. "Now."')).toEqual(['"Go,"', '"Now."'])
    expect(spoken('„Idź”, powiedział. „Geh“, sagte er. «Ідзі», сказаў ён.')).toEqual(['„Idź”', '„Geh“', '«Ідзі»'])
  })

  it('copes with straight, curly and wrongly turned marks mixed in one paragraph', () => {
    expect(
      spoken('"I taught myself. Why I had to go on.” The chamber hummed. “And now you\'re telling me I was made to—“ Her voice broke. ”Many times, it served some purpose?” She trembled. “You\'re telling me I needed it?"')
    ).toEqual(['"I taught myself. Why I had to go on.”', '“And now you\'re telling me I was made to—“', '”Many times, it served some purpose?”', '“You\'re telling me I needed it?"'])
    expect(spoken('He was 5\'10" and thin. "Was he?"')).toEqual(['"Was he?"'])
    expect(spoken('She stopped—“No.” Then: («Так») and « Oui », he said.')).toEqual(['“No.”', '«Так»', '« Oui »'])
    // A forgotten closing mark doesn't turn the rest of the paragraph inside out.
    expect(spoken('“Wait, she said. “Now go.” He went.')).toEqual(['“Wait, she said.', '“Now go.”'])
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
