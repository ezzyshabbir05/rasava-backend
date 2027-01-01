'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { HugeiconsIcon } from '@hugeicons/react';
import { AlertCircleIcon, ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';

export function LoginForm({
  nextPath,
  initialReason,
}: {
  nextPath?: string;
  initialReason?: string;
}) {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    initialReason === 'no_web_access'
      ? 'This account only has POS terminal access. Ask your owner or manager to enable Web Dashboard Access for your role.'
      : initialReason === 'disabled'
        ? 'This account is currently disabled.'
        : null,
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const id = identifier.trim();
    if (!id || !password) {
      setError('Enter your email or username and password.');
      return;
    }

    setLoading(true);
    try {
      const normalized = id.toLowerCase();
      const isEmail = normalized.includes('@') && !normalized.startsWith('@');
      const res = isEmail
        ? await authClient.signIn.email({ email: normalized, password })
        : await authClient.signIn.username({ username: normalized.replace(/^@/, ''), password });

      if (res.error) {
        const fallback =
          res.error.status === 401
            ? 'Invalid credentials.'
            : `Sign-in request failed (${res.error.status}${res.error.statusText ? ` ${res.error.statusText}` : ''}).`;
        setError(res.error.message || fallback);
        setLoading(false);
        return;
      }

      const safeNext =
        nextPath && nextPath.startsWith('/') && !nextPath.startsWith('//') && !nextPath.startsWith('/\\')
          ? nextPath
          : '/';
      router.push(safeNext);
      router.refresh();
    } catch {
      setError('Unable to sign in right now. Please try again.');
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <Alert variant="destructive">
          <HugeiconsIcon icon={AlertCircleIcon} className="size-4" />
          <AlertTitle>Sign-in failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Label htmlFor="identifier">Email or username</Label>
        <Input
          id="identifier"
          name="identifier"
          type="text"
          autoComplete="username"
          placeholder="owner@restaurant.in or rahul.main"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          disabled={loading}
          required
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <div className="relative">
          <Input
            id="password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={loading}
            className="pr-10"
            required
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            tabIndex={-1}
            onClick={() => setShowPassword((v) => !v)}
            className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            <HugeiconsIcon icon={showPassword ? ViewOffIcon : ViewIcon} className="size-4" />
          </Button>
        </div>
      </div>

      <Button type="submit" className="w-full" disabled={loading}>
        {loading ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}
