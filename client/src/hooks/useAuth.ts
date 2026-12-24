import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { User } from '@supabase/supabase-js';

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [checkFailed, setCheckFailed] = useState(false);
  const [check, setCheck] = useState(0);
  const retry = () => {
    setCheckFailed(false);
    setIsLoading(true);
    setCheck(value => value + 1);
  };

  useEffect(() => {
    let mounted = true;
    let receivedAuthEvent = false;
    const timer = window.setTimeout(fail, 12000);

    function fail() {
      if (!mounted || receivedAuthEvent) return;
      window.clearTimeout(timer);
      setIsLoading(false);
      setCheckFailed(true);
    }
    function settle(next: User | null) {
      if (!mounted) return;
      window.clearTimeout(timer);
      setUser(next);
      setCheckFailed(false);
      setIsLoading(false);
    }

    supabase.auth.getSession().then(({ data, error }) => {
      if (receivedAuthEvent) return;
      if (error) fail();
      else settle(data.session?.user ?? null);
    }).catch(fail);

    // A newer auth event wins over a late initial session response.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      receivedAuthEvent = true;
      settle(session?.user ?? null);
    });

    return () => {
      mounted = false;
      window.clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [check]);

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  };

  return { user, isLoading, checkFailed, retry, signOut };
}

