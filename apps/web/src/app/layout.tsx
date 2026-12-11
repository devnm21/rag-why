import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { getServerTheme } from "../lib/theme-server";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "ViralLens Document Chat",
  description: "Grounded, version-aware Q&A over private documents.",
};

const THEME_INIT_SCRIPT =
  "(function(){try{var parts=document.cookie.split(';');for(var i=0;i<parts.length;i++){var part=parts[i].trim();if(part.indexOf('rag_theme=')===0){var value=part.slice('rag_theme='.length);if(value==='dark'){document.documentElement.setAttribute('data-theme','dark');}else if(value==='light'){document.documentElement.removeAttribute('data-theme');}break;}}}catch(e){}})();";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const theme = await getServerTheme();
  return (
    <html
      lang="en"
      data-theme={theme === "dark" ? "dark" : undefined}
      suppressHydrationWarning
    >
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        <Script id="rag-theme-init" strategy="beforeInteractive">
          {THEME_INIT_SCRIPT}
        </Script>
        {children}
      </body>
    </html>
  );
}
