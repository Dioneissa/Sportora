import { supabase } from './supabase';

const BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3000/v1';

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

/** Appelle l'API NestJS avec le jeton de l'utilisateur connecté. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(json?.message) ? json.message.join(', ') : json?.message ?? `Erreur ${res.status}`;
    throw new ApiError(msg, res.status);
  }
  return json as T;
}
