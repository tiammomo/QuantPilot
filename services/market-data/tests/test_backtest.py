from __future__ import annotations

from decimal import Decimal

import pytest

from quantpilot_market_data.backtest import (
    _annualized_return_pct,
    _decimal_param,
    _int_param,
    _rsi,
    build_ma_crossover_backtest,
    build_strategy_backtest,
)
from quantpilot_market_data.contracts.quotes import KlineBar, KlineResponse


def sample_kline() -> KlineResponse:
    bars: list[KlineBar] = []
    close = Decimal("20")
    for day in range(1, 180):
        if day % 37 == 0:
            close *= Decimal("0.92")
        elif day % 19 == 0:
            close *= Decimal("1.06")
        else:
            close *= Decimal("1.003")
        open_price = close * (Decimal("0.99") if day % 11 == 0 else Decimal("1.001"))
        high = max(open_price, close) * Decimal("1.015")
        low = min(open_price, close) * Decimal("0.985")
        bars.append(
            KlineBar(
                date=f"2025-{((day - 1) // 28) + 1:02d}-{((day - 1) % 28) + 1:02d}",
                open=open_price,
                high=high,
                low=low,
                close=close,
                volume=1_000_000 + day * 4_000 + (600_000 if day % 19 == 0 else 0),
                amount=close * Decimal("1000000"),
            )
        )
    return KlineResponse(
        symbol="002156",
        name="通富微电",
        secid="0.002156",
        asset_type="stock",
        market="SZ",
        source="fixture",
        period="daily",
        adjustment="qfq",
        bars=bars,
        fetched_at="2026-05-29T00:00:00Z",
    )


@pytest.mark.parametrize(
    ("strategy_id", "parameters"),
    [
        ("ma_crossover", {"fast_window": 10, "slow_window": 30}),
        ("donchian_breakout", {"breakout_window": 20, "exit_window": 10}),
        ("turtle_trend", {"breakout_window": 40, "exit_window": 20}),
        ("volume_price_breakout", {"breakout_window": 15, "exit_window": 8, "volume_ratio": 1.1}),
        ("atr_trailing_breakout", {"breakout_window": 20, "atr_window": 14, "atr_multiplier": 2}),
        ("rsi_reversion", {"rsi_window": 14, "entry_rsi": 40, "exit_rsi": 55}),
        ("bollinger_reversion", {"lookback_window": 20, "entry_z": 1.5, "exit_z": 0}),
        ("momentum_trend", {"momentum_window": 40, "trend_window": 80, "min_momentum_pct": 3}),
        ("low_volatility_trend", {"trend_window": 50, "vol_window": 20, "max_volatility_pct": 45}),
        ("ma_pullback_reclaim", {"pullback_window": 20, "trend_window": 60, "stop_loss_pct": 8}),
        ("gap_reversal", {"gap_down_pct": 1, "max_holding_days": 5, "stop_loss_pct": 6}),
    ],
)
def test_supported_strategy_backtests_return_summary(
    strategy_id: str,
    parameters: dict[str, int | float],
) -> None:
    result = build_strategy_backtest(
        sample_kline(),
        strategy_id=strategy_id,
        parameters=parameters,
        fee_bps=5,
    )

    assert result.strategy_id == strategy_id
    assert result.summary.sample_count == len(result.equity_curve)
    assert result.summary.initial_cash == Decimal("1.000000")
    assert result.summary.final_equity > 0
    assert result.parameters


def test_unknown_strategy_is_rejected() -> None:
    with pytest.raises(ValueError, match="暂不支持"):
        build_strategy_backtest(sample_kline(), strategy_id="unknown_strategy")


@pytest.mark.parametrize("initial_cash", [Decimal("1"), Decimal("100000")])
def test_skill_validator_accepts_current_backend_response(initial_cash: Decimal) -> None:
    """Keep the bundled skill aligned with real API fields, units and closed trades."""
    import json
    import subprocess
    import sys
    from pathlib import Path

    from quantpilot_market_data.backtest import build_ma_crossover_backtest

    result = build_ma_crossover_backtest(
        sample_kline(), fast_window=10, slow_window=30, initial_cash=initial_cash, fee_bps=5,
    )
    root = Path(__file__).resolve().parents[3]
    helper = root / ".pi/skills/quant-backtest/scripts/validate_backtest.py"
    checked = subprocess.run(
        [sys.executable, str(helper), "--input", "-"], input=result.model_dump_json(),
        capture_output=True, text=True, timeout=10, check=False,
    )
    assert checked.returncode == 0, checked.stdout + checked.stderr
    assert json.loads(checked.stdout)["ok"] is True


def test_skill_market_validator_accepts_nullable_backend_fields() -> None:
    import json
    import subprocess
    import sys
    from pathlib import Path

    payload = sample_kline().model_dump_json()
    root = Path(__file__).resolve().parents[3]
    helper = root / ".pi/skills/quant-market-data/scripts/validate_market_bars.py"
    checked = subprocess.run(
        [sys.executable, str(helper), "--input", "-"], input=payload,
        capture_output=True, text=True, timeout=10, check=False,
    )
    assert checked.returncode == 0, checked.stdout + checked.stderr
    assert json.loads(checked.stdout)["ok"] is True


def test_annualized_return_pct_guards_overflow_and_non_finite_values() -> None:
    assert _annualized_return_pct(Decimal("1000"), 2) is None
    assert _annualized_return_pct(Decimal("1e200"), 2) is None
    assert _annualized_return_pct(Decimal("NaN"), 10) is None
    assert _annualized_return_pct(Decimal("Infinity"), 10) is None
    assert _annualized_return_pct(Decimal("0"), 10) is None
    assert _annualized_return_pct(Decimal("-1"), 10) is None
    assert _annualized_return_pct(Decimal("1.1"), 1) is None

    normal = _annualized_return_pct(Decimal("1.1"), 253)
    assert normal is not None
    assert abs(normal - Decimal("10")) < Decimal("0.0001")


@pytest.mark.parametrize("bad_value", ["NaN", "nan", "Infinity", "-Infinity", float("nan")])
def test_non_finite_strategy_params_raise_value_error(bad_value: str | float) -> None:
    with pytest.raises(ValueError, match="有限数值"):
        _decimal_param({"entry_rsi": bad_value}, "entry_rsi", 35, minimum=5, maximum=60)

    with pytest.raises(ValueError, match="有限数值"):
        _int_param({"fast_window": bad_value}, "fast_window", 20, minimum=2, maximum=120)

    with pytest.raises(ValueError, match="有限数值"):
        build_strategy_backtest(
            sample_kline(),
            strategy_id="rsi_reversion",
            parameters={"entry_rsi": bad_value},
        )

    with pytest.raises(ValueError, match="有限数值"):
        build_strategy_backtest(
            sample_kline(),
            strategy_id="ma_crossover",
            parameters={"fast_window": bad_value, "slow_window": 30},
        )


def test_flat_price_rsi_returns_neutral_50() -> None:
    flat_closes: list[Decimal | None] = [Decimal("12.34")] * 20
    assert _rsi(flat_closes, 19, 14) == Decimal("50")


def test_transaction_fees_reduce_daily_returns_sharpe_and_trade_return_pct() -> None:
    # Deterministic series that triggers a clean MA(2)/MA(4) entry and exit.
    prices = [
        Decimal("10"),
        Decimal("10"),
        Decimal("10"),
        Decimal("10"),
        Decimal("9"),
        Decimal("9"),
        Decimal("12"),  # golden cross entry
        Decimal("14"),
        Decimal("15"),
        Decimal("13"),
        Decimal("11"),  # death cross exit
        Decimal("10"),
    ]
    kline = KlineResponse(
        symbol="600519",
        name="Fixture",
        secid="1.600519",
        asset_type="stock",
        market="SH",
        source="fixture",
        period="daily",
        adjustment="qfq",
        bars=[
            KlineBar(
                date=f"2025-01-{idx + 1:02d}",
                open=price,
                high=price,
                low=price,
                close=price,
                volume=100_000,
                amount=price * Decimal("100000"),
            )
            for idx, price in enumerate(prices)
        ],
        fetched_at="2026-05-29T00:00:00Z",
    )

    zero_fee = build_ma_crossover_backtest(kline, fast_window=2, slow_window=4, fee_bps=0)
    with_fee = build_ma_crossover_backtest(kline, fast_window=2, slow_window=4, fee_bps=50)

    assert len(zero_fee.trades) >= 1
    assert len(with_fee.trades) == len(zero_fee.trades)
    closed_zero = [trade for trade in zero_fee.trades if trade.status == "closed"]
    closed_fee = [trade for trade in with_fee.trades if trade.status == "closed"]
    assert len(closed_fee) == 1

    trade_zero = closed_zero[0]
    trade_fee = closed_fee[0]
    assert trade_zero.return_pct is not None
    assert trade_fee.return_pct is not None
    assert trade_fee.return_pct < trade_zero.return_pct

    # Exact net round-trip return: (exit / entry) * (1 - fee_rate)^2 - 1
    fee_rate = Decimal("50") / Decimal("10000")
    assert trade_fee.exit_price is not None
    expected_net = (
        (trade_fee.exit_price / trade_fee.entry_price) * ((Decimal("1") - fee_rate) ** 2)
        - Decimal("1")
    ) * Decimal("100")
    assert abs(trade_fee.return_pct - expected_net) < Decimal("0.0002")

    # Entry bar strategy return reflects entry fee (-0.5000%) rather than 0%.
    entry_point = next(
        point for point in with_fee.equity_curve if point.date == trade_fee.entry_date
    )
    assert entry_point.strategy_return_pct == Decimal("-0.5000")

    # Sharpe and final equity are strictly reduced by fees.
    assert with_fee.summary.final_equity < zero_fee.summary.final_equity
    assert with_fee.summary.sharpe is not None
    assert zero_fee.summary.sharpe is not None
    assert with_fee.summary.sharpe < zero_fee.summary.sharpe
    assert with_fee.summary.volatility_annualized_pct != zero_fee.summary.volatility_annualized_pct


def test_holding_days_uses_entry_index_safely_on_duplicate_dates() -> None:
    prices = [
        Decimal("10"),
        Decimal("10"),
        Decimal("10"),
        Decimal("10"),
        Decimal("9"),
        Decimal("9"),
        Decimal("12"),  # entry at index 6
        Decimal("14"),
        Decimal("15"),
        Decimal("13"),
        Decimal("11"),  # exit at index 10 -> holding_days == 4
        Decimal("10"),
    ]
    kline = KlineResponse(
        symbol="600519",
        name="Fixture",
        secid="1.600519",
        asset_type="stock",
        market="SH",
        source="fixture",
        period="daily",
        adjustment="qfq",
        bars=[
            KlineBar(
                date="2025-01-01",
                open=price,
                high=price,
                low=price,
                close=price,
                volume=100_000,
                amount=price * Decimal("100000"),
            )
            for price in prices
        ],
        fetched_at="2026-05-29T00:00:00Z",
    )

    result = build_ma_crossover_backtest(kline, fast_window=2, slow_window=4, fee_bps=5)
    closed = [trade for trade in result.trades if trade.status == "closed"]
    assert len(closed) == 1
    assert closed[0].holding_days == 4
