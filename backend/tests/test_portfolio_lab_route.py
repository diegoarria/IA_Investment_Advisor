"""Nuvos ETF Intelligence — Fase 2B: Portfolio Lab route, auth/wiring
guard. Mirrors test_portfolio_exposure_route.py's static-text approach —
no admin/premium gate, real auth required, router actually wired into the
app."""
from pathlib import Path

ROUTE_FILE = Path(__file__).resolve().parent.parent / "app" / "api" / "routes" / "portfolio_lab.py"
MAIN_FILE = Path(__file__).resolve().parent.parent / "main.py"


class TestPortfolioLabRouteAuth:
    def test_requires_authenticated_user_not_admin(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        assert "user: dict = Depends(get_current_user)" in text
        assert "require_premium_or_admin" not in text
        assert "_require_admin" not in text

    def test_analyze_route_is_post_only_stateless(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        assert '@router.post("/analyze")' in text
        # Never a direct Supabase read/write from this route — it only
        # calls the pure, stateless lab service.
        assert "get_supabase" not in text
        assert ".table(" not in text


class TestPortfolioLabRouterWired:
    def test_router_imported_and_included_in_main(self):
        text = MAIN_FILE.read_text(encoding="utf-8")
        assert "portfolio_lab" in text
        assert 'app.include_router(portfolio_lab.router' in text
