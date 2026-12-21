"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import type { Project } from "@/lib/types";
import { useAuth } from "@/context/AuthContext";
import {
  MoreHorizontal,
  Users,
  CheckCircle,
  Plus,
  LayoutGrid,
  Shield,
  UserCheck,
  Tags,
  Vault,
  Clock,
  Landmark,
  Cog,
  UserX,
  Activity,
  Filter,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
} from "lucide-react";
import { IdentityRegistryPanel } from "./IdentityRegistryPanel";
import { Badge } from "../ui/badge";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import useSWR from "swr";
import { Progress } from "@/components/ui/progress";
import { getKycRequests } from "@/app/actions";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RestrictionBadges } from "@/components/project/RestrictionNotice";
import {
  ProjectRestrictionDialog,
  type RestrictionChange,
} from "./ProjectRestrictionDialog";
import { canRestrictProjects } from "@/lib/admin-roles";
import { ProjectsByStatusChart } from "./ProjectsByStatusChart";
import { AnimatePresence, motion } from "framer-motion";
import { CategoryManager } from "./CategoryManager";
import { useFreighterWallet } from "@/context/FreighterWalletContext";
import { AdminWalletBar } from "./AdminWalletBar";
import { AdminGroups } from "./AdminGroups";
import { ConsensusReviewPanel } from "./ConsensusReviewPanel";
import { PlatformVaultPanel } from "./PlatformVaultPanel";
import { getMyRoleAction } from "@/actions/admins";
import { PlatformGovernanceView } from "./PlatformGovernanceView";
import { SettingsView } from "./SettingsView";
import { UsersView } from "./UsersView";
import { HealthView } from "./HealthView";
import { FunnelView } from "./FunnelView";
import {
  useProjects,
  usePlatformInfo,
} from "@/context/BlockchainContext";
import { useProjectDetails } from "@/context/ProjectDetailsContext";
import { formatCurrency } from "@/lib/formatters";
import { Client as VaultClient, type ProjectInfo } from "@/packages/blkfndr_vault/src";
import { StellarFormatter } from "@/lib/stellar-format";
import { SOROBAN_RPC_URL, NETWORK_PASSPHRASE } from "@/lib/stellar";
import { isMissingFunction } from "@/lib/vote-panel";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

/**
 * No props. Access to this component is decided server-side by the Supabase
 * session; on-chain authority is derived below from whichever wallet is
 * connected right now, so it updates when the admin switches wallets instead
 * of being frozen at page load.
 */

const fetcher = (url: string) => fetch(url).then(res => {
  if (!res.ok) throw new Error('Failed to fetch');
  return res.json();
});

interface InteractiveStatCardProps {
  title: string;
  value: string | number | null;
  icon: React.ReactNode;
  onClick?: () => void;
  isLoading?: boolean;
  glowColor?: string;
}

function InteractiveStatCard({
  title,
  value,
  icon,
  onClick,
  isLoading,
  glowColor,
}: InteractiveStatCardProps) {
  const isInteractive = !!onClick;

  return (
    <Card
      onClick={onClick}
      className={cn(
        "border-neutral-800 bg-card/60 backdrop-blur-sm transition-all duration-300",
        isInteractive && "cursor-pointer select-none hover:bg-muted/30 hover:translate-y-[-2px] active:translate-y-[0px]",
        glowColor
      )}
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
        <div className="h-5 w-5 shrink-0 flex items-center justify-center">
          {icon}
        </div>
      </CardHeader>
      <CardContent>
        {isLoading || value === null ? (
          <div className="h-8 w-24 bg-neutral-800 animate-pulse rounded mt-1" />
        ) : (
          <div className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
            {value}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function AdminDashboard() {
  const { user } = useAuth();
  const {
    projects: contextProjects,
    refreshProjects,
    isLoadingProjects,
  } = useProjects();
  const { platformInfo } = usePlatformInfo();
  const { freighterWalletAddress } = useFreighterWallet();

  // Signed-in admin != on-chain admin. The ledger checks a signature against
  // its own roster and does not care what this application believes, so these
  // are read from the connected wallet rather than the session.
  const isMainAdmin = Boolean(
    freighterWalletAddress && platformInfo?.admin === freighterWalletAddress,
  );
  const isChainAdmin = Boolean(
    freighterWalletAddress &&
      platformInfo &&
      (platformInfo.admin === freighterWalletAddress ||
        platformInfo.multiSigAdmins?.some(
          (a: string) => a === freighterWalletAddress,
        )),
  );
  const { openProjectDetails } = useProjectDetails();

  const [projects, setProjects] = useState(contextProjects);
  const [visibleRecentCount, setVisibleRecentCount] = useState(5);
  const [adminView, setAdminView] = useState<
    "projects" | "admins" | "vault" | "governance" | "settings" | "identity" | "categories" | "users" | "health" | "funnel"
  >("projects");

  // Which tabs a role may see. Owners see everything; each moderator sees the
  // one surface their job needs. This is presentation — the database enforces
  // the same boundary on every read and write, so a hidden tab is a convenience,
  // not the security. A null role means the answer has not arrived yet, and no
  // tabs show until it does rather than flashing the full set to a moderator.
  const [myRole, setMyRole] = useState<
    "owner" | "platform_admin" | "kyc_manager" | "project_approver" | "accountant" | null
  >(null);

  const VIEWS_BY_ROLE: Record<string, Array<typeof adminView>> = {
    owner: ["projects", "identity", "admins", "vault", "governance", "settings", "categories", "users", "health", "funnel"],
    kyc_manager: ["identity"],
    platform_admin: ["users", "health", "funnel", "projects"],
    project_approver: ["projects"],
    accountant: ["vault"],
  };
  const visibleViews = myRole ? VIEWS_BY_ROLE[myRole] : [];
  const canSee = (v: typeof adminView) => visibleViews.includes(v);
  // Cards and feed items link into other tabs. A link into one this role
  // cannot open used to switch to it anyway, and since no view renders for an
  // unseen tab, the role got a blank page. Links go through here instead.
  const showView = (v: typeof adminView) => {
    if (canSee(v)) setAdminView(v);
  };

  // Hide and lock. Offered to the roles can_restrict_projects() accepts — the
  // database checks again on every change, so this only decides what shows.
  const canRestrict = canRestrictProjects(myRole);
  const [restrictionTarget, setRestrictionTarget] = useState<{
    project: Project;
    change: RestrictionChange;
  } | null>(null);

  useEffect(() => {
    getMyRoleAction().then((r) => setMyRole(r.role));
  }, []);

  // A moderator whose default tab is one they cannot see would land on a blank
  // dashboard. Once the role is known, move them to their first real tab.
  useEffect(() => {
    if (myRole && !canSee(adminView)) setAdminView(visibleViews[0] ?? "projects");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myRole, adminView]);

  // ?view=identity opens that tab, for links in notifications and emails. Read
  // once the role is known, and only for a tab this role can open.
  useEffect(() => {
    if (!myRole) return;
    const asked = new URLSearchParams(window.location.search).get("view");
    if (asked && (visibleViews as string[]).includes(asked)) setAdminView(asked as typeof adminView);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myRole]);

  // Pending KYC count, polled.
  const { data: kycData } = useSWR("/api/admin/kyc-count", fetcher, {
    refreshInterval: 15000,
  });

  const [kycRequests, setKycRequests] = useState<any[]>([]);
  const [isLoadingKyc, setIsLoadingKyc] = useState(false);

  const fetchKycRequests = useCallback(async () => {
    setIsLoadingKyc(true);
    try {
      const res = await getKycRequests();
      if (res?.success) {
        setKycRequests(res.requests || []);
      }
    } catch (err) {
      console.warn("Failed to fetch KYC requests in dashboard:", err);
    } finally {
      setIsLoadingKyc(false);
    }
  }, []);

  useEffect(() => {
    fetchKycRequests();
  }, [fetchKycRequests]);

  // Vault inspector dialog state
  const [selectedVaultProject, setSelectedVaultProject] = useState<Project | null>(null);
  // Typed against the generated binding so a field the contract drops fails the
  // build. As `any` this kept reading `admin` and `fee_percentage` after the
  // voting redesign removed both, and showed "Unknown" and "0.00%".
  const [selectedVaultInfo, setSelectedVaultInfo] = useState<
    ProjectInfo | { isLegacy: true } | null
  >(null);
  // Which release rule the selected vault runs. Vaults created before the
  // three-wallet floor measure the bar against the raw raise and have no
  // get_milestone_wallets; null when the read could not tell.
  const [selectedVaultHasWalletFloor, setSelectedVaultHasWalletFloor] = useState<
    boolean | null
  >(null);
  // Whether it also needs approvers holding more than half the raise. Only a
  // vault with the floor can; those before the money majority have no
  // get_milestone_stake. Null when the read could not tell.
  const [selectedVaultHasMoneyMajority, setSelectedVaultHasMoneyMajority] = useState<
    boolean | null
  >(null);
  const [isLoadingVaultInfo, setIsLoadingVaultInfo] = useState(false);
  const [vaultInfoError, setVaultInfoError] = useState<string | null>(null);
  const [liveBondAmounts, setLiveBondAmounts] = useState<Record<string, number>>({});

  const formatAddress = (address: string) => {
    if (!address) return "Unknown";
    if (address.length <= 16) return address;
    return `${address.slice(0, 8)}...${address.slice(-8)}`;
  };

  useEffect(() => {
    let active = true;
    const fetchPendingBonds = async () => {
      const pendingWithVault = projects.filter(
        (p) => p.status === "pending" && p.vaultAddress
      );
      for (const project of pendingWithVault) {
        if (!active) break;
        if (project.vaultAddress && liveBondAmounts[project.id] === undefined) {
          try {
            const vaultClient = new VaultClient({
              contractId: project.vaultAddress,
              rpcUrl: SOROBAN_RPC_URL,
              networkPassphrase: NETWORK_PASSPHRASE,
            });
            const infoRes = await vaultClient.get_info();
            if (infoRes.result && infoRes.result.bond_amount !== undefined && active) {
              const liveBond = Number(infoRes.result.bond_amount) / 10_000_000;
              setLiveBondAmounts((prev) => ({
                ...prev,
                [project.id]: liveBond,
              }));
            }
          } catch (err) {
            console.error(`Failed to fetch live bond for project ${project.id}:`, err);
          }
        }
      }
    };

    if (projects.length > 0) {
      fetchPendingBonds();
    }
    return () => {
      active = false;
    };
  }, [projects]);

  const handleViewVaultConfig = async (project: Project) => {
    setSelectedVaultProject(project);
    setSelectedVaultInfo(null);
    setSelectedVaultHasWalletFloor(null);
    setSelectedVaultHasMoneyMajority(null);
    setVaultInfoError(null);
    if (!project.vaultAddress) {
      setVaultInfoError("No vault address found for this project.");
      return;
    }
    setIsLoadingVaultInfo(true);
    try {
      const vaultClient = new VaultClient({
        contractId: project.vaultAddress,
        rpcUrl: SOROBAN_RPC_URL,
        networkPassphrase: NETWORK_PASSPHRASE,
      });
      const infoRes = await vaultClient.get_info();
      let parsedInfo: ProjectInfo | { isLegacy: true } | null = null;
      try {
        parsedInfo = infoRes.result || null;
      } catch (parseErr) {
        console.warn("Failed to parse vault on-chain info, likely legacy schema:", parseErr);
        parsedInfo = { isLegacy: true };
      }
      setSelectedVaultInfo(parsedInfo);

      if (parsedInfo && !("isLegacy" in parsedInfo) && parsedInfo.milestones.length > 0) {
        try {
          const walletsTx = await vaultClient.get_milestone_wallets({
            milestone_id: parsedInfo.milestones[0].id,
          });
          void walletsTx.result; // throws when the simulation failed
          setSelectedVaultHasWalletFloor(true);
        } catch (walletsErr) {
          setSelectedVaultHasWalletFloor(isMissingFunction(walletsErr) ? false : null);
        }
        try {
          const stakeTx = await vaultClient.get_milestone_stake({
            milestone_id: parsedInfo.milestones[0].id,
          });
          void stakeTx.result; // throws when the simulation failed
          setSelectedVaultHasMoneyMajority(true);
        } catch (stakeErr) {
          setSelectedVaultHasMoneyMajority(isMissingFunction(stakeErr) ? false : null);
        }
      }
    } catch (err: any) {
      console.error("Failed to fetch vault info:", err);
      setVaultInfoError(err.message || String(err));
    } finally {
      setIsLoadingVaultInfo(false);
    }
  };

  // approveProject, rejectProject and getPendingProposals are gone with the
  // old model: a project exists when its vault is deployed, and withdrawals
  // are decided by contributors inside each vault rather than proposed here.

  useEffect(() => {
    setProjects(contextProjects);
  }, [contextProjects]);

  // Withdrawal proposals no longer exist. Contributors vote inside the vault.

  const allRecentProjects = useMemo(
    () =>
      projects
        .filter((p) => p.status !== "pending")
        .sort(
          (a, b) =>
            (new Date(b.createdAt!) as any) - (new Date(a.createdAt!) as any),
        ),
    [projects],
  );

  const recentProjects = allRecentProjects.slice(0, visibleRecentCount);

  // Every hidden or locked project, whatever its status — the recent table
  // leaves pending ones out and pages the rest, and a restriction is exactly the
  // kind of thing that should not be lost in either.
  const restrictedProjects = useMemo(
    () =>
      projects
        .filter((p) => p.restriction?.hidden || p.restriction?.locked)
        .sort((a, b) => {
          const at = a.restriction?.lockedAt ?? a.restriction?.hiddenAt ?? "";
          const bt = b.restriction?.lockedAt ?? b.restriction?.hiddenAt ?? "";
          return bt.localeCompare(at);
        }),
    [projects],
  );

  // Aggregated "Action Required" feed items
  const actionRequiredItems = useMemo(() => {
    const items: {
      id: string;
      type: "project" | "kyc" | "milestone";
      title: string;
      description: string;
      badgeText: string;
      badgeVariant: "default" | "secondary" | "destructive" | "outline";
      actionLabel: string;
      onAction: () => void;
      urgency: "high" | "medium" | "low";
    }[] = [];

    // Projects pending review
    projects
      .filter((p) => p.status === "pending")
      .forEach((p) => {
        items.push({
          id: `project-review-${p.id}`,
          type: "project",
          title: `Review Project: "${p.title}"`,
          description: `Goal: ${formatCurrency(p.fundingGoal, p.currencyType ?? "XLM")} • By ${(p as any).creatorName || p.creator}`,
          badgeText: "Review Pending",
          badgeVariant: "secondary",
          actionLabel: "Review",
          onAction: () => openProjectDetails(p),
          urgency: "medium",
        });
      });

    // Pending KYC requests, for the roles that can act on them
    if (canSee("identity")) {
      kycRequests
        .filter((r) => r.status === "pending")
        .forEach((r) => {
          items.push({
            id: `kyc-verify-${r.address}`,
            type: "kyc",
            title: `KYC: ${r.fullName}`,
            description: `Email: ${r.email} • Doc: ${r.documentType}`,
            badgeText: "KYC Pending",
            badgeVariant: "outline",
            actionLabel: "Verify",
            onAction: () => showView("identity"),
            urgency: "medium",
          });
        });
    }

    // Milestone proofs submitted
    projects.forEach((p) => {
      if (p.milestones) {
        p.milestones.forEach((m) => {
          if (m.proof && m.proof.trim() !== "" && !m.released) {
            items.push({
              id: `milestone-proof-${p.id}-${m.id}`,
              type: "milestone",
              title: `Milestone Proof: "${p.title}"`,
              description: `Milestone #${m.id}: "${m.title || "Untitled"}" proof submitted.`,
              badgeText: "Proof Submitted",
              badgeVariant: "default",
              actionLabel: "Verify",
              // The proof sits beside its stage's vote, on the Stages tab.
              onAction: () => openProjectDetails(p, false, { tab: "stages" }),
              urgency: "high",
            });
          }
        });
      }
    });

    // Sort items so high urgency is first
    return items.sort((a, b) => {
      const urgencyScore = { high: 3, medium: 2, low: 1 };
      return urgencyScore[b.urgency] - urgencyScore[a.urgency];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- canSee/showView follow myRole
  }, [projects, kycRequests, openProjectDetails, myRole]);

  return (
    <>
      <div className="space-y-8">
        <AdminWalletBar isChainAdmin={isChainAdmin} isMainAdmin={isMainAdmin} />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl md:text-4xl font-bold tracking-tight font-headline text-accent">
              Admin Dashboard
            </h1>
            <p className="text-muted-foreground text-lg">
              Welcome back, {user?.name.split(" ")[0]}. Here's what's happening.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/* "Tools" opened exactly one panel: the fee destination and a
                contact email, sharing a Save button. Redirecting every future
                listing fee and correcting a typo in an email are not the same
                kind of act. The destination now sits beside the vault balance it
                redirects, behind a confirmation; the email is in Settings, which
                is where contact details belong. */}
            <div className="flex items-center gap-1 border bg-card rounded-xl p-1 shadow-sm">
              {canSee("projects") && (
                <button
                  type="button"
                  onClick={() => setAdminView("projects")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "projects"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <LayoutGrid className="h-4 w-4" />
                  Projects
                </button>
              )}
              {canSee("identity") && (
                <button
                  type="button"
                  onClick={() => setAdminView("identity")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "identity"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <UserCheck className="h-4 w-4" />
                  Identity Verification
                </button>
              )}
              {canSee("admins") && (
                <button
                  type="button"
                  onClick={() => setAdminView("admins")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "admins"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Users className="h-4 w-4" />
                  Admins
                </button>
              )}
              {canSee("vault") && (
                <button
                  type="button"
                  onClick={() => setAdminView("vault")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "vault"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Vault className="h-4 w-4" />
                  Vault
                </button>
              )}
              {canSee("governance") && (
                <button
                  type="button"
                  onClick={() => setAdminView("governance")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "governance"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Landmark className="h-4 w-4" />
                  Governance
                </button>
              )}
              {canSee("settings") && (
                <button
                  type="button"
                  onClick={() => setAdminView("settings")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "settings"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Cog className="h-4 w-4" />
                  Settings
                </button>
              )}
              {canSee("users") && (
                <button
                  type="button"
                  onClick={() => setAdminView("users")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "users"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <UserX className="h-4 w-4" />
                  Users
                </button>
              )}
              {canSee("health") && (
                <button
                  type="button"
                  onClick={() => setAdminView("health")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "health"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Activity className="h-4 w-4" />
                  Health
                </button>
              )}
              {canSee("funnel") && (
                <button
                  type="button"
                  onClick={() => setAdminView("funnel")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "funnel"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Filter className="h-4 w-4" />
                  Funnel
                </button>
              )}
              {canSee("categories") && (
                <button
                  type="button"
                  onClick={() => setAdminView("categories")}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-all",
                    adminView === "categories"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Tags className="h-4 w-4" />
                  Categories
                </button>
              )}
            </div>
          </div>
        </div>


        <AnimatePresence mode="wait">
          {canSee("projects") && adminView === "projects" && (
            <motion.div
              key="projects-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
              className="space-y-8"
            >
              {/* Three of the four cards that used to sit here measured
                  mechanisms this platform no longer has, and each was stuck on a
                  value that could never change:

                    Pending Withdrawals — admin-approved withdrawals were replaced
                      by contributor milestone voting. Nothing fed it, so it
                      rendered a loading skeleton forever.
                    Awaiting Signatures — multisig proposals are gone for the same
                      reason. Permanently zero.
                    System Threshold — read multisigThreshold, which is hardcoded
                      to 0. "0 of 3" reads as "no approvals needed", which is the
                      opposite of true.

                  A dashboard is a claim about the state of the system. Three
                  false claims beside one true one makes the true one hard to
                  trust, so they are gone rather than fixed — there is nothing
                  behind them to fix. */}
              {/* Each card opens a tab, so a role sees only the cards for tabs
                  it can open. */}
              {(canSee("identity") || canSee("vault")) && (
                <div className="grid gap-4 md:grid-cols-2">
                  {canSee("identity") && (
                    <InteractiveStatCard
                      title="Pending KYC"
                      value={kycData !== undefined ? kycData.count : null}
                      icon={<UserCheck className="h-5 w-5 text-accent" />}
                      onClick={() => showView("identity")}
                      glowColor="hover:shadow-accent/5 hover:border-accent/20"
                    />
                  )}
                  {canSee("vault") && (
                    <InteractiveStatCard
                      title="Platform Vault"
                      value={platformInfo?.feeWalletAddress ? "View" : null}
                      icon={<Vault className="h-5 w-5 text-emerald-500" />}
                      onClick={() => showView("vault")}
                      glowColor="hover:shadow-emerald-500/5 hover:border-emerald-500/20"
                    />
                  )}
                </div>
              )}

              {/* Action Feed & Status Grid */}
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
                {/* Action Required Feed (col-span-4) */}
                <Card className="lg:col-span-4 border-neutral-800 bg-card/80 backdrop-blur-sm">
                  <CardHeader>
                    <CardTitle className="text-lg font-bold flex items-center gap-2">
                      <Shield className="h-5 w-5 text-accent animate-pulse" />
                      Action Required
                    </CardTitle>
                    <CardDescription>
                      Pending operations requiring immediate administrator attention.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="max-h-[400px] overflow-y-auto pr-2 space-y-3">
                    {isLoadingProjects || isLoadingKyc ? (
                      <div className="space-y-3">
                        <div className="h-16 w-full bg-neutral-800 animate-pulse rounded-xl" />
                        <div className="h-16 w-full bg-neutral-800 animate-pulse rounded-xl" />
                        <div className="h-16 w-full bg-neutral-800 animate-pulse rounded-xl" />
                      </div>
                    ) : actionRequiredItems.length > 0 ? (
                      actionRequiredItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between p-3.5 rounded-xl border border-neutral-800/80 bg-neutral-950/20 hover:bg-neutral-900/40 transition-colors gap-4"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge
                                variant={item.badgeVariant}
                                className={cn(
                                  "text-[10px] px-1.5 py-0.5 font-bold uppercase tracking-wider",
                                  item.urgency === "high" && "bg-rose-500/10 text-rose-500 hover:bg-rose-500/15 border-rose-500/20",
                                  item.urgency === "medium" && "bg-amber-500/10 text-amber-500 hover:bg-amber-500/15 border-amber-500/20"
                                )}
                              >
                                {item.badgeText}
                              </Badge>
                            </div>
                            <h4 className="text-sm font-bold text-foreground truncate">
                              {item.title}
                            </h4>
                            <p className="text-xs text-muted-foreground truncate">
                              {item.description}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            onClick={item.onAction}
                            className="bg-accent hover:bg-accent/90 text-white shrink-0 font-semibold"
                          >
                            {item.actionLabel}
                          </Button>
                        </div>
                      ))
                    ) : (
                      <div className="flex flex-col items-center justify-center py-12 gap-3 text-center border border-dashed border-neutral-800 rounded-xl bg-neutral-950/5">
                        <div className="h-12 w-12 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                          <CheckCircle className="h-6 w-6" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-foreground">All actions resolved</p>
                          <p className="text-xs text-muted-foreground mt-1 max-w-[240px]">
                            No pending KYC verifications, project reviews, or milestone proof validations.
                          </p>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Projects by Status Distribution Chart (col-span-3) */}
                <Card className="lg:col-span-3 border-neutral-800 bg-card/80 backdrop-blur-sm">
                  <CardHeader>
                    <CardTitle>Projects by Status</CardTitle>
                    <CardDescription>
                      Distribution of all registered campaigns.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="pb-4 flex items-center justify-center">
                    <ProjectsByStatusChart projects={projects} />
                  </CardContent>
                </Card>
              </div>

              {canRestrict && (
                <Card className="border-neutral-800 bg-card/80 backdrop-blur-sm">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <EyeOff className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                      Hidden &amp; Locked
                    </CardTitle>
                    <CardDescription>
                      Platform-level controls. Hiding takes a listing off the
                      public site; locking pauses new stakes and the builder&apos;s
                      milestone actions. Neither touches the vault — refunds and
                      stakeholder votes always stay open. Apply them from a
                      project&apos;s menu below or from its detail view.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {restrictedProjects.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        No project is hidden or locked.
                      </p>
                    ) : (
                      <ul className="divide-y rounded-lg border border-neutral-800">
                        {restrictedProjects.map((project) => (
                          <li
                            key={project.id}
                            className="flex flex-wrap items-start justify-between gap-3 px-3 py-3"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openProjectDetails(project)}
                                  className="truncate text-left text-sm font-semibold hover:underline max-w-[260px]"
                                >
                                  {project.title}
                                </button>
                                <RestrictionBadges restriction={project.restriction} />
                              </div>
                              {project.restriction?.locked && project.restriction.lockedReason && (
                                <p className="break-words text-xs text-muted-foreground">
                                  Locked{" "}
                                  {project.restriction.lockedAt
                                    ? new Date(project.restriction.lockedAt).toLocaleDateString()
                                    : ""}
                                  {" — "}
                                  {project.restriction.lockedReason}
                                </p>
                              )}
                              {project.restriction?.hidden && project.restriction.hiddenReason && (
                                <p className="break-words text-xs text-muted-foreground">
                                  Hidden{" "}
                                  {project.restriction.hiddenAt
                                    ? new Date(project.restriction.hiddenAt).toLocaleDateString()
                                    : ""}
                                  {" — "}
                                  {project.restriction.hiddenReason}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 gap-2">
                              {project.restriction?.hidden && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setRestrictionTarget({ project, change: "unhide" })}
                                >
                                  <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                  Unhide
                                </Button>
                              )}
                              {project.restriction?.locked && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setRestrictionTarget({ project, change: "unlock" })}
                                >
                                  <LockOpen className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                  Unlock
                                </Button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              )}

              {/* Enhanced Recent Projects Grid */}
              <Card className="border-neutral-800 bg-card/80 backdrop-blur-sm">
                <CardHeader>
                  <CardTitle>Recent Projects</CardTitle>
                  <CardDescription>
                    Explore all projects created on-chain.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Project</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Milestone Progress</TableHead>
                        <TableHead>Goal</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {recentProjects.length > 0 ? (
                        recentProjects.map((project) => (
                          <TableRow
                            key={project.id}
                            onClick={() => openProjectDetails(project)}
                            className="cursor-pointer"
                          >
                            <TableCell className="font-bold">
                              <div className="flex items-center gap-2">
                                <span className="truncate max-w-[200px]">{project.title}</span>
                                {(() => {
                                  if (project.status === "completed" || project.status === "expired" || project.status === "failed") return null;
                                  const timeDiff = project.fundingDeadline ? project.fundingDeadline - Date.now() : 0;
                                  const isUrgent = timeDiff > 0 && timeDiff <= 48 * 60 * 60 * 1000;
                                  if (!isUrgent) return null;

                                  const hoursLeft = Math.ceil(timeDiff / (3600 * 1000));
                                  return (
                                    <Badge variant="destructive" className="bg-rose-500/10 text-rose-500 border-rose-500/20 text-[9px] font-bold uppercase flex items-center gap-1 animate-pulse shrink-0">
                                      <Clock className="h-2.5 w-2.5" />
                                      {hoursLeft}h Left
                                    </Badge>
                                  );
                                })()}
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge
                                  variant={
                                    project.status === "approved" ||
                                      project.status === "completed" ||
                                      project.status === "funded"
                                      ? "default"
                                      : project.status === "pending"
                                        ? "secondary"
                                        : "destructive"
                                  }
                                >
                                  {project.status}
                                </Badge>
                                <RestrictionBadges restriction={project.restriction} />
                              </div>
                            </TableCell>
                            <TableCell>
                              {(() => {
                                const milestones = project.milestones || [];
                                const total = milestones.length;
                                if (total === 0) return <span className="text-muted-foreground text-xs">—</span>;

                                const released = milestones.filter(m => m.released).length;
                                const percent = Math.round((released / total) * 100);

                                return (
                                  <div className="space-y-1.5 max-w-[120px]">
                                    <div className="flex items-center justify-between text-[10px] text-muted-foreground font-semibold">
                                      <span>{released} of {total}</span>
                                      <span>{percent}%</span>
                                    </div>
                                    <Progress value={percent} className="h-1 bg-neutral-800" />
                                  </div>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              {formatCurrency(
                                project.fundingGoal,
                                project.currencyType ?? "XLM",
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    className="h-8 w-8 p-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <span className="sr-only">Open menu</span>
                                    <MoreHorizontal className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent
                                  align="end"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <DropdownMenuItem
                                    onClick={() => openProjectDetails(project)}
                                  >
                                    View Details
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() => handleViewVaultConfig(project)}
                                  >
                                    View Vault
                                  </DropdownMenuItem>
                                  {canRestrict && project.vaultAddress && (
                                    <>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        onClick={() =>
                                          setRestrictionTarget({
                                            project,
                                            change: project.restriction?.hidden ? "unhide" : "hide",
                                          })
                                        }
                                      >
                                        {project.restriction?.hidden ? (
                                          <Eye className="mr-2 h-4 w-4" aria-hidden="true" />
                                        ) : (
                                          <EyeOff className="mr-2 h-4 w-4" aria-hidden="true" />
                                        )}
                                        {project.restriction?.hidden ? "Unhide" : "Hide"}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onClick={() =>
                                          setRestrictionTarget({
                                            project,
                                            change: project.restriction?.locked ? "unlock" : "lock",
                                          })
                                        }
                                      >
                                        {project.restriction?.locked ? (
                                          <LockOpen className="mr-2 h-4 w-4" aria-hidden="true" />
                                        ) : (
                                          <Lock className="mr-2 h-4 w-4" aria-hidden="true" />
                                        )}
                                        {project.restriction?.locked ? "Unlock" : "Lock"}
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={5} className="h-24 text-center">
                            No recent projects to display.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
                {allRecentProjects.length > visibleRecentCount && (
                  <CardFooter className="justify-center">
                    <Button
                      onClick={() => setVisibleRecentCount((prev) => prev + 5)}
                      variant="secondary"
                    >
                      <Plus className="mr-2 h-4 w-4" />
                      Show More
                    </Button>
                  </CardFooter>
                )}
              </Card>
            </motion.div>
          )}

          {canSee("identity") && adminView === "identity" && (
            <motion.div
              key="identity-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <div className="space-y-8">
                {/* The review queue only. Appointing a KYC attestor now lives
                    with the attestors themselves, under Admins → KYC Attestors,
                    where the platform-managed key is shown and an owner appoints
                    it — so this tab is purely the reviewer's workspace. */}
                <IdentityRegistryPanel />
              </div>
            </motion.div>
          )}

          {canSee("admins") && adminView === "admins" && (
            <motion.div
              key="admins-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <div className="space-y-8">
                <AdminGroups />
                <ConsensusReviewPanel />
              </div>
            </motion.div>
          )}

          {canSee("vault") && adminView === "vault" && (
            <motion.div
              key="vault-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <PlatformVaultPanel />
            </motion.div>
          )}

          {canSee("governance") && adminView === "governance" && (
            <motion.div
              key="governance-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <PlatformGovernanceView />
            </motion.div>
          )}

          {canSee("settings") && adminView === "settings" && (
            <motion.div
              key="settings-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <SettingsView />
            </motion.div>
          )}

          {canSee("users") && adminView === "users" && (
            <motion.div
              key="users-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <UsersView />
            </motion.div>
          )}

          {canSee("health") && adminView === "health" && (
            <motion.div
              key="health-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <HealthView />
            </motion.div>
          )}

          {canSee("funnel") && adminView === "funnel" && (
            <motion.div
              key="funnel-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <FunnelView />
            </motion.div>
          )}

          {canSee("categories") && adminView === "categories" && (
            <motion.div
              key="categories-view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <CategoryManager />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <ProjectRestrictionDialog
        project={restrictionTarget?.project ?? null}
        change={restrictionTarget?.change ?? null}
        onClose={() => setRestrictionTarget(null)}
        onDone={() => refreshProjects()}
      />

      {/* Vault Configuration Dialog */}
      <Dialog
        open={selectedVaultProject !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedVaultProject(null);
            setSelectedVaultInfo(null);
            setVaultInfoError(null);
          }
        }}
      >
        <DialogContent className="max-w-2xl border border-border bg-card/95 text-card-foreground backdrop-blur-xl p-6 rounded-2xl shadow-2xl overflow-hidden">
          <DialogHeader>
            <DialogTitle>Project Vault Configuration</DialogTitle>
            <DialogDescription>
              On-chain release authority and fee configuration for the vault.
            </DialogDescription>
          </DialogHeader>

          {selectedVaultProject && (
            <div className="space-y-4 my-2">
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground font-semibold">Vault Address</span>
                <p className="text-xs font-mono bg-muted/50 p-2 rounded border border-border break-all font-semibold">
                  {selectedVaultProject.vaultAddress || "No vault deployed"}
                </p>
              </div>

              {isLoadingVaultInfo ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2">
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                  <span className="text-xs text-muted-foreground">Fetching on-chain config...</span>
                </div>
              ) : vaultInfoError ? (
                <div className="border border-rose-500/20 bg-rose-500/5 px-4 py-3 rounded-xl text-xs text-rose-500 font-semibold leading-relaxed">
                  {vaultInfoError}
                </div>
              ) : selectedVaultInfo ? (
                "isLegacy" in selectedVaultInfo ? (
                  <div className="border border-amber-500/20 bg-amber-500/5 px-4 py-3 rounded-xl text-xs text-amber-500 flex flex-col gap-1">
                    <strong className="text-foreground font-semibold">Legacy Contract Instance</strong>
                    <span className="text-[11px] leading-relaxed text-muted-foreground">
                      This vault was deployed using an older smart contract version. Its on-chain configurations cannot be parsed.
                    </span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    {/* The vault has no admin key. Tranches move only on a
                        contributor vote held inside the contract. */}
                    <div className="bg-muted/30 p-3.5 rounded-xl border border-muted text-xs flex flex-col gap-1.5">
                      <span className="text-muted-foreground font-semibold uppercase tracking-wider text-[10px]">Release Authority</span>
                      <span className="text-foreground text-[11px] font-semibold">
                        Contributor vote, no admin key
                      </span>
                      <span className="text-muted-foreground text-[11px] leading-relaxed">
                        {selectedVaultHasWalletFloor === true && selectedVaultHasMoneyMajority === true
                          ? "Over 50% of the capped weight from 3+ wallets (or every backer) holding over 50% of the raise, "
                          : selectedVaultHasWalletFloor === true
                          ? "Over 50% of the capped weight from 3+ wallets (or every backer), "
                          : selectedVaultHasWalletFloor === false
                            ? "Over 50% of the raise (pre-floor vault), "
                            : ""}
                        20% cap per wallet,{" "}
                        {Number(selectedVaultInfo.voting_window_secs) / 86_400}-day window
                      </span>
                    </div>

                    <div className="bg-muted/30 p-3.5 rounded-xl border border-muted text-xs flex flex-col gap-1.5">
                      <span className="text-muted-foreground font-semibold uppercase tracking-wider text-[10px]">Builder</span>
                      <span className="text-foreground font-mono text-[11px] font-semibold break-all select-all" title={selectedVaultInfo.creator}>
                        {formatAddress(selectedVaultInfo.creator)}
                      </span>
                    </div>

                    <div className="bg-muted/30 p-3.5 rounded-xl border border-muted text-xs flex flex-col gap-1.5">
                      <span className="text-muted-foreground font-semibold uppercase tracking-wider text-[10px]">Fee Payout Wallet</span>
                      <span className="text-foreground font-mono text-[11px] font-semibold break-all select-all" title={selectedVaultInfo.fee_wallet_address}>
                        {formatAddress(selectedVaultInfo.fee_wallet_address)}
                      </span>
                    </div>

                    <div className="bg-muted/30 p-3.5 rounded-xl border border-muted text-xs flex flex-col gap-1.5">
                      <span className="text-muted-foreground font-semibold uppercase tracking-wider text-[10px]">Platform Fee</span>
                      <span className="text-emerald-500 text-base font-bold">
                        {StellarFormatter.toStellar(Number(selectedVaultInfo.platform_fee)).toLocaleString(undefined, { maximumFractionDigits: 7 })}{" "}
                        {selectedVaultProject.currencyType ?? ""}
                      </span>
                      <span className="text-muted-foreground text-[11px] leading-relaxed">
                        Flat, paid once by the builder at creation. Contributions are never charged.
                      </span>
                    </div>
                  </div>
                )
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
