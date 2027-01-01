import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('mizanDesktop', {
  platform: process.platform,
  arch: process.arch,
  isDesktop: true,
});
