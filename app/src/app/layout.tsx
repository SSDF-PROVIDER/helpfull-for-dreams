import type { ReactNode } from "react";

export const metadata = { title: "SSDF", description: "Alumni-funded student welfare fund" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
