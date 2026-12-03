import { supabase } from "./supabase";

// Attaches the signed-in user's Supabase access token when a session exists, so protected API routes can verify the
// caller off localhost without requiring every caller component to duplicate session lookup.
export async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  if (!supabase) return headers;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // No active session; leave Authorization unset so the server decides.
  }
  return headers;
}
