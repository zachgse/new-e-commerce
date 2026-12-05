import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import { AssistantWidget } from "@/components/assistant/assistant-widget";
import { CartDrawer } from "@/components/cart/cart-drawer";
import { Footer } from "@/components/layout/footer";
import { Header, HeaderFallback } from "@/components/layout/header";
import { HeaderAccount, HeaderAccountFallback } from "@/components/layout/header-account";
import { Toaster } from "@/components/ui/toaster";
import { CartProvider } from "@/lib/cart/cart-provider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "Pasabuy",
    template: "%s · Pasabuy",
  },
  description: "Browse, order, and track your Pasabuy purchases.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-white text-black">
        <CartProvider>
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-brand focus:px-3 focus:py-2 focus:text-white"
          >
            Skip to content
          </a>
          {/* Header reads usePathname/useSearchParams, so it must sit in Suspense. */}
          <Suspense fallback={<HeaderFallback />}>
            <Header
              account={
                <Suspense fallback={<HeaderAccountFallback />}>
                  <HeaderAccount />
                </Suspense>
              }
            />
          </Suspense>
          {/* Header is fixed; the home hero uses .hero-overlap to slide under it. */}
          <main id="main" className="flex-1 pt-(--header-h)">
            {children}
          </main>
          <Footer />
          <CartDrawer />
          <Toaster />
          {/* Reads usePathname, so it sits in Suspense like the header. */}
          <Suspense fallback={null}>
            <AssistantWidget />
          </Suspense>
        </CartProvider>
      </body>
    </html>
  );
}
