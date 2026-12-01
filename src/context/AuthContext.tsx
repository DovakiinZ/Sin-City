import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { User as SupabaseAuthUser } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { clearLastActive, sessionIsIdle, touchLastActive } from "@/lib/sessionIdle";

export type User = {
  id: string;
  email: string;
  password: string; // unused with Supabase; retained for compatibility
  username: string;
  avatarDataUrl?: string;
  mfaEnabled: boolean;
  role?: string;
};

interface AuthContextType {
  user: User | null;
  loading: boolean;
  register: (info: { email: string; password: string; username: string; avatarDataUrl?: string }) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (changes: Partial<Pick<User, "username" | "avatarDataUrl">>) => void;
  resetPassword: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  mfa: {
    enroll: (friendlyName?: string) => Promise<{ id: string; type: 'totp'; totp: { qr_code: string; secret: string; uri: string } }>;
    verify: (factorId: string, code: string) => Promise<void>;
    challenge: (factorId: string) => Promise<{ id: string;[key: string]: any }>;
    verifyChallenge: (factorId: string, challengeId: string, code: string) => Promise<void>;
    listFactors: () => Promise<any[]>;
  };
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const USERS_KEY = "auth.users";
const CURRENT_KEY = "auth.currentUserId";

function loadUsers(): User[] {
  try {
    return JSON.parse(localStorage.getItem(USERS_KEY) || "[]") as User[];
  } catch {
    return [];
  }
}

function saveUsers(users: User[]) {
  localStorage.setItem(USERS_KEY, JSON.stringify(users));
}

function mapSupabaseUser(u: SupabaseAuthUser | null): User | null {
  if (!u) return null;
  // Map username from metadata, fallback to email prefix
  const username = (u.user_metadata?.username as string | undefined) || u.email?.split("@")[0] || "User";
  const avatarDataUrl = (u.user_metadata?.avatarDataUrl as string | undefined) || undefined;
  const role = (u.user_metadata?.role as string | undefined) || undefined;
  // Check if user has verified MFA factors
  const mfaEnabled = u.factors?.some(f => f.status === 'verified') ?? false;
  return {
    id: u.id,
    email: u.email || "",
    password: "", // not stored when using Supabase
    username,
    avatarDataUrl,
    mfaEnabled,
    role,
  } satisfies User;
}

/** Signs this device out after too long away and sends the user to the login page. */
async function expireSession() {
  clearLastActive();
  try {
    await supabase?.auth.signOut({ scope: 'local' });
  } catch { /* the local session is cleared below either way */ }
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('sb-')) localStorage.removeItem(key);
    }
  } catch { /* ignore */ }
  if (!window.location.pathname.startsWith('/login')) {
    window.location.replace('/login?expired=1');
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  // While signed in: keep "last active" fresh as long as the site is open and
  // visible, and sign out if the tab comes back after 3+ days in the background.
  const userId = user?.id;
  useEffect(() => {
    if (!userId || !supabase) return;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      if (sessionIsIdle()) {
        setUser(null);
        void expireSession();
      } else {
        touchLastActive();
      }
    };
    tick();
    const interval = setInterval(tick, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [userId]);

  // Initialize from Supabase session if available; otherwise fallback to local demo auth
  useEffect(() => {
    let unsub: (() => void) | undefined;
    (async () => {
      try {
        if (supabase) {
          const { data: { session } } = await supabase.auth.getSession();
          if (session) {
            // A password-recovery / email link signs the user in through the URL;
            // that is a fresh sign-in, not a stale session.
            const viaLink = window.location.hash.includes('access_token')
              || window.location.hash.includes('type=recovery')
              || window.location.pathname.startsWith('/reset-password');

            if (!viaLink && sessionIsIdle()) {
              // Not opened for 3+ days: sign out here and ask for the password again.
              await expireSession();
            } else {
              touchLastActive();
              // getUser() ensures we have the latest factors/metadata
              const { data: { user } } = await supabase.auth.getUser();
              setUser(mapSupabaseUser(user ?? session.user));
            }
          }

          const { data: listener } = supabase.auth.onAuthStateChange(async (event, session) => {
            // The idle clock is NOT touched here: supabase-js also emits SIGNED_IN
            // when a background tab regains focus, which would un-expire a stale
            // session. login() / register() restart the clock themselves.
            if (session?.user) {
              // Optionally refetch user to get factors if missing
              // const { data: { user } } = await supabase.auth.getUser();
              setUser(mapSupabaseUser(session.user));
            } else {
              setUser(null);
            }
            setLoading(false);
          });
          unsub = () => listener.subscription.unsubscribe();
        } else {
          const id = localStorage.getItem(CURRENT_KEY);
          if (id) {
            const users = loadUsers();
            const u = users.find((x) => x.id === id) || null;
            setUser(u);
          }
        }
      } finally {
        setLoading(false);
      }
    })();
    return () => {
      if (unsub) unsub();
    };
  }, []);

  const api = useMemo<AuthContextType>(() => ({
    user,
    loading,
    async register({ email, password, username, avatarDataUrl }) {
      if (supabase) {
        // Note: avatarDataUrl should be stored in profiles table, NOT in user_metadata
        // Storing large base64 images in metadata causes 431 (Request Header Too Large) errors
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: { username }, // Store username in metadata
            emailRedirectTo: window.location.origin
          },
        });
        if (error) throw error;
        if (data.session && data.user) {
          const mapped = mapSupabaseUser(data.user);
          if (!mapped) throw new Error("Sign up succeeded but user data is missing.");
          touchLastActive();
          setUser(mapped);
          try {
            await fetch('/api/verification', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` }, body: JSON.stringify({ action: 'send-otp', channel: 'email' }) });
          } catch { /* non-critical; banner + cron recover */ }
        } else {
          throw new Error("Sign up successful. Please check your email to confirm.");
        }
        return;
      }

      // Fallback: local demo auth
      const users = loadUsers();
      if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
        throw new Error("Email already registered");
      }
      const newUser: User = {
        id: crypto.randomUUID(),
        email,
        password,
        username,
        avatarDataUrl,
        mfaEnabled: false,
      };
      users.push(newUser);
      saveUsers(users);
      localStorage.setItem(CURRENT_KEY, newUser.id);
      setUser(newUser);
    },
    async login(emailOrUsername, password) {
      if (supabase) {
        let email = emailOrUsername;

        // Check if input is a username (doesn't contain @)
        if (!emailOrUsername.includes('@')) {
          // Resolved server-side. The old path called the get_email_from_username
          // RPC directly, which is SECURITY DEFINER over auth.users and was
          // granted to `anon` — so anyone with the public anon key could walk
          // the public username list and harvest every account's email. The API
          // route resolves it behind the origin allowlist and a per-IP cap.
          let userEmail: string | null = null;
          try {
            const res = await fetch('/api/verification?action=resolve-login-email', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username: emailOrUsername }),
            });
            if (res.ok) userEmail = (await res.json())?.email ?? null;
          } catch {
            // fall through to the generic failure below
          }

          if (!userEmail) {
            throw new Error("Invalid credentials");
          }

          email = userEmail;
        }

        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        const mapped = mapSupabaseUser(data.user);
        if (!mapped) throw new Error("Login succeeded but user data is missing.");
        touchLastActive(); // a fresh login restarts the idle clock
        setUser(mapped);
        return;
      }
      const users = loadUsers();
      const found = users.find((u) => u.email.toLowerCase() === emailOrUsername.toLowerCase() && u.password === password);
      if (!found) throw new Error("Invalid credentials");
      localStorage.setItem(CURRENT_KEY, found.id);
      setUser(found);
    },
    async logout() {
      if (supabase) {
        // Sign out with 'local' scope to clear the session from this device
        await supabase.auth.signOut({ scope: 'local' });
        clearLastActive();
        // Immediately set user to null to update UI
        setUser(null);

        // Clear all Supabase session keys from localStorage
        // Supabase stores session data with keys like 'sb-<project-ref>-auth-token'
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('sb-')) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach(key => localStorage.removeItem(key));

        // Clear auth-related localStorage keys
        localStorage.removeItem(USERS_KEY);
        localStorage.removeItem(CURRENT_KEY);
        return;
      }
      localStorage.removeItem(CURRENT_KEY);
      setUser(null);
    },
    async updateProfile(changes) {
      if (supabase) {
        const current = user;
        if (!current) return;

        const { data, error } = await supabase.auth.updateUser({
          data: {
            username: changes.username ?? current.username,
            // avatarDataUrl should be stored in profiles table, not here
          },
        });
        if (error) throw error;
        const mapped = mapSupabaseUser(data.user);
        if (!mapped) return;
        setUser(mapped);
        return;
      }
      setUser((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, ...changes } as User;
        const users = loadUsers();
        const idx = users.findIndex((u) => u.id === updated.id);
        if (idx >= 0) {
          users[idx] = updated;
          saveUsers(users);
        }
        localStorage.setItem(CURRENT_KEY, updated.id);
        return updated;
      });
    },
    async resetPassword(email) {
      if (supabase) {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        return;
      }
      // Fallback: local demo auth (just simulate success)
      console.log("Password reset email would be sent to:", email);
    },
    async updatePassword(newPassword) {
      if (supabase) {
        const { error } = await supabase.auth.updateUser({
          password: newPassword,
        });
        if (error) throw error;
        return;
      }
      // Fallback: local demo auth
      setUser((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, password: newPassword } as User;
        const users = loadUsers();
        const idx = users.findIndex((u) => u.id === updated.id);
        if (idx >= 0) {
          users[idx] = updated;
          saveUsers(users);
        }
        return updated;
      });
    },
    mfa: {
      async enroll(friendlyName) {
        if (!supabase) throw new Error("MFA not supported in demo mode");
        const { data, error } = await supabase.auth.mfa.enroll({
          factorType: 'totp',
          friendlyName
        });
        if (error) throw error;
        return data;
      },
      async verify(factorId, code) {
        if (!supabase) throw new Error("MFA not supported in demo mode");
        const { data, error } = await supabase.auth.mfa.challenge({ factorId });
        if (error) throw error;
        const { error: verifyErr } = await supabase.auth.mfa.verify({
          factorId,
          challengeId: data.id,
          code
        });
        if (verifyErr) throw verifyErr;
        // Refresh user session to update factor verification status
        await supabase.auth.refreshSession();
        const { data: { user: currentUser } } = await supabase.auth.getUser();
        setUser(mapSupabaseUser(currentUser));
      },
      async challenge(factorId) {
        if (!supabase) throw new Error("MFA not supported in demo mode");
        const { data, error } = await supabase.auth.mfa.challenge({ factorId });
        if (error) throw error;
        return data;
      },
      async verifyChallenge(factorId, challengeId, code) {
        if (!supabase) throw new Error("MFA not supported in demo mode");
        const { error } = await supabase.auth.mfa.verify({
          factorId,
          challengeId,
          code
        });
        if (error) throw error;
      },
      async listFactors() {
        if (!supabase) return [];
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (error) throw error;
        return data.all;
      },
      async unenroll(factorId) {
        if (!supabase) throw new Error("MFA not supported in demo mode");
        const { error } = await supabase.auth.mfa.unenroll({ factorId });
        if (error) throw error;
      }
    }
  }), [user, loading]);

  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
