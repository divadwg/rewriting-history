import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import frenchBanksRepo from '../data/claims/french-banks-treasury-repo.json';

const RESULTS_DIR = join(process.cwd(), '.data', 'results');

// Results shipped with the app. Unlike saved results they survive a deploy,
// so they can be linked to from the UI.
const BUNDLED: StoredResult[] = [frenchBanksRepo as unknown as StoredResult];

function ensureDir() {
  if (!existsSync(RESULTS_DIR)) {
    mkdirSync(RESULTS_DIR, { recursive: true });
  }
}

function generateId(): string {
  return randomBytes(6).toString('base64url');
}

export interface StoredResult {
  id: string;
  type: 'live' | 'challenge';
  title: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export function saveResult(type: 'live' | 'challenge', title: string, data: Record<string, unknown>): StoredResult {
  ensureDir();
  const id = generateId();
  const result: StoredResult = {
    id,
    type,
    title,
    createdAt: new Date().toISOString(),
    data,
  };
  writeFileSync(join(RESULTS_DIR, `${id}.json`), JSON.stringify(result), 'utf8');
  return result;
}

export function getResult(id: string): StoredResult | null {
  const bundled = BUNDLED.find(r => r.id === id);
  if (bundled) return bundled;
  ensureDir();
  const filePath = join(RESULTS_DIR, `${id}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as StoredResult;
  } catch {
    return null;
  }
}

export function listResults(): StoredResult[] {
  let saved: StoredResult[] = [];
  try {
    ensureDir();
    saved = readdirSync(RESULTS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          return JSON.parse(readFileSync(join(RESULTS_DIR, f), 'utf8')) as StoredResult;
        } catch {
          return null;
        }
      })
      .filter((r): r is StoredResult => r !== null);
  } catch {
    // No writable disk (serverless): only bundled results are available.
  }
  return [...BUNDLED, ...saved].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
