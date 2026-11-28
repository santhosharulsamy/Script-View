import type { ViewMode } from './engine/query';

export type { ViewMode };

export interface PermalinkState {
  code: string;
  fileName: string;
  view: ViewMode;
  scope: string;
  activeFn: string | undefined;
  selectedId: string | null;
  choices: Record<string, boolean>;
}

const expectedSignature = 'sv#';

function encodeState(s: PermalinkState): string {
  const compact = JSON.stringify([
    s.code,
    s.fileName,
    s.view,
    s.scope,
    s.activeFn ?? '',
    s.selectedId ?? '',
    s.choices,
  ]);
  const bytes = new TextEncoder().encode(compact);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return expectedSignature + btoa(binary);
}

function decodeState(hash: string): PermalinkState | null {
  const h = hash.length ? hash : '';
  if (!h.startsWith('#s=') || !h.startsWith('#s=' + expectedSignature)) return null;
  const payload = h.slice('#s='.length);
  if (!payload) return null;
  if (!payload.startsWith(expectedSignature)) return null;
  const b64 = payload.slice(expectedSignature.length);
  if (!b64) return null;
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const compact = new TextDecoder().decode(bytes);
    const parts = JSON.parse(compact);
    if (!Array.isArray(parts) || parts.length !== 7) return null;
    const [
      code,
      fileName,
      view,
      scope,
      activeFnRaw,
      selectedIdRaw,
      choices,
    ] = parts;
    if (typeof code !== 'string' || typeof fileName !== 'string' || typeof view !== 'string') return null;
    if (typeof scope !== 'string' || typeof activeFnRaw !== 'string' || typeof selectedIdRaw !== 'string') return null;
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) return null;
    for (const key of Object.keys(choices)) {
      if (typeof key !== 'string' || typeof choices[key] !== 'boolean') return null;
    }
    return {
      code,
      fileName,
      view: view as ViewMode,
      scope,
      activeFn: activeFnRaw ? activeFnRaw : undefined,
      selectedId: selectedIdRaw || null,
      choices,
    };
  } catch {
    return null;
  }
}

export function currentPermalink(state: PermalinkState): string {
  const encoded = encodeState(state);
  const url = new URL(window.location.href);
  url.hash = '#s=' + encoded;
  return url.toString();
}

export function readPermalink(): PermalinkState | null {
  const hash = window.location.hash.length ? window.location.hash : '';
  return decodeState(hash);
}

export function applyPermalink(state: PermalinkState, functions: Array<{ name: string }>): {
  code: string;
  fileName: string;
  view: ViewMode;
  scope: string;
  activeFn: string | undefined;
  selectedId: string | null;
  choices: Record<string, boolean>;
} {
  const names = new Map(functions.map((f) => [f.name, f]));
  const scope =
    names.has(state.scope) ? state.scope
      : names.has(state.activeFn ?? '') ? state.activeFn!
      : '';
  const activeFn =
    state.activeFn && names.has(state.activeFn) ? state.activeFn : undefined;
  return {
    code: state.code,
    fileName: state.fileName,
    view: state.view,
    scope,
    activeFn,
    selectedId: state.selectedId,
    choices: state.choices,
  };
}

export async function copyPermalink(url: string): Promise<boolean> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
