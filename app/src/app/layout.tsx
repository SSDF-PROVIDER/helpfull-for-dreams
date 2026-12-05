import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { RegisterSW } from "@/components/client/register-sw";
import { StepUpProvider } from "@/components/client/step-up";
import { Toaster } from "@/components/client/toast";
import { SkipLink } from "@/components/ui";

export const metadata: Metadata = {
  title: { default: "SSDF", template: "%s | SSDF" },
  description: "Alumni-funded welfare fund for college students",
  applicationName: "SSDF",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "SSDF", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0a5e6c" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SkipLink />
        <StepUpProvider>{children}</StepUpProvider>
        <Toaster />
        <RegisterSW />
      </body>
    </html>
  );
}
