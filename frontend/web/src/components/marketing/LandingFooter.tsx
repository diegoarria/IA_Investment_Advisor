"use client";

import Image from "next/image";
import { useRouter, usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";

interface Props {
  onSignup: () => void;
}

export default function LandingFooter({ onSignup }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const year = new Date().getFullYear();

  const goToAnchor = (id: string) => {
    if (pathname === "/") {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      router.push(`/#${id}`);
    }
  };

  return (
    <footer className="font-ui" style={{ borderTop: "1px solid var(--border)", background: "var(--raised)" }}>
      <div className="max-w-7xl mx-auto px-5 lg:px-8 py-14 grid grid-cols-2 md:grid-cols-5 gap-10">
        <div className="col-span-2">
          <div className="flex items-center gap-2.5 mb-3">
            <Image src="/logo.png" alt="Nuvos" width={28} height={28} className="rounded-lg object-cover" />
            <span className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>nuvos<span style={{ color: "var(--accent-l)" }}>.</span></span>
          </div>
          <p className="text-[13px] leading-relaxed max-w-xs" style={{ color: "var(--muted)" }}>
            {t("landing2.hero.sub")}
          </p>
          <button onClick={onSignup} className="btn-primary !py-2.5 !px-4 text-[13px] mt-5">
            {t("landing2.footer.product")} → {t("landing2.nav.signup")}
          </button>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider mb-3" style={{ color: "var(--dim)" }}>{t("landing2.footer.product")}</p>
          <div className="space-y-2.5">
            <button onClick={() => goToAnchor("producto")} className="block text-[13px] text-left" style={{ color: "var(--sub)" }}>Arthur</button>
            <button onClick={() => goToAnchor("producto")} className="block text-[13px] text-left" style={{ color: "var(--sub)" }}>Nuvos Radar</button>
            <button onClick={() => router.push("/planes")} className="block text-[13px] text-left" style={{ color: "var(--sub)" }}>Nuvos Plus</button>
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider mb-3" style={{ color: "var(--dim)" }}>{t("landing2.footer.learn")}</p>
          <div className="space-y-2.5">
            <button onClick={() => goToAnchor("aprende")} className="block text-[13px] text-left" style={{ color: "var(--sub)" }}>Nuvos Academy</button>
            <button onClick={() => goToAnchor("aprende")} className="block text-[13px] text-left" style={{ color: "var(--sub)" }}>{t("landing2.how.headline")}</button>
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider mb-3" style={{ color: "var(--dim)" }}>{t("landing2.footer.legal")}</p>
          <div className="space-y-2.5">
            <a href="/terms" className="block text-[13px]" style={{ color: "var(--sub)" }}>{t("landing2.footer.terms")}</a>
            <a href="/privacy" className="block text-[13px]" style={{ color: "var(--sub)" }}>{t("landing2.footer.privacy")}</a>
            <a href="/ai-policy" className="block text-[13px]" style={{ color: "var(--sub)" }}>AI Policy</a>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-5 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-2"
           style={{ borderTop: "1px solid var(--border)" }}>
        <p className="text-[12px]" style={{ color: "var(--dim)" }}>&copy; {year} Nuvos. {t("landing2.footer.rights")}</p>
      </div>
    </footer>
  );
}
