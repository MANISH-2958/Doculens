import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocuLens — Private Grounded Document Chat',
  description:
    'Upload contracts, policies, manuals, and table-heavy PDFs. Ask questions with verifiable citations, strict version control, and hard deletion.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900 antialiased">{children}</body>
    </html>
  );
}
