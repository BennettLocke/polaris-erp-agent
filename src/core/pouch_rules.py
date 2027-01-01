"""Shared pouch classification, independent of the vision runtime."""


def is_blank_pouch(row):
    return bool(
        row["is_sellable"]
        and (
            row["package_type"] == "pouch"
            or row["legacy_family"] == "pouch"
            or "纯色泡袋" in row["title"]
            or "空白泡袋" in row["title"]
        )
    )
