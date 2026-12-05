import { useCallback, useEffect, useRef, useState } from 'react'
import type { CommentRecord, CommentsFile } from '../../shared/types'
import { api } from './api'
import { registerFlusher } from './flush'

const SAVE_MS = 500

/**
 * The comments of one scene: loaded when the scene opens, saved shortly after each change
 * (and before switching scenes or quitting).
 */
export function useComments(projectPath: string, docId: string | null): {
  file: CommentsFile | null
  update: (fn: (list: CommentRecord[]) => CommentRecord[]) => void
  flush: () => Promise<void>
  error: string | null
} {
  const [file, setFile] = useState<CommentsFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef<CommentsFile | null>(null)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const f = latest.current
    if (!dirty.current || !f) return
    dirty.current = false
    try {
      await api().saveComments(projectPath, f.docId, f)
      setError(null)
    } catch (e) {
      dirty.current = true
      setError(String((e as Error).message ?? e))
      timer.current = setTimeout(() => void flush(), 3000)
    }
  }, [projectPath])

  useEffect(() => {
    if (!docId) {
      setFile(null)
      return
    }
    let alive = true
    latest.current = null
    setFile(null)
    void api()
      .loadComments(projectPath, docId)
      .then((f) => {
        if (!alive) return
        latest.current = f
        setFile(f)
      })
      .catch((e) => alive && setError(String((e as Error).message ?? e)))
    const unregister = registerFlusher(flush)
    return () => {
      alive = false
      unregister()
      void flush()
    }
  }, [projectPath, docId, flush])

  const update = useCallback(
    (fn: (list: CommentRecord[]) => CommentRecord[]) => {
      const cur = latest.current
      if (!cur) return
      const next = { ...cur, comments: fn(cur.comments) }
      latest.current = next
      setFile(next)
      dirty.current = true
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), SAVE_MS)
    },
    [flush]
  )

  return { file, update, flush, error }
}
