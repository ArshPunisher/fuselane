import { useEffect, useState } from 'react'
import { fileKind, pictured } from './fileKinds'

/** Small pictures already made, newest last; null means there can't be one. */
const made = new Map<string, string | null>()
const KEEP = 300
const SIDE = 320
const LATE = 10_000

/** One at a time: a phone can send hundreds of photos. */
let turn: Promise<unknown> = Promise.resolve()

function draw(el: HTMLImageElement | HTMLVideoElement): string | null {
  const w = el instanceof HTMLImageElement ? el.naturalWidth : el.videoWidth
  const h = el instanceof HTMLImageElement ? el.naturalHeight : el.videoHeight
  if (!w || !h) return null
  const z = Math.min(1, SIDE / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * z))
  c.height = Math.max(1, Math.round(h * z))
  const g = c.getContext('2d')
  if (!g) return null
  g.drawImage(el, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.75)
}

function make(url: string, video: boolean): Promise<string | null> {
  return new Promise((done) => {
    const el = document.createElement(video ? 'video' : 'img')
    const end = (v: string | null) => {
      clearTimeout(late)
      el.onload = el.onerror = null
      el.removeAttribute('src')
      if (el instanceof HTMLVideoElement) {
        el.onloadeddata = el.onseeked = null
        el.load()
      }
      done(v)
    }
    const late = setTimeout(() => end(null), LATE)
    const shot = () => {
      try {
        end(draw(el))
      } catch {
        end(null)
      }
    }
    el.crossOrigin = 'anonymous'
    el.onerror = () => end(null)
    if (el instanceof HTMLVideoElement) {
      el.muted = true
      el.playsInline = true
      el.preload = 'auto'
      el.onloadeddata = () => {
        el.onseeked = shot
        el.currentTime = Math.min(0.5, (el.duration || 1) / 2)
      }
    } else el.onload = shot
    el.src = url
  })
}

/** A row's small picture: a photo, or a video's first moment. Null while there's none. */
export function useThumb(
  id: string,
  name: string,
  url: ((id: string) => string | null) | null,
  ready: boolean,
): string | null {
  // With whose it is: another row's picture is never shown for this one.
  const [pic, setPic] = useState({ id, url: made.get(id) ?? null })
  const want = ready && pictured(name)
  useEffect(() => {
    if (!want || !url) return
    let gone = false
    const had = made.get(id)
    if (had !== undefined) {
      setPic({ id, url: had })
      return
    }
    turn = turn.then(async () => {
      if (gone && !made.has(id)) return
      let v = made.get(id)
      if (v === undefined) {
        const u = url(id)
        v = u ? await make(u, fileKind(name) === 'video') : null
        made.set(id, v)
        const oldest = made.keys().next().value
        if (made.size > KEEP && oldest !== undefined) made.delete(oldest)
      }
      if (!gone) setPic({ id, url: v })
    })
    return () => {
      gone = true
    }
  }, [id, name, url, want])
  return want && pic.id === id ? pic.url : null
}
