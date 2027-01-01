import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { findDialogue } from '../../../shared/dialogue'

interface DialogueState {
  on: boolean
  deco: DecorationSet
}

const dialogueKey = new PluginKey<DialogueState>('foliantDialogue')

// Paragraph nodes never change in place, so only the edited paragraph is looked at again.
const cache = new WeakMap<PMNode, [number, number][]>()
const rangesIn = (block: PMNode): [number, number][] => {
  let r = cache.get(block)
  if (!r) {
    // Anything that isn't text (a line break) counts as one character, as it does in positions.
    r = findDialogue(block.textBetween(0, block.content.size, '', '\n'))
    cache.set(block, r)
  }
  return r
}

function build(doc: PMNode): DecorationSet {
  const decos: Decoration[] = []
  doc.descendants((node, at) => {
    if (!node.isTextblock) return true
    if (node.type.name !== 'heading') for (const [s, e] of rangesIn(node)) decos.push(Decoration.inline(at + 1 + s, at + 1 + e, { class: 'dialogue' }))
    return false
  })
  return DecorationSet.create(doc, decos)
}

/** Highlights dialogue on screen. The text itself never changes, so nothing of it is saved, exported or printed. */
export const DialogueHighlight = Extension.create({
  name: 'dialogueHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<DialogueState>({
        key: dialogueKey,
        state: {
          init: (): DialogueState => ({ on: false, deco: DecorationSet.empty }),
          apply(tr, value): DialogueState {
            const on = (tr.getMeta(dialogueKey) as boolean | undefined) ?? value.on
            if (on === value.on && !tr.docChanged) return value
            return { on, deco: on ? build(tr.doc) : DecorationSet.empty }
          }
        },
        props: {
          decorations: (state) => dialogueKey.getState(state)?.deco
        }
      })
    ]
  }
})

export function setDialogue(editor: Editor, on: boolean): void {
  if (editor.isDestroyed || (dialogueKey.getState(editor.state)?.on ?? false) === on) return
  editor.view.dispatch(editor.state.tr.setMeta(dialogueKey, on).setMeta('addToHistory', false))
}
