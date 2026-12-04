from __future__ import annotations

import math
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from math import sqrt
from typing import Any


def _round(value: Decimal | None, places: int = 4) -> Decimal | None:
    if value is None or not value.is_finite():
        return None
    quant = Decimal("1").scaleb(-places)
    try:
        return value.quantize(quant, rounding=ROUND_HALF_UP)
    except InvalidOperation:
        return None


def _mean(values: list[Decimal]) -> Decimal | None:
    if not values:
        return None
    return sum(values, Decimal("0")) / Decimal(len(values))


def _rolling_mean(closes: list[Decimal | None], end_index: int, window: int) -> Decimal | None:
    if end_index + 1 < window:
        return None
    values = closes[end_index + 1 - window : end_index + 1]
    if any(value is None for value in values):
        return None
    return _mean([value for value in values if value is not None])


def _rolling_high(values: list[Decimal | None], end_index: int, window: int) -> Decimal | None:
    if end_index < 0 or end_index + 1 < window:
        return None
    sample = values[end_index + 1 - window : end_index + 1]
    if any(value is None for value in sample):
        return None
    return max(value for value in sample if value is not None)


def _rolling_low(values: list[Decimal | None], end_index: int, window: int) -> Decimal | None:
    if end_index < 0 or end_index + 1 < window:
        return None
    sample = values[end_index + 1 - window : end_index + 1]
    if any(value is None for value in sample):
        return None
    return min(value for value in sample if value is not None)


def _rolling_std(values: list[Decimal | None], end_index: int, window: int) -> Decimal | None:
    if end_index + 1 < window:
        return None
    sample = values[end_index + 1 - window : end_index + 1]
    if any(value is None for value in sample):
        return None
    clean = [value for value in sample if value is not None]
    mean = _mean(clean)
    if mean is None:
        return None
    variance = sum((value - mean) ** 2 for value in clean) / Decimal(len(clean))
    return Decimal(str(sqrt(float(variance))))


def _rolling_volume_mean(
    values: list[int | None],
    end_index: int,
    window: int,
) -> Decimal | None:
    if end_index + 1 < window:
        return None
    sample = values[end_index + 1 - window : end_index + 1]
    if any(value is None for value in sample):
        return None
    clean = [Decimal(value) for value in sample if value is not None]
    return _mean(clean)


def _rsi(closes: list[Decimal | None], end_index: int, window: int) -> Decimal | None:
    if end_index < window:
        return None
    gains: list[Decimal] = []
    losses: list[Decimal] = []
    for index in range(end_index - window + 1, end_index + 1):
        current = closes[index]
        previous = closes[index - 1]
        if current is None or previous is None:
            return None
        change = current - previous
        if change >= 0:
            gains.append(change)
            losses.append(Decimal("0"))
        else:
            gains.append(Decimal("0"))
            losses.append(abs(change))
    average_gain = _mean(gains)
    average_loss = _mean(losses)
    if average_gain is None or average_loss is None:
        return None
    if average_gain == 0 and average_loss == 0:
        return Decimal("50")
    if average_loss == 0:
        return Decimal("100")
    relative_strength = average_gain / average_loss
    return Decimal("100") - (Decimal("100") / (Decimal("1") + relative_strength))


def _true_range(
    high: Decimal | None,
    low: Decimal | None,
    previous_close: Decimal | None,
) -> Decimal | None:
    if high is None or low is None:
        return None
    if previous_close is None:
        return high - low
    return max(high - low, abs(high - previous_close), abs(low - previous_close))


def _atr(
    highs: list[Decimal | None],
    lows: list[Decimal | None],
    closes: list[Decimal | None],
    end_index: int,
    window: int,
) -> Decimal | None:
    if end_index + 1 < window:
        return None
    ranges: list[Decimal] = []
    for index in range(end_index + 1 - window, end_index + 1):
        value = _true_range(
            highs[index],
            lows[index],
            closes[index - 1] if index > 0 else None,
        )
        if value is None:
            return None
        ranges.append(value)
    return _mean(ranges)


def _rolling_return_pct(
    closes: list[Decimal | None],
    end_index: int,
    window: int,
) -> Decimal | None:
    if end_index < window:
        return None
    return _return_pct(closes[end_index], closes[end_index - window])


def _annualized_price_volatility_pct(
    closes: list[Decimal | None],
    end_index: int,
    window: int,
) -> Decimal | None:
    if end_index < window:
        return None
    returns: list[Decimal] = []
    for index in range(end_index - window + 1, end_index + 1):
        value = _return_pct(closes[index], closes[index - 1])
        if value is None:
            return None
        returns.append(value)
    return _annualized_volatility_pct(returns)


def _return_pct(current: Decimal | None, previous: Decimal | None) -> Decimal | None:
    if current is None or previous is None or previous == 0:
        return None
    return ((current - previous) / previous) * Decimal("100")


def _net_trade_return_pct(
    exit_price: Decimal | None,
    entry_price: Decimal | None,
    fee_rate: Decimal,
) -> Decimal | None:
    if exit_price is None or entry_price is None or entry_price == 0:
        return None
    net_factor = (Decimal("1") - fee_rate) ** 2
    return ((exit_price / entry_price) * net_factor - Decimal("1")) * Decimal("100")


def _annualized_return_pct(final_equity: Decimal, sample_count: int) -> Decimal | None:
    if sample_count <= 1 or not final_equity.is_finite() or final_equity <= 0:
        return None
    try:
        base = float(final_equity)
        if not math.isfinite(base) or base <= 0:
            return None
        value = (base ** (252 / (sample_count - 1)) - 1) * 100
    except (OverflowError, ValueError):
        return None
    if not math.isfinite(value):
        return None
    try:
        result = Decimal(str(value))
    except InvalidOperation:
        return None
    if not result.is_finite():
        return None
    return result


def _annualized_volatility_pct(returns: list[Decimal]) -> Decimal | None:
    if len(returns) < 2:
        return None
    mean_return = _mean(returns)
    if mean_return is None:
        return None
    variance = sum((value - mean_return) ** 2 for value in returns) / Decimal(len(returns))
    return Decimal(str(sqrt(float(variance)))) * Decimal(str(sqrt(252)))


def _safe_decimal(value: int | float | Decimal | str) -> Decimal:
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value))
    except InvalidOperation as error:
        raise ValueError(f"无效的数值参数：{value}") from error


def _int_param(
    parameters: dict[str, Any],
    key: str,
    default: int,
    *,
    minimum: int = 1,
    maximum: int = 300,
) -> int:
    raw = parameters.get(key, default)
    try:
        parsed = Decimal(str(raw))
    except InvalidOperation:
        value = default
    else:
        if not parsed.is_finite():
            raise ValueError(f"参数 {key} 必须为有限数值。")
        value = int(parsed)
    return max(minimum, min(maximum, value))


def _decimal_param(
    parameters: dict[str, Any],
    key: str,
    default: Decimal | int | str,
    *,
    minimum: Decimal | int | str | None = None,
    maximum: Decimal | int | str | None = None,
) -> Decimal:
    raw = parameters.get(key, default)
    try:
        value = Decimal(str(raw))
    except InvalidOperation:
        value = Decimal(str(default))
    if not value.is_finite():
        raise ValueError(f"参数 {key} 必须为有限数值。")
    if minimum is not None:
        value = max(Decimal(str(minimum)), value)
    if maximum is not None:
        value = min(Decimal(str(maximum)), value)
    return value
