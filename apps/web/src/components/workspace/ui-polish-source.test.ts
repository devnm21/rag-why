import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));
function read(relative: string): string {
  return readFileSync(join(HERE, relative), "utf8");
}

describe("workspace UI polish source", () => {
  const themeToggle = read("../ui/ThemeToggle.tsx");
  const composer = read("../chat/ChatComposer.tsx");
  const accountMenu = read("./AccountMenu.tsx");
  const vaultPanel = read("./VaultPanel.tsx");
  const globals = read("../../app/globals.css");

  it("theme is an icon-only button keeping its switch-to label and cookie persistence", () => {
    expect(themeToggle).toContain("aria-label={label}");
    expect(themeToggle).toContain("buildThemeCookie(next, secure)");
    expect(themeToggle).not.toContain(">{label}</button>");
    expect(themeToggle).not.toMatch(/>\s*\{label\}\s*</);
    expect(globals).toContain(".theme-toggle {");
    expect(globals).toMatch(/\.theme-toggle \{[^}]*width: 40px; height: 40px/);
  });

  it("sign-out lives in the account dropdown with the email, not the footer", () => {
    expect(vaultPanel).toContain("<AccountMenu email={email} />");
    expect(vaultPanel).not.toContain("SignOutButton");
    expect(accountMenu).toContain('aria-haspopup="menu"');
    expect(accountMenu).toContain('aria-expanded={open}');
    expect(accountMenu).toContain("Signed in as");
    expect(accountMenu).toContain('event.key === "Escape"');
    expect(accountMenu).toContain('document.addEventListener("pointerdown"');
    expect(accountMenu).toContain("triggerRef.current?.focus");
    expect(accountMenu).toContain("menuItem");
  });

  it("composer auto-grows, caps viewport-aware, and routes send keys to the shared handler", () => {
    expect(composer).toContain("textarea.style.height = \"auto\"");
    expect(composer).toContain("composerMaxHeightPx(window.innerHeight)");
    expect(composer).toContain('addEventListener("resize", resizeTextarea)');
    expect(composer).toContain("onClick={onSend}");
    expect(composer).toContain("shouldSendOnKey({");
    expect(composer).toContain("event.preventDefault();\n      onSend();");
    expect(composer).toContain('aria-label="Ask"');
    expect(globals).toContain(".ws-composer-box .ws-send-button");
    expect(globals).toMatch(/\.ws-send-button \{[^}]*position: absolute/);
  });
});
