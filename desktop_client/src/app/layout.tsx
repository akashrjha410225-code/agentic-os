import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agentic OS",
  description: "An agent-native desktop operating system",
  icons: {
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%236366f1'/%3E%3Cpath d='M16 6l2.2 6.8L25 15l-6.8 2.2L16 24l-2.2-6.8L7 15l6.8-2.2z' fill='white'/%3E%3C/svg%3E",
  },
};

// Applies the last computed appearance (CSS vars + data attributes) before first paint, so there is no theme flash.
const BOOT = `try{var c=JSON.parse(localStorage.getItem("agenticos_css_cache")||"null");if(c){var r=document.documentElement,k;for(k in c.vars)r.style.setProperty(k,c.vars[k]);for(k in c.attrs){if(c.attrs[k])r.setAttribute(k,c.attrs[k])}if(c.fs)r.style.fontSize=c.fs+"px";if(c.attrs["data-mode"])r.style.colorScheme=c.attrs["data-mode"]}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body className="antialiased selection:bg-indigo-500/30">{children}</body>
    </html>
  );
}
