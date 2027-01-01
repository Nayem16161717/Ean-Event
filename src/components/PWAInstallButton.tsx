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
        <span>{lang === 'ar' ? 'تثبيت على ويندوز' : 'Offline .exe Setup'}</span>
      </Button>

      <Modal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        title={lang === 'ar' ? 'تثبيت نسخة ويندوز أوفلاين (.exe)' : 'Get the True Offline Windows Installer (.exe)'}
        width="max-w-lg"
      >
        <div className="space-y-4 text-xs text-slate-700 leading-relaxed">
          <div className="p-3 rounded-md border border-blue-200 bg-blue-50 text-blue-900">
            <strong>Important:</strong> The offline Windows installer (<span className="font-mono">Mizan-ERP-Setup-1.0.0-x64.exe</span>) installs a true standalone app with local SQLite — it never opens a browser and can be copied by USB/LAN to Super Admin, Manager, and User PCs.
          </div>

          <div>
            <p className="font-semibold text-slate-900 mb-1">
              Step 1 — Download the single folder package (.zip):
            </p>
            <p className="text-slate-600">
              Sign in as Super Admin → open <strong>Settings &amp; Desktop</strong> → click <strong>Download Full Package (.zip)</strong>. Extract the single <span className="font-mono">Mizan-ERP</span> folder.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="font-semibold text-slate-900 mb-1">
              Step 2A — Build the .exe on Windows (1 double-click):
            </p>
            <p className="text-slate-600">
              Open the extracted <span className="font-mono">Mizan-ERP</span> folder and double-click <span className="font-mono">Build-Windows-EXE-Installer.bat</span>. It automatically installs Node.js 22 if missing and outputs <span className="font-mono">release\Mizan-ERP-Setup-1.0.0-x64.exe</span>.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="font-semibold text-slate-900 mb-1">
              Step 2B — Or build the .exe in the cloud with GitHub (zero PC setup):
            </p>
            <p className="text-slate-600">
              Upload the <span className="font-mono">Mizan-ERP</span> folder to a GitHub repo → open <strong>Actions</strong> → run <strong>Build Windows x64 Installer (.exe)</strong> → download the compiled <span className="font-mono">.exe</span> artifact.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3 flex items-center justify-between gap-3">
            <span className="text-slate-500">Need a temporary online browser launcher?</span>
            <a
              href="/api/delivery/windows-shortcut"
              download="Install-Mizan-ERP-Shortcut.bat"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Shortcut (.bat)</span>
            </a>
          </div>
        </div>
      </Modal>
    </>
  );
}
