import { Monitor, Moon, Sun } from 'lucide-react'
import { setThemePreference, type ThemePreference, useTheme } from '@/lib/theme'
import { Button } from './ui/button'

const order: ThemePreference[] = ['light', 'dark', 'system']
const icons = { light: Sun, dark: Moon, system: Monitor }

export function ThemeToggle() {
  const { preference } = useTheme()
  const next = order[(order.indexOf(preference) + 1) % order.length]!
  const Icon = icons[preference]
  return (
    <Button
      variant="ghost"
      size="icon"
      title={`Theme: ${preference}. Click for ${next}.`}
      aria-label={`Theme: ${preference}. Switch to ${next}.`}
      onClick={() => setThemePreference(next)}
    >
      <Icon />
    </Button>
  )
}
