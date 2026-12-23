import { useLayoutEffect, useRef, useState } from 'react'

export function useTranscript(conversation: string, visible: boolean, loaded: boolean) {
  const viewport = useRef<HTMLDivElement>(null)
  const messages = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const pinned = useRef(0)
  const [readingEarlier, setReadingEarlier] = useState(false)

  function bottom(el: HTMLDivElement) {
    el.scrollTop = el.scrollHeight
    pinned.current = el.scrollTop
  }

  function position(latest: boolean) {
    follow.current = latest
    setReadingEarlier(!latest)
    const el = viewport.current
    if (!el) return
    if (latest) bottom(el)
    else el.scrollTop = 0
  }

  useLayoutEffect(() => {
    const el = viewport.current
    const content = messages.current
    if (!visible || !loaded || !conversation || !el || !content) return

    position(true)
    const scrolled = () => {
      // A report can grow between bottom() and its queued scroll event.
      // Only scrolling back above the pinned position should pause following.
      if (follow.current && el.scrollTop >= pinned.current) return
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 2
      if (follow.current) pinned.current = el.scrollTop
      setReadingEarlier(!follow.current)
    }
    // The transcript and the available space can both change after navigation
    // as reports, streaming text, fonts and the composer finish rendering.
    const observer = new ResizeObserver(() => {
      if (follow.current) bottom(el)
    })
    observer.observe(content)
    observer.observe(el)
    el.addEventListener('scroll', scrolled)
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', scrolled)
    }
  }, [conversation, visible, loaded])

  function focusRequest(id: string) {
    const target = document.getElementById('request-' + id)
    if (!target || !viewport.current?.contains(target)) return false
    follow.current = false
    setReadingEarlier(true)
    target.scrollIntoView({ block: 'center' })
    return true
  }
  return { viewport, messages, readingEarlier, position, focusRequest }
}
