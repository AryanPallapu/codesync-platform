import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'CodeSync',
  description: 'Write and run code together, in the same file at the same time.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The theme is applied before hydration, so this attribute may differ from the server's.
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
