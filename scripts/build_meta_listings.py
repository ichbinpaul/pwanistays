"""Build the public Meta CSV using the columns validated in Commerce Manager."""

import argparse
import csv
import json
from pathlib import Path
import re
import tempfile
import unicodedata
from urllib.parse import urlsplit
from uuid import UUID


ROOT = Path(__file__).resolve().parents[1]
IMAGE_FIELDS = tuple(f"image[{index}].url" for index in range(10))
PRICE_FIELDS = ("price", "sale_price", "sale_price_effective_date")
PIN_FIELDS = ("address.addr1", "address.city", "address.region", "latitude", "longitude")
AREA_NOTE = "The map pin shows the general area. Contact PwaniStays for the exact location."
PUNCTUATION = str.maketrans({
    "\u2013": "-", "\u2014": "-", "\u2018": "'", "\u2019": "'",
    "\u201c": '"', "\u201d": '"', "\u00a0": " ",
})
UNIT_SIZES = {"studio": "Studio", **{f"{n}br": f"{n} Bedroom" for n in range(1, 6)}}


def plain_text(value):
    ascii_text = unicodedata.normalize("NFKD", value.translate(PUNCTUATION))
    return " ".join(ascii_text.encode("ascii", "ignore").decode("ascii").split())


def public_https(value):
    parsed = urlsplit(value)
    return parsed.scheme == "https" and bool(parsed.hostname) and not parsed.username and not parsed.password


def image_urls(property_id, images, covers, excluded):
    cover = covers.get(property_id, {})
    cached = cover.get("image_url")
    source = cover.get("source_url")
    urls = [cached] if cached and source in images else []
    urls.extend(url for url in images if url not in excluded and (not cached or url != source))
    selected = list(dict.fromkeys(urls))[:len(IMAGE_FIELDS)]
    if not selected or not all(public_https(url) for url in selected):
        raise ValueError(f"{property_id}: no valid public gallery")
    return selected


def build_rows(snapshot, pin_config, cover_manifest):
    if snapshot["version"] != 1 or pin_config["version"] != 1 or cover_manifest["version"] != 1:
        raise ValueError("Unsupported catalogue input version")
    fields = pin_config["fields"]
    if len(fields) != len(set(fields)) or not set(IMAGE_FIELDS + PRICE_FIELDS) <= set(fields):
        raise ValueError("Missing or duplicate feed fields")

    excluded = set(pin_config.get("excluded_image_urls", []))
    rows = []
    seen = set()
    for prop in snapshot["properties"]:
        property_id = prop["id"]
        if str(UUID(property_id)) != property_id or property_id in seen:
            raise ValueError(f"Duplicate or invalid property ID: {property_id}")
        seen.add(property_id)
        title = plain_text(prop["title"])
        description = plain_text(prop["description"])
        link = prop["url"]
        parsed_link = urlsplit(link)
        if not title or not description or not public_https(link) or parsed_link.netloc != "pwanistays.com" or not parsed_link.path.startswith("/stays/"):
            raise ValueError(f"{property_id}: missing title, description or public stay URL")
        location = prop["location"]
        pins = pin_config["property_pins"]
        if property_id in pins:
            pin = pins[property_id]
        else:
            pin = pin_config["area_pins"].get(location)
            if not pin:
                raise ValueError(f"{property_id}: no fallback map pin for {location!r}")
            description = description[:5000 - len(AREA_NOTE) - 1].rstrip() + " " + AREA_NOTE
        if len(pin) != len(PIN_FIELDS) or not all(pin):
            raise ValueError(f"{property_id}: incomplete map pin")
        if not (-5 < float(pin[3]) < -2 and 38 < float(pin[4]) < 41):
            raise ValueError(f"{property_id}: map pin is outside the Kenya coast bounds")

        unit = prop["unit_type"]
        if unit == "villa":
            bedrooms = re.search(r"\b([1-5])[\s-]+bedroom\b", title, re.I)
            if bedrooms:
                unit = bedrooms[1] + "br"
            elif re.search(r"\bstudio\b", title, re.I):
                unit = "studio"

        row = {
            "id": property_id, "brand": "PwaniStays", "description": description[:5000],
            "title": title, "link": link, "address.country": "Kenya",
            "neighborhood[0]": location, "custom_label_0": location,
            "custom_label_1": UNIT_SIZES.get(unit, "Villa" if unit == "villa" else plain_text(unit)),
            "hotel_category": "Villa" if prop["unit_type"] == "villa" else "Apartment",
        }
        row.update(zip(PIN_FIELDS, pin))
        row.update(zip(IMAGE_FIELDS, image_urls(property_id, prop["images"], cover_manifest["covers"], excluded)))
        rows.append(row)
    if not rows:
        raise ValueError("Refusing to publish an empty catalogue")
    return fields, rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "catalogue/properties.json")
    parser.add_argument("--pins", type=Path, default=ROOT / "catalogue/meta-location-pins.json")
    parser.add_argument("--covers", type=Path, default=ROOT / "catalogue/cover-images.json")
    parser.add_argument("--output", type=Path, default=ROOT / "catalogue/meta-listings.csv")
    args = parser.parse_args()
    inputs = [json.loads(path.read_text(encoding="utf-8")) for path in (args.source, args.pins, args.covers)]
    fields, rows = build_rows(*inputs)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="ascii", newline="", dir=args.output.parent, delete=False
        ) as output:
            temp_path = Path(output.name)
            writer = csv.DictWriter(output, fieldnames=fields, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        temp_path.replace(args.output)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
    print(f"Wrote {len(rows)} public Meta listings to {args.output}")


if __name__ == "__main__":
    main()
