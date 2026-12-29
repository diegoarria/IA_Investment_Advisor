"""
Nuvos Radar Fase 5 (2026-12-29) — thread-pool isolation for the financial
live-rebuild path (`get_fundamental_analysis` + `build_company_diagnostic`).

Root cause this fixes: `asyncio.wait_for(asyncio.to_thread(fn, ...), timeout=...)`
only stops the AWAITING coroutine — the underlying synchronous call, once
started on a worker thread, keeps running to completion regardless. Before
this pass, that worker thread came from `asyncio.to_thread`'s DEFAULT,
process-wide executor, the SAME shared pool every other `asyncio.to_thread`
call in the app uses (Supabase reads, fh_quote, _resolve_quick_ticker, ...).
A burst of slow/abandoned live-build attempts could starve that shared pool
and delay completely unrelated requests.

These tests exercise the REAL `_FINANCIAL_LIVE_BUILD_POOL` / `_FINANCIAL_
LIVE_BUILD_ADMISSION` / `_run_in_financial_pool` machinery in screener.py —
no mocking of the pool itself — with real `time.sleep`-based synchronous
work, so the concurrency/saturation/recovery behavior is genuinely verified,
not merely asserted against a mock.

IMPORTANT distinction verified explicitly below: a client-side timeout
(`asyncio.wait_for` giving up on the awaiting coroutine) is NOT the same as
the underlying thread actually stopping — see
test_outer_timeout_does_not_free_the_slot_until_the_thread_actually_finishes.
"""
import asyncio
import threading
import time

import pytest

import app.api.routes.screener as screener


@pytest.fixture(autouse=True)
def _fresh_admission_semaphore_per_test():
    """In production there is exactly one persistent event loop for the
    process's whole lifetime, so the real module-level `asyncio.Semaphore`
    binds once (lazily, on first `.acquire()`) and stays valid forever —
    this is the real, intended production design, not a workaround. Each
    test here instead runs its own short-lived loop via `asyncio.run()`,
    so a semaphore left bound to a PREVIOUS test's (now-closed) loop would
    raise "bound to a different event loop" on the next test. Swapping in
    a brand-new Semaphore before each test (same size, unbound) sidesteps
    that test-harness-only artifact without changing anything about how
    the semaphore behaves within a single test/run."""
    screener._FINANCIAL_LIVE_BUILD_ADMISSION = asyncio.Semaphore(screener._FINANCIAL_POOL_MAX_WORKERS)
    yield
    # Every test must still fully drain whatever it submitted — this
    # guards against leftover in-flight work silently starving whatever
    # this test itself asserted about saturation/recovery.
    deadline = time.monotonic() + 5.0
    while screener._FINANCIAL_LIVE_BUILD_ADMISSION._value < screener._FINANCIAL_POOL_MAX_WORKERS:
        if time.monotonic() > deadline:
            pytest.fail("financial pool semaphore did not fully recover by the end of the test — leaked in-flight work")
        time.sleep(0.05)


def _run(coro):
    return asyncio.run(coro)


def test_pool_and_admission_are_bounded_to_the_documented_size():
    assert screener._FINANCIAL_POOL_MAX_WORKERS == screener._FINANCIAL_LIVE_BUILD_POOL._max_workers
    assert screener._FINANCIAL_LIVE_BUILD_ADMISSION._value == screener._FINANCIAL_POOL_MAX_WORKERS


def test_a_slow_call_never_blocks_a_concurrent_fast_call_for_a_different_ticker():
    """The core isolation guarantee: one slow/stuck financial call must
    never delay an unrelated one — both run through the SAME dedicated
    pool here (deliberately, to prove they don't serialize against each
    other up to the pool's own capacity), confirming real concurrency,
    not accidental serialization."""
    def _slow(_ticker):
        time.sleep(0.6)
        return "slow-done"

    def _fast(_ticker):
        return "fast-done"

    async def _go():
        slow_task = asyncio.create_task(screener._run_in_financial_pool(_slow, "AMZN"))
        await asyncio.sleep(0.05)  # let the slow call actually start first
        started = time.monotonic()
        fast_result = await screener._run_in_financial_pool(_fast, "AAPL")
        fast_elapsed = time.monotonic() - started
        slow_result = await slow_task
        return fast_result, fast_elapsed, slow_result

    fast_result, fast_elapsed, slow_result = _run(_go())
    assert fast_result == "fast-done"
    assert slow_result == "slow-done"
    # The fast call must come back quickly — nowhere near the slow call's
    # 0.6s — proving it got its OWN worker instead of queuing behind it.
    assert fast_elapsed < 0.3


def test_saturation_fails_fast_instead_of_queueing_indefinitely():
    """Fill every worker with a call that blocks past the admission grace
    window — the next request must raise _FinancialPoolSaturated quickly
    (within the grace window), never hang waiting for a slot."""
    n = screener._FINANCIAL_POOL_MAX_WORKERS
    release_gate = threading.Event()

    def _blocked(_ticker):
        release_gate.wait(timeout=5.0)
        return "released"

    async def _go():
        occupiers = [
            asyncio.create_task(screener._run_in_financial_pool(_blocked, f"T{i}"))
            for i in range(n)
        ]
        # Let all N occupy a real worker before testing saturation.
        await asyncio.sleep(0.1)
        started = time.monotonic()
        with pytest.raises(screener._FinancialPoolSaturated):
            await screener._run_in_financial_pool(_blocked, "OVERFLOW")
        elapsed = time.monotonic() - started
        release_gate.set()
        await asyncio.gather(*occupiers)
        return elapsed

    elapsed = _run(_go())
    # Must fail fast — close to the admission grace window, never silently
    # waiting indefinitely for a worker that won't free up in time.
    assert elapsed < screener._FINANCIAL_POOL_ADMISSION_WAIT_S + 0.5


def test_aapl_amzn_msft_each_still_get_a_clear_saturated_signal_under_load():
    """Exempt tickers get no special treatment from this pool — it has no
    concept of ticker identity at all, by design (fair, first-come-
    first-served capacity for every ticker alike). Confirms saturation
    behaves identically regardless of which ticker is asking."""
    n = screener._FINANCIAL_POOL_MAX_WORKERS
    release_gate = threading.Event()

    def _blocked(_ticker):
        release_gate.wait(timeout=5.0)
        return "released"

    async def _go():
        occupiers = [
            asyncio.create_task(screener._run_in_financial_pool(_blocked, f"T{i}"))
            for i in range(n)
        ]
        await asyncio.sleep(0.1)
        results = {}
        for ticker in ("AAPL", "AMZN", "MSFT"):
            try:
                await screener._run_in_financial_pool(_blocked, ticker)
                results[ticker] = "unexpectedly admitted"
            except screener._FinancialPoolSaturated:
                results[ticker] = "saturated"
        release_gate.set()
        await asyncio.gather(*occupiers)
        return results

    results = _run(_go())
    assert results == {"AAPL": "saturated", "AMZN": "saturated", "MSFT": "saturated"}


def test_recovery_after_workers_free_up():
    """Once the occupying calls finish, the pool must accept new work
    again — saturation is a transient, recoverable state, never a
    permanent lockout."""
    n = screener._FINANCIAL_POOL_MAX_WORKERS

    def _quick(_ticker):
        time.sleep(0.1)
        return "ok"

    async def _go():
        await asyncio.gather(*[
            screener._run_in_financial_pool(_quick, f"T{i}") for i in range(n)
        ])
        # Pool should be fully free again — a fresh request must succeed.
        return await screener._run_in_financial_pool(_quick, "RECOVERED")

    result = _run(_go())
    assert result == "ok"


def test_outer_timeout_does_not_free_the_slot_until_the_thread_actually_finishes():
    """The critical distinction the investigation asked for: a client
    (asyncio.wait_for) timing out on the AWAIT is not the same as the
    real thread stopping. This proves the admission slot stays HELD
    (reflecting the thread still actually running) even after the outer
    wait_for has already given up and moved on — i.e. the semaphore
    tracks real thread occupancy, not "someone is still awaiting this."
    """
    thread_finished = threading.Event()

    def _slow(_ticker):
        time.sleep(0.5)
        thread_finished.set()
        return "done"

    async def _go():
        value_before = screener._FINANCIAL_LIVE_BUILD_ADMISSION._value
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(screener._run_in_financial_pool(_slow, "AMZN"), timeout=0.05)
        # The outer wait_for gave up almost immediately (0.05s) — but the
        # real thread (0.5s of work) is still running, so the slot must
        # still be held, not released early.
        value_right_after_timeout = screener._FINANCIAL_LIVE_BUILD_ADMISSION._value
        assert not thread_finished.is_set(), "test is mistimed — the thread finished before the assertion"
        assert value_right_after_timeout == value_before - 1
        # Now wait for the real thread to actually finish and confirm the
        # slot is released only then.
        deadline = time.monotonic() + 2.0
        while screener._FINANCIAL_LIVE_BUILD_ADMISSION._value < value_before:
            if time.monotonic() > deadline:
                pytest.fail("admission slot was never released after the real thread finished")
            await asyncio.sleep(0.02)
        assert thread_finished.is_set()

    _run(_go())


def test_a_raising_call_still_releases_its_slot():
    def _boom(_ticker):
        raise ValueError("simulated provider failure")

    async def _go():
        with pytest.raises(ValueError):
            await screener._run_in_financial_pool(_boom, "AMZN")

    _run(_go())  # fixture's teardown confirms the slot came back


def test_editorial_content_path_never_uses_the_financial_pool():
    """Independence requirement: Resumen/editorial loading must never
    depend on this executor at all — qualitative_content.py has no
    reference to it whatsoever."""
    import inspect
    import app.api.routes.qualitative_content as qc
    src = inspect.getsource(qc)
    assert "_FINANCIAL_LIVE_BUILD_POOL" not in src
    assert "_run_in_financial_pool" not in src


def test_attempt_build_uses_the_dedicated_pool_not_the_shared_default_executor():
    """Static guard against regressing back to a bare `asyncio.to_thread`
    for either live-rebuild call — which would silently reopen the
    shared-pool-starvation hole this whole pass exists to close."""
    import inspect
    src = inspect.getsource(screener._company_diagnostic_result)
    assert "_run_in_financial_pool(get_fundamental_analysis" in src
    assert "_run_in_financial_pool(build_company_diagnostic" in src
    assert "asyncio.to_thread(get_fundamental_analysis" not in src
    assert "asyncio.to_thread(build_company_diagnostic" not in src
