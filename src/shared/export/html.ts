import type { ExportPrefs, RichNode } from '../types'
import type { Manuscript, ResolvedLook, Unit } from './compile'
import { roundedWords } from './compile'

/** HTML for export: used for PDF (printed by Chromium, like the page view) and for EPUB chapters. */

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const MARK_TAGS: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's' }

export function inlineHtml(nodes: RichNode[] | undefined): string {
  let out = ''
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') out += '<br/>'
    else if (n.type === 'text') {
      let s = esc(n.text ?? '')
      for (const m of n.marks ?? []) {
        const tag = MARK_TAGS[m.type]
        if (tag) s = `<${tag}>${s}</${tag}>`
      }
      out += s
    } else if (n.content) out += inlineHtml(n.content)
  }
  return out
}

const alignAttr = (n: RichNode): string => {
  const a = n.attrs?.textAlign
  return a === 'center' || a === 'right' || a === 'justify' ? ` class="al-${a}"` : ''
}

export function blocksHtml(nodes: RichNode[], separator: string): string {
  let out = ''
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph': {
        const inner = inlineHtml(n.content)
        out += `<p${alignAttr(n)}>${inner || '<br/>'}</p>\n`
        break
      }
      case 'heading': {
        const lvl = Math.min(3, Math.max(1, Number(n.attrs?.level) || 1))
        out += `<h${lvl + 3} class="th${lvl}${alignAttr(n) ? ' al-' + n.attrs?.textAlign : ''}">${inlineHtml(n.content)}</h${lvl + 3}>\n`
        break
      }
      case 'blockquote':
        out += `<blockquote>\n${blocksHtml(n.content ?? [], separator)}</blockquote>\n`
        break
      case 'bulletList':
      case 'orderedList': {
        const tag = n.type === 'bulletList' ? 'ul' : 'ol'
        out += `<${tag}>\n${(n.content ?? []).map((li) => `<li>${blocksHtml(li.content ?? [], separator)}</li>\n`).join('')}</${tag}>\n`
        break
      }
      case 'horizontalRule':
        out += `<p class="scene-break">${esc(separator)}</p>\n`
        break
      default:
        if (n.content) out += blocksHtml(n.content, separator)
    }
  }
  return out
}

export function unitsHtml(units: Unit[], look: ResolvedLook): string {
  let out = ''
  for (const u of units) {
    if (u.t === 'part') out += `<section class="f-part"><h1>${esc(u.title)}</h1></section>\n`
    else if (u.t === 'chapter') out += `<h2 class="f-chapter${u.title ? '' : ' untitled'}">${esc(u.title)}</h2>\n`
    else if (u.t === 'sceneTitle') out += `<h3 class="f-scene">${esc(u.title)}</h3>\n`
    else if (u.t === 'separator') out += `<p class="scene-break">${esc(look.separator)}</p>\n`
    else out += blocksHtml(u.nodes, look.separator)
  }
  return out
}

/** CSS for the text itself, shared by PDF and EPUB. Mirrors the page view's styles. */
export function textCss(look: ResolvedLook, unit: 'pt' | 'em' = 'pt'): string {
  const t = look.text
  const size = unit === 'pt' ? `${t.fontSizePt}pt` : '1em'
  const para = unit === 'pt' ? `${t.paragraphSpacingPt}pt` : `${(t.paragraphSpacingPt / t.fontSizePt).toFixed(3)}em`
  const contentH = look.page.heightMm - look.page.marginTopMm - look.page.marginBottomMm
  // Vertical drops: a fraction of the page in print, a few lines in e-books.
  const drop = (frac: number, ebook: string): string => (unit === 'pt' ? `${(contentH * frac).toFixed(1)}mm` : ebook)
  const fallback = look.smf ? (t.fontFamily === 'Courier New' ? '"Courier New", Courier, monospace' : '"Times New Roman", Times, serif') : '"EB Garamond", Georgia, serif'
  return `
.book { font-family: "${t.fontFamily}", ${fallback}; font-size: ${size}; line-height: ${look.cssLeading}; color: #111;
  font-kerning: normal; font-variant-ligatures: common-ligatures; hyphens: manual; overflow-wrap: break-word; }
.book p { margin: 0 0 ${para}; text-indent: ${t.firstLineIndentEm}em; orphans: 1; widows: 1; }
.book p.al-center, .book p.al-right, .book p.scene-break, .book li p, .book blockquote p${
    // Books start a chapter or scene flush left; manuscripts indent every paragraph.
    look.smf ? '' : ',\n.book h1 + p, .book h2 + p, .book h3 + p, .book h4 + p, .book h5 + p, .book h6 + p, .book p.scene-break + p, .book section.f-part + p, .book > p:first-child'
  } { text-indent: 0; }
.book .al-center { text-align: center; } .book .al-right { text-align: right; } .book .al-justify { text-align: justify; }
.book p.scene-break { text-align: center; margin: ${look.smf ? '0' : '0.6em 0'}; letter-spacing: ${look.smf ? '0' : '0.2em'}; break-after: avoid; }
.book h1, .book h2, .book h3, .book h4, .book h5, .book h6 { font-weight: 400; break-after: avoid; }
.book section.f-part { break-before: page; break-after: page; text-align: center; padding-top: ${drop(0.3, '4em')}; }
.book section.f-part h1 { font-size: ${look.smf ? '1em' : '2em'}; margin: 0; ${look.smf ? 'text-transform: uppercase;' : ''} }
.book h2.f-chapter { break-before: page; text-align: center; font-size: ${look.smf ? '1em' : '1.6em'}; line-height: 1.25;
  margin: 0 0 ${look.smf ? '1em' : '1.4em'}; padding-top: ${look.smf ? drop(0.3, '3em') : '3em'}; }
.book h2.f-chapter.untitled { margin: 0; ${look.smf ? '' : 'padding-top: 2em;'} }
.book > h2.f-chapter:first-child, .book > .title-page + h2.f-chapter { break-before: auto; }
.book h3.f-scene { font-size: 1.1em; font-weight: 600; margin: 1em 0 0.4em; text-align: ${look.smf ? 'center' : 'left'}; }
.book h4.th1 { font-size: 1.9em; text-align: center; margin: .6em 0 1em; line-height: 1.2; }
.book h5.th2 { font-size: 1.4em; margin: 1em 0 .6em; line-height: 1.25; }
.book h6.th3 { font-size: 1.15em; font-weight: 600; margin: 1em 0 .4em; }
.book blockquote { margin: .6em 2em; }
.book ul, .book ol { padding-left: 1.6em; margin: 0 0 ${para}; }
`
}

/** A full HTML page for printing to PDF with Chromium. */
export function printHtml(ms: Manuscript, look: ResolvedLook, prefs: ExportPrefs): { css: string; body: string } {
  const p = look.page
  const t = look.text
  const titlePage = prefs.titlePage
  let pageCss = `
@page { size: ${p.widthMm}mm ${p.heightMm}mm; margin: ${p.marginTopMm}mm ${p.marginRightMm}mm ${p.marginBottomMm}mm ${p.marginLeftMm}mm; }
html, body { margin: 0; padding: 0; background: #fff; }
`
  const font = `"${t.fontFamily}", ${look.smf ? 'serif' : '"EB Garamond", Georgia, serif'}`
  if (look.smf) {
    pageCss += `@page { @top-right { content: "${cssStr(look.header ?? '')}" counter(page); font-family: ${font}; font-size: ${t.fontSizePt}pt; vertical-align: bottom; padding-bottom: 6mm; } }\n`
    if (titlePage) pageCss += '@page :first { @top-right { content: none; } }\n'
  } else {
    pageCss += `@page { @bottom-center { content: counter(page); font-family: ${font}; font-size: 10pt; color: #666; } }\n`
    if (titlePage) pageCss += '@page :first { @bottom-center { content: none; } }\n'
  }
  if (titlePage && look.smf) {
    // The title page isn't counted: the first page of the story is page 1.
    pageCss += '@page :first { counter-reset: page -1; }\n'
  }
  pageCss += `
.title-page { break-after: page; position: relative; height: ${(p.heightMm - p.marginTopMm - p.marginBottomMm - 1).toFixed(1)}mm; overflow: hidden; }
.title-page .tp-title { text-align: center; padding-top: ${((p.heightMm - p.marginTopMm - p.marginBottomMm) * (look.smf ? 0.4 : 0.33)).toFixed(1)}mm; font-size: ${look.smf ? '1em' : '2.4em'}; line-height: 1.2; margin: 0; font-weight: 400; ${look.smf ? 'text-transform: uppercase;' : ''} }
.title-page .tp-author { text-align: center; font-size: ${look.smf ? '1em' : '1.25em'}; margin: ${look.smf ? '1em' : '1.2em'} 0 0; text-indent: 0; }
.title-page .tp-contact { position: absolute; left: 0; top: 0; text-indent: 0; line-height: 1.2; white-space: pre-line; margin: 0; }
.title-page .tp-words { position: absolute; right: 0; top: 0; text-indent: 0; line-height: 1.2; margin: 0; }
`
  let body = '<div class="book">\n'
  if (titlePage) {
    body += '<div class="title-page">\n'
    if (look.smf) {
      body += `<p class="tp-contact">${esc(prefs.contact.trim() || ms.author)}</p>\n<p class="tp-words">${esc(roundedWords(ms.words))}</p>\n`
    }
    body += `<h1 class="tp-title">${esc(ms.title)}</h1>\n`
    if (ms.author) body += `<p class="tp-author">${look.smf ? 'by ' : ''}${esc(ms.author)}</p>\n`
    body += '</div>\n'
  }
  body += unitsHtml(ms.units, look)
  body += '</div>\n'
  return { css: pageCss + textCss(look), body }
}

const cssStr = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')
