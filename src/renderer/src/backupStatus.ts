import { useEffect, useState } from 'react'
import type { BackupStatus } from '../../shared/types'
import { api } from './api'

let current: BackupStatus | null = null
const listeners = new Set<(s: BackupStatus) => void>()
let started = false

function start(): void {
  if (started) return
  started = true
  api().onBackupStatus((s) => {
    current = s
    for (const l of listeners) l(s)
  })
  void api()
    .backupStatus()
    .then((s) => {
      current = s
      for (const l of listeners) l(s)
    })
}

/** Live backup / Google Drive status pushed from the main process. */
export function useBackupStatus(): BackupStatus | null {
  const [s, setS] = useState<BackupStatus | null>(current)
  useEffect(() => {
    start()
    listeners.add(setS)
    return () => {
      listeners.delete(setS)
    }
  }, [])
  return s
}

export function refreshBackupStatus(): void {
  void api()
    .backupStatus()
    .then((s) => {
      current = s
      for (const l of listeners) l(s)
    })
}
