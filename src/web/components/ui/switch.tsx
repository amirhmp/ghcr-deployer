import * as Primitive from '@radix-ui/react-switch'
import type { ComponentProps } from 'react'

export const Switch = (props: ComponentProps<typeof Primitive.Root>) => (
  <Primitive.Root
    className="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-muted-foreground/40 p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-ring data-[state=checked]:bg-primary disabled:opacity-50"
    {...props}
  >
    <Primitive.Thumb className="block size-4 rounded-full bg-card transition-transform data-[state=checked]:translate-x-4" />
  </Primitive.Root>
)
