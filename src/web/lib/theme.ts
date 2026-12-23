import { useSyncExternalStore } from 'react'

export type ThemePreference = 'light' | 'dark' | 'system'

const KEY = 'theme'
const media = matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function read(): ThemePreference {
  try {
    const value = localStorage.getItem(KEY)
    if (value === 'light' || value === 'dark') return value
  } catch {}
  return 'system'
}

let preference = read()
const resolve = () => (preference === 'system' ? (media.matches ? 'dark' : 'light') : preference)

function apply() {
  document.documentElement.dataset.theme = resolve()
  listeners.forEach((listener) => listener())
}
media.addEventListener('change', apply)
apply()

export function setThemePreference(next: ThemePreference) {
  preference = next
  try {
    if (next === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, next)
  } catch {}
  apply()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useTheme() {
  return {
    preference: useSyncExternalStore(subscribe, () => preference),
    resolved: useSyncExternalStore(subscribe, resolve),
  }
}
