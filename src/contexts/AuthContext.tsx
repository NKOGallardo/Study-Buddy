import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signUp: (email: string, password: string, displayName?: string) => Promise<{ error: Error | null }>;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function getSocialDisplayName(user: User): string | null {
  const metadata = user.user_metadata ?? {};

  for (const value of [metadata.full_name, metadata.name, metadata.display_name]) {
    const text = asNonEmptyString(value);
    if (text) return text;

    if (typeof value === 'object' && value !== null) {
      const nameParts = value as Record<string, unknown>;
      const givenName = asNonEmptyString(nameParts.givenName)
        ?? asNonEmptyString(nameParts.firstName)
        ?? asNonEmptyString(nameParts.given_name);
      const familyName = asNonEmptyString(nameParts.familyName)
        ?? asNonEmptyString(nameParts.lastName)
        ?? asNonEmptyString(nameParts.family_name);
      const combinedName = [givenName, familyName].filter(Boolean).join(' ');
      if (combinedName) return combinedName;
    }
  }

  const givenName = asNonEmptyString(metadata.given_name);
  const familyName = asNonEmptyString(metadata.family_name);
  return [givenName, familyName].filter(Boolean).join(' ') || null;
}

async function syncSocialProfile(user: User) {
  const provider = user.app_metadata?.provider;
  const hasSocialIdentity = provider === 'google'
    || provider === 'apple'
    || user.identities?.some((identity) => identity.provider === 'google' || identity.provider === 'apple');

  if (!hasSocialIdentity) return;

  const metadata = user.user_metadata ?? {};
  const displayName = getSocialDisplayName(user);
  const avatarUrl = asNonEmptyString(metadata.avatar_url) ?? asNonEmptyString(metadata.picture);
  const { data: existingProfile, error: readError } = await supabase
    .from('profiles')
    .select('display_name, avatar_url')
    .eq('user_id', user.id)
    .maybeSingle();

  if (readError) {
    console.error('Could not read the signed-in profile:', readError.message);
    return;
  }

  const currentName = existingProfile?.display_name?.trim();
  const profileUpdate: {
    user_id: string;
    email: string | null;
    display_name?: string;
    avatar_url?: string;
  } = {
    user_id: user.id,
    email: user.email ?? null,
  };

  if (displayName && (!currentName || currentName === user.email)) {
    profileUpdate.display_name = displayName;
  }
  if (avatarUrl && !existingProfile?.avatar_url) {
    profileUpdate.avatar_url = avatarUrl;
  }

  const { error: writeError } = await supabase
    .from('profiles')
    .upsert(profileUpdate, { onConflict: 'user_id' });

  if (writeError) {
    console.error('Could not save the signed-in profile:', writeError.message);
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Safety net: never leave the app stuck on a blank loading screen
    const timeout = setTimeout(() => setLoading(false), 5000);

    // Set up auth state listener FIRST
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        setSession(session);
        setUser(session?.user ?? null);
        setLoading(false);
      }
    );

    // THEN check for existing session
    supabase.auth.getSession()
      .then(({ data: { session } }) => {
        setSession(session);
        setUser(session?.user ?? null);
      })
      .catch((err) => {
        console.error('Failed to restore session:', err);
      })
      .finally(() => setLoading(false));

    return () => {
      clearTimeout(timeout);
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (user) void syncSocialProfile(user);
  }, [user]);

  const signUp = async (email: string, password: string, displayName?: string) => {
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: window.location.origin,
        data: {
          display_name: displayName,
        },
      },
    });
    return { error };
  };

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    return { error };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider value={{ user, session, loading, signUp, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
