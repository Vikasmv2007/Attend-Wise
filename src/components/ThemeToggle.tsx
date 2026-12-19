import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext.tsx';

interface ThemeToggleProps {
  showLabel?: boolean;
  className?: string;
}

export function ThemeToggle({ showLabel = false, className = '' }: ThemeToggleProps) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`aw-btn-3d-secondary inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 ${
        showLabel ? 'px-3.5 py-2 text-xs font-semibold' : 'w-9 h-9'
      } ${className}`}
    >
      {isDark ? (
        <Sun className="w-4 h-4 text-warn shrink-0" />
      ) : (
        <Moon className="w-4 h-4 text-accent shrink-0" />
      )}
      {showLabel && <span>{isDark ? 'Light mode' : 'Dark mode'}</span>}
    </button>
  );
}
