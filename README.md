# Foliant

A calm, reliable writing app for fiction. One window, projects in tabs, a binder you can reshape freely, and saving you never have to think about.

> Status: **all planned features are in**: writing, binder, crash-safe saving, snapshots, real pages, automatic backups and Google Drive, word-count statistics over time, comments and notes, export (Word, PDF, EPUB, FB2), Scrivener import, search, and Grammarly / ProWritingAid support.

---

## Trying it on Windows

### Easiest: download the installer

1. Open the repository on GitHub and go to **Actions** → **Build** → the most recent run with a green tick.
2. At the bottom of that page, under **Artifacts**, download **Foliant-Windows-installer**. It's a zip file.
3. Unzip it and double-click **Foliant-Setup-<version>.exe**.
4. Windows will probably say *"Windows protected your PC"*, because the app isn't signed by a paid certificate yet. Click **More info** → **Run anyway**.
5. The installer adds Foliant to the Start menu and the desktop.

### Installing a newer version

Just run the new installer over the old one. Your work is never inside the program's folder, so installing (or even uninstalling) Foliant doesn't touch it:

| What | Where |
| --- | --- |
| Your projects | wherever you created them (by default `Documents\Foliant`) |
| Whole-project backups | your backup folder (by default `Documents\Foliant Backups`, or your Google Drive folder) |
| Snapshots, comments, notes, statistics | inside each project folder |
| App settings, recent projects, window layout, which projects were open | `%APPDATA%\Foliant` |

If a new version stores projects differently, the first time it opens an older project it **first saves a complete, checked copy of it** into `Before updates` inside your backup folder (this folder is never cleaned up automatically), then updates the project. The update never deletes anything, and if the copy can't be made the project is left exactly as it was. You'll see a note above the page when this happens. A project saved by a newer Foliant is never opened (or changed) by an older one.

### For tinkering: run it from the source code

You only need this if you want to run the newest unreleased code.

1. Install **Node.js LTS** from <https://nodejs.org> (the big green button, default options).
2. Open **PowerShell** and run:
   ```powershell
   git clone https://github.com/massarak-sh/foliant.git
   cd foliant
   npm install
   npm run dev
   ```
   (No git? On GitHub, use **Code → Download ZIP**, unzip it, open PowerShell in that folder and run the last two lines.)
3. To make your own installer: `npm run dist:win`. It ends up in the `dist` folder.

---

## Using Foliant

- **New project**: pick a title and a folder (by default `Documents\Foliant`). Every project is one folder ending in `.foliant`.
- **Tabs**: each open project is a tab at the top; the house icon opens or creates more. When you start Foliant again, the projects that were open come back in the same tabs, on the same scene, scrolled to where you were.
- **Binder** (left): your manuscript, plus a Trash at the bottom. Drag its right edge to make it wider or narrower (double-click the edge to put it back).
  - **+ Chapter / + Scene / + Section** add an item where you'd expect: a new scene goes after the selected scene, or inside the selected chapter.
  - **Drag** items to move them. Drop on the top or bottom edge of an item to put it before or after; drop in the middle to put it *inside*. Drop in the empty space below the last item to make it the very last one (a scene goes to the end of the last chapter).
  - **Click a chapter** (or a part, or anything with items inside) to see all its scenes one after another, each on its own pages, and write in any of them. Click a scene's name above its pages, or the scene in the binder, to open just that scene.
  - **Right-click** an item to rename it, **turn it into** a part, chapter, section, scene or folder (any time, in any direction), indent or outdent it, or move it to the trash.
  - Keyboard: **F2** renames, **Tab / Shift+Tab** indent and outdent, **Delete** moves to trash, arrow keys move around.
  - Any item can contain text *and* other items, so a chapter can have its own opening text and scenes inside it.
- **Writing**: formatting toolbar on top: bold, italic, underline, strikethrough, highlight, alignment, headings, block quote, bulleted and numbered lists, and a scene break (`* * *`). Typing `--` gives an em dash (—).
- **Real pages**: you write on actual sheets of the paper size you chose (A4 by default) with its margins. When a page is full, the text continues on the next sheet, splitting paragraphs line by line like a printed book, and every page has its number. Zoom is in the toolbar; *Fit width* scales the page to your window.
- **Default text style**: EB Garamond 12 pt, line spacing 1.1. Change it in **⚙ Project settings**. The setting belongs to the project, and export uses it too. **Write in standard manuscript format** there switches the pages to Times New Roman 12, double-spaced, half-inch indents and 1-inch margins; **Reset to EB Garamond 12 · 1.1** goes back.
- **Right sidebar**: switch between **Comments**, **Notes** and **Snapshots** at its top; the small panel icon hides or shows it.
- **Snapshots**: **Ctrl+5** or **Take snapshot now** in the Snapshots panel saves a copy of the current scene. In the **Snapshots** panel you can **Compare** a snapshot with the current text (added words in green, removed in red, or side by side), **Restore** it, rename it or delete it. Restoring always takes a snapshot of the current text first, so nothing is ever lost.
- **Quick reference**: right-click any scene → **Open as quick reference**. It opens read-only in a small separate window that stays above Foliant; move it wherever you like, open several, and switch scenes in its list.
- **Counts** (bottom bar): words and characters in this scene (or *"12 of 840 words"* when text is selected), the whole manuscript, **Today: +added −removed (net)**. Each scene is compared with how it was at the start of the day, so typos you fix, half-typed words caught by an autosave, or a sentence you write and delete again don't count as cut words. Replacing a word counts as one removed and one added. You can set a daily goal in settings.
- **Statistics**: click any count in the bottom bar, or the chart icon above the page.
  - **History**: today, the last 7 days, this month, your daily average, your streak and best day; a chart of words written (green, up) and cut (red, down) per day for 2 weeks, a month, 3 months, or per week for a year; and a chart of how long the manuscript was on each day. Hover for exact numbers, or open *Show as a table*.
  - **By chapter**: words and characters of every part, chapter and scene, with its share of the book.
- **Comments**: select some text and click **Comment** in the toolbar (or press **Ctrl+Alt+M**), then type. The text gets a soft orange highlight; clicking it shows the comment in the **Comments** panel, and clicking the quote in the panel jumps to the text. **Resolve** hides the highlight but keeps the comment (*Show resolved*); the bin deletes it (Ctrl+Z in the text brings it back). Comments never count as words. If the commented text is deleted, the comment stays in the panel under *On text that was deleted* until you delete it.
- **Notes**: the **Notes** panel has one notes page for each binder item (*This item*) and one for the whole book (*Whole project*), for characters, research, to-dos, anything. It saves by itself. If you don't use it, it stays out of the way.
- **Save** (next to ⚙ above the page) or **Ctrl+S** isn't needed, but it works whenever you want reassurance: it writes everything (text, comments, notes) to disk and confirms.

## Grammarly and ProWritingAid

Use the **desktop** apps: *Grammarly for Windows* or *ProWritingAid Desktop Everywhere*. They check the text right on Foliant's pages, the way they do in Word, and you accept suggestions there.

- They read other programs through Windows' accessibility interface. Foliant switches it on by itself whenever Grammarly or ProWritingAid is running (it looks once a minute). If your tool doesn't seem to notice Foliant, open **⚙ Project settings → Grammar & spelling** and choose **Always**.
- The same tab can turn off Foliant's own red spelling underlines, so you don't get two sets of underlines.
- Copying a whole scene into Grammarly's or ProWritingAid's own editor and pasting the corrected text back works too: italics come back as italics. Whenever you paste over a whole scene, Foliant first keeps the old text as a **snapshot** (*Before pasting over the whole scene*), so you can compare the two or go back.

## Export

Click the **export icon** (the box with an arrow, above the page next to the chart), or right-click a binder item → **Export…** to start with just that item.

- **What**: *Whole manuscript*, or *Choose chapters & scenes* and tick what you want (ticking a chapter ticks its scenes; you can untick single scenes).
- **Format**:
  - **Word (.docx)**: real Word styles (*Body Text*, *First Paragraph*, *Scene Separator*, *Heading 1* for parts, *Heading 2* for chapters), so you can restyle the whole book in Word in one place, and chapters show up in Word's navigation pane. Word shows EB Garamond only if the font is installed on that computer (free from Google Fonts); otherwise Word substitutes another font.
  - **PDF**: printed by the same engine that draws your pages, with the same font, size, spacing, paper and margins, so the lines and pages come out as you see them in Foliant. EB Garamond is embedded in the file. Page numbers at the bottom, as on screen.
  - **EPUB** and **FB2**: e-books. Each chapter becomes a chapter in the e-reader's table of contents, parts contain their chapters. E-readers flow the text to their screen and let the reader change the font.
  - **Text (.txt)**: plain text that opens anywhere (Notepad, phones, any e-reader). One paragraph per line, a blank line around chapter titles and scene separators. Plain text can't hold italics or bold, so they become ordinary text.
- **Look** (Word and PDF): *As in Foliant* uses the project's text style and page setup. *Standard manuscript format* is what agents and publishers ask for: Times New Roman (or Courier New) 12 pt, double-spaced, 1-inch margins, every paragraph indented, "Surname / TITLE / page" in the top right corner, chapters starting a third of the way down a new page, `#` between scenes, and a title page with your contact details on the left and the word count ("about 85,000 words") on the right. The title page isn't counted, so the story starts on page 1.
- **Include**: title page, part titles, chapter titles, scene titles, and what goes between scenes (`* * *` by default; with scene titles on, the title replaces it).
- How the binder becomes a book: a **part** gets a page of its own; a **chapter** (or folder) starts a new page with its title; **sections and scenes** follow one another inside their chapter. Comments and highlights are left out; italics, bold, underline, strikethrough, alignment, block quotes and lists are kept.
- Foliant remembers your choices in the project. When the file is written, **Open** and **Show in folder** appear in the dialog.

## Importing from Scrivener

On the Home tab, click **Import from Scrivener…** and choose your project folder (the one ending in `.scriv`), or **Import a Scrivener backup (.zip)…** for a zip made with Scrivener's *File → Back Up → Back Up To…*. Foliant makes a new project in your Foliant folder and opens it. Your Scrivener project is only read, never changed.

What comes over:

- **The binder**: the Draft (Manuscript) folder becomes your manuscript, with the same order and nesting. Folders become chapters (or parts, when they hold other folders), text documents become scenes (a document with sub-documents becomes a chapter). Scrivener's Trash goes to Foliant's trash. The Research folder and any other top-level folders (characters, places…) are kept as folders at the end of the binder, left out of export.
- **Text** with italics, bold, underline, strikethrough, highlights, centred/right-aligned paragraphs and line breaks. Fonts and sizes are not copied: the text takes the project's look (EB Garamond 12 by default). Russian and other non-Latin text comes over as is.
- **Snapshots**, with their names and original dates.
- **Document notes** (into each item's notes), **project notes** (into the project notes), **synopses** and **status** labels.
- **Comments and footnotes** become Foliant comments on the same words. Inline annotations are taken out of the text and become comments on the word before them.
- "Include in compile" turned off in Scrivener → left out of export in Foliant.
- Not brought over: pictures, PDFs, web pages and other files that aren't text, keywords, labels' colours, and compile settings. Foliant lists what it skipped after the import.

## How saving works (why you won't lose text)

Foliant saves by itself about half a second after you stop typing, and at least every 3 seconds while you type. Each save:

1. is first written to a **journal** and forced onto the disk,
2. is then written to a temporary file, **read back and checked**, and only then swapped in for the old file in one step, so a power cut can never leave a half-written scene,
3. is **checked again** after the swap.

On top of that:

- While you type, the very latest text is copied out every few keystrokes. If Foliant crashes before the next save, that text is put back the next time you open the project, and Foliant tells you so.
- Closing the window or a tab waits until everything is on disk.
- Every 10 minutes Foliant keeps a copy of the previous version of each file (the last 30 per file) in the project's hidden `.backups` folder. If a file is ever damaged, Foliant automatically uses the newest good copy. (These are separate from the whole-project backups below.)
- The bottom-right corner always tells you the truth: **Saved · time**, **Saving…**, or a red **Not saved yet, retrying** if the disk refuses (it keeps retrying and keeps your text).

## Saving, backups and snapshots: what's the difference?

- **Saving** keeps your project folder up to date. It happens by itself as you type; the Save button only does it right away.
- **Backups** are spare zip copies of the whole project in another folder (every 30 minutes while something changes, and when you close it). They're for when the project folder itself is lost or damaged, or you want the whole book as it was yesterday.
- **Snapshots** are saved versions of one scene, to compare with and go back to.

## Search

Type in the search box at the top of the binder (or press **Ctrl+F**) to search every scene, including the trash. Results show each scene with the matching lines; click one, or press **Enter** / **Shift+Enter** to go to the next / previous match. Matches are highlighted in the text until you clear the search (**Esc**). *Match case* and *Whole words* narrow it down; a plain `'` also finds curly apostrophes.

## Working view

- **Dialogue** (above the page) highlights everything spoken: “…”, „…”, «…», "…", British ‘…’ and dialogue that starts with a dash. It is only a view: nothing is added to the text, and it never shows in exports or prints.
- **Open comments** are counted at the top of the binder for the whole project, and next to each scene and chapter. Click the count at the top to go through the scenes that have some.
- **Colors**: the moon / sun button at the top right switches between Light and Charcoal (dark). The same choice, and the color of the dialogue highlight, are in **⚙ Project settings → Writing**. It applies to all projects and only on screen.
- **Page size**: **−** and **+** above the page (or **Ctrl+−** / **Ctrl++**), and **Ctrl+0** to fit the width.

## Backups

To make a backup right now, click **Back up** next to Save. For everything else, open **⚙ Project settings → Backups** (or click the backup status in the bottom bar). The backup settings are the same for all projects.

- **Automatic**: every 30 minutes while a project is open, and again when you close it or quit Foliant, Foliant packs the *whole* project (text, binder, snapshots, settings, word history) into one zip file. If nothing changed since the last one, it doesn't make a new one.
- **Checked**: each zip is read back and unpacked in memory, and every file inside is compared with the original before Foliant counts it as a backup.
- **Where**: `Documents\Foliant Backups\<project name>\`, one zip per backup, named with the date and time, e.g. `Foliant backup - The Long Winter 2026-12-04 18-30-05.zip`. You can choose another folder (another disk or a USB stick is even safer).
- **How many**: the newest 25 (you can change the number). Older ones are deleted.
- **Back up now** makes one immediately.
- **Restoring** never overwrites anything: **Restore…** next to a backup makes a *separate copy* of the project as it was then (called “… (restored 4 Dec 2026)”) and opens it in a new tab, so you can compare and copy back what you need. **Restore from a backup…** on the Home tab does the same for any backup zip, for example one downloaded from Google Drive.
- A backup zip is just a zipped project folder. Even without Foliant, you can unzip it and read the text.

### Google Drive, the easy way: Drive for desktop

If **Google Drive for desktop** is installed (<https://www.google.com/drive/download/>), Project settings → Backups offers **Use my Google Drive folder**. Backups are then written to `G:\My Drive\Foliant Backups` (or wherever your Drive folder is), and Google copies each new one to the cloud by itself. There's nothing to set up in Google and no sign-ins in Foliant. Each zip appears in the folder in one step, already complete and checked, so Drive never uploads a half-written backup.

### Google Drive, the advanced way: direct upload

Without Drive for desktop, Foliant can upload through Google's API. Tick **Upload every new backup through Google's API** in Project settings → Backups and connect your Google account. From then on, every new backup is also uploaded to a folder called **Foliant Backups** in your Drive (one subfolder per project). Foliant talks to Google directly. The Google Drive app is not needed.

- Foliant asks Google only for permission to **see and change the files Foliant itself created**. It can't see anything else in your Drive.
- Each upload is checked: Google's checksum of the uploaded file must match the one on your computer.
- If you are offline, backups wait and are uploaded later (also after a restart). The bottom bar shows **Drive ✓** when the newest backup is on Drive.
- Drive keeps the newest 25. Older ones go to the Drive trash (Google empties it after 30 days).
- Your Google sign-in is stored encrypted by Windows for your user account. **Disconnect** removes it and tells Google to forget it.

### Setting up Google Drive (once)

Google lets only registered apps upload to a Drive. Foliant isn't a published app, so you register it yourself in your own Google account. It's free and takes about 10 minutes. You only do this once.

1. Go to <https://console.cloud.google.com> and sign in with the Google account whose Drive should hold the backups. Accept the terms if asked.
2. At the top, click the project picker → **New project**. Name it `Foliant` → **Create**. Make sure it's selected at the top.
3. In the search bar at the top, type **Google Drive API**, open it and click **Enable**.
4. In the search bar, type **Google Auth Platform** (older name: *OAuth consent screen*) and open it. Click **Get started**:
   - App name: `Foliant`. User support email: your address.
   - Audience: **External**.
   - Contact email: your address. Agree to the policy → **Create**.
5. Left menu **Audience** → under **Test users** click **Add users** and add your own Gmail address → **Save**.
6. Left menu **Data access** → **Add or remove scopes** → find `.../auth/drive.file` (“See, edit, create and delete only the specific Google Drive files you use with this app”), tick it → **Update** → **Save**.
7. Left menu **Clients** → **Create client** → Application type **Desktop app**, name `Foliant` → **Create**. A window shows the **Client ID** and **Client secret**. Keep it open (or download the JSON).
8. In Foliant: **⚙ Project settings → Backups** → tick **Upload every new backup to my Google Drive** → paste the **Client ID** and **Client secret** → **Connect Google Drive…**.
9. Your browser opens. Choose your account. Google will warn **“Google hasn't verified this app”**. That's expected, because it's your own app: click **Continue**, allow access, and you'll see *“Foliant is connected to Google Drive.”* Go back to Foliant.

**About the weekly sign-in.** While the app is in Google's *Testing* mode, Google asks you to sign in again every 7 days. Foliant tells you in the bottom bar (**Drive: sign in**), keeps making local backups in the meantime, and uploads everything once you click **Sign in again…**. To stop the weekly sign-in, go to **Audience** and click **Publish app** → **In production**. The `drive.file` permission isn't on Google's “sensitive” list, so no review is needed. Google may ask for a homepage and privacy-policy link before it enables that button. If it stays greyed out, Testing mode works fine. You just sign in once a week.

*For the installer built on GitHub:* if you add the client ID and secret as repository secrets named `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, they are built into the installer and step 8 needs no pasting.

## Grammarly / ProWritingAid

The editor is a normal text area. The **Grammarly for Windows** and **ProWritingAid** desktop apps should be able to check it like any other app. Windows' own spell checker also works: right-click a misspelled word for suggestions.

## Project folder format

Everything is plain JSON, readable without Foliant:

```
My Novel.foliant/
  foliant.json          title, author, text style, page setup, format version
  binder.json           the binder tree: manuscript and trash
  docs/<id>.json        the text of each item
  snapshots/<id>/…      snapshots of each item
  stats/days.json       words added / removed per day and the manuscript length
  comments/<id>.json    the comments of each item (the highlighted spans are marks in docs/<id>.json)
  notes/<id>.json       notes of each item; notes/project.json for the whole project
  .journal/             the safety journal (normally empty)
  .backups/             rolling copies of previous versions
```

## Roadmap

1. ✅ Editor, binder, crash-safe saving, snapshots, counts, real pages
2. ✅ Automatic project backups and upload to Google Drive (through Google's API, no Drive app needed)
3. ✅ Count history over time, comments, notes pane
4. ✅ Export: DOCX, PDF, EPUB, FB2, standard manuscript format, whole book or chosen parts
5. ✅ Scrivener import
6. ✅ Search, reopening where you left off, safe upgrades between versions

## For developers

```
npm run dev        # app with hot reload
npm test           # unit tests (storage, counting, binder, backups, Drive client)
npm run typecheck
npm run test:e2e   # drives the real app with Playwright (needs `playwright` installed; on Linux use xvfb-run)
npm run dist:win   # Windows installer → dist/
```

Code: `src/main` (Electron main process, all disk access in `src/main/storage`, backups and the Google Drive client in `src/main/backup`), `src/preload` (the bridge), `src/renderer` (React UI with a TipTap editor), `src/shared` (types, binder operations, counting).
