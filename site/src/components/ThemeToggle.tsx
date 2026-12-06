import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Switches between light and dark and remembers the choice. */
export function ThemeToggle({ label = "Switch color theme" }: { readonly label?: string }) {
  function toggle(): void {
    const dark = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("theme", dark ? "dark" : "light");
    } catch {
      // Private windows may refuse storage; the switch still works for this page.
    }
  }
  return (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label={label}>
      <Sun className="hidden size-4 dark:block" />
      <Moon className="size-4 dark:hidden" />
    </Button>
  );
}
