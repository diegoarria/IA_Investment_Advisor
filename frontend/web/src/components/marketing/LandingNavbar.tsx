"use client";

import { useState } from "react";
import Image from "next/image";
import { useRouter, usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Menu, X } from "lucide-react";

interface Props {
  onLogin: () => void;
  onSignup: () => void;
  language: "en" | "es";
  setLanguage: (l: "en" | "es") => void;
  /** Overrides the logo's default `router.push("/")` — needed when this
   * navbar is reused ON "/" itself (the login/register screen), where a
   * real navigation to the same URL wouldn't remount the page and re-run
   * its guest-first redirect logic the way a fresh visit would. */
  onLogoClick?: () => void;
}

/** Premium minimal marketing navbar — new component, no pre-existing public
 * navbar existed before this redesign (the rest of the app uses the
 * authenticated AppSidebar instead). Producto/Aprende/Recursos are anchors
 * on the landing page itself — clicking one while on another page (e.g.
 * /planes) navigates to "/#id" and LandingPage's own hash-scroll effect
 * finishes the job. Planes is the one real standalone page, so it always
 * gets a normal navigation instead of an anchor. */
export default function LandingNavbar({ onLogin, onSignup, language, setLanguage, onLogoClick }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const goToAnchor = (id: string) => {
    setOpen(false);
    if (pathname === "/") {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      router.push(`/#${id}`);
    }
  };

  const NAV_LINKS = [
    { id: "producto", label: t("landing2.nav.producto") },
    { id: "aprende", label: t("landing2.nav.aprende") },
    { id: "recursos", label: t("landing2.nav.recursos") },
  ];

  return (
    <header className="sticky top-0 z-30 font-ui" style={{ background: "rgba(3,6,14,0.72)", backdropFilter: "blur(16px) saturate(160%)", borderBottom: "1px solid var(--border)" }}>
      <div className="max-w-7xl mx-auto px-5 lg:px-8 h-16 flex items-center justify-between">
        <button onClick={() => (onLogoClick ? onLogoClick() : router.push("/"))} className="flex items-center gap-2.5 shrink-0">
          <Image src="/logo.png" alt="Nuvos" width={30} height={30} className="rounded-lg object-cover" />
          <span className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>nuvos<span style={{ color: "var(--accent-l)" }}>.</span></span>
        </button>

        <nav className="hidden lg:flex items-center gap-1">
          {NAV_LINKS.map((l) => (
            <button key={l.id} onClick={() => goToAnchor(l.id)}
                    className="px-3.5 py-2 rounded-lg text-[13.5px] font-semibold transition-colors hover:opacity-100"
                    style={{ color: "var(--sub)" }}>
              {l.label}
            </button>
          ))}
          <button onClick={() => router.push("/planes")}
                  className="px-3.5 py-2 rounded-lg text-[13.5px] font-semibold transition-colors hover:opacity-100"
                  style={{ color: pathname === "/planes" ? "var(--accent-l)" : "var(--sub)" }}>
            {t("landing2.nav.planes")}
          </button>
        </nav>

        <div className="hidden lg:flex items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-lg border p-0.5 mr-1"
               style={{ borderColor: "var(--border)", background: "var(--raised)" }}>
            <button onClick={() => setLanguage("en")}
                    className="h-7 px-2 rounded-md text-[10.5px] font-bold transition-colors"
                    style={{ background: language === "en" ? "var(--accent)" : "transparent", color: language === "en" ? "#000" : "var(--muted)" }}>EN</button>
            <button onClick={() => setLanguage("es")}
                    className="h-7 px-2 rounded-md text-[10.5px] font-bold transition-colors"
                    style={{ background: language === "es" ? "var(--accent)" : "transparent", color: language === "es" ? "#000" : "var(--muted)" }}>ES</button>
          </div>
          <button onClick={onLogin} className="px-4 py-2 rounded-xl text-[13.5px] font-bold transition-opacity hover:opacity-80"
                  style={{ color: "var(--text)" }}>
            {t("landing2.nav.login")}
          </button>
          <button onClick={onSignup} className="btn-primary !py-2.5 !px-4 text-[13.5px]">
            {t("landing2.nav.signup")}
          </button>
        </div>

        <button onClick={() => setOpen((v) => !v)} className="lg:hidden p-2 -mr-2" style={{ color: "var(--text)" }} aria-label="Menu">
          {open ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {open && (
        <div className="lg:hidden px-5 pb-5 pt-1 space-y-1 animate-fade-in" style={{ borderTop: "1px solid var(--border)" }}>
          {NAV_LINKS.map((l) => (
            <button key={l.id} onClick={() => goToAnchor(l.id)}
                    className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-semibold" style={{ color: "var(--sub)" }}>
              {l.label}
            </button>
          ))}
          <button onClick={() => { setOpen(false); router.push("/planes"); }}
                  className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-semibold" style={{ color: pathname === "/planes" ? "var(--accent-l)" : "var(--sub)" }}>
            {t("landing2.nav.planes")}
          </button>
          <div className="flex items-center gap-2 pt-2">
            <button onClick={() => setLanguage(language === "en" ? "es" : "en")}
                    className="px-3 py-2 rounded-lg text-xs font-bold" style={{ background: "var(--raised)", color: "var(--sub)", border: "1px solid var(--border)" }}>
              {language === "en" ? "EN 🇺🇸" : "ES 🇪🇸"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-2">
            <button onClick={() => { setOpen(false); onLogin(); }}
                    className="py-2.5 rounded-xl text-sm font-bold" style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}>
              {t("landing2.nav.login")}
            </button>
            <button onClick={() => { setOpen(false); onSignup(); }} className="btn-primary !py-2.5 text-sm">
              {t("landing2.nav.signup")}
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
