"""Not a test module (no test_ prefix, not collected by pytest) — a tiny
CLI helper invoked as a real, separate OS process by
test_radar_export_download_tokens.py's real-Redis integration tests, to
prove cross-process/multi-worker behavior with genuinely independent
Python interpreters sharing only a real Redis instance (REDIS_URL from
the environment), not a single in-process mock.

Usage:
    python _radar_export_token_worker.py prepare
    python _radar_export_token_worker.py redeem <token>
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

if __name__ == "__main__":
    from app.services.radar_export_download_tokens import (
        RadarExportStorageUnavailable,
        redeem_prepared_export,
        store_prepared_export,
    )

    action = sys.argv[1]
    if action == "prepare":
        try:
            token = store_prepared_export("user-A", "nuvos-radar-AAPL.xlsx", "application/vnd.x", b"cross-process-bytes")
            print("TOKEN", token)
        except RadarExportStorageUnavailable:
            print("UNAVAILABLE")
    elif action == "redeem":
        try:
            payload = redeem_prepared_export(sys.argv[2])
            print("NONE" if payload is None else f"OK {payload['user_id']} {payload['filename']}")
        except RadarExportStorageUnavailable:
            print("UNAVAILABLE")
    else:
        raise SystemExit(f"unknown action: {action}")
