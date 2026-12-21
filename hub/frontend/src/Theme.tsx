import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { SunIcon, TerminalWindowIcon } from '@phosphor-icons/react'

type Theme = keyof typeof themeColors
const themeColors = { studio: '#f5f7fb', terminal: '#0c1117', classic: '#4caf50' }
const storageKey = 'fleetmuster.theme'
const ThemeContext = createContext<{ theme: Theme; choose: (theme: Theme) => void }>({ theme: 'classic', choose: () => {} })
export const useTheme = () => useContext(ThemeContext)

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'studio' || saved === 'terminal' || saved === 'classic') return saved
  } catch { /* The theme still works when browser storage is disabled. */ }
  return 'classic'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState(initialTheme)
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme])
  }, [theme])
  function choose(next: Theme) {
    setTheme(next)
    try { localStorage.setItem(storageKey, next) } catch { /* Session-only preference. */ }
  }
  return <ThemeContext.Provider value={{ theme, choose }}>{children}</ThemeContext.Provider>
}

export function ThemePicker() {
  const { theme, choose } = useTheme()
  return <div className="theme-picker" role="group" aria-label="Dashboard theme">
    <button type="button" aria-pressed={theme === 'studio'} onClick={() => choose('studio')}><SunIcon />Studio</button>
    <button type="button" aria-pressed={theme === 'terminal'} onClick={() => choose('terminal')}><TerminalWindowIcon />Terminal</button>
    <button type="button" aria-pressed={theme === 'classic'} onClick={() => choose('classic')}>Classic</button>
  </div>
}
