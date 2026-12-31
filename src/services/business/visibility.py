"""Shared projection for operational clients and agent lookups."""

_PRIVATE_FIELDS = frozenset(
    """
    cost_price cost_price_snapshot unit_cost purchase_price profit gross_profit
    latest_order_at latest_order_amount year_amount year_order_count month1_amount month3_amount
    wallet_amount debt_amount balance_amount credit_amount debt normal_debt monthly_debt credit
    opening_amount opening_remaining opening_paid opening_balance total_debt
    sales_count sales_amount total_sales sold_qty latest_sales_at
""".split()
)


def operational_payload(value):
    if isinstance(value, list):
        return [operational_payload(item) for item in value]
    if isinstance(value, dict):
        return {key: operational_payload(item) for key, item in value.items() if key not in _PRIVATE_FIELDS}
    return value
