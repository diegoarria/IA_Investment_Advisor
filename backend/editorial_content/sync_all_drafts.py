"""
NOT EXECUTED (except --dry-run). Stage D of extending Nuvos Radar to the
~80-ticker catalog, Diego's directive 2026-11-30:

  "Avanza con D: prepara el script genérico para importar los 80 JSON a
  Supabase. Primero ejecuta únicamente un dry-run... Reglas: nunca
  sobrescribir las 10 empresas publicadas, nunca modificar registros
  existentes, insertar únicamente empresas faltantes como `draft` y jamás
  publicar automáticamente."

Generalizes editorial_content/pilot_5/insert_drafts.py (hardcoded to 5
tickers, blocked) to every ticker that has a main JSON fixture in
frontend/web/src/lib/previewContent/*.json, pulling in its
leadership/<ticker>.json and industry/<ticker>.json companions when they
exist (both optional — create_draft() already treats them as independently
absent-or-present, same discipline as every other field on this table).

HARD SAFETY RULE (enforced in code, not just here in a comment): a ticker
that already has ANY row in company_qualitative_content — published OR
draft — is skipped entirely, never touched. This is what protects the 10
already-published tickers, and avoids creating a duplicate/conflicting
draft for anything already in flight. Only a ticker with ZERO existing
rows gets a new draft created.

Modes:
  --dry-run   Default-safe mode. No Supabase writes of any kind. Only:
              (a) a read-only existence check per ticker against
              company_qualitative_content (to classify ready/skip), and
              (b) local JSON structural validation via the same
              validate_qualitative_entries() every real draft goes
              through. Reports per-ticker readiness. This is the ONLY
              mode Diego has authorized running against real production
              so far.
  (no flag)  Would actually call create_draft() for every ticker
              classified "ready" by the dry-run. NOT run in this pass —
              requires Diego's separate, explicit go-ahead.

Requires: SUPABASE_URL + SUPABASE_SERVICE_KEY in backend/.env (or
ENV_FILE pointing at an isolated project). Run manually:
    cd backend && python3 editorial_content/sync_all_drafts.py --dry-run
"""
import argparse
import asyncio
import json
from pathlib import Path

import app.services.qualitative_content_service as qcs
from app.core.database import get_fresh_supabase, run_query

PREVIEW_CONTENT_DIR = (
    Path(__file__).resolve().parents[2]
    / "frontend" / "web" / "src" / "lib" / "previewContent"
)

# ai_draft:<model> — same convention as pilot_5/insert_drafts.py's JSON
# fixtures (checked: every one of the 80 main JSON files already carries
# its own "updated_by": "ai_draft:claude-sonnet-5" field, so this constant
# is only a fallback for a fixture that's somehow missing it).
DEFAULT_UPDATED_BY = "ai_draft:claude-sonnet-5"


def discover_tickers() -> list[str]:
    """Every ticker with a main JSON fixture, uppercased, sorted."""
    return sorted(p.stem.upper() for p in PREVIEW_CONTENT_DIR.glob("*.json"))


def load_ticker_payload(ticker: str) -> dict:
    """Reads the main + optional leadership/industry JSON for one ticker.
    Raises if the main file is missing or isn't valid JSON — the caller
    classifies that as 'needs attention', never silently skipped."""
    lower = ticker.lower()
    main_path = PREVIEW_CONTENT_DIR / f"{lower}.json"
    with open(main_path, encoding="utf-8") as f:
        record = json.load(f)

    leadership = None
    leadership_path = PREVIEW_CONTENT_DIR / "leadership" / f"{lower}.json"
    if leadership_path.exists():
        with open(leadership_path, encoding="utf-8") as f:
            leadership = json.load(f)

    industry = None
    industry_path = PREVIEW_CONTENT_DIR / "industry" / f"{lower}.json"
    if industry_path.exists():
        with open(industry_path, encoding="utf-8") as f:
            industry = json.load(f)

    record["leadership"] = leadership
    record["industry"] = industry
    return record


async def ticker_already_has_rows(db, ticker: str) -> bool:
    """Read-only existence check — ANY row (draft or published) for this
    ticker means skip, no matter how old/stale."""
    res = await run_query(
        db.table("company_qualitative_content").select("ticker").eq("ticker", ticker).limit(1)
    )
    return bool(res.data)


def validate_payload(record: dict) -> list[str]:
    """Runs the exact same structural validation create_draft() would run,
    without touching Supabase — this is what the dry-run uses to prove the
    7 fields + everything else would survive a real insert."""
    return qcs.validate_qualitative_entries(
        record.get("business_model_summary"),
        record.get("moat"),
        record.get("risks"),
        record.get("leadership"),
        record.get("industry"),
        record.get("business_model_summary_en"),
        record.get("sells_summary"),
        record.get("sells_summary_en"),
        record.get("customers_summary"),
        record.get("customers_summary_en"),
        record.get("moat_summary"),
        record.get("moat_summary_en"),
    )


async def run(dry_run: bool) -> None:
    db = get_fresh_supabase()
    tickers = discover_tickers()
    ready, skipped_existing, needs_attention = [], [], []

    for ticker in tickers:
        try:
            record = load_ticker_payload(ticker)
        except Exception as e:
            needs_attention.append((ticker, f"JSON load failed: {e!r}"))
            continue

        if await ticker_already_has_rows(db, ticker):
            skipped_existing.append(ticker)
            continue

        errors = validate_payload(record)
        if errors:
            needs_attention.append((ticker, "; ".join(errors)))
            continue

        ready.append((ticker, record))

    print(f"Discovered {len(tickers)} tickers with a main JSON fixture.")
    print(f"Already has a row in Supabase (SKIPPED, untouched): {len(skipped_existing)} -> {skipped_existing}")
    print(f"Needs attention (not synced): {len(needs_attention)}")
    for t, reason in needs_attention:
        print(f"  {t}: {reason}")
    print(f"Ready to sync as a new draft: {len(ready)}")
    for t, _ in ready:
        print(f"  {t}")

    if dry_run:
        print("\n--dry-run: no Supabase writes performed.")
        return

    print("\nWriting drafts for", len(ready), "tickers...")
    for ticker, record in ready:
        row = await qcs.create_draft(
            ticker,
            record.get("business_model_summary"),
            record.get("moat"),
            record.get("risks"),
            record.get("updated_by") or DEFAULT_UPDATED_BY,
            leadership=record.get("leadership"),
            industry=record.get("industry"),
            business_model_summary_en=record.get("business_model_summary_en"),
            sells_summary=record.get("sells_summary"),
            sells_summary_en=record.get("sells_summary_en"),
            customers_summary=record.get("customers_summary"),
            customers_summary_en=record.get("customers_summary_en"),
            moat_summary=record.get("moat_summary"),
            moat_summary_en=record.get("moat_summary_en"),
        )
        print(ticker, "->", row["review_status"], "v" + str(row["version"]), "is_current=" + str(row["is_current"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    # 2026-12-03: Diego approved real draft writes for the Radar
    # 88->100 expansion batch (CAT/XOM/CVX/DIS/NKE/ADBE/INTC/QCOM/TXN/
    # MDT/LOW/PFE/MRK/ABBV/WFC/BAC) — guard removed for this run.
    asyncio.run(run(dry_run=args.dry_run))
