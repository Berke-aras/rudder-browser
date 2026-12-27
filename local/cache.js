import os from 'node:os'
import path from 'node:path'

// Resolves the local cache directory without hardcoding any machine-specific mount point.
export function cacheDir() {
  if (process.env.DUMEN_CACHE_DIR) return process.env.DUMEN_CACHE_DIR
  const xdg = process.env.XDG_CACHE_HOME
  return path.join(xdg || path.join(os.homedir(), '.cache'), 'dumen')
}
