import React, { useEffect, useState } from 'react';
import { MonitorDown, Download } from 'lucide-react';
import { Button, Modal } from './ui';
import type { Language } from '../shared/types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function PWAInstallButton({
  lang,
  variant = 'secondary',
  size = 'sm',
}: {
  lang: Language;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md';
}) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
      Boolean((window as unknown as { mizanDesktop?: { isDesktop?: boolean } }).mizanDesktop?.isDesktop);
    setIsInstalled(isStandalone);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (isInstalled) return null;

  async function handleClick() {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
      return;
    }
    setGuideOpen(true);
  }

  return (
    <>
      <Button variant={variant} size={size} onClick={handleClick}>
        <MonitorDown className="w-3.5 h-3.5" />
        <span>{lang === 'ar' ? 'تثبيت على ويندوز' : 'Install Desktop App'}</span>
      </Button>

      <Modal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        title={lang === 'ar' ? 'تثبيت تطبيق EAN Event على ويندوز' : 'Install EAN Event on Windows'}
        width="max-w-lg"
      >
        <div className="space-y-4 text-xs text-slate-700 leading-relaxed">
          <div className="p-3 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-900 space-y-2">
            <p>
              <strong>Recommended — Instant Cloud Desktop App (Same Live Database):</strong> Installs <strong>EAN Event</strong> on your Windows Desktop &amp; Start Menu in 1 second with no Node.js required. Anyone using either this Desktop App or the website shares the <strong>exact same live cloud database</strong>.
            </p>
            <a
              href={`/api/delivery/windows-shortcut?url=${encodeURIComponent(typeof window !== 'undefined' ? window.location.origin : '')}`}
              download="Install-EAN-Event-Desktop.bat"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-700 text-white hover:bg-emerald-800 font-medium whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Windows Installer (.bat)</span>
            </a>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="font-semibold text-slate-900 mb-1">
              Optional — Browser Install (Chrome / Edge):
            </p>
            <p className="text-slate-600">
              In Chrome or Edge address bar, click the <strong>Install EAN Event</strong> icon to create a standalone desktop app connected to the same cloud database.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="font-semibold text-slate-900 mb-1">
              Optional — Standalone Offline .exe (Separate Local Database):
            </p>
            <p className="text-slate-600">
              A compiled Windows <code>.exe</code> installer cannot be built inside this Linux web server. To build an offline <code>.exe</code> with its own local SQLite database, open your GitHub repo → <strong>Actions</strong> → run <strong>Build Windows x64 Installer (.exe)</strong> (or download the source package in <strong>Settings</strong> and run <code>Build-Windows-EXE-Installer.bat</code>).
            </p>
          </div>
        </div>
      </Modal>
    </>
  );
}
