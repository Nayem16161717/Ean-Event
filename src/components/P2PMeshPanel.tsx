import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Database,
  KeyRound,
  Link2,
  Network,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/i18n';
import type {
  AuthUser,
  Language,
  LedgerBlock,
  P2PNodeStatus,
  P2PPeer,
} from '../shared/types';
import {
  Button,
  EmptyState,
  Field,
  Input,
  StatusText,
  Surface,
  TableShell,
  Td,
  Th,
} from './ui';

export function P2PMeshPanel({
  user,
  lang,
  onLedgerChanged,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  onLedgerChanged: () => void;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const isSuperAdmin = user.role === 'super_admin';
  const canSync = isSuperAdmin || user.permissions.includes('sync.manage');

  const [mesh, setMesh] = useState<P2PNodeStatus | null>(null);
  const [peers, setPeers] = useState<P2PPeer[]>([]);
  const [blocks, setBlocks] = useState<LedgerBlock[]>([]);
  const [peerUrl, setPeerUrl] = useState('');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [revealedJoinCode, setRevealedJoinCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadMesh = useCallback(async () => {
    try {
      const [sRes, pRes, bRes] = await Promise.all([
        api<{ status: P2PNodeStatus }>('/p2p/status'),
        api<{ peers: P2PPeer[] }>('/p2p/peers'),
        api<{ blocks: LedgerBlock[] }>('/p2p/blocks?limit=25'),
      ]);
      setMesh(sRes.status);
      setPeers(pRes.peers);
      setBlocks(bRes.blocks);
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    loadMesh();
    const handler = () => {
      loadMesh();
    };
    window.addEventListener('mizan:ledger-updated', handler);
    return () => window.removeEventListener('mizan:ledger-updated', handler);
  }, [loadMesh]);

  async function verifyChain() {
    setBusy(true);
    try {
      const res = await api<{
        verification: { valid: boolean; total_blocks: number; reason: string | null };
      }>('/p2p/verify', { method: 'POST' });
      if (res.verification.valid) {
        notify('success', `SHA-256 ledger verified across ${res.verification.total_blocks} block(s).`);
      } else {
        notify('error', res.verification.reason || 'Ledger integrity check failed.');
      }
      loadMesh();
    } finally {
      setBusy(false);
    }
  }

  async function syncAll() {
    setBusy(true);
    try {
      const res = await api<{ ok: boolean; results: Array<{ pulled: number; pushed: number }> }>(
        '/p2p/peers/sync-all',
        { method: 'POST' }
      );
      const pulled = res.results.reduce((s, r) => s + r.pulled, 0);
      const pushed = res.results.reduce((s, r) => s + r.pushed, 0);
      notify(
        res.ok ? 'success' : 'info',
        `Peer mesh sync finished — pulled ${pulled}, pushed ${pushed} block(s).`
      );
      loadMesh();
      onLedgerChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Peer sync failed.');
    } finally {
      setBusy(false);
    }
  }

  async function revealKey() {
    try {
      const res = await api<{ join_code: string }>('/p2p/network-key');
      setRevealedJoinCode(res.join_code);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load join key.');
    }
  }

  async function rotateKey() {
    setBusy(true);
    try {
      const res = await api<{ join_code: string }>('/p2p/network-key/configure', {
        method: 'POST',
        body: JSON.stringify({ rotate: true }),
      });
      setRevealedJoinCode(res.join_code);
      notify('success', 'New Network Join Key generated. Update paired computers with the new code.');
      loadMesh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Key rotation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function applyJoinCode(e: React.FormEvent) {
    e.preventDefault();
    if (!joinCodeInput.trim()) return;
    setBusy(true);
    try {
      await api('/p2p/network-key/configure', {
        method: 'POST',
        body: JSON.stringify({ join_code: joinCodeInput.trim() }),
      });
      setJoinCodeInput('');
      setRevealedJoinCode(null);
      notify('success', 'Joined target mesh Network ID & Key. Now add a peer URL to download the full ledger.');
      loadMesh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Invalid join code.');
    } finally {
      setBusy(false);
    }
  }

  async function addPeer(pullFull: boolean) {
    if (!peerUrl.trim()) return;
    setBusy(true);
    try {
      const res = await api<{
        ok: boolean;
        pulled?: number;
        pushed?: number;
        tablesImported?: number;
        blocksImported?: number;
        error?: string;
      }>('/p2p/peers', {
        method: 'POST',
        body: JSON.stringify({ peer_url: peerUrl.trim(), pull_full: pullFull }),
      });
      if (pullFull) {
        notify(
          'success',
          `Downloaded full company database (${res.tablesImported ?? 0} tables, ${res.blocksImported ?? 0} blocks) from peer.`
        );
      } else if (res.ok) {
        notify('success', `Peer connected — pulled ${res.pulled ?? 0}, pushed ${res.pushed ?? 0} block(s).`);
      } else {
        notify('error', res.error || 'Could not reach peer.');
      }
      setPeerUrl('');
      loadMesh();
      onLedgerChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Peer connection failed.');
    } finally {
      setBusy(false);
    }
  }

  async function removePeer(url: string) {
    try {
      await api(`/p2p/peers?peer_url=${encodeURIComponent(url)}`, { method: 'DELETE' });
      notify('info', 'Peer removed.');
      loadMesh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Remove failed.');
    }
  }

  async function pullFullFrom(url: string) {
    setBusy(true);
    try {
      const res = await api<{ tablesImported: number; blocksImported: number }>('/p2p/peers/pull-full', {
        method: 'POST',
        body: JSON.stringify({ peer_url: url }),
      });
      notify(
        'success',
        `Full ledger updated from peer (${res.tablesImported} tables, ${res.blocksImported} new blocks).`
      );
      loadMesh();
      onLedgerChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Full pull failed.');
    } finally {
      setBusy(false);
    }
  }

  async function copyText(val: string, label: string) {
    try {
      await navigator.clipboard.writeText(val);
      notify('success', `${label} copied.`);
    } catch {
      notify('info', `Copy manually: ${val}`);
    }
  }

  if (!mesh) return null;

  return (
    <div className="space-y-5">
      {/* Mesh Node Summary */}
      <Surface className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded bg-blue-50 text-blue-700">
              <Network className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {lang === 'ar'
                  ? 'شبكة العقد اللامركزية وسجل الكتل المشفر (P2P)'
                  : 'Decentralized Peer-to-Peer Mesh Node & Hash-Chain Ledger'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
                {lang === 'ar'
                  ? 'كل جهاز كمبيوتر يعمل كخادم كامل يحتوي على قاعدة البيانات وسجل الكتل الموقع بتقنية SHA-256 بدون خادم مركزي.'
                  : 'Every computer acts as a full node with its own complete SQLite ledger. Transactions are SHA-256 hash-chained, HMAC-signed, and broadcast automatically to connected LAN or online peers — no central server required.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={verifyChain} disabled={busy}>
              {mesh.last_verification.valid ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-rose-600" />
              )}
              <span>Verify Chain</span>
            </Button>
            {canSync && (
              <Button variant="primary" size="sm" onClick={syncAll} disabled={busy}>
                <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                <span>Sync All Peers</span>
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
          <div>
            <p className="text-xs text-slate-500">Ledger Chain Height</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-0.5">
              #{mesh.chain_height}
            </p>
            <p className="font-mono text-[11px] text-slate-500 truncate" title={mesh.head_hash}>
              Tip: {mesh.head_hash.slice(0, 14)}{mesh.head_hash.length > 14 ? '…' : ''}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Chain Integrity</p>
            <p
              className={`text-lg font-semibold mt-0.5 ${
                mesh.last_verification.valid ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {mesh.last_verification.valid ? 'Verified' : 'Mismatch'}
            </p>
            <p className="text-[11px] text-slate-500">
              {mesh.last_verification.valid ? 'SHA-256 + HMAC valid' : mesh.last_verification.reason}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Connected Peers</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-0.5">
              {mesh.peers_online} / {mesh.peers_total}
            </p>
            <p className="text-[11px] text-slate-500">
              LAN discovery: {mesh.lan_discovery_active ? 'Active (UDP 38422)' : 'Manual / Online'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Network ID</p>
            <p className="font-mono text-sm font-semibold text-slate-900 mt-1 truncate" title={mesh.network_id}>
              {mesh.network_id}
            </p>
            <p className="font-mono text-[11px] text-slate-500 truncate" title={mesh.device_id}>
              Node: {mesh.device_id}
            </p>
          </div>
        </div>

        {mesh.lan_urls.length > 0 && (
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">This PC Node Address:</span>
            {mesh.lan_urls.map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => copyText(u, 'Node address')}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 font-mono text-slate-800 cursor-pointer"
              >
                <span>{u}</span>
                <Copy className="w-3 h-3" />
              </button>
            ))}
          </div>
        )}
      </Surface>

      {/* Super Admin Pairing & Peer Connection Controls */}
      {isSuperAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Surface className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <KeyRound className="w-4 h-4 text-slate-600" />
              <span>Network Join Key (Pair Other Computers)</span>
            </div>
            <p className="text-xs text-slate-500">
              Share this private key only with authorized company computers. Nodes without it cannot read or push ledger blocks.
            </p>
            {revealedJoinCode ? (
              <div className="flex items-center gap-2">
                <Input value={revealedJoinCode} readOnly className="font-mono text-xs" />
                <Button variant="secondary" size="sm" onClick={() => copyText(revealedJoinCode, 'Join code')}>
                  <Copy className="w-3.5 h-3.5" />
                </Button>
                <Button variant="secondary" size="sm" onClick={rotateKey} disabled={busy}>
                  Rotate
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={revealKey}>
                  Reveal Join Code
                </Button>
                <Button variant="ghost" size="sm" onClick={rotateKey} disabled={busy}>
                  Generate New Key
                </Button>
              </div>
            )}

            <form onSubmit={applyJoinCode} className="pt-3 border-t border-slate-100 flex items-end gap-2">
              <div className="flex-1">
                <Field label="Join Another Company Mesh (Paste Join Code)">
                  <Input
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    placeholder="mizan-mesh-xxxx:secret..."
                    className="font-mono text-xs"
                  />
                </Field>
              </div>
              <Button type="submit" variant="secondary" size="sm" disabled={busy || !joinCodeInput.trim()}>
                Apply Key
              </Button>
            </form>
          </Surface>

          <Surface className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Link2 className="w-4 h-4 text-slate-600" />
              <span>Connect Peer Computer (LAN or Online)</span>
            </div>
            <p className="text-xs text-slate-500">
              Enter another EAN Event node URL (same Wi-Fi IP like <span className="font-mono">http://192.168.1.25:38421</span> or online HTTPS domain).
            </p>
            <Field label="Peer Node URL">
              <Input
                value={peerUrl}
                onChange={(e) => setPeerUrl(e.target.value)}
                placeholder="http://192.168.1.25:38421"
                className="font-mono text-xs"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => addPeer(false)} disabled={busy || !peerUrl.trim()}>
                <Link2 className="w-3.5 h-3.5" /> Add &amp; Sync Peer
              </Button>
              <Button variant="primary" size="sm" onClick={() => addPeer(true)} disabled={busy || !peerUrl.trim()}>
                <Database className="w-3.5 h-3.5" /> Download Full DB &amp; Join
              </Button>
            </div>
          </Surface>
        </div>
      )}

      {/* Peer Nodes Table */}
      <Surface className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Peer Nodes ({peers.length})</h3>
        </div>
        {peers.length === 0 ? (
          <EmptyState
            title="No peer computers connected yet"
            description="Computers on the same Wi-Fi/LAN auto-discover on UDP port 38422, or add any LAN/online peer URL above."
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>Peer URL</Th>
                <Th>Node / Device</Th>
                <Th>Discovery</Th>
                <Th align="end">Height</Th>
                <Th>Last Seen</Th>
                <Th>Status</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {peers.map((p) => (
                <tr key={p.peer_url} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs">{p.peer_url}</Td>
                  <Td className="text-xs">
                    <div className="font-medium text-slate-900">{p.device_name || 'Pending'}</div>
                    {p.device_id && <div className="font-mono text-[11px] text-slate-500">{p.device_id}</div>}
                  </Td>
                  <Td className="text-xs capitalize text-slate-600">{p.source.replace('_', ' ')}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">#{p.last_block_index}</Td>
                  <Td className="text-xs font-mono text-slate-500">{formatDateTime(p.last_seen_at)}</Td>
                  <Td>
                    <StatusText status={p.status} />
                    {p.last_error && <div className="text-[11px] text-rose-600 max-w-xs truncate">{p.last_error}</div>}
                  </Td>
                  <Td align="end">
                    <div className="flex justify-end gap-1">
                      {isSuperAdmin && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => pullFullFrom(p.peer_url)} disabled={busy}>
                            Pull DB
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => removePeer(p.peer_url)}>
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                          </Button>
                        </>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      {/* Immutable Hash-Chained Ledger Blocks */}
      <Surface className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Recent Hash-Chained Ledger Blocks</h3>
        </div>
        {blocks.length === 0 ? (
          <EmptyState
            title="No ledger blocks yet"
            description="Every product, supplier, PO, GRN, payment, inventory adjustment, or user change automatically appends a SHA-256 signed block and broadcasts to all peers."
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>#</Th>
                <Th>Entity / Action</Th>
                <Th>Origin Node</Th>
                <Th>Prev Hash</Th>
                <Th>Block Hash</Th>
                <Th align="end">Rows</Th>
                <Th>Timestamp</Th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((b) => (
                <tr key={b.block_hash} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-semibold">#{b.block_index}</Td>
                  <Td className="text-xs">
                    <span className="font-medium text-slate-900">{b.entity_type}</span>
                    <span className="text-slate-500"> · {b.operation}</span>
                  </Td>
                  <Td className="font-mono text-xs text-slate-600">{b.origin_device_id}</Td>
                  <Td className="font-mono text-[11px] text-slate-500">
                    {b.prev_hash === 'GENESIS' ? 'GENESIS' : `${b.prev_hash.slice(0, 10)}…`}
                  </Td>
                  <Td className="font-mono text-[11px] text-blue-700">
                    <span title={b.block_hash}>{b.block_hash.slice(0, 14)}…</span>
                  </Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">{b.row_count ?? 0}</Td>
                  <Td className="font-mono text-xs text-slate-500">{formatDateTime(b.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>
    </div>
  );
}
