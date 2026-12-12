/** Spotting Grammarly and ProWritingAid among the running programs (see src/main/writingTools.ts). */

/** Process names (lower case, without .exe) are matched loosely, so new versions still count. */
export function findWritingTools(processNames: string[]): string[] {
  const found = new Set<string>()
  for (const raw of processNames) {
    const n = raw.toLowerCase()
    if (n.includes('grammarly')) found.add('Grammarly')
    else if (n.includes('prowritingaid')) found.add('ProWritingAid')
  }
  return [...found].sort()
}

/** Image names from `tasklist /FO CSV /NH` output: "name.exe","pid",… per line. */
export function parseTasklist(csv: string): string[] {
  const names: string[] = []
  for (const line of csv.split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim())
    if (m) names.push(m[1].replace(/\.exe$/i, ''))
  }
  return names
}
