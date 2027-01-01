import { useEffect, useRef, useState } from 'react'
import type { BinderFile, BinderItem, ItemKind } from '../../../shared/types'
import { ITEM_KINDS } from '../../../shared/types'
import {
  addItem,
  findItem,
  indent,
  locate,
  makeItem,
  moveItem,
  moveToArea,
  moveToManuscriptEnd,
  siblingsOf,
  moveUpDown,
  outdent,
  totalWords,
  trashItem,
  updateItem,
  walk,
  type Area,
  type DropPosition
} from '../../../shared/binder'
import { Icon } from './Icon'

interface Props {
  /** Open comments per item id. */
  comments: Record<string, number>
  /** Go to the next scene with open comments. */
  onComments: () => void
  binder: BinderFile
  counts: Record<string, { words: number }>
  selected: string | null
  onSelect: (id: string) => void
  onChange: (b: BinderFile, newSelection?: string) => void
  onEmptyTrash: () => void
  onQuickRef: (id: string) => void
  /** Export this item (and everything inside it). */
  onExport: (id: string) => void
}

const RANK: Record<ItemKind, number> = { part: 0, chapter: 1, folder: 1, section: 2, scene: 3, note: 3 }
const AREA_LABEL: Record<Area, string> = { manuscript: 'Manuscript', scraps: 'Scraps', research: 'Research', trash: 'Trash' }

function defaultTitle(kind: ItemKind, binder: BinderFile): string {
  const label = ITEM_KINDS.find((k) => k.kind === kind)!.label
  if (kind === 'note' || kind === 'folder') return `New ${label.toLowerCase()}`
  let n = 0
  for (const it of walk(binder.manuscript)) if (it.kind === kind) n++
  return `${label} ${n + 1}`
}

/**
 * Add a new item where a writer would expect it, based on what's selected:
 *  - same kind selected (or inside one) → right after it
 *  - a "bigger" item selected (e.g. a chapter when adding a scene) → at the end inside it
 */
export function smartAdd(binder: BinderFile, kind: ItemKind, selected: string | null): { binder: BinderFile; id: string } {
  const item = makeItem(kind, defaultTitle(kind, binder))
  let cur = selected ? locate(binder, selected) : undefined
  let curId = selected
  if (cur?.area === 'trash') cur = undefined
  if (!cur) {
    const area: Area = 'manuscript'
    // A scene with nothing selected goes into the last chapter.
    if (RANK[kind] > 1 && area === 'manuscript') {
      const chapters = binder.manuscript.filter((i) => RANK[i.kind] < RANK[kind])
      const last = chapters[chapters.length - 1]
      if (last) return { binder: addItem(binder, item, { insideId: last.id }), id: item.id }
    }
    return { binder: addItem(binder, item, { area }), id: item.id }
  }
  while (curId) {
    const it = findItem(binder, curId)!
    if (RANK[it.kind] === RANK[kind]) return { binder: addItem(binder, item, { afterId: it.id }), id: item.id }
    if (RANK[it.kind] < RANK[kind]) return { binder: addItem(binder, item, { insideId: it.id }), id: item.id }
    const loc = locate(binder, curId)!
    if (loc.parentId === null) return { binder: addItem(binder, item, { afterId: it.id }), id: item.id }
    curId = loc.parentId
  }
  return { binder: addItem(binder, item), id: item.id }
}

/** Open comments on an item and everything inside it. */
const commentsIn = (it: BinderItem, counts: Record<string, number>): number =>
  [...walk([it])].reduce((n, i) => n + (counts[i.id] ?? 0), 0)

interface Menu {
  x: number
  y: number
  id: string | null
  area: Area
}

export function Binder({ comments, onComments, binder, counts, selected, onSelect, onChange, onEmptyTrash, onQuickRef, onExport }: Props): React.JSX.Element {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [drop, setDrop] = useState<{ id: string; pos: DropPosition } | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [scrapsOpen, setScrapsOpen] = useState(true)
  const [endDrop, setEndDrop] = useState(false)
  const dragId = useRef<string | null>(null)

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  /** A new item at the end of the scraps. */
  const addScrap = (kind: ItemKind): void => {
    const n = makeItem(kind, kind === 'folder' ? 'New folder' : 'Scrap')
    onChange(addItem(binder, n, { area: 'scraps' }), n.id)
    setScrapsOpen(true)
    setRenaming(n.id)
  }

  const add = (kind: ItemKind, from: string | null = selected): void => {
    const r = smartAdd(binder, kind, from)
    onChange(r.binder, r.id)
    setRenaming(r.id)
  }

  const onKey = (e: React.KeyboardEvent, it: BinderItem): void => {
    if (renaming) return
    const flat = visibleOrder()
    const i = flat.indexOf(it.id)
    if (e.key === 'ArrowDown' && i < flat.length - 1) {
      e.preventDefault()
      onSelect(flat[i + 1])
    } else if (e.key === 'ArrowUp' && i > 0) {
      e.preventDefault()
      onSelect(flat[i - 1])
    } else if (e.key === 'F2' || (e.key === 'Enter' && !e.ctrlKey)) {
      e.preventDefault()
      setRenaming(it.id)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onChange(e.shiftKey ? outdent(binder, it.id) : indent(binder, it.id))
    } else if (e.key === 'Delete') {
      e.preventDefault()
      onChange(trashItem(binder, it.id))
    } else if (e.key === 'ArrowRight' && it.children.length && it.collapsed) {
      onChange(updateItem(binder, it.id, { collapsed: false }))
    } else if (e.key === 'ArrowLeft' && it.children.length && !it.collapsed) {
      onChange(updateItem(binder, it.id, { collapsed: true }))
    }
  }

  const visibleOrder = (): string[] => {
    const out: string[] = []
    const rec = (items: BinderItem[]): void => {
      for (const it of items) {
        out.push(it.id)
        if (!it.collapsed) rec(it.children)
      }
    }
    rec(binder.manuscript)
    if (scrapsOpen) rec(binder.scraps)
    if (trashOpen) rec(binder.trash)
    return out
  }

  /** Where a drop on this row would go. The last item of a list gets a bigger "after" zone. */
  const dropPos = (e: React.DragEvent, it: BinderItem): DropPosition => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const y = (e.clientY - r.top) / r.height
    const loc = locate(binder, it.id)
    const isLast = !!loc && loc.index === siblingsOf(binder, it.id).length - 1 && (it.collapsed || it.children.length === 0)
    if (y < 0.28) return 'before'
    if (y > (isLast ? 0.55 : 0.72)) return 'after'
    return 'inside'
  }

  const onDragOver = (e: React.DragEvent, it: BinderItem): void => {
    if (!dragId.current || dragId.current === it.id) return
    e.preventDefault()
    const pos = dropPos(e, it)
    if (drop?.id !== it.id || drop.pos !== pos) setDrop({ id: it.id, pos })
  }

  const onDrop = (e: React.DragEvent, it: BinderItem): void => {
    e.preventDefault()
    const id = dragId.current
    dragId.current = null
    setDrop(null)
    // Work the position out from the drop itself (the highlight state can lag behind the mouse).
    if (id && id !== it.id) onChange(moveItem(binder, id, it.id, dropPos(e, it)))
  }

  const row = (it: BinderItem, depth: number, area: Area): React.JSX.Element => {
    const total = totalWords(it, counts)
    const notes = commentsIn(it, comments)
    const cls = ['binder-row', selected === it.id ? 'selected' : '', drop?.id === it.id ? `drop-${drop.pos}` : ''].join(' ')
    return (
      <li key={it.id} role="treeitem" aria-expanded={it.children.length ? !it.collapsed : undefined} aria-selected={selected === it.id}>
        <div
          className={cls}
          style={{ paddingLeft: 6 + depth * 16 }}
          tabIndex={selected === it.id ? 0 : -1}
          draggable={renaming !== it.id}
          data-id={it.id}
          data-testid={`binder-${it.title}`}
          onClick={() => onSelect(it.id)}
          onDoubleClick={() => setRenaming(it.id)}
          onKeyDown={(e) => onKey(e, it)}
          onContextMenu={(e) => {
            e.preventDefault()
            onSelect(it.id)
            setMenu({ x: e.clientX, y: e.clientY, id: it.id, area })
          }}
          onDragStart={(e) => {
            dragId.current = it.id
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', it.title)
          }}
          onDragEnd={() => {
            dragId.current = null
            setDrop(null)
            setEndDrop(false)
          }}
          onDragOver={(e) => onDragOver(e, it)}
          onDragLeave={() => drop?.id === it.id && setDrop(null)}
          onDrop={(e) => onDrop(e, it)}
          ref={(el) => {
            if (el && selected === it.id && document.activeElement?.closest('.binder') && document.activeElement !== el && !renaming) el.focus()
          }}
        >
          <button
            className={`chev ${it.children.length ? '' : 'hidden'} ${it.collapsed ? '' : 'open'}`}
            tabIndex={-1}
            aria-label={it.collapsed ? 'Expand' : 'Collapse'}
            onClick={(e) => {
              e.stopPropagation()
              onChange(updateItem(binder, it.id, { collapsed: !it.collapsed }))
            }}
          >
            <Icon name="chevron" size={12} />
          </button>
          <span className={`kind kind-${it.kind}`} title={ITEM_KINDS.find((k) => k.kind === it.kind)?.label}>
            <Icon name={it.kind} size={15} />
          </span>
          {renaming === it.id ? (
            <input
              className="rename"
              autoFocus
              defaultValue={it.title}
              onFocus={(e) => e.target.select()}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                const t = e.target.value.trim()
                setRenaming(null)
                if (t && t !== it.title) onChange(updateItem(binder, it.id, { title: t }))
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                if (e.key === 'Escape') {
                  ;(e.target as HTMLInputElement).value = it.title
                  ;(e.target as HTMLInputElement).blur()
                }
              }}
            />
          ) : (
            <span className="title">{it.title}</span>
          )}
          {notes > 0 && (
            <span className="comment-count" title={`${notes} open ${notes === 1 ? 'comment' : 'comments'}${it.children.length ? ' in here' : ''}`} data-testid={`comments-${it.title}`}>
              <Icon name="comment" size={12} />
              {notes}
            </span>
          )}
          {total > 0 && <span className="count">{total.toLocaleString()}</span>}
        </div>
        {it.children.length > 0 && !it.collapsed && <ul role="group">{it.children.map((c) => row(c, depth + 1, area))}</ul>}
      </li>
    )
  }

  const areaHeader = (area: Area, extra?: React.ReactNode, title?: string): React.JSX.Element => (
    <div
      className="area-header"
      title={title}
      data-testid={`area-${area}`}
      onDragOver={(e) => {
        if (dragId.current) e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        const id = dragId.current
        dragId.current = null
        setDrop(null)
        if (id) onChange(moveToArea(binder, id, area))
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, id: null, area })
      }}
    >
      {AREA_LABEL[area]}
      {extra}
    </div>
  )

  const menuItems = (): React.ReactNode => {
    if (!menu) return null
    const it = menu.id ? findItem(binder, menu.id) : undefined
    const item = (label: string, fn: () => void, testid?: string, disabled = false): React.JSX.Element => (
      <button
        key={label}
        className="menu-item"
        disabled={disabled}
        data-testid={testid}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => {
          setMenu(null)
          fn()
        }}
      >
        {label}
      </button>
    )
    if (menu.area === 'trash') {
      return (
        <>
          {it && item('Put back', () => onChange(moveToArea(binder, it.id, 'manuscript')))}
          {binder.trash.length > 0 && item('Empty trash…', onEmptyTrash)}
        </>
      )
    }
    if (!it && menu.area === 'scraps') {
      return (
        <>
          {item('New scrap', () => addScrap('scene'), 'new-scrap')}
          {item('New folder in Scraps', () => addScrap('folder'))}
        </>
      )
    }
    if (!it) {
      return (
        <>
          {item('New chapter', () => add('chapter', null))}
          {item('New scene', () => add('scene', null))}
        </>
      )
    }
    const loc = locate(binder, it.id)!
    const inScraps = loc.area === 'scraps'
    return (
      <>
        {item('Rename', () => setRenaming(it.id))}
        {item('Open as quick reference', () => onQuickRef(it.id))}
        {!inScraps && item('Export…', () => onExport(it.id), 'export-item')}
        {inScraps
          ? item('Move back to the manuscript', () => onChange(moveToManuscriptEnd(binder, it.id)), 'unscrap-item')
          : item('Move to Scraps', () => onChange(moveToArea(binder, it.id, 'scraps')), 'scrap-item')}
        <div className="menu-sep" />
        {item('New scene here', () => add('scene', it.id))}
        {item('New section here', () => add('section', it.id))}
        {item('New chapter here', () => add('chapter', it.id))}
        {item('New item inside', () => {
          const n = makeItem(it.kind === 'chapter' || it.kind === 'part' ? 'scene' : it.kind, 'Untitled')
          onChange(addItem(binder, n, { insideId: it.id }), n.id)
          setRenaming(n.id)
        })}
        <div className="menu-sep" />
        <div className="menu-label">Turn into</div>
        <div className="menu-kinds">
          {ITEM_KINDS.map((k) => (
            <button
              key={k.kind}
              className={`kind-chip ${it.kind === k.kind ? 'on' : ''}`}
              data-testid={`kind-${k.kind}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => {
                setMenu(null)
                onChange(updateItem(binder, it.id, { kind: k.kind }))
              }}
            >
              <Icon name={k.kind} size={13} /> {k.label}
            </button>
          ))}
        </div>
        <div className="menu-sep" />
        {item('Move up', () => onChange(moveUpDown(binder, it.id, -1)), undefined, loc.index === 0)}
        {item('Move down', () => onChange(moveUpDown(binder, it.id, 1)))}
        {item('Indent (put inside the item above)   Tab', () => onChange(indent(binder, it.id)), 'indent', loc.index === 0)}
        {item('Outdent (move out of its parent)   Shift+Tab', () => onChange(outdent(binder, it.id)), 'outdent', loc.parentId === null)}
        <div className="menu-sep" />
        {item('Move to trash   Del', () => onChange(trashItem(binder, it.id)), 'trash-item')}
      </>
    )
  }

  const openTotal = [...binder.manuscript, ...binder.scraps].reduce((n, it) => n + commentsIn(it, comments), 0)

  return (
    <nav className="binder" aria-label="Binder">
      <div className="binder-actions">
        <button className="btn small" onClick={() => add('chapter')} title="New chapter" data-testid="add-chapter">
          <Icon name="plus" size={13} /> Chapter
        </button>
        <button className="btn small" onClick={() => add('scene')} title="New scene (Ctrl+N)" data-testid="add-scene">
          <Icon name="plus" size={13} /> Scene
        </button>
        <button className="btn small" onClick={() => add('section')} title="New section" data-testid="add-section">
          <Icon name="plus" size={13} /> Section
        </button>
      </div>
      <button
        className={`comments-bar ${openTotal ? 'some' : ''}`}
        onClick={onComments}
        disabled={!openTotal}
        title={openTotal ? 'Open comments in the whole project. Click to go to the next scene that has some.' : 'There are no open comments in this project'}
        data-testid="comments-bar"
      >
        <Icon name="comment" size={14} />
        <span className="title">{openTotal ? `${openTotal.toLocaleString()} open ${openTotal === 1 ? 'comment' : 'comments'}` : 'No open comments'}</span>
        {openTotal > 0 && <Icon name="chevron" size={13} />}
      </button>
      <div className="binder-tree">
        {areaHeader('manuscript')}
        <ul role="tree">{binder.manuscript.map((it) => row(it, 0, 'manuscript'))}</ul>
        <div
          className={`binder-end-drop ${endDrop ? 'on' : ''}`}
          data-testid="binder-end-drop"
          onDragOver={(e) => {
            if (!dragId.current) return
            e.preventDefault()
            if (!endDrop) setEndDrop(true)
            if (drop) setDrop(null)
          }}
          onDragLeave={() => setEndDrop(false)}
          onDrop={(e) => {
            e.preventDefault()
            const id = dragId.current
            dragId.current = null
            setEndDrop(false)
            if (id) onChange(moveToManuscriptEnd(binder, id))
          }}
        />
        <div className="scraps-block" data-testid="scraps">
          {areaHeader(
            'scraps',
            <>
              <button className="icon-btn subtle inline" onClick={() => addScrap('scene')} title="New scrap" aria-label="New scrap" data-testid="add-scrap">
                <Icon name="plus" size={12} />
              </button>
              <button className="icon-btn subtle inline" onClick={() => setScrapsOpen(!scrapsOpen)} title={scrapsOpen ? 'Hide scraps' : 'Show scraps'}>
                <span className="muted small">{!scrapsOpen && binder.scraps.length ? `${binder.scraps.length} · ` : ''}{scrapsOpen ? 'hide' : 'show'}</span>
              </button>
            </>,
            'Cut passages and spare scenes, kept at hand. Not counted in the manuscript and never exported. Drag items here or back.'
          )}
          {scrapsOpen && binder.scraps.length > 0 && <ul role="tree">{binder.scraps.map((it) => row(it, 0, 'scraps'))}</ul>}
          {scrapsOpen && binder.scraps.length === 0 && <p
              className="scraps-empty muted small"
              onDragOver={(e) => {
                if (dragId.current) e.preventDefault()
              }}
              onDrop={(e) => {
                e.preventDefault()
                const id = dragId.current
                dragId.current = null
                setDrop(null)
                if (id) onChange(moveToArea(binder, id, 'scraps'))
              }}
            >Drag scenes or passages here to keep them out of the book.</p>}
        </div>
        <div className="trash-block">
          {areaHeader(
            'trash',
            <button className="icon-btn subtle inline" onClick={() => setTrashOpen(!trashOpen)} title={trashOpen ? 'Hide trash' : 'Show trash'}>
              <span className="muted small">{binder.trash.length ? `${binder.trash.length} · ` : ''}{trashOpen ? 'hide' : 'show'}</span>
            </button>
          )}
          {trashOpen && <ul role="tree">{binder.trash.map((it) => row(it, 0, 'trash'))}</ul>}
        </div>
      </div>
      {menu && (
        <div className="menu" style={{ left: menu.x, top: Math.min(menu.y, window.innerHeight - 420) }} onMouseDown={(e) => e.stopPropagation()}>
          {menuItems()}
        </div>
      )}
    </nav>
  )
}
