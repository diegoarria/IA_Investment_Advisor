import React, { useEffect, useRef, useState } from "react";
import {
  View, Text, TouchableOpacity, Animated, Dimensions,
  StyleSheet, Pressable, Platform, ScrollView, Image, Linking,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as SecureStore from "expo-secure-store";
import { router, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useAppStore, getAge } from "../lib/profileStore";
import { useSubscriptionStore, hasPremiumAccess } from "../lib/subscriptionStore";
import { useChatStore } from "../lib/chatStore";
import { useTheme } from "../lib/ThemeContext";
import MarketTicker from "./MarketTicker";
import { getUserLevel, useUserLevel, isAtLeast, getLevelLabel, LEVEL_COLOR } from "../lib/userLevel";
import { rcLogOut } from "../lib/revenuecat";
import { useDeleteAccountModal } from "../lib/deleteAccountModal";
import { posthog } from "../config/posthog";
import { resetOnboardingAnalytics } from "../lib/onboardingAnalytics";
import { clearAllCachedDiagnostics } from "../lib/radarDiagnosticCache";

const ARTHUR_PHOTO = require("../../assets/images/mentors/arthur.jpg");

const SIDEBAR_WIDTH = Math.min(Dimensions.get("window").width * 0.78, 300);
const WEB_EXPANDED = 260;
const WEB_COLLAPSED = 62;

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

// ─── Risk segments (same 8 levels as web) ────────────────────────────────────

const RISK_SEGMENTS = [
  { key: "conservative",           color: "#00d47e", pct: 8  },
  { key: "conservative_moderate",  color: "#3ecf8e", pct: 18 },
  { key: "moderate",               color: "#8bd44e", pct: 30 },
  { key: "moderate_growth",        color: "#c5d43c", pct: 42 },
  { key: "growth",                 color: "#f5c842", pct: 55 },
  { key: "aggressive",             color: "#f5973a", pct: 68 },
  { key: "aggressive_speculative", color: "#f5613a", pct: 82 },
  { key: "speculative",            color: "#ff2d3b", pct: 100 },
];

// ─── Profile card ─────────────────────────────────────────────────────────────

function ProfileCard({ colors }: { colors: ReturnType<typeof useTheme>["colors"] }) {
  const { t } = useTranslation();
  const { profile } = useAppStore();
  const subStore = useSubscriptionStore();
  if (!profile) return null;

  const seg = RISK_SEGMENTS.find((s) => s.key === profile.risk_tolerance);
  const level = getUserLevel(profile);
  const levelColor = LEVEL_COLOR[level];
  const isPremium = hasPremiumAccess(subStore);
  const age = getAge(profile.birth_date ?? "");

  // Redesigned 2026-10-18 (Diego: "mejora por mucho el diseño") — subtle
  // gradient card body, ringed/glowing avatar, icon badges instead of flat
  // pills, gradient-filled risk bar. Same data/logic as before.
  return (
    <LinearGradient
      colors={[colors.card, colors.bgRaised]}
      start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={[styles.profileCard, { borderColor: colors.border }]}
    >
      {/* Avatar + name + badges */}
      <View style={styles.profileHeader}>
        <View style={styles.avatarRing}>
          <View style={styles.avatar}>
            {profile.avatarUri ? (
              <Image source={{ uri: profile.avatarUri }} style={styles.avatarImg} />
            ) : (
              <Text style={styles.avatarText}>{(profile.name ?? "U").charAt(0).toUpperCase()}</Text>
            )}
          </View>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.profileName, { color: colors.text }]} numberOfLines={1}>
            {profile.name}{age ? `, ${age}` : ""}
          </Text>
          <View style={styles.profileBadgesRow}>
            <View style={[styles.levelBadge, { borderColor: levelColor + "55", backgroundColor: levelColor + "18" }]}>
              <Text style={[styles.levelBadgeText, { color: levelColor }]}>{getLevelLabel(t, level)}</Text>
            </View>
            {isPremium ? (
              <View style={[styles.subBadge, { borderColor: "rgba(0,212,126,0.4)", backgroundColor: "rgba(0,212,126,0.14)" }]}>
                <Ionicons name="sparkles" size={9} color="#00d47e" style={{ marginRight: 2 }} />
                <Text style={[styles.subBadgeText, { color: "#00d47e" }]}>{t("common.sidebar.premium")}</Text>
              </View>
            ) : (
              <View style={[styles.subBadge, { borderColor: colors.border }]}>
                <Text style={[styles.subBadgeText, { color: colors.textDim }]}>{t("common.sidebar.free")}</Text>
              </View>
            )}
          </View>
        </View>
      </View>

      {/* Risk bar */}
      {seg && (
        <View style={{ marginTop: 12 }}>
          <View style={styles.riskRow}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <Ionicons name="speedometer-outline" size={11} color={colors.textDim} />
              <Text style={[styles.riskLabel, { color: colors.textDim }]}>{t("common.sidebar.riskLabel")}</Text>
            </View>
            <Text style={[styles.riskPct, { color: seg.color }]}>
              {t(`common.sidebar.riskSegments.${profile.risk_tolerance}`, { defaultValue: profile.risk_tolerance })}
            </Text>
          </View>
          <View style={[styles.riskBarTrack, { backgroundColor: colors.border }]}>
            <LinearGradient
              colors={[seg.color + "AA", seg.color]}
              start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
              style={[styles.riskBarFill, { width: `${seg.pct}%` as any }]}
            />
          </View>
        </View>
      )}
    </LinearGradient>
  );
}

// ─── Goal card ────────────────────────────────────────────────────────────────

const GOAL_EMOJI: Record<string, string> = {
  house: "🏠", car: "🚗", passive_income: "💸",
  retirement: "👴", financial_freedom: "🦅", long_term_wealth: "🏛️",
};

function GoalCard({ colors }: { colors: ReturnType<typeof useTheme>["colors"] }) {
  const { t } = useTranslation();
  const { profile } = useAppStore();
  if (!profile?.investment_goal) return null;
  const goal = {
    label: t(`common.goals.${profile.investment_goal}`, { defaultValue: profile.investment_goal }),
    emoji: GOAL_EMOJI[profile.investment_goal] ?? "🎯",
  };
  const amount = profile.investment_goal_amount ? Number(profile.investment_goal_amount) : null;
  // Redesigned 2026-10-18 — icon badge instead of a bare floating emoji,
  // same data as before.
  return (
    <LinearGradient
      colors={["rgba(0,212,126,0.14)", "rgba(0,184,94,0.03)"]}
      start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={[goalStyles.card, { borderColor: "rgba(0,212,126,0.3)" }]}
    >
      <View style={goalStyles.iconBadge}>
        <Text style={goalStyles.emoji}>{goal.emoji}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginBottom: 2 }}>
          <Ionicons name="flag-outline" size={9} color="#00d47e" />
          <Text style={goalStyles.label}>{t("common.sidebar.myGoal")}</Text>
        </View>
        <Text style={[goalStyles.name, { color: "#00d47e" }]} numberOfLines={1}>{goal.label}</Text>
        {amount ? (
          <Text style={[goalStyles.amount, { color: colors.text }]}>
            ${amount.toLocaleString("en-US")} USD
          </Text>
        ) : null}
      </View>
    </LinearGradient>
  );
}

const goalStyles = StyleSheet.create({
  card: {
    marginHorizontal: 12, marginBottom: 8,
    borderRadius: 16, borderWidth: 1, overflow: "hidden",
    paddingHorizontal: 12, paddingVertical: 10,
    flexDirection: "row", alignItems: "center", gap: 10,
  },
  iconBadge: {
    width: 36, height: 36, borderRadius: 12,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(0,212,126,0.14)",
    borderWidth: 1, borderColor: "rgba(0,212,126,0.3)",
  },
  emoji: { fontSize: 17 },
  label: { fontSize: 8, fontFamily: "DMSans_700Bold", letterSpacing: 0.8, textTransform: "uppercase", color: "rgba(0,212,126,0.65)" },
  name:  { fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.1 },
  amount: { fontSize: 11, fontFamily: "DMSans_700Bold", marginTop: 1 },
});

// ─── Fixed nav items ──────────────────────────────────────────────────────────

// Oportunidades sits right after Patrimonio, always, for everyone by
// default — same reasoning as the web AppSidebar. Academy moved after
// Profile in the secondary block. Notificaciones/Soporte are no longer
// top-level nav items — both now live as rows inside the Profile screen
// instead (see app/(tabs)/profile.tsx).
const PATRIMONIO_CHILDREN = [
  { labelKey: "common.nav.patrimonioSub.portfolio", path: "/portfolio" },
  { labelKey: "common.nav.patrimonioSub.watchlist", path: "/watchlist" },
  { labelKey: "common.nav.patrimonioSub.paper",     path: "/paper" },
  { labelKey: "common.nav.patrimonioSub.screener",  path: "/explore" },
  { labelKey: "common.nav.patrimonioSub.earnings",  path: "/earnings" },
];

const MAIN_NAV = [
  { icon: "home-outline",     labelKey: "common.nav.home",        path: "/home",       minLevel: "basico" as const },
  { icon: "sparkles-outline", labelKey: "common.nav.mentor",      path: "/chat",       minLevel: "basico" as const },
  { icon: "wallet-outline",   labelKey: "common.nav.patrimonio",  path: "/patrimonio", minLevel: "basico" as const, children: PATRIMONIO_CHILDREN },
  { icon: "radio-outline", labelKey: "common.nav.undervalued", path: "/subvaluadas", minLevel: "basico" as const },
];

const SECONDARY_NAV = [
  { icon: "person-outline",     labelKey: "common.nav.profile",     path: "/profile", minLevel: "basico" as const },
  { icon: "school-outline",     labelKey: "common.nav.academy",     path: "/academy",  minLevel: "basico" as const },
  { icon: "pie-chart-outline",  labelKey: "common.nav.etfExplorer", path: "/etf",      minLevel: "basico" as const },
  { icon: "bag-outline",        labelKey: "common.nav.products",    path: "/products", minLevel: "basico" as const },
];

function NavItems({
  colors, pathname, onPress, collapsed = false,
}: {
  colors: ReturnType<typeof useTheme>["colors"];
  pathname: string;
  onPress: (path: string) => void;
  collapsed?: boolean;
}) {
  const { t } = useTranslation();
  const userLevel = useUserLevel();
  const allItems = [...MAIN_NAV, ...SECONDARY_NAV];
  const [patrimonioExpanded, setPatrimonioExpanded] = useState(() =>
    PATRIMONIO_CHILDREN.some((c) => pathname.includes(c.path.replace("/", "")))
  );

  if (collapsed) {
    return (
      <>
        {allItems.map((item) => {
          const isActive = pathname.includes(item.path.replace("/", ""));
          const locked = !isAtLeast(userLevel, item.minLevel);
          return (
            <TouchableOpacity
              key={item.path}
              style={[
                styles.navItemCollapsed,
                isActive && { backgroundColor: "rgba(34,197,94,0.1)" },
                locked && { opacity: 0.4 },
              ]}
              onPress={() => locked ? onPress("/profile") : onPress(item.path)}
            >
              {item.path === "/chat" && !locked ? (
                <Image source={ARTHUR_PHOTO} style={{ width: 20, height: 20, borderRadius: 10 }} />
              ) : (
                <Ionicons name={item.icon as IoniconName} size={20} color={isActive ? "#22c55e" : colors.textSub} />
              )}
            </TouchableOpacity>
          );
        })}
      </>
    );
  }

  const renderItem = (item: typeof MAIN_NAV[number]) => {
    const hasChildren = "children" in item && !!item.children;
    const isActive = hasChildren
      ? item.children!.some((c) => pathname.includes(c.path.replace("/", "")))
      : pathname.includes(item.path.replace("/", ""));
    const locked = !isAtLeast(userLevel, item.minLevel);
    return (
      <React.Fragment key={item.path}>
        <TouchableOpacity
          style={[
            styles.navItem,
            { borderRadius: 12 },
            isActive && !locked && { backgroundColor: "rgba(34,197,94,0.1)" },
            locked && { opacity: 0.45 },
          ]}
          onPress={() => {
            if (locked) { onPress("/profile"); return; }
            if (hasChildren) { setPatrimonioExpanded((v) => !v); return; }
            onPress(item.path);
          }}
        >
          {item.path === "/chat" && !locked ? (
            <Image source={ARTHUR_PHOTO} style={{ width: 20, height: 20, borderRadius: 10 }} />
          ) : (
            <Ionicons
              name={(locked ? "lock-closed-outline" : item.icon) as IoniconName}
              size={20}
              color={isActive && !locked ? "#22c55e" : colors.textSub}
            />
          )}
          <Text style={[styles.navLabel, { color: isActive && !locked ? "#22c55e" : colors.textSub }]}>
            {t(item.labelKey)}
          </Text>
          {locked && (
            <Text style={[styles.lockLevelText, { color: colors.textDim }]}>
              {getLevelLabel(t, item.minLevel)}
            </Text>
          )}
          {hasChildren && !locked && (
            <Ionicons
              name={patrimonioExpanded ? "chevron-down" : "chevron-forward"}
              size={14}
              color={colors.textDim}
            />
          )}
          {isActive && !locked && !hasChildren && <View style={styles.activeDot} />}
        </TouchableOpacity>

        {hasChildren && !locked && patrimonioExpanded && item.children!.map((child) => {
          const childActive = pathname.includes(child.path.replace("/", ""));
          return (
            <TouchableOpacity
              key={child.path}
              style={[styles.navSubItem, childActive && { backgroundColor: "rgba(34,197,94,0.1)" }]}
              onPress={() => onPress(child.path)}
            >
              <Text style={[styles.navSubLabel, { color: childActive ? "#22c55e" : colors.textSub }]}>
                {t(child.labelKey)}
              </Text>
            </TouchableOpacity>
          );
        })}
      </React.Fragment>
    );
  };

  return (
    <>
      {MAIN_NAV.map(renderItem)}
      <View style={{ height: 1, marginHorizontal: 4, marginVertical: 4, backgroundColor: colors.border }} />
      {SECONDARY_NAV.map(renderItem)}
    </>
  );
}

// ─── Recent chats ─────────────────────────────────────────────────────────────

function RecentChats({
  colors, onNavigate,
}: {
  colors: ReturnType<typeof useTheme>["colors"];
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const { sessions, currentId, loadSession, deleteSession, createSession } = useChatStore();
  const [expanded, setExpanded] = useState(true);
  const recent = sessions.slice(0, 12);

  const handleNew = () => {
    createSession();
    router.push("/chat" as any);
    onNavigate();
  };

  const handleLoad = (id: string) => {
    loadSession(id);
    router.push("/chat" as any);
    onNavigate();
  };

  return (
    <View style={styles.recentSection}>
      <View style={styles.recentHeader}>
        <TouchableOpacity style={styles.recentHeaderLeft} onPress={() => setExpanded((v) => !v)}>
          <Ionicons name="time-outline" size={14} color={colors.textMuted} />
          <Text style={[styles.recentTitle, { color: colors.textMuted }]}>{t("common.sidebar.recentChats")}</Text>
          <Ionicons
            name={expanded ? "chevron-down" : "chevron-forward"}
            size={12}
            color={colors.textMuted}
          />
        </TouchableOpacity>
        <TouchableOpacity style={[styles.newChatBadge, { borderColor: colors.border }]} onPress={handleNew}>
          <Ionicons name="add" size={14} color={colors.textSub} />
        </TouchableOpacity>
      </View>

      {expanded && (
        <>
          {recent.length === 0 ? (
            <Text style={[styles.recentEmpty, { color: colors.textDim }]}>{t("common.sidebar.noSavedChats")}</Text>
          ) : (
            recent.map((s) => (
              <TouchableOpacity
                key={s.id}
                style={[
                  styles.recentItem,
                  s.id === currentId && { backgroundColor: "rgba(34,197,94,0.08)", borderRadius: 8 },
                ]}
                onPress={() => handleLoad(s.id)}
              >
                <Ionicons name="chatbubble-outline" size={13} color={colors.textDim} style={{ marginTop: 1 }} />
                <Text
                  style={[styles.recentItemText, { color: s.id === currentId ? "#22c55e" : colors.textSub }]}
                  numberOfLines={1}
                >
                  {s.title}
                </Text>
                <TouchableOpacity
                  onPress={(e) => { e.stopPropagation(); deleteSession(s.id); }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="close" size={13} color={colors.textDim} />
                </TouchableOpacity>
              </TouchableOpacity>
            ))
          )}
        </>
      )}
    </View>
  );
}

// ─── Logout hook ──────────────────────────────────────────────────────────────

function useLogout() {
  const logout = useAppStore((s) => s.logout);
  return async () => {
    // Do NOT clear portfolio or watchlist — data belongs to the user and must
    // survive logout. Server sync on next login will restore the correct state.
    useChatStore.getState().createSession();
    // Stage E parity audit: this logout path (sidebar) never called
    // posthog.reset(), unlike app/(tabs)/profile.tsx's handleLogout — a
    // shared device logging out here and a different person logging in
    // right after would get merged into the previous person's identified
    // PostHog profile. Same fix as that other path.
    posthog.reset();
    resetOnboardingAnalytics();
    // Fase 13 P0 (seguridad multiusuario, 2026-12-14): a shared device
    // logging out here must never leave Nuvos Radar's company-diagnostic
    // cache (locked/tier/AI-narrative state is per-user) readable by
    // whoever logs in next.
    clearAllCachedDiagnostics();
    logout();
    // Awaited before navigating — same race as profile.tsx's handleLogout
    // and DeleteAccountModal (closing audit, same bug, third logout path):
    // app/index.tsx's cold-boot effect reads access_token the instant
    // AuthScreen mounts, with no ordering guarantee against these
    // independent keychain deletes.
    await Promise.all([
      SecureStore.deleteItemAsync("access_token").catch(() => {}),
      SecureStore.deleteItemAsync("refresh_token").catch(() => {}),
      SecureStore.deleteItemAsync("user_id").catch(() => {}),
    ]);
    router.replace("/");
    rcLogOut().catch(() => {});
  };
}

// ─── Web: collapsible sidebar ─────────────────────────────────────────────────

function WebSidebar() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const pathname = usePathname();
  const handleLogout = useLogout();
  const [collapsed, setCollapsed] = useState(false);
  const widthAnim = useRef(new Animated.Value(WEB_EXPANDED)).current;

  const toggleCollapse = () => {
    Animated.timing(widthAnim, {
      toValue: collapsed ? WEB_EXPANDED : WEB_COLLAPSED,
      duration: 220,
      useNativeDriver: false,
    }).start();
    setCollapsed((v) => !v);
  };

  return (
    <Animated.View style={[styles.webPanel, { width: widthAnim, backgroundColor: colors.card, borderRightColor: colors.border }]}>
      {/* Logo row */}
      <View style={[styles.logoRow, { borderBottomColor: colors.border, justifyContent: collapsed ? "center" : "flex-start" }]}>
        {!collapsed && (
          <>
            <Image source={require("../../assets/images/logo_new.png")} style={styles.logoBox} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.appName, { color: colors.text }]}>Nuvos AI</Text>
              <Text style={[styles.appSub, { color: colors.accentLight }]}>{t("common.sidebar.eyebrow")}</Text>
            </View>
          </>
        )}
        <TouchableOpacity
          onPress={toggleCollapse}
          style={[styles.collapseBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}
        >
          <Ionicons
            name={collapsed ? "chevron-forward" : "chevron-back"}
            size={16}
            color={colors.textSub}
          />
        </TouchableOpacity>
      </View>

      {!collapsed && <MarketTicker />}

      <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
        {!collapsed && <ProfileCard colors={colors} />}
        {!collapsed && <GoalCard colors={colors} />}
        <View style={[styles.navSection, collapsed && styles.navSectionCollapsed]}>
          <NavItems
            colors={colors}
            pathname={pathname}
            onPress={(path) => router.push(path as any)}
            collapsed={collapsed}
          />
        </View>
        {!collapsed && <RecentChats colors={colors} onNavigate={() => {}} />}
      </ScrollView>

      {/* Footer */}
      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: 16 }]}>
        {collapsed ? (
          <>
            <TouchableOpacity style={styles.navItemCollapsed} onPress={handleLogout}>
              <Ionicons name="log-out-outline" size={20} color="#ef4444" />
            </TouchableOpacity>
          </>
        ) : (
          <>
            {/* 1:1 coaching CTA */}
            <TouchableOpacity
              style={[styles.coachingBtn, { backgroundColor: "rgba(0,168,94,0.08)", borderColor: "rgba(0,212,126,0.25)" }]}
              onPress={() => router.push({ pathname: "/(tabs)/products", params: { open: "session" } } as any)}
              activeOpacity={0.75}
            >
              <View style={[styles.coachingIcon, { backgroundColor: "rgba(0,212,126,0.15)" }]}>
                <Ionicons name="calendar-outline" size={16} color="#00d47e" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.coachingTitle, { color: colors.text }]}>{t("common.sidebar.coachingTitle")}</Text>
                <Text style={[styles.coachingSub, { color: colors.textMuted }]}>{t("common.sidebar.coachingSub")}</Text>
              </View>
              <Ionicons name="chevron-forward" size={14} color={colors.textDim} />
            </TouchableOpacity>

            <TouchableOpacity style={styles.navItem} onPress={handleLogout}>
              <Ionicons name="log-out-outline" size={20} color="#ef4444" />
              <Text style={[styles.navLabel, { color: "#ef4444" }]}>{t("common.sidebar.logout")}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.navItem} onPress={() => useDeleteAccountModal.getState().open()}>
              <Ionicons name="trash-outline" size={20} color={colors.textDim} />
              <Text style={[styles.navLabel, { color: colors.textDim }]}>{t("common.sidebar.deleteAccount")}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </Animated.View>
  );
}

// ─── Mobile: sliding overlay sidebar ─────────────────────────────────────────

function MobileSidebar() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { sidebarOpen, closeSidebar } = useAppStore();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const handleLogout = useLogout();

  const translateX = useRef(new Animated.Value(-SIDEBAR_WIDTH)).current;
  const overlayOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(translateX, {
        toValue: sidebarOpen ? 0 : -SIDEBAR_WIDTH,
        duration: sidebarOpen ? 250 : 200,
        useNativeDriver: true,
      }),
      Animated.timing(overlayOpacity, {
        toValue: sidebarOpen ? 0.55 : 0,
        duration: sidebarOpen ? 250 : 200,
        useNativeDriver: true,
      }),
    ]).start();
  }, [sidebarOpen]);

  return (
    <>
      <Animated.View
        style={[styles.overlay, { opacity: overlayOpacity }]}
        pointerEvents={sidebarOpen ? "auto" : "none"}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={closeSidebar} />
      </Animated.View>

      <Animated.View
        style={[
          styles.panel,
          {
            width: SIDEBAR_WIDTH,
            backgroundColor: colors.card,
            borderRightColor: colors.border,
            paddingTop: insets.top + (Platform.OS === "android" ? 16 : 8),
            transform: [{ translateX }],
          },
        ]}
      >
        {/* Logo row with close button */}
        <View style={[styles.logoRow, { borderBottomColor: colors.border }]}>
          <Image source={require("../../assets/images/logo_new.png")} style={styles.logoBox} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.appName, { color: colors.text }]}>Nuvos AI</Text>
            <Text style={[styles.appSub, { color: colors.accentLight }]}>{t("common.sidebar.eyebrow")}</Text>
          </View>
          <TouchableOpacity
            onPress={closeSidebar}
            style={[styles.closeBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close" size={18} color={colors.textSub} />
          </TouchableOpacity>
        </View>

        <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
          <ProfileCard colors={colors} />
          <GoalCard colors={colors} />
          <View style={styles.navSection}>
            <NavItems
              colors={colors}
              pathname={pathname}
              onPress={(path) => { closeSidebar(); router.push(path as any); }}
            />
          </View>
          <RecentChats colors={colors} onNavigate={closeSidebar} />
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: insets.bottom + 12 }]}>
          {/* 1:1 coaching CTA */}
          <TouchableOpacity
            style={[styles.coachingBtn, { backgroundColor: "rgba(0,168,94,0.08)", borderColor: "rgba(0,212,126,0.25)" }]}
            onPress={() => { closeSidebar(); router.push({ pathname: "/(tabs)/products", params: { open: "session" } } as any); }}
            activeOpacity={0.75}
          >
            <View style={[styles.coachingIcon, { backgroundColor: "rgba(0,212,126,0.15)" }]}>
              <Ionicons name="calendar-outline" size={16} color="#00d47e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.coachingTitle, { color: colors.text }]}>Sesión 1:1 con experto de nuestro equipo</Text>
              <Text style={[styles.coachingSub, { color: colors.textMuted }]}>Guía personalizada · 45 min</Text>
            </View>
            <Ionicons name="chevron-forward" size={14} color={colors.textDim} />
          </TouchableOpacity>

          <TouchableOpacity style={styles.navItem} onPress={() => { closeSidebar(); handleLogout(); }}>
            <Ionicons name="log-out-outline" size={20} color="#ef4444" />
            <Text style={[styles.navLabel, { color: "#ef4444" }]}>Cerrar sesión</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.navItem} onPress={() => { closeSidebar(); useDeleteAccountModal.getState().open(); }}>
            <Ionicons name="trash-outline" size={20} color={colors.textDim} />
            <Text style={[styles.navLabel, { color: colors.textDim }]}>{t("common.sidebar.deleteAccount")}</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </>
  );
}

// ─── Export ───────────────────────────────────────────────────────────────────

export default function Sidebar() {
  return Platform.OS === "web" ? <WebSidebar /> : <MobileSidebar />;
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Web permanent panel
  webPanel: {
    borderRightWidth: 1,
    paddingTop: 20,
    overflow: "hidden",
  },
  // Mobile overlay
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "black",
    zIndex: 100,
  },
  panel: {
    position: "absolute",
    top: 0, left: 0, bottom: 0,
    borderRightWidth: 1,
    zIndex: 101,
  },
  // Shared
  logoRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 14, paddingBottom: 16,
    borderBottomWidth: 1, marginBottom: 8,
  },
  logoBox: {
    width: 40, height: 40, borderRadius: 10, flexShrink: 0,
  },
  appName: { fontSize: 15, fontFamily: "DMSans_700Bold", lineHeight: 16 },
  appSub: { fontSize: 9.5, fontFamily: "DMSans_700Bold", lineHeight: 11, marginTop: 0 },
  // Collapse / close buttons
  collapseBtn: {
    width: 28, height: 28, borderRadius: 8, borderWidth: 1,
    alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  closeBtn: {
    width: 30, height: 30, borderRadius: 8, borderWidth: 1,
    alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  // Profile card — redesigned 2026-10-18
  profileCard: {
    marginHorizontal: 10, marginBottom: 8,
    borderRadius: 18, borderWidth: 1, padding: 11, overflow: "hidden",
  },
  avatarRing: {
    width: 46, height: 46, borderRadius: 23, flexShrink: 0,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(0,212,126,0.16)",
  },
  profileHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 0 },
  avatar: {
    width: 40, height: 40, borderRadius: 20, flexShrink: 0,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "#00a85e",
  },
  avatarText: { color: "white", fontSize: 16, fontFamily: "DMSans_800ExtraBold" },
  avatarImg: { width: 40, height: 40, borderRadius: 20 },
  profileName: { fontSize: 13, fontFamily: "DMSans_800ExtraBold", marginBottom: 4 },
  profileSub: { fontSize: 10, fontFamily: "DMSans_400Regular" },
  profileBadgesRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" },
  levelBadge: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  levelBadgeText: { fontSize: 8, fontFamily: "DMSans_700Bold", letterSpacing: 0.3 },
  subBadge: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  subBadgeText: { fontSize: 8, fontFamily: "DMSans_700Bold", letterSpacing: 0.2 },
  lockLevelText: { fontSize: 9, fontFamily: "DMSans_400Regular" },
  // Risk bar
  riskRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 5 },
  riskLabel: { fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3 },
  riskPct: { fontSize: 11.5, fontFamily: "DMSans_800ExtraBold" },
  riskBarTrack: { height: 7, borderRadius: 3.5, overflow: "hidden" },
  riskBarFill: { height: "100%", borderRadius: 3.5 },
  // Nav
  navSection: { paddingHorizontal: 10, paddingTop: 4, gap: 1 },
  navSectionCollapsed: { paddingHorizontal: 6, alignItems: "center" },
  navItem: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 9, gap: 10 },
  navItemCollapsed: {
    width: 42, height: 42, borderRadius: 12,
    alignItems: "center", justifyContent: "center",
    marginVertical: 1, alignSelf: "center",
  },
  navLabel: { fontSize: 13, fontFamily: "DMSans_500Medium", flex: 1 },
  navSubItem: { paddingVertical: 8, paddingLeft: 40, paddingRight: 12, borderRadius: 10 },
  navSubLabel: { fontSize: 12, fontFamily: "DMSans_500Medium" },

  activeDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#22c55e" },
  footer: { paddingHorizontal: 12, borderTopWidth: 1 },
  coachingBtn: {
    flexDirection: "row", alignItems: "center", gap: 10,
    marginHorizontal: 4, marginBottom: 4, marginTop: 8,
    paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: 14, borderWidth: 1,
  },
  coachingIcon: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  coachingTitle: { fontSize: 12, fontFamily: "DMSans_700Bold" },
  coachingSub:   { fontSize: 10, fontFamily: "DMSans_400Regular", marginTop: 1 },
  // Recent chats
  recentSection: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  recentHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  recentHeaderLeft: { flexDirection: "row", alignItems: "center", gap: 5, flex: 1 },
  recentTitle: { fontSize: 11, fontFamily: "DMSans_600SemiBold", textTransform: "uppercase", letterSpacing: 0.5, flex: 1 },
  newChatBadge: { width: 22, height: 22, borderRadius: 6, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  recentEmpty: { fontSize: 12, fontFamily: "DMSans_400Regular", paddingVertical: 8, paddingLeft: 4 },
  recentItem: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 9 },
  recentItemText: { fontSize: 13, fontFamily: "DMSans_400Regular", flex: 1 },
  // Reorder mode
  editModeToggle: {
    flexDirection: "row", alignItems: "center", gap: 5,
    paddingHorizontal: 10, paddingVertical: 5, marginBottom: 4,
    borderRadius: 8, borderWidth: 1, alignSelf: "flex-start",
  },
  editModeText: { fontSize: 11, fontFamily: "DMSans_600SemiBold" },
  tabHintText: { fontSize: 10, fontFamily: "DMSans_400Regular", paddingHorizontal: 10, marginBottom: 6, fontStyle: "italic" },
  tabBadge: {
    borderWidth: 1, borderRadius: 4,
    paddingHorizontal: 5, paddingVertical: 1, marginLeft: 2,
  },
  tabBadgeText: { fontSize: 8, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.5 },
  navItemRow: { flexDirection: "row", alignItems: "center" },
  navItemLifted: {
    elevation: 4, shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.12, shadowRadius: 4,
  },
  arrowGroup: { flexDirection: "column", paddingRight: 12, alignItems: "center", gap: 2 },
  // Maturity
  maturitySection: { borderTopWidth: 1, paddingTop: 10, marginTop: 2 },
  maturityRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  maturityLabel: { fontSize: 10, fontFamily: "DMSans_600SemiBold", textTransform: "uppercase", letterSpacing: 0.4 },
  maturityTrend: { fontSize: 10, fontFamily: "DMSans_600SemiBold" },
  maturityBadge: { borderWidth: 1, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 },
  maturityBadgeText: { fontSize: 9, fontFamily: "DMSans_700Bold" },
  maturityScoreRow: { flexDirection: "row", alignItems: "baseline", marginTop: 4 },
  maturityScore: { fontSize: 20, fontFamily: "DMSans_800ExtraBold" },
  maturityScoreMax: { fontSize: 11, marginLeft: 2 },
});
