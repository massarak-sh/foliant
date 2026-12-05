import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  TextRun,
  type ISectionOptions,
  type ParagraphChild
} from 'docx'
import type { ExportPrefs, RichNode } from '../../shared/types'
import { roundedWords, type Manuscript, type ResolvedLook } from '../../shared/export/compile'

/** Word (.docx). Uses real Word styles (Body Text, Heading 1–3), so it can be restyled in Word in one place. */

const TWIP_PER_MM = 1440 / 25.4
const tw = (mm: number): number => Math.round(mm * TWIP_PER_MM)

type Align = (typeof AlignmentType)[keyof typeof AlignmentType]
const ALIGN: Record<string, Align> = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED }

function runs(nodes: RichNode[] | undefined): ParagraphChild[] {
  const out: ParagraphChild[] = []
  let brk = false
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') {
      brk = true
      continue
    }
    if (n.type === 'text') {
      const m = new Set((n.marks ?? []).map((x) => x.type))
      out.push(
        new TextRun({
          text: n.text ?? '',
          bold: m.has('bold') || undefined,
          italics: m.has('italic') || undefined,
          underline: m.has('underline') ? {} : undefined,
          strike: m.has('strike') || undefined,
          break: brk ? 1 : undefined
        })
      )
      brk = false
    } else if (n.content) out.push(...runs(n.content))
  }
  if (brk) out.push(new TextRun({ text: '', break: 1 }))
  return out
}

export async function toDocx(ms: Manuscript, look: ResolvedLook, prefs: ExportPrefs): Promise<Uint8Array> {
  const t = look.text
  const halfPt = Math.round(t.fontSizePt * 2)
  const indent = Math.round(t.firstLineIndentEm * t.fontSizePt * 20)
  const line = Math.round(240 * t.lineSpacing)
  const after = Math.round(t.paragraphSpacingPt * 20)
  const contentH = look.page.heightMm - look.page.marginTopMm - look.page.marginBottomMm
  const drop = tw(contentH * 0.3)

  const body: Paragraph[] = []
  // The next text paragraph starts flush left (after a heading or separator, like a printed book).
  let flush = true
  let pendingBreak = false

  const sepPara = (): Paragraph =>
    new Paragraph({ style: 'FoliantSeparator', children: [new TextRun(look.separator)], pageBreakBefore: takeBreak() })
  const takeBreak = (): boolean | undefined => {
    const b = pendingBreak
    pendingBreak = false
    return b || undefined
  }

  const blocks = (nodes: RichNode[], quote = false): void => {
    for (const n of nodes) {
      switch (n.type) {
        case 'paragraph': {
          const align = ALIGN[String(n.attrs?.textAlign ?? '')]
          const style = quote ? 'FoliantQuote' : (flush && !look.smf) || align ? 'FoliantFirst' : 'FoliantBody'
          body.push(new Paragraph({ style, alignment: align, children: runs(n.content), pageBreakBefore: takeBreak() }))
          flush = false
          break
        }
        case 'heading': {
          const lvl = Number(n.attrs?.level) || 1
          body.push(
            new Paragraph({
              style: `FoliantTextHeading${Math.min(3, Math.max(1, lvl))}`,
              alignment: ALIGN[String(n.attrs?.textAlign ?? '')] ?? (lvl === 1 ? AlignmentType.CENTER : undefined),
              children: runs(n.content),
              pageBreakBefore: takeBreak()
            })
          )
          flush = true
          break
        }
        case 'blockquote':
          blocks(n.content ?? [], true)
          flush = true
          break
        case 'bulletList':
        case 'orderedList':
          ;(n.content ?? []).forEach((li, i) => {
            const mark = n.type === 'bulletList' ? '•' : `${i + 1}.`
            ;(li.content ?? []).forEach((c, j) => {
              body.push(
                new Paragraph({
                  style: 'FoliantList',
                  children: [new TextRun(j === 0 ? `${mark}\t` : '\t'), ...runs(c.content)],
                  pageBreakBefore: takeBreak()
                })
              )
            })
          })
          flush = true
          break
        case 'horizontalRule':
          body.push(sepPara())
          flush = true
          break
        default:
          if (n.content) blocks(n.content, quote)
      }
    }
  }

  for (const u of ms.units) {
    if (u.t === 'part') {
      body.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: body.length > 0 || undefined, children: [new TextRun(u.title)] }))
      pendingBreak = true
      flush = true
    } else if (u.t === 'chapter') {
      const first = body.length === 0
      body.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          pageBreakBefore: !first || undefined,
          children: [new TextRun(u.title)]
        })
      )
      pendingBreak = false
      flush = true
    } else if (u.t === 'sceneTitle') {
      body.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(u.title)], pageBreakBefore: takeBreak() }))
      flush = true
    } else if (u.t === 'separator') {
      body.push(sepPara())
      flush = true
    } else blocks(u.nodes)
  }
  if (body.length === 0) body.push(new Paragraph(''))

  const page = {
    size: { width: tw(look.page.widthMm), height: tw(look.page.heightMm) },
    margin: {
      top: tw(look.page.marginTopMm),
      bottom: tw(look.page.marginBottomMm),
      left: tw(look.page.marginLeftMm),
      right: tw(look.page.marginRightMm),
      header: tw(look.smf ? 12.7 : Math.max(8, look.page.marginTopMm / 2)),
      footer: tw(Math.max(8, look.page.marginBottomMm / 2 - 2))
    }
  }

  const pageNumber = look.smf
    ? {
        headers: {
          default: new Header({
            children: [new Paragraph({ alignment: AlignmentType.RIGHT, style: 'FoliantPlain', children: [new TextRun(look.header ?? ''), new TextRun({ children: [PageNumber.CURRENT] })] })]
          })
        }
      }
    : {
        footers: {
          default: new Footer({
            children: [new Paragraph({ alignment: AlignmentType.CENTER, style: 'FoliantPlain', children: [new TextRun({ children: [PageNumber.CURRENT], size: 20, color: '666666' })] })]
          })
        }
      }

  const sections: ISectionOptions[] = []
  if (prefs.titlePage) {
    const tp: Paragraph[] = []
    if (look.smf) {
      const contact = (prefs.contact.trim() || ms.author).split(/\r?\n/)
      tp.push(
        new Paragraph({
          style: 'FoliantPlain',
          tabStops: [{ type: 'right', position: tw(look.page.widthMm - look.page.marginLeftMm - look.page.marginRightMm) }],
          children: [new TextRun(contact[0] ?? ''), new TextRun(`\t${roundedWords(ms.words)}`)]
        })
      )
      for (const c of contact.slice(1)) tp.push(new Paragraph({ style: 'FoliantPlain', children: [new TextRun(c)] }))
    }
    tp.push(
      new Paragraph({
        style: 'FoliantTitle',
        spacing: { before: tw(contentH * (look.smf ? 0.4 : 0.33)) - (look.smf ? (prefs.contact.split('\n').length + 1) * 240 * 2 : 0) },
        children: [new TextRun(look.smf ? ms.title.toUpperCase() : ms.title)]
      })
    )
    if (ms.author) tp.push(new Paragraph({ style: 'FoliantByline', children: [new TextRun(look.smf ? `by ${ms.author}` : ms.author)] }))
    sections.push({ properties: { page }, children: tp })
  }
  sections.push({
    properties: { page: { ...page, pageNumbers: look.smf ? { start: 1 } : undefined } },
    ...pageNumber,
    children: body
  })

  const font = t.fontFamily
  const run = { font, size: halfPt }
  const doc = new Document({
    creator: ms.author || 'Foliant',
    title: ms.title,
    description: 'Exported from Foliant',
    features: { updateFields: false },
    styles: {
      default: {
        document: { run: { font, size: halfPt, language: { value: ms.lang === 'ru' ? 'ru-RU' : 'en-US' } }, paragraph: { spacing: { line, lineRule: LineRuleType.AUTO, after } } },
        heading1: {
          run: { ...run, size: look.smf ? halfPt : halfPt * 2, bold: false, color: '000000', allCaps: look.smf },
          paragraph: { alignment: AlignmentType.CENTER, spacing: { before: drop, after: 480 }, keepNext: true }
        },
        heading2: {
          run: { ...run, size: look.smf ? halfPt : Math.round(halfPt * 1.6), bold: false, color: '000000' },
          paragraph: { alignment: AlignmentType.CENTER, spacing: { before: look.smf ? drop : Math.round(halfPt * 10 * 3 * 1.6), after: look.smf ? 240 * 2 : Math.round(halfPt * 10 * 1.4 * 1.6), line: 240 }, keepNext: true }
        },
        heading3: {
          run: { ...run, size: Math.round(halfPt * 1.1), bold: true, color: '000000', italics: false },
          paragraph: { alignment: look.smf ? AlignmentType.CENTER : AlignmentType.LEFT, spacing: { before: 240, after: 120 }, keepNext: true }
        }
      },
      paragraphStyles: [
        { id: 'FoliantBody', name: 'Body Text', run, paragraph: { indent: { firstLine: indent }, spacing: { line, lineRule: LineRuleType.AUTO, after } } },
        { id: 'FoliantFirst', name: 'First Paragraph', basedOn: 'FoliantBody', next: 'FoliantBody', quickFormat: true, paragraph: { indent: { firstLine: 0 } } },
        { id: 'FoliantSeparator', name: 'Scene Separator', basedOn: 'FoliantBody', next: 'FoliantFirst', quickFormat: true, paragraph: { alignment: AlignmentType.CENTER, indent: { firstLine: 0 }, spacing: { before: look.smf ? 0 : 120, after: look.smf ? 0 : 120 }, keepNext: true } },
        { id: 'FoliantQuote', name: 'Block Quote', basedOn: 'FoliantBody', paragraph: { indent: { left: tw(10), right: tw(10), firstLine: 0 } } },
        { id: 'FoliantList', name: 'List Item', basedOn: 'FoliantBody', paragraph: { indent: { left: tw(8), hanging: tw(6), firstLine: 0 } } },
        { id: 'FoliantPlain', name: 'Plain', basedOn: 'FoliantBody', paragraph: { indent: { firstLine: 0 }, spacing: { line: 240, after: 0 } } },
        { id: 'FoliantTitle', name: 'Book Title', basedOn: 'FoliantBody', run: { size: look.smf ? halfPt : halfPt * 2.4 }, paragraph: { alignment: AlignmentType.CENTER, indent: { firstLine: 0 } } },
        { id: 'FoliantByline', name: 'Byline', basedOn: 'FoliantBody', run: { size: look.smf ? halfPt : Math.round(halfPt * 1.25) }, paragraph: { alignment: AlignmentType.CENTER, indent: { firstLine: 0 }, spacing: { before: 240 } } },
        { id: 'FoliantTextHeading1', name: 'Text Heading 1', basedOn: 'FoliantBody', next: 'FoliantFirst', run: { size: Math.round(halfPt * 1.9) }, paragraph: { indent: { firstLine: 0 }, spacing: { before: 120, after: 240 }, keepNext: true } },
        { id: 'FoliantTextHeading2', name: 'Text Heading 2', basedOn: 'FoliantBody', next: 'FoliantFirst', run: { size: Math.round(halfPt * 1.4) }, paragraph: { indent: { firstLine: 0 }, spacing: { before: 240, after: 120 }, keepNext: true } },
        { id: 'FoliantTextHeading3', name: 'Text Heading 3', basedOn: 'FoliantBody', next: 'FoliantFirst', run: { size: Math.round(halfPt * 1.15), bold: true }, paragraph: { indent: { firstLine: 0 }, spacing: { before: 240, after: 80 }, keepNext: true } }
      ]
    },
    sections
  })
  return new Uint8Array(await Packer.toBuffer(doc))
}
