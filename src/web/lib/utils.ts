import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs))
export const shortDigest = (digest?: string | null) => digest?.replace('sha256:', '').slice(0, 12) ?? '—'
export const when = (date?: string | null) => (date ? new Date(date).toLocaleString() : 'never')
