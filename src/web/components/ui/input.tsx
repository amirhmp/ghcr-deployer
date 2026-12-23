import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

const field =
  'w-full rounded-md border border-border bg-card px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'

export const Input = ({ className, ...props }: ComponentProps<'input'>) => (
  <input className={cn(field, 'h-9', className)} {...props} />
)
export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea className={cn(field, 'min-h-16 py-2 font-mono', className)} {...props} />
)
export const Select = ({ className, ...props }: ComponentProps<'select'>) => (
  <select className={cn(field, 'h-9', className)} {...props} />
)
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid gap-1.5 text-sm font-medium">
    {label}
    {children}
  </label>
)
