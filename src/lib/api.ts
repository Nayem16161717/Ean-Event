import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

// Bearer token held strictly in memory (never stored in localStorage/sessionStorage)
let authToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorizedHandler = fn;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    if (res.status === 401 && onUnauthorizedHandler && !path.startsWith('/auth/login')) {
      onUnauthorizedHandler();
    }
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export async function downloadProtectedFile(
  path: string,
  filename: string
): Promise<{ exportToken: string | null }> {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const res = await fetch(`/api${path}`, { headers });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `Download failed (${res.status})`);
  }
  const exportToken = res.headers.get('X-Export-Token');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { exportToken };
}

export async function uploadAttachmentFile(file: File): Promise<{ filename: string; url: string }> {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
  if (!allowed.includes(file.type)) {
    throw new Error('Only PNG, JPG, WEBP, or PDF files are supported.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Maximum file size is 5 MB.');
  }
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
  return api<{ filename: string; url: string }>('/uploads', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mime_type: file.type,
      content_base64: base64,
    }),
  });
}

export async function uploadBackupArchive(
  file: File,
  bootstrapPasscode?: string
): Promise<{ ok: boolean; restored_users: number; restored_uploads: number; message: string }> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.zip') && !lower.endsWith('.sqlite') && !lower.endsWith('.db')) {
    throw new Error('Please choose a .zip (Complete Data Archive) or .sqlite backup file.');
  }
  if (file.size > 22 * 1024 * 1024) {
    throw new Error('Maximum upload backup size is 22 MB.');
  }
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read backup file.'));
    reader.readAsDataURL(file);
  });
  return api<{ ok: boolean; restored_users: number; restored_uploads: number; message: string }>(
    '/backups/upload-restore',
    {
      method: 'POST',
      body: JSON.stringify({
        filename: file.name,
        content_base64: base64,
        ...(bootstrapPasscode ? { bootstrap_passcode: bootstrapPasscode } : {}),
      }),
    }
  );
}

export function exportRowsToExcel(title: string, rows: Array<Record<string, unknown>>) {
  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Message: 'No records' }]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  XLSX.writeFile(wb, `mizan_erp_${safeName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function exportRowsToPdf(title: string, rows: Array<Record<string, unknown>>, companyName = 'EAN Event') {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(15);
  doc.text(`${companyName} — ${title}`, 36, 38);
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated: ${new Date().toLocaleString('en-GB')}`, 36, 54);

  if (rows.length === 0) {
    doc.setFontSize(11);
    doc.setTextColor(30, 41, 59);
    doc.text('No records available for this report.', 36, 86);
  } else {
    const keys = Object.keys(rows[0]);
    const head = [keys.map((k) => k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))];
    const body = rows.map((r) => keys.map((k) => String(r[k] ?? '')));
    autoTable(doc, {
      startY: 70,
      head,
      body,
      styles: { fontSize: 8, cellPadding: 5 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
  }

  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  doc.save(`mizan_erp_${safeName}_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function makeIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`;
}
