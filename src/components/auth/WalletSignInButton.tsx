"use client";

import { useCallback, useEffect, useState } from "react";
import {
  chooseWalletWithKit,
  forgetWalletKit,
  getNetwork,
  signTransaction,
  walletConnectConfigured,
} from "@/lib/wallet/wallet-api";
import { KeyRound, Loader2, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PracticeNetworkBadge } from "@/components/settings/PracticeNetworkBadge";
import { connectFreighterWallet } from "@/lib/freighter-connect";
import { NETWORK_NAME, NETWORK_PASSPHRASE, OTHER_NETWORK_NAME } from "@/lib/network";
import {
  signInWithWallet,
  signOutWallet,
  WalletSignInError,
  type WalletSignInFailure,
} from "@/lib/sep10/client";

const TITLES: Record<WalletSignInFailure, string> = {
  "wallet-missing": "Wallet missing",
  rejected: "Sign-in rejected",
  "wrong-network": "Wrong network",
  locked: "Wallet locked",
  expired: "Request expired",
  server: "Couldn't sign you in",
};

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

// The outline button's hover fill is the gold accent, which hides the amber
// Testnet badge on the trigger (QA N-06). Use a neutral fill instead.
const TRIGGER_CLASS =
  "rounded-full gap-2 hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground";

/**
 * Top bar: sign in with a Stellar wallet through SEP-10 (the wallet address is
 * the identity; no account or password). Shows the signed-in address and the
 * network, or a named error with its fix. Reading the site never needs it.
 */
export function WalletSignInButton() {
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ code: WalletSignInFailure; message: string } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/sep10/session", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { address?: string | null } | null) => {
        if (!cancelled && data?.address) setAddress(data.address);
      })
      .catch(() => {
        // No session or offline: stay signed out.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (otherWallet = false) => {
    setBusy(true);
    setFailure(null);
    try {
      if (otherWallet) {
        // Stellar Wallets Kit's picker: LOBSTR, xBull, Albedo, or a phone's
        // wallet app over WalletConnect. Closing it is not an error.
        const chosen = await chooseWalletWithKit();
        if (chosen.error || !chosen.address) return;
      }
      const signedIn = await signInWithWallet({
        networkName: NETWORK_NAME,
        otherNetworkName: OTHER_NETWORK_NAME,
        networkPassphrase: NETWORK_PASSPHRASE,
        connect: connectFreighterWallet,
        walletPassphrase: async () => {
          try {
            const n = await getNetwork();
            return n.error ? null : n.networkPassphrase || null;
          } catch {
            return null;
          }
        },
        signTransaction,
        fetch: window.fetch.bind(window),
      });
      setAddress(signedIn);
      setOpen(false);
    } catch (err) {
      if (err instanceof WalletSignInError) {
        setFailure({ code: err.code, message: err.message });
      } else {
        setFailure({ code: "server", message: "Something went wrong. Nothing was moved. Try again." });
      }
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await signOutWallet(window.fetch.bind(window));
      await forgetWalletKit();
      setFailure(null);
      setAddress(null);
      setOpen(false);
    } catch {
      setFailure({ code: "server", message: "We couldn't sign you out. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }, []);

  if (address) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className={TRIGGER_CLASS + " font-mono"} aria-label={`Signed in as ${address}`}>
            {shortAddress(address)}
            <PracticeNetworkBadge />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Signed in with your wallet</p>
            <PracticeNetworkBadge />
          </div>
          <p className="break-all font-mono text-xs text-muted-foreground" data-testid="wallet-session-address">
            {address}
          </p>
          <p className="text-xs text-muted-foreground">Network: Stellar {NETWORK_NAME}</p>
          {failure && (
            <p role="alert" className="text-xs text-destructive">
              {failure.message}
            </p>
          )}
          <Button variant="outline" size="sm" className="w-full gap-2" onClick={signOut} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <LogOut className="h-4 w-4" aria-hidden="true" />}
            Sign out
          </Button>
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={TRIGGER_CLASS} aria-label="Sign in with a Stellar wallet">
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Wallet sign-in</span>
          <PracticeNetworkBadge />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold">Sign in with a Stellar wallet</p>
          <PracticeNetworkBadge />
        </div>
        <p className="text-xs text-muted-foreground">
          Your wallet signs a one-time sign-in request on Stellar {NETWORK_NAME}. It is never submitted, so nothing is
          moved or charged. You don&apos;t need to sign in to read any project.
        </p>
        {failure && (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2" data-testid={`wallet-error-${failure.code}`}>
            <p className="text-xs font-semibold text-destructive">{TITLES[failure.code]}</p>
            <p className="text-xs text-foreground">{failure.message}</p>
            {failure.code === "wallet-missing" && (
              <a
                href="https://varialwallet.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs underline"
              >
                Get Varial
              </a>
            )}
          </div>
        )}
        <Button size="sm" className="w-full gap-2" onClick={() => signIn()} disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? "Waiting for your wallet…" : failure ? "Sign in again" : "Sign in"}
        </Button>
        <Button variant="outline" size="sm" className="w-full" onClick={() => signIn(true)} disabled={busy}>
          {walletConnectConfigured() ? "Use another wallet or a phone app" : "Use another wallet"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
