import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ConnectionProvider } from "@/components/pwa/connection-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Autumn Room POS",
  description: "Single-kitchen POS and operations workspace",
  applicationName: "Autumn Room",
  appleWebApp: {
    capable: true,
    title: "Autumn Room",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#a64628",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Rendered directly inside <head> (not Next 15 streamed body metadata)
            so browsers and Lighthouse always discover the manifest immediately. */}
        <link rel="manifest" href="/manifest.webmanifest" />
      </head>
      <body className="min-h-screen overflow-x-hidden antialiased">
        <ConnectionProvider>{children}</ConnectionProvider>
      </body>
    </html>
  );
}
