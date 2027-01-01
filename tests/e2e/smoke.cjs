/* End-to-end check of the real app. Run: npm run build && xvfb-run -a node tests/e2e/smoke.cjs
 * Uses Playwright's Electron support. Set SHOTS=dir to save screenshots. */
const { _electron: electron } = require('playwright')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.resolve(__dirname, '../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foliant-e2e-'))
const userData = path.join(tmp, 'profile')
const projectsDir = path.join(tmp, 'projects')
const backupDir = path.join(tmp, 'backups')
const fakeHome = path.join(tmp, 'home')
fs.mkdirSync(path.join(fakeHome, 'My Drive'), { recursive: true }) // pretend Google Drive for desktop is installed
const shots = process.env.SHOTS
const electronBin = require(path.join(root, 'node_modules/electron'))

async function launch() {
  const app = await electron.launch({
    executablePath: electronBin,
    args: [root, '--no-sandbox'],
    env: { ...process.env, FOLIANT_USER_DATA: userData, FOLIANT_BACKUP_DIR: backupDir, HOME: fakeHome, ELECTRON_RENDERER_URL: '', FOLIANT_FAKE_PROCESSES: 'explorer,GrammarlyForWindows' }
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error('PAGE ERROR', e))
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()))
  await page.setViewportSize({ width: 1400, height: 880 }).catch(() => {})
  return { app, page }
}

const step = (s) => console.log('•', s)
/** Waits (up to 10 s) until a file on disk passes `test`: saves happen a moment after typing stops. */
async function waitForFile(page, file, test) {
  const ok = () => {
    try {
      return test(fs.readFileSync(file, 'utf8'))
    } catch {
      return false
    }
  }
  for (let i = 0; i < 50 && !ok(); i++) await page.waitForTimeout(200)
}
const shot = async (page, name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })

async function waitSaved(page) {
  try {
    await page.waitForFunction(() => document.querySelector('[data-testid=save-status]')?.textContent?.trim().startsWith('Saved'), null, { timeout: 10000 })
  } catch (e) {
    console.error('save status:', await page.textContent('[data-testid=save-status]').catch(() => '?'))
    throw e
  }
}

;(async () => {
  let { app, page } = await launch()

  step('create a project')
  await page.click('[data-testid=new-project]')
  await page.fill('[data-testid=new-title]', 'The Long Winter')
  await page.fill('[data-testid=new-dir]', projectsDir)
  await page.click('[data-testid=create-project]')
  await page.waitForSelector('[data-testid=editor]')
  const projectPath = path.join(projectsDir, 'The Long Winter.foliant')
  assert.ok(fs.existsSync(path.join(projectPath, 'foliant.json')))

  step('type in Scene 1 and check it reaches the disk')
  await page.click('[data-testid=editor]')
  await page.keyboard.type('The snow came early that year, and it did not stop.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Mara watched it from the kitchen window.')
  await waitSaved(page)
  const binder = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8'))
  const scene1 = binder.manuscript[0].children[0].id
  const doc = JSON.parse(fs.readFileSync(path.join(projectPath, 'docs', scene1 + '.json'), 'utf8'))
  assert.equal(doc.words, 18)
  assert.match(await page.textContent('[data-testid=doc-count]'), /18 words/)
  assert.match(await page.textContent('[data-testid=today-count]'), /\+18/)

  step('formatting: italic')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+i')
  await page.keyboard.press('End')
  await waitSaved(page)

  step('take a snapshot (Ctrl+5), edit, compare and restore')
  await page.keyboard.press('Control+5')
  await page.waitForSelector('[data-testid=snap-list] li')
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('She was certain the road would close by morning.')
  await waitSaved(page)
  await page.click('[data-testid=snap-compare]')
  await page.waitForSelector('[data-testid=compare-modal] .ins')
  await shot(page, '3-compare')
  await page.keyboard.press('Escape')
  await page.click('[data-testid=snap-restore]')
  await page.click('[data-testid=confirm-restore]')
  await page.waitForFunction(() => !document.querySelector('[data-testid=editor]').textContent.includes('road would close'))
  // A safety snapshot of the current text is made before restoring.
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=snap-list] li').length === 2)

  step('add a scene, rename it, write in it')
  await page.click('[data-testid=add-scene]')
  await page.keyboard.type('The Letter')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="binder-The Letter"]')
  await page.click('[data-testid=editor]')
  await page.keyboard.type('The letter arrived on a Tuesday, which was wrong. Letters never came on Tuesdays.')
  await waitSaved(page)

  step('add a chapter, turn it into a part, move the scene into it')
  await page.click('[data-testid=add-chapter]')
  await page.keyboard.type('Interlude')
  await page.keyboard.press('Enter')
  await page.click('[data-testid="binder-Interlude"]', { button: 'right' })
  await page.click('[data-testid=kind-section]')
  await page.dragAndDrop('[data-testid="binder-The Letter"]', '[data-testid="binder-Interlude"]')
  await page.waitForTimeout(300)
  const b2 = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8'))
  const interlude = b2.manuscript.find((i) => i.title === 'Interlude')
  assert.equal(interlude.kind, 'section')
  assert.equal(interlude.children[0]?.title, 'The Letter', 'scene was moved inside')

  step('open a scene as quick reference in its own small window')
  await page.click('[data-testid="binder-The Letter"]')
  await page.click('[data-testid="binder-Scene 1"]', { button: 'right' })
  const [refWin] = await Promise.all([app.waitForEvent('window'), page.click('text=Open as quick reference')])
  await refWin.waitForSelector('[data-testid=quickref-text] >> text=snow came early')
  await refWin.setViewportSize({ width: 460, height: 620 }).catch(() => {})
  shots && (await refWin.screenshot({ path: path.join(shots, '12-quickref.png') }))
  await refWin.close()
  await shot(page, '1-writing')
  await page.click('[data-testid=tab-snapshots]')

  step('clicking a chapter shows all its scenes, one after another')
  await page.click('[data-testid="binder-The Letter"]')
  await page.click('[data-testid=add-scene]') // a second scene in the Interlude, after The Letter
  await page.keyboard.type('Night')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="binder-Night"]')
  await page.click('[data-testid=editor]')
  await page.keyboard.type('The night was long.')
  await waitSaved(page)
  await page.click('[data-testid="binder-Interlude"]')
  await page.waitForSelector('[data-testid=chapter-view]')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=chapter-view] [data-testid=editor]').length === 2, null, { timeout: 5000 }).catch(async (e) => {
    console.error(JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8')).manuscript.map((i) => [i.title, i.children.map((c) => c.title)]))
    throw e
  })
  await page.waitForSelector('[data-testid=chapter-view] >> text=Letters never came on Tuesdays')
  await page.waitForSelector('[data-testid=chapter-view] >> text=The night was long')
  await page.locator('[data-testid=chapter-view] [data-testid=editor]').nth(1).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Nobody slept.')
  await waitSaved(page)
  const b3 = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8'))
  const nightId = b3.manuscript.find((i) => i.title === 'Interlude').children.find((c) => c.title === 'Night').id
  assert.match(fs.readFileSync(path.join(projectPath, 'docs', nightId + '.json'), 'utf8'), /Nobody slept/)
  assert.match(await page.textContent('[data-testid=doc-count]'), /^\d+ words/)
  await shot(page, '13-chapter-view')

  step('drag a scene to the very end (below the last item)')
  await page.dragAndDrop('[data-testid="binder-Night"]', '[data-testid="binder-The Letter"]', { targetPosition: { x: 40, y: 4 } })
  await page.waitForTimeout(300)
  let order = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8')).manuscript.find((i) => i.title === 'Interlude').children.map((c) => c.title)
  assert.deepEqual(order, ['Night', 'The Letter'])
  await page.dragAndDrop('[data-testid="binder-Night"]', '[data-testid=binder-end-drop]')
  await page.waitForTimeout(300)
  order = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8')).manuscript.find((i) => i.title === 'Interlude').children.map((c) => c.title)
  assert.deepEqual(order, ['The Letter', 'Night'], 'scene dropped below everything became the last one')
  await page.click('[data-testid="binder-The Letter"]')

  step('comment on a passage, resolve it')
  await page.click('[data-testid="binder-Scene 1"]')
  await page.waitForFunction(() => document.querySelector('[data-testid=editor]')?.textContent.includes('kitchen window'))
  await page.evaluate(() => {
    const ed = document.querySelector('[data-testid=editor]').editor
    let from = 0
    ed.state.doc.descendants((n, pos) => {
      if (n.isText && n.text.includes('kitchen window')) from = pos + n.text.indexOf('kitchen window')
    })
    ed.commands.focus()
    ed.commands.setTextSelection({ from, to: from + 'kitchen window'.length })
  })
  await page.click('[data-testid=add-comment]')
  await page.waitForSelector('[data-testid=comment-text]:focus')
  await page.keyboard.type('Which window? Make it the one with the cracked pane.')
  await page.waitForSelector('.page-text .comment')
  const cfile = path.join(projectPath, 'comments', scene1 + '.json')
  await waitForFile(page, cfile, (t) => /cracked pane/.test(t))
  await waitForFile(page, path.join(projectPath, 'docs', scene1 + '.json'), (t) => /"comment"/.test(t))
  assert.match(fs.readFileSync(cfile, 'utf8'), /cracked pane/)
  assert.match(fs.readFileSync(path.join(projectPath, 'docs', scene1 + '.json'), 'utf8'), /"comment"/)
  assert.match(await page.textContent('[data-testid=doc-count]'), /18 words/, 'comments do not count as words')
  await page.waitForSelector('[data-testid=comments-bar] >> text=1 open comment')
  await page.waitForSelector('[data-testid="comments-Scene 1"]')
  await shot(page, '8-comments')
  await page.click('[data-testid=comment-resolve]')
  await waitForFile(page, cfile, (t) => JSON.parse(t).comments[0].resolved === true)
  await page.waitForSelector('[data-testid=comments-bar] >> text=No open comments')
  assert.equal(JSON.parse(fs.readFileSync(cfile, 'utf8')).comments[0].resolved, true)
  await page.click('text=Show 1 resolved')
  await page.click('[data-testid=comment-resolve]') // reopen

  // Deleting a comment removes its highlight; undo brings both back.
  await page.click('[data-testid=comment-delete]')
  await page.waitForFunction(() => !document.querySelector('.page-text .comment'))
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+z')
  await page.waitForSelector('.page-text .comment')
  await page.waitForSelector('[data-testid=comment-card] >> text=cracked pane')
  await waitForFile(page, cfile, (t) => !JSON.parse(t).comments[0].deleted)
  assert.ok(!JSON.parse(fs.readFileSync(cfile, 'utf8')).comments[0].deleted, 'undo revived the comment')

  step('notes for the scene and for the project')
  await page.click('[data-testid=tab-notes]')
  await page.click('[data-testid=notes-item]')
  await page.click('[data-testid=note-editor]')
  await page.keyboard.type('Mara is 34. Her brother left in October.')
  await page.waitForFunction(() => document.querySelector('[data-testid=note-status]').textContent.startsWith('Saved ·'))
  assert.match(fs.readFileSync(path.join(projectPath, 'notes', scene1 + '.json'), 'utf8'), /brother left/)
  await page.click('[data-testid=notes-project]')
  await page.click('[data-testid=note-editor]')
  await page.keyboard.type('Working title: The Long Winter')
  await page.waitForFunction(() => document.querySelector('[data-testid=note-status]').textContent.startsWith('Saved ·'))
  assert.match(fs.readFileSync(path.join(projectPath, 'notes', 'project.json'), 'utf8'), /Working title/)
  await shot(page, '9-notes')
  await page.click('[data-testid=notes-item]')

  step('statistics window')
  await page.click('[data-testid=open-stats]')
  await page.waitForSelector('[data-testid=writing-chart] svg .bar-plus')
  await page.waitForSelector('[data-testid=length-chart] svg .line-dot')
  await page.hover('[data-testid=writing-chart] svg', { position: { x: 900, y: 100 } })
  await shot(page, '10-stats')
  assert.equal(await page.locator('[data-testid=stats-tab-sessions]').count(), 0, 'no sessions tab')
  assert.equal(await page.locator('[data-testid=session-count]').count(), 0, 'no session counter')
  await page.click('[data-testid=stats-tab-chapters]')
  await page.waitForSelector('[data-testid=chapters-table] >> text=The Letter')
  await shot(page, '11-chapters')
  await page.keyboard.press('Escape')
  await page.click('[data-testid=tab-snapshots]')

  step('-- becomes an em dash, and long text flows onto real pages')
  await page.click('[data-testid="binder-The Letter"]')
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Wait--what?')
  await page.waitForFunction(() => document.querySelector('[data-testid=editor]').textContent.includes('Wait—what?'))
  assert.equal(await page.getAttribute('[data-testid=page-stack]', 'data-pages'), '1')
  const para = 'The wind pushed against the shutters all night long, and Mara lay awake counting the gusts like a child counts sheep, hoping each one would be the last. '
  await page.evaluate((t) => {
    const ed = document.querySelector('[data-testid=editor]').editor
    ed.commands.insertContent(Array.from({ length: 30 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: t + t + t }] })))
  }, para)
  await page.waitForFunction(() => Number(document.querySelector('[data-testid=page-stack]').dataset.pages) >= 3)
  // Every line of text must sit inside a page's text area, never in a margin or between sheets.
  const outside = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.page')].map((p) => p.getBoundingClientRect())
    const textArea = document.querySelector('.page-text').getBoundingClientRect()
    const first = pages[0]
    const topMargin = textArea.top - first.top
    const bad = []
    const rects = []
    const walker = document.createTreeWalker(document.querySelector('[data-testid=editor]'), NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(n)
      rects.push(...range.getClientRects())
    }
    for (const r of rects) {
      if (!r.height) continue
      const ok = pages.some((p) => r.top >= p.top + topMargin - 2 && r.bottom <= p.bottom - topMargin + 2)
      if (!ok) bad.push([Math.round(r.top), Math.round(r.bottom), r.width > 0 ? 'w' : '', pages.map((p) => [Math.round(p.top + topMargin), Math.round(p.bottom - topMargin)])])
    }
    return bad
  })
  await page.evaluate(() => {
    const p = document.querySelectorAll('.page')[1]
    const sc = document.querySelector('.editor-scroll')
    sc.scrollTop += p.getBoundingClientRect().top - sc.getBoundingClientRect().top - 330
  })
  await shot(page, '6-pages')
  assert.deepEqual(outside, [], 'no text outside the page text areas')
  await page.keyboard.press('Control+z')
  await waitSaved(page)

  step('Save button')
  await page.click('[data-testid=save-project]')
  await page.waitForSelector('.toast >> text=Everything is saved')

  step('Back up button, next to Save')
  await page.click('[data-testid=back-up]')
  await page.waitForSelector('.toast >> text=Backup made and checked')
  await page.waitForSelector('.toast', { state: 'detached' })
  await page.click('[data-testid=back-up]')
  await page.waitForSelector('.toast >> text=Already backed up')

  step('dialogue highlight: on screen only, never in the saved text, and it does not move any line')
  await page.click('[data-testid="binder-Scene 1"]')
  await page.waitForFunction(() => document.querySelector('[data-testid=editor]')?.textContent.includes('kitchen window'))
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('“Close it,” said Mara. “Now.”')
  await waitSaved(page)
  const sceneFile = path.join(projectPath, 'docs', scene1 + '.json')
  const savedBefore = fs.readFileSync(sceneFile, 'utf8')
  const height = () => page.evaluate(() => document.querySelector('[data-testid=editor]').getBoundingClientRect().height)
  const h0 = await height()
  await page.click('[data-testid=toggle-dialogue]')
  await page.waitForSelector('.ProseMirror .dialogue')
  const said = await page.evaluate(() => [...document.querySelectorAll('.ProseMirror .dialogue')].map((e) => e.textContent))
  assert.deepEqual(said, ['“Close it,”', '“Now.”'])
  assert.equal(await height(), h0)
  await page.click('[data-testid=save-project]')
  await page.waitForTimeout(800)
  assert.equal(fs.readFileSync(sceneFile, 'utf8'), savedBefore, 'switching it on saves nothing')

  step('Charcoal color scheme: switches at once, and prints stay white')
  await page.click('[data-testid=open-settings]')
  const dialogueColor = () => page.evaluate(() => getComputedStyle(document.querySelector('.ProseMirror .dialogue')).backgroundColor)
  const lilac = await dialogueColor()
  await page.click('[data-testid=dialogue-rose]')
  assert.notEqual(await dialogueColor(), lilac, 'the dialogue color can be chosen')
  await page.click('[data-testid=dialogue-lilac]')
  await page.click('[data-testid=theme-charcoal]')
  await shot(page, '19-charcoal-settings')
  await page.click('[data-testid=settings-dialog] >> text=Cancel')
  const pageColor = () => page.evaluate(() => getComputedStyle(document.querySelector('.page')).backgroundColor)
  assert.equal(await pageColor(), 'rgb(70, 67, 73)')
  await page.click('[data-testid=theme-switch]')
  assert.equal(await pageColor(), 'rgb(255, 255, 255)', 'the switch at the top goes back to light')
  await page.click('[data-testid=theme-switch]')
  // The open list is drawn by Windows with the options' own colors: they must be readable.
  const opt = await page.evaluate(() => {
    const c = getComputedStyle(document.querySelector('[data-testid=zoom] option'))
    return [c.backgroundColor, c.color]
  })
  assert.deepEqual(opt, ['rgb(74, 71, 78)', 'rgb(236, 232, 225)'])

  step('page size: + and − go in steps of 10%')
  const size = () => page.evaluate(() => Number(document.querySelector('.pages-zoom').style.zoom))
  const fit = await size()
  await page.click('[data-testid=zoom-in]')
  const bigger = await size()
  assert.ok(bigger > fit && bigger <= fit + 0.101 && Math.abs(bigger * 10 - Math.round(bigger * 10)) < 1e-6, `${fit} -> ${bigger}`)
  await page.click('[data-testid=zoom-out]')
  await page.keyboard.press('Control+-')
  assert.ok(Math.abs((await size()) - (bigger - 0.2)) < 1e-6)
  await page.keyboard.press('Control+0')
  assert.equal(await size(), fit)
  await page.click('[data-testid=tab-comments]')
  await shot(page, '20-charcoal')
  await page.click('[data-testid="binder-Interlude"]')
  await page.waitForSelector('[data-testid=chapter-view]')
  await shot(page, '21-charcoal-chapter')
  await page.click('[data-testid=toggle-dialogue]')
  await page.waitForFunction(() => !document.querySelector('.ProseMirror .dialogue'))

  step('settings dialog with backups inside it')
  await page.click('[data-testid=open-settings]')
  await shot(page, '4-settings')
  await page.click('[data-testid=settings-dialog] >> text=Cancel')

  step('export: PDF through the dialog (matches the page view), then DOCX, EPUB, FB2')
  const exportDir = path.join(tmp, 'export')
  fs.mkdirSync(exportDir)
  // Answer the native save dialog automatically.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: dir + '/' + o.defaultPath.split(/[\\/]/).pop() })
  }, exportDir)
  await page.click('[data-testid=open-export]')
  await page.waitForSelector('[data-testid=export-dialog]')
  await page.click('[data-testid=export-format-pdf]')
  await page.fill('[data-testid=export-author]', 'Ksenia Example')
  await shot(page, '8-export')
  await page.click('[data-testid=export-scope-some]')
  await page.waitForSelector('[data-testid=export-tree] input[type=checkbox]')
  await page.click('[data-testid=export-look-smf]')
  await page.waitForSelector('[data-testid=export-contact]')
  await shot(page, '8b-export-choose')
  await page.click('[data-testid=export-look-project]')
  await page.click('[data-testid=export-scope-all]')
  await page.click('[data-testid=export-run]')
  await page.waitForSelector('[data-testid=export-result]', { timeout: 60000 })
  assert.match(await page.textContent('[data-testid=export-result]'), /Exported .* words to The Long Winter\.pdf/)
  const pdfFile = path.join(exportDir, 'The Long Winter.pdf')
  const pdfHead = fs.readFileSync(pdfFile).subarray(0, 5).toString()
  assert.equal(pdfHead, '%PDF-')
  if (require('node:child_process').spawnSync('which', ['pdffonts']).status === 0) {
    const fonts = require('node:child_process').execFileSync('pdffonts', [pdfFile]).toString()
    assert.match(fonts, /EBGaramond/i, 'the PDF embeds EB Garamond')
    const info = require('node:child_process').execFileSync('pdfinfo', [pdfFile]).toString()
    assert.match(info, /Page size:\s+59[45]\.\d+ x 841\.\d+/, 'A4 pages')
    const text = require('node:child_process').execFileSync('pdftotext', ['-layout', pdfFile, '-']).toString()
    assert.ok(text.includes('The Long Winter') && text.includes('Ksenia Example'), 'title page')
    assert.ok(/\n\s+2\s*\n/.test(text), 'page numbers at the bottom')
    // The app is in the dark color scheme here: the paper must still be white, with dark text.
    const pgm = require('node:child_process').execFileSync('pdftoppm', ['-gray', '-r', '40', '-f', '2', '-l', '2', pdfFile])
    const px = pgm.subarray(pgm.indexOf('255\n') + 4)
    assert.equal(px[0], 255, 'white paper')
    assert.ok(px.filter((v) => v > 250).length / px.length > 0.8 && px.some((v) => v < 120), 'dark text on white')
  }
  // The manuscript format choice is remembered in the project.
  const man = JSON.parse(fs.readFileSync(path.join(projectPath, 'foliant.json'), 'utf8'))
  assert.equal(man.export.format, 'pdf')
  assert.equal(man.export.author, 'Ksenia Example')
  await page.click('[data-testid=export-dialog] >> text=Done')
  for (const format of ['docx', 'epub', 'fb2', 'txt', 'pdf']) {
    for (const look of format === 'docx' || format === 'pdf' ? ['project', 'smf'] : ['project']) {
      const filePath = path.join(exportDir, `book-${look}.${format}`)
      const r = await page.evaluate(
        ([p, req]) => window.foliant.exportProject(p, req),
        [projectPath, { prefs: { ...man.export, format, look, contact: 'Ksenia Example\nkraków' }, ids: binder.manuscript.flatMap(function f(i) { return [i.id, ...i.children.flatMap(f)] }), filePath }]
      )
      assert.ok(r.ok, `${format}/${look}: ${r.error}`)
      assert.ok(fs.statSync(filePath).size > (format === 'txt' ? 100 : 500), `${format} file written`)
      if (format === 'txt') assert.match(fs.readFileSync(filePath, 'utf8'), /^\uFEFFThe Long Winter\r\n[\s\S]*Mara watched it from the kitchen window\./)
    }
  }
  if (require('node:child_process').spawnSync('which', ['pdftotext']).status === 0) {
    const smf = require('node:child_process').execFileSync('pdftotext', ['-layout', path.join(exportDir, 'book-smf.pdf'), '-']).toString()
    assert.match(smf, /Example \/ THE LONG WINTER \/ 1/, 'manuscript header; the title page is not counted')
  }

  step('print: Ctrl+P opens the print dialog; two A5 pages on A4 makes landscape A4 sheets')
  await page.keyboard.press('Control+p')
  await page.waitForSelector('[data-testid=print-run]')
  assert.equal(await page.isVisible('[data-testid=export-format-pdf]'), false, 'no format choice when printing')
  await page.click('[data-testid=layout-two-a5]')
  await shot(page, '8c-print')
  await page.click('[data-testid=export-dialog] >> text=Cancel')
  {
    const filePath = path.join(exportDir, 'book-2up.pdf')
    const r = await page.evaluate(
      ([p, req]) => window.foliant.exportProject(p, req),
      [projectPath, { prefs: { ...man.export, format: 'pdf', look: 'project', layout: 'twoA5' }, ids: binder.manuscript.flatMap(function f(i) { return [i.id, ...i.children.flatMap(f)] }), filePath }]
    )
    assert.ok(r.ok, r.error)
    const raw = fs.readFileSync(filePath, 'latin1')
    const box = raw.match(/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/)
    assert.ok(box && Math.abs(+box[1] - 841.9) < 2 && Math.abs(+box[2] - 595.3) < 2, `A4 landscape sheet (${box && box.slice(1)})`)
  }

  step('backups: back up now, then restore a backup as a separate copy')
  await page.click('[data-testid=open-settings]')
  await page.click('[data-testid=settings-backups]')
  await page.waitForSelector('[data-testid=backup-dialog]')
  await page.click('[data-testid=backup-now]')
  await page.waitForSelector('[data-testid=backup-list] li')
  const zips = fs.readdirSync(path.join(backupDir, 'The Long Winter')).filter((f) => f.endsWith('.zip'))
  assert.ok(zips.length >= 1, 'a backup zip was written')
  assert.match(zips[0], /^Foliant backup - The Long Winter \d{4}-/)
  await page.waitForSelector('[data-testid=use-gdrive-folder]')
  await shot(page, '7-backups')
  await page.click('[data-testid=drive-enabled]')
  await page.waitForSelector('[data-testid=drive-client-id]')
  await page.click('[data-testid=drive-enabled]')
  await page.click('[data-testid=backup-restore]')
  await page.click('[data-testid=confirm-backup-restore]')
  await page.waitForSelector('.tab-title >> text=/restored/')
  const restored = fs.readdirSync(projectsDir).find((f) => f.includes('restored'))
  assert.ok(restored && fs.existsSync(path.join(projectsDir, restored, 'foliant.json')), 'restored copy is a project folder')
  // Switch the backup folder to the Google Drive folder and back up there.
  await page.click('[data-testid=open-settings] >> visible=true')
  await page.click('[data-testid=settings-backups]')
  await page.click('[data-testid=use-gdrive-folder]')
  await page.waitForSelector('text=Backups are in your Google Drive folder')
  await page.click('[data-testid=save-settings]')
  await page.click('.tab.active .tab-close')
  await page.waitForFunction(() => document.querySelectorAll('.tab-title').length === 1)
  await page.click('.tab-title >> text=The Long Winter')

  step('search the whole project, jump to a match, close search')
  await page.click('[data-testid="binder-Scene 1"]')
  await page.keyboard.press('Control+f')
  await page.waitForSelector('[data-testid=search-input]:focus')
  await page.fill('[data-testid=search-input]', 'tuesday')
  await page.waitForFunction(() => /\d+ match/.test(document.querySelector('[data-testid=search-summary]')?.textContent ?? ''))
  await page.click('[data-testid="search-item-The Letter"]')
  await page.waitForFunction(() => document.querySelector('[data-testid=doc-title]')?.textContent?.startsWith('The Letter'))
  await page.waitForSelector('.ProseMirror .search-hit.current')
  await page.keyboard.press('Enter') // still in the search box: next match
  await page.waitForSelector('.ProseMirror .search-hit')
  await shot(page, '15-search')
  await page.fill('[data-testid=search-input]', 'zzqqxx')
  await page.waitForSelector('[data-testid=search-summary] >> text=Nothing found')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=add-scene]')
  assert.equal(await page.locator('.ProseMirror .search-hit').count(), 0, 'highlights gone after closing search')

  step('a narrow binder keeps the search box and the buttons in sight')
  const edge = await page.locator('[data-testid=binder-splitter] >> visible=true').boundingBox()
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 200)
  await page.mouse.down()
  await page.mouse.move(60, edge.y + 200, { steps: 6 })
  await page.mouse.up()
  const hiddenBits = await page.evaluate(() => {
    const host = document.querySelector('.project-host:not([style*="none"])')
    const pane = host.querySelector('.left-pane').getBoundingClientRect()
    return ['search-input', 'add-chapter', 'add-scene', 'add-section', 'comments-bar'].filter((id) => {
      const b = host.querySelector(`[data-testid=${id}]`).getBoundingClientRect()
      return !b.width || b.left < pane.left || b.right > pane.right || b.top < pane.top
    })
  })
  assert.deepEqual(hiddenBits, [], 'nothing at the top of the narrow pane is cut off')
  await shot(page, '18-narrow-binder')
  await page.locator('[data-testid=binder-splitter] >> visible=true').dblclick()

  step('make the binder wider by dragging its edge')
  const sp = await page.locator('[data-testid=binder-splitter] >> visible=true').boundingBox()
  await page.mouse.move(sp.x + sp.width / 2, sp.y + 200)
  await page.mouse.down()
  await page.mouse.move(sp.x + 150, sp.y + 200, { steps: 6 })
  await page.mouse.up()
  const bw = await page.evaluate(() => document.querySelector('.project-host:not([style*="none"]) .binder').getBoundingClientRect().width)
  assert.ok(bw > 380 && bw < 440, `binder is wider now (${bw}px)`)

  step('Grammarly / ProWritingAid: detected, accessibility on; pasting over a whole scene keeps a snapshot')
  assert.ok(await app.evaluate(({ app }) => app.isAccessibilitySupportEnabled()), 'accessibility switched on for Grammarly')
  await page.click('[data-testid=open-settings] >> visible=true')
  await page.click('[data-testid=settings-tools]')
  await page.waitForSelector('[data-testid=grammar-status] >> text=Found running: Grammarly')
  assert.ok(await page.isChecked('[data-testid=grammar-auto]'))
  await page.click('[data-testid=spellcheck-toggle]')
  await page.waitForFunction(() => !document.querySelector('[data-testid=spellcheck-toggle]').checked)
  assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'app-settings.json'), 'utf8')).spellcheck, false)
  await page.click('[data-testid=spellcheck-toggle]')
  await shot(page, '17-grammar-tools')
  await page.click('[data-testid=save-settings]')
  await page.click('[data-testid="binder-The Letter"] >> visible=true')
  await page.click('[data-testid=tab-snapshots] >> visible=true')
  const snapsBefore = await page.locator('.project-host:not([style*="none"]) .snap').count()
  await page.click('.project-host:not([style*="none"]) [data-testid=editor]')
  await page.keyboard.press('Control+a')
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'Corrected by Grammarly.')
    dt.setData('text/html', '<p>Corrected by <em>Grammarly</em>.</p>')
    document.querySelector('.project-host:not([style*="none"]) [data-testid=editor]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForFunction((n) => document.querySelectorAll('.project-host:not([style*="none"]) .snap').length === n + 1, snapsBefore)
  await page.waitForSelector('.project-host:not([style*="none"]) .snap >> text=Before pasting over the whole scene')
  assert.match(await page.textContent('.project-host:not([style*="none"]) [data-testid=editor]'), /^Corrected by Grammarly\.$/)
  await page.keyboard.press('Control+z')
  await page.waitForFunction(() => document.querySelector('.project-host:not([style*="none"]) [data-testid=editor]').textContent.includes('Tuesday'))
  await waitSaved(page)

  step('open a project made by an older Foliant: it is upgraded after a safety copy')
  const oldCopy = path.join(projectsDir, 'Old Novel.foliant')
  fs.cpSync(path.join(root, 'tests/fixtures/upgrade/Old Novel.foliant'), oldCopy, { recursive: true })
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, oldCopy)
  await page.click('.tab.home')
  await page.click('text=Open project…')
  await page.waitForSelector('[data-testid=upgrade-banner] >> visible=true')
  assert.equal(JSON.parse(fs.readFileSync(path.join(oldCopy, 'foliant.json'), 'utf8')).formatVersion, 2)
  const safetyDir = path.join(fakeHome, 'My Drive', 'Foliant Backups', 'Before updates')
  assert.equal(fs.readdirSync(safetyDir).filter((f) => f.endsWith('.zip')).length, 1, 'safety copy in the backup folder')
  await shot(page, '16-upgraded')
  await page.click('.tab.active .tab-close')
  await page.click('.tab-title >> text=The Long Winter')

  step('import a Scrivener project')
  const fixture = path.join(root, 'tests/fixtures/Sample.scriv')
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, fixture)
  await page.click('.tab.home')
  await page.click('[data-testid=import-scrivener]')
  await page.waitForSelector('[data-testid=import-banner] >> visible=true')
  await page.waitForSelector('.tab-title >> text=The Sample Novel')
  await page.waitForSelector('[data-testid="binder-The Bridge"] >> visible=true')
  await page.click('[data-testid="binder-The Bridge"] >> visible=true')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=editor]')].some((e) => e.textContent.includes('The rain had stopped')))
  await shot(page, '9-imported')
  await page.click('.tab.active .tab-close')
  await page.click('.tab-title >> text=The Long Winter')


  await page.click('[data-testid="binder-Scene 1"]')
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' LASTWORDS')
  // Leave a long scene open, scrolled down, to check Foliant comes back to the same spot.
  await page.click('[data-testid="binder-The Letter"]')
  await page.waitForFunction(() => document.querySelector('.project-host:not([style*="none"]) [data-testid=editor]')?.textContent.includes('Tuesday'))
  await page.evaluate((t) => {
    const ed = document.querySelector('.project-host:not([style*="none"]) [data-testid=editor]').editor
    ed.commands.insertContentAt(ed.state.doc.content.size, Array.from({ length: 30 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: t + t + t }] })))
  }, para)
  await waitSaved(page)
  await page.waitForFunction(() => document.querySelectorAll('.project-host:not([style*="none"]) .page').length > 2)
  await page.evaluate(() => {
    document.querySelector('.project-host:not([style*="none"]) .editor-scroll').scrollTop = 1500
  })
  await page.waitForTimeout(700)
  await shot(page, '14-tabs')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await app.waitForEvent('close', { timeout: 15000 })
  let d1 = fs.readFileSync(path.join(projectPath, 'docs', scene1 + '.json'), 'utf8')
  assert.ok(d1.includes('LASTWORDS'), 'text typed just before closing was saved')
  const zipsAfter = fs.readdirSync(path.join(fakeHome, 'My Drive', 'Foliant Backups', 'The Long Winter')).filter((f) => f.endsWith('.zip'))
  assert.equal(zipsAfter.length, 1, 'closing Foliant made a fresh backup in the Google Drive folder')

  step('start again: the project reopens by itself, on the same scene and spot, binder width kept')
  ;({ app, page } = await launch())
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'The Long Winter', null, { timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('[data-testid=doc-title]')?.textContent?.startsWith('The Letter'))
  await page.waitForTimeout(1500)
  const top = await page.evaluate(() => document.querySelector('.project-host:not([style*="none"]) .editor-scroll').scrollTop)
  assert.ok(Math.abs(top - 1500) < 60, `scrolled back to where it was (${top})`)
  const bw2 = await page.evaluate(() => document.querySelector('.project-host:not([style*="none"]) .binder').getBoundingClientRect().width)
  assert.ok(Math.abs(bw2 - bw) < 3, 'binder width remembered')
  await page.click('[data-testid="binder-Scene 1"]')
  await page.waitForFunction(() => document.querySelector('.project-host:not([style*="none"]) [data-testid=editor]')?.textContent.includes('LASTWORDS'))
  await shot(page, '2-reopened')

  step('clicking in the left margin puts the cursor on that line, not at the end of the scene')
  const H = '.project-host:not([style*="none"])'
  const at = await page.evaluate((H) => {
    const p = document.querySelector(H + ' .page-text .ProseMirror > p')
    p.scrollIntoView({ block: 'center' })
    const r = p.getBoundingClientRect()
    const pg = document.querySelector(H + ' .page').getBoundingClientRect()
    return { x: pg.left + 12, y: r.top + 6, first: p.textContent }
  }, H)
  await page.mouse.click(at.x, at.y)
  await page.keyboard.type('MARGIN')
  await page.waitForFunction((H) => document.querySelector(H + ' .page-text .ProseMirror > p').textContent.startsWith('MARGIN'), H, { timeout: 3000 })
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace')
  await waitSaved(page)

  step('Scraps: a separate area below the manuscript, not counted')
  const msBefore = await page.textContent(H + ' .statusbar .sb-shrink')
  await page.click(H + ' [data-testid=add-scrap]')
  await page.keyboard.type('Old opening')
  await page.keyboard.press('Enter')
  await page.waitForSelector(H + ' [data-testid=scrap-tag]')
  await page.waitForSelector(H + ' [data-testid=editor]')
  await page.click(H + ' [data-testid=editor]')
  await page.keyboard.type('A paragraph I cut but might want back.')
  await waitSaved(page)
  assert.equal(await page.textContent(H + ' .statusbar .sb-shrink'), msBefore, 'scraps are not in the manuscript count')
  const b5 = JSON.parse(fs.readFileSync(path.join(projectPath, 'binder.json'), 'utf8'))
  assert.equal(b5.scraps[0].title, 'Old opening')
  await shot(page, '15-scraps')
  await page.click('[data-testid="binder-Scene 1"]')

  step('crash: kill the app mid-typing; edits must be recovered')
  await page.click('[data-testid=editor]')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' CRASHWORDS')
  await page.waitForTimeout(80) // less than the save delay: only the emergency copy has it
  const pid = app.process().pid
  process.kill(pid, 'SIGKILL')
  await new Promise((r) => setTimeout(r, 800))
  ;({ app, page } = await launch())
  await page.waitForSelector('[data-testid=recovered-banner]', { timeout: 15000 })
  d1 = fs.readFileSync(path.join(projectPath, 'docs', scene1 + '.json'), 'utf8')
  assert.ok(d1.includes('CRASHWORDS'), 'text typed right before a crash was recovered')
  await shot(page, '5-recovered')
  await app.close()

  console.log('\nAll end-to-end checks passed.')
  if (process.env.KEEP) console.log('kept', tmp)
  else fs.rmSync(tmp, { recursive: true, force: true })
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
