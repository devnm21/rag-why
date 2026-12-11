"use client";

import { Moon, Sun } from "lucide-react";
import { useState } from "react";
import { buildThemeCookie, nextTheme, type Theme } from "../../lib/theme";

interface ThemeToggleProps {
  initialTheme: Theme;
}

export function ThemeToggle({ initialTheme }: ThemeToggleProps) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const next = nextTheme(theme);
  const label =
    next === "dark" ? "Switch to dark theme" : "Switch to light theme";

  function toggleTheme() {
    setTheme(next);
    if (next === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const secure = window.location.protocol === "https:";
    document.cookie = buildThemeCookie(next, secure);
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggleTheme}
      aria-label={label}
    >
      <span aria-hidden="true">
        {next === "dark" ? (
          <Moon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Sun className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
        )}
      </span>
      {label}
    </button>
  );
}
